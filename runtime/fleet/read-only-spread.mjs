#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Single-pass scheduler for shared, stateless read-only workers. A plan launches nothing and grants no authority.
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { addWorker, AGY_QUOTA_MAX_AGE_MS, amount, bounded, count, defaultSpreadPolicy, FLEET_MAX_AGE_MS, floorsOf,
  hasOnly, instant, invalidField, isCompleteScan, isConsistentRanking, isLab, isLedger, isOpenHost, isPoolReading,
  isReadOnlyRole, isSafeDirectory, isText, isTime, mapOf, NEW_LEDGER, own, plainCopy, poolConcurrencyCeiling,
  positive, preferHost, QUOTA_MAX_AGE_MS, raiseFloors, READ_ONLY_SPREAD_POLICY as LIMITS, record, SHARED_FIELDS,
  spreadPlan, TERMINAL_PLACEMENT_STATUSES, TIMING, uniqueHosts, upTo, WORKER_FIELDS } from './capacity-policy.mjs';
import { validHostName } from './ranking.mjs';

export class ReadOnlyViolationError extends Error { name = 'ReadOnlyViolationError'; }
class EvidenceHold extends Error {}
const raise = (error) => { throw error; };
const violation = (reason) => raise(new ReadOnlyViolationError(`read-only violation: ${reason}`));
const hold = (reason, fields) => raise(Object.assign(new EvidenceHold(reason), fields));
const [NS_PER_MS, MAX_JSON_BYTES, TOP] = [1_000_000n, 1024 * 1024, LIMITS.maxPoolCeiling];
const hostList = (v) => uniqueHosts(v, validHostName);
const REQUEST_FIELDS = { ...SHARED_FIELDS, workers: (v) => bounded(v, 256) && v.length > 0, policy: record };
const POLICY_FIELDS = { hostPriority: hostList, overflowHosts: hostList, hostWorkerCaps: mapOf(validHostName, count),
  poolCeilings: mapOf(isLab, (v) => count(v) && v > 0), workerLoadCost: positive, workerMemGib: positive,
  waveSize: (v) => count(v) && upTo(LIMITS.waveSize)(v), maxFleetAgeMs: count };
function checkFields(value, fields, label) {
  const invalid = record(value) ? invalidField(value, fields) : 'data';
  return invalid === undefined ? value : violation(`${label} has unsupported or invalid ${JSON.stringify(invalid)}`);
}
function checkWorker(given, request, index) {
  const label = `worker ${index + 1}`;
  const worker = checkFields(given, WORKER_FIELDS, label);
  const [role, peerReview, purpose] = ['role', 'peerReview', 'purpose'].map((key) => worker[key] ?? request[key]);
  const conflict = Object.entries({ peerReview, purpose }).find(([key, value]) => value !== (request[key] ?? value));
  if (conflict) violation(`${label} contradicts the request's ${conflict[0]}`);
  if (!worker.lab || !isReadOnlyRole(role, { peerReview, purpose })) violation(`${label} needs a lab and allowed role`);
  return { id: worker.id ?? `worker-${index + 1}`, role, lab: worker.lab };
}
/** Rejects anything but shared read-only workers. Returns a private copy with resolved ids, roles and limits. */
export function validateReadOnlyRequest(given) {
  const request = checkFields(plainCopy(given), REQUEST_FIELDS, 'request');
  if (!request.workers) violation('request needs workers');
  if (request.role !== undefined && !isReadOnlyRole(request.role, request)) violation('request role must stay local');
  const policy = { ...defaultSpreadPolicy(), ...checkFields(request.policy ?? {}, POLICY_FIELDS, 'policy') };
  const workers = request.workers.map((worker, index) => checkWorker(worker, request, index));
  if (new Set(workers.map(({ id }) => id)).size !== workers.length) violation('worker ids must be distinct');
  return { workers, policy: { ...policy, maxFleetAgeMs: Math.min(policy.maxFleetAgeMs, FLEET_MAX_AGE_MS) } };
}
/** One clock for evidence, launch and lock windows. Any step of either source adds time and none gives time back. */
function startClock(options) {
  const [wallNow, monoNow] = [own(options, 'wallNow') ?? Date.now, own(options, 'monoNow') ?? process.hrtime.bigint];
  const read = () => {
    const [wall, mono] = [wallNow(), monoNow()];
    if (instant(wall) !== wall || typeof mono !== 'bigint') throw new Error('clock needs whole ms and bigint ns');
    return { wall, mono };
  };
  let [last, elapsed] = [read(), 0n];
  return { receipt: last.wall, sample() {
    const { wall, mono } = read();
    const steps = [mono - last.mono, BigInt(wall - last.wall) * NS_PER_MS];
    elapsed += steps.reduce((largest, step) => (step > largest ? step : largest), 0n);
    last = { wall, mono };
    return { wall, elapsed };
  } };
}
function observed(value, receipt, maxAge, label, latest = receipt) {
  const at = instant(value);
  return at <= latest && receipt - at <= maxAge ? at : hold(`${label} is missing, stale or in the future`);
}
const THRESHOLDS = { maxLoad: upTo(10), minMemGib: amount, maxIops: positive, maxIoPsi: positive,
  loadCaps: mapOf(validHostName, upTo(10)), hostCeilings: mapOf(validHostName, upTo(1)), hostPriority: hostList };
function readHost(row, { loadCaps, hostCeilings, maxLoad, minMemGib, hostPriority }, policy) {
  const { host, loadCap, ceiling, cpus, pressure: load, usableMemGib: memGib } = row;
  // A limit that the row and the thresholds state differently could hide the tighter one.
  const consistent = loadCap === (own(loadCaps, host) ?? null) && ceiling === (own(hostCeilings, host) ?? 1);
  if (!consistent) hold(`fleet report has inconsistent limits for ${host}`);
  if (!isOpenHost(row)) return [];
  if (!count(cpus) || cpus === 0 || !amount(load) || !amount(memGib)) hold(`fleet report is malformed for ${host}`);
  // Without a load cap the report divides pressure by the ceiling, so each worker uses more of the limit.
  return [{ host, cores: cpus * (loadCap === null ? ceiling : 1), loadCap: loadCap ?? maxLoad, load, memGib, minMemGib,
    rank: [...(policy.hostPriority ?? hostPriority), host].indexOf(host), overflow: row.overflowOnly === true
      || policy.overflowHosts.includes(host), cap: own(policy.hostWorkerCaps, host) ?? Infinity }];
}
function readFleet(given, startedAtFlag, receipt, policy) {
  const report = plainCopy(given);
  const generatedAt = observed(own(report, 'generatedAt'), receipt, policy.maxFleetAgeMs, 'fleet report');
  const starts = [startedAtFlag, report.startedAt].filter((v) => v !== undefined)
    .map((v) => observed(v, receipt, policy.maxFleetAgeMs, 'fleet start time'));
  if (!starts.length || Math.max(...starts) > generatedAt) hold('fleet start time is missing or after the report');
  const { thresholds, hosts } = report;
  const stated = record(thresholds) && Object.entries(THRESHOLDS).every(([key, valid]) => valid(thresholds[key]));
  const names = stated && bounded(hosts, 64) ? hosts.map((row) => own(row, 'host')) : [];
  if (!names.length || !hostList(names)) hold('fleet report is not complete');
  if (!isConsistentRanking(report)) hold('fleet recommendation contradicts its hosts');
  const named = [...(policy.hostPriority ?? []), ...policy.overflowHosts,
    ...[policy.hostWorkerCaps, thresholds.loadCaps, thresholds.hostCeilings].flatMap(Object.keys)];
  if (!named.every((host) => names.includes(host))) hold('a limit names a host outside the fleet report');
  return { generatedAt, startedAt: Math.min(...starts), hosts: hosts.flatMap((v) => readHost(v, thresholds, policy)) };
}
function readActive(given, receipt) {
  const scan = plainCopy(given);
  if (!isCompleteScan(scan, validHostName)) hold('active run scan is not complete');
  return { observedAt: observed(scan.observedAt, receipt, FLEET_MAX_AGE_MS, 'active run scan'),
    runs: scan.runs.filter(({ status }) => !TERMINAL_PLACEMENT_STATUSES.includes(status)) };
}
/** Reads one pool. `ceiling` is what the evidence alone shows, before any caller cap or active run. */
function readPool(pools, holds, lab, statusAt, receipt) {
  const [pool, held] = [plainCopy(own(pools, lab)), Object.hasOwn(holds, lab)];
  if (!isPoolReading(pool, lab) || (held && !isTime(own(holds, lab)))) hold(`${lab} pool is missing or malformed`);
  const ceiling = held ? 0 : poolConcurrencyCeiling(pool);
  const maxAge = lab === 'google' ? AGY_QUOTA_MAX_AGE_MS : QUOTA_MAX_AGE_MS;
  // A blocked pool may have no reading. One that it does state must be current, because it can set a lasting floor.
  const read = (at) => observed(at, receipt, maxAge, `${lab} account reading`, statusAt);
  const [oldest, other] = [pool.oldestCheckedAt, pool.checkedAt].map((at) => (at == null ? undefined : read(at)));
  if (other < oldest) hold(`${lab} account reading is older than its stated oldest one`);
  const checkedAt = ceiling === 0 ? 0 : read(pool.oldestCheckedAt);
  return { lab, pool, ceiling, checkedAt, validUntil: ceiling === 0 ? Infinity : checkedAt + maxAge };
}
/** Copies and proves all evidence as of receipt, so that a later lock wait cannot make future evidence valid. */
function readEvidence(input, { workers, policy }, receipt) {
  const fleet = readFleet(own(input, 'fleetReport'), own(input, 'fleetStartedAt'), receipt, policy);
  const active = readActive(own(input, 'activeRuns'), receipt);
  const [now, rows, holds] = ['now', 'pools', 'holds'].map((key) => own(own(input, 'quotaStatus'), key));
  const statusAt = observed(now, receipt, QUOTA_MAX_AGE_MS, 'quota status');
  if (!record(rows) || !record(holds)) hold('quota status is malformed');
  const pools = [...new Set(workers.map(({ lab }) => lab))].map((lab) => readPool(rows, holds, lab, statusAt, receipt));
  const validUntil = Math.min(active.observedAt + FLEET_MAX_AGE_MS, fleet.startedAt + policy.maxFleetAgeMs,
    fleet.generatedAt + policy.maxFleetAgeMs, statusAt + QUOTA_MAX_AGE_MS, ...pools.map((pool) => pool.validUntil));
  return { fleet, active, statusAt, pools, validUntil };
}
const holdInstead = (request, error) => (error instanceof EvidenceHold
  ? spreadPlan('hold', request.workers, { reason: error.message }) : raise(error));
/** Plans the one batch that fits now. Deferred workers need another pass with fresh evidence. */
function planWorkers({ workers, policy }, { fleet, active, pools }, admissions) {
  // An admission counts until a scan starts after its launch window, because only that scan must show its worker.
  const runs = [...active.runs, ...admissions.filter(({ expiresAt }) => active.observedAt < expiresAt)];
  const unseen = admissions.filter(({ expiresAt }) => fleet.startedAt < expiresAt);
  const tally = (key, name) => runs.filter((row) => row[key] === name).length;
  const pending = ({ host }, key) => unseen.reduce((sum, row) => sum + (row.host === host ? row[key] : 0), 0);
  let hosts = fleet.hosts.map((host) => ({ ...host, runs: tally('host', host.host),
    load: host.load + pending(host, 'loadCost') / host.cores, memGib: host.memGib - pending(host, 'memCost') }));
  const free = Object.fromEntries(pools.map(({ lab, pool, ceiling }) => [lab, Math.max(0,
    Math.min(ceiling, poolConcurrencyCeiling(pool, own(policy.poolCeilings, lab))) - tally('lab', lab))]));
  const [poolHeadroom, assignments, deferred] = [{ ...free }, [], []];
  for (const worker of workers) {
    const open = assignments.length < policy.waveSize && free[worker.lab] > 0;
    const next = open ? hosts.sort(preferHost).map((host) => addWorker(host, policy)).find(Boolean) : undefined;
    if (!next) { deferred.push(worker.id); continue; }
    hosts = hosts.map((host) => (host.host === next.host ? next : host));
    free[worker.lab] -= 1;
    assignments.push({ ...worker, host: next.host, projectedLoad: next.load,
      utilization: next.load / next.loadCap, usableMemGib: next.memGib });
  }
  const reason = assignments.length ? undefined : 'no free host or pool capacity';
  return spreadPlan(reason ? 'hold' : 'pick', workers, { reason, immediateCount: assignments.length, assignments,
    deferredCount: deferred.length, deferred, subBatched: !reason && deferred.length > 0, poolHeadroom });
}
const refuse = (reason) => raise(new Error(reason));
const checkKeys = (given, names) => (hasOnly(given, names) ? given : refuse(`only accepts ${names.join(', ')}`));
const readRequest = (input) => validateReadOnlyRequest(own(checkKeys(input,
  ['request', 'fleetReport', 'quotaStatus', 'activeRuns', 'fleetStartedAt']), 'request'));
/** Pure preview of one wave. It reads no ledger and admits nothing. Unproven evidence returns a hold. */
export function planReadOnlySpread(input, now = Date.now()) {
  if (instant(now) !== now) throw new Error('now must be whole milliseconds');
  const request = readRequest(input);
  try { return planWorkers(request, readEvidence(input, request, now), []); }
  catch (error) { return holdInstead(request, error); }
}
/** Resolves every duration to a bounded integer. A chosen `now` is refused, because it could admit expired evidence. */
function readTiming(options) {
  checkKeys(options, [...Object.keys(TIMING), 'wallNow', 'monoNow', 'lockPath']);
  return Object.fromEntries(Object.entries(TIMING).map(([name, [flag, min, max, fallback]]) => {
    const ms = own(options, name) ?? fallback;
    return count(ms) && ms >= min && ms <= max ? [name, ms] : refuse(`--${flag} must be a whole ${min} to ${max}`);
  }));
}
// Another process may take, recover or replace the lock between any two calls. Returns whether the call succeeded.
function unlessRaced(run) {
  try { return run() !== false; }
  catch (error) { if (['ENOENT', 'EEXIST', 'ENOTEMPTY', 'ENOTDIR'].includes(error.code)) return false; throw error; }
}
const unsafeLock = () => refuse('--lock-dir needs an absolute path in a private directory without symbolic links');
const absolutePath = (path) => (isText(path) && isAbsolute(path) ? resolve(path) : unsafeLock());
/** Returns the directory's stat, if it exists. Throws for a link, a file, or a directory that others can change. */
function checkDirectory(path, isPrivate) {
  const stat = fs.lstatSync(path, { throwIfNoEntry: false });
  return !stat || isSafeDirectory(stat, isPrivate) ? stat : unsafeLock();
}
/** Checks each directory from the root down, then makes the missing ones, so nothing is made behind a link. */
function ensureDirectory(path, isPrivate, known) {
  if (path !== dirname(path)) ensureDirectory(dirname(path), false, known);
  const stat = checkDirectory(path, isPrivate);
  if (stat || known) return stat ?? unsafeLock();
  unlessRaced(() => fs.mkdirSync(path, { mode: 0o700 }));
  return checkDirectory(path, true) ?? unsafeLock();
}
/** Returns the lock path, its identity and its parent's. A `known` parent must be unchanged. It has the ledger. */
function privateLockPath(path, known) {
  const lockPath = absolutePath(path);
  const parent = dirname(lockPath);
  const { dev, ino } = ensureDirectory(parent, true, known);
  const moved = known && (dev !== known.dev || ino !== known.ino);
  if (moved || lockPath === parent || fs.realpathSync(parent) !== parent) unsafeLock();
  const { dev: lockDev, ino: lockIno } = checkDirectory(lockPath, true) ?? {};
  return { lockPath, dev, ino, lockDev, lockIno };
}
/** Whether the known lock directory is still in place. Throws if its parent moved or either is now unsafe. */
const isSameLock = (known) => { const { lockDev, lockIno } = privateLockPath(known.lockPath, known);
  return lockIno !== undefined && lockDev === known.lockDev && lockIno === known.lockIno; };
/** Unlinks expired claims by their unique names, then the directory if it is empty. A live claim keeps it. */
const recoverLock = (place, wall) => unlessRaced(() => {
  const found = privateLockPath(place.lockPath, place);
  for (const name of fs.readdirSync(found.lockPath)) {
    const claimPath = join(found.lockPath, name);
    const isClaim = () => isSameLock(found) && fs.lstatSync(claimPath).isFile();
    // No valid claim outlives the maximum, so a corrupt expiry cannot block the lock forever.
    const left = Number(/^(\d{1,15})-[0-9a-f-]{36}\.claim$/.exec(name)?.[1] ?? NaN) - wall;
    if (left <= 0 || left > LIMITS.maxLockStaleMs) unlessRaced(() => isClaim() && fs.unlinkSync(claimPath));
  }
  if (isSameLock(found)) fs.rmdirSync(found.lockPath);
});
const ownsLock = (handle, { wall, elapsed }) => wall < handle.expiresAt && elapsed < handle.expiresElapsed;
/** Makes the lock directory and its only claim. Returns null if another process joined or replaced the directory. */
function claimLock({ lockPath, dev, ino }, staleMs, clock) {
  const { wall, elapsed } = clock.sample();
  const name = `${wall + staleMs}-${randomUUID()}.claim`;
  const handle = { lockPath, dev, ino, ledgerPath: `${lockPath}.admissions.json`, claimPath: join(lockPath, name),
    fd: null, expiresAt: wall + staleMs, expiresElapsed: elapsed + BigInt(staleMs) * NS_PER_MS, acquiredElapsed: null };
  const { O_CREAT, O_EXCL, O_WRONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
  try {
    unlessRaced(() => {
      fs.mkdirSync(lockPath, { mode: 0o700 });
      // Until this sets the lock's identity there is nothing to clean up, because the path may be a contender's.
      if (Object.assign(handle, privateLockPath(lockPath, handle)).lockIno === undefined) return;
      handle.fd = fs.openSync(handle.claimPath, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW | O_NONBLOCK, 0o600);
      const [now, alone] = [clock.sample(), fs.readdirSync(lockPath).join('/') === name];
      // After a pause since mkdir this can be a successor's directory. Then the claim must leave that one.
      if (isSameLock(handle) && alone && ownsLock(handle, now)) handle.acquiredElapsed = now.elapsed;
      else Object.assign(handle, privateLockPath(lockPath, handle));
    });
  } finally { if (handle.acquiredElapsed === null) releaseAdmissionLock(handle); }
  return handle.acquiredElapsed === null ? null : handle;
}
/** Takes the same-host lock, or rejects with code ELOCKTIMEOUT after waitMs. */
export async function acquireAdmissionLock(path, options = {}, clock = startClock(options)) {
  const { staleMs, waitMs } = readTiming(options);
  const [place, deadline] = [privateLockPath(path), clock.sample().elapsed + BigInt(waitMs) * NS_PER_MS];
  const within = () => { const now = clock.sample(); return now.elapsed < deadline ? now
    : hold('admission lock timed out', { code: 'ELOCKTIMEOUT' }); };
  for (let retry = false; ; retry = true) {
    recoverLock(place, (retry ? within() : clock.sample()).wall);
    if (retry) within();
    const handle = claimLock(place, staleMs, clock);
    if (handle) return handle;
    await sleep(Math.min(Number((deadline - within().elapsed) / NS_PER_MS) + 1, 10 + Math.random() * 30));
  }
}
/** Removes only the caller's own unused claim, then the directory if no successor's claim is inside. */
export function releaseAdmissionLock(handle) {
  if (handle.fd !== null) { fs.closeSync(handle.fd); handle.fd = null; }
  // Whatever replaced the lock stays untouched. Throwing here would hide the caller's own error.
  const isOwn = () => { try { return isSameLock(handle); } catch { return false; } };
  unlessRaced(() => isOwn() && fs.unlinkSync(handle.claimPath));
  unlessRaced(() => isOwn() && fs.rmdirSync(handle.lockPath));
}
/** Reads one checked descriptor and returns its stat too. A `missing` value marks a private file that may not exist. */
function readJson(path, what, missing) {
  let [fd, keys, size] = [null, 0, 0];
  try {
    fd = fs.openSync(path, fs.constants.O_NONBLOCK | (missing ? fs.constants.O_NOFOLLOW : 0));
    const stat = fs.fstatSync(fd);
    const unsafe = missing && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0);
    if (unsafe || !stat.isFile()) throw new Error('expected a regular file with safe access');
    const buf = Buffer.alloc(MAX_JSON_BYTES + 1);
    for (let n = 1; n > 0 && size < buf.length; size += n) n = fs.readSync(fd, buf, size, buf.length - size, null);
    if (size > MAX_JSON_BYTES) throw new Error(`larger than ${MAX_JSON_BYTES} bytes`);
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf.subarray(0, size));
    const value = JSON.parse(text, (_, v) => { keys += record(v) ? Object.keys(v).length : 0; return v; });
    // JSON.parse keeps only the last of repeated keys, so the text then holds more keys than the value.
    const written = (text.match(/"[^"\\]*(?:\\.[^"\\]*)*"(\s*:)?/g) ?? []).filter((token) => token.endsWith(':'));
    if (written.length !== keys) throw new Error('duplicate JSON key');
    return { value, stat };
  } catch (error) {
    if (missing && error.code === 'ENOENT') return { value: missing };
    throw new Error(`cannot read ${what}: ${error.code ?? error.message}`);
  } finally { if (fd !== null) fs.closeSync(fd); }
}
function readLedger(handle) {
  privateLockPath(handle.lockPath, handle);
  let read = {};
  try { read = readJson(handle.ledgerPath, 'admissions', NEW_LEDGER); } catch { /* Damage fails the check below. */ }
  privateLockPath(handle.lockPath, handle);
  // A swap during the open can show another ledger or none, so the path must still name the opened file.
  const now = fs.lstatSync(handle.ledgerPath, { throwIfNoEntry: false });
  if (read.value && (now?.dev !== read.stat?.dev || now?.ino !== read.stat?.ino)) unsafeLock();
  return isLedger(read.value, validHostName) ? read.value : hold('admissions file is malformed or unsafe');
}
/** Advances the floors. A replay is older than them and may add only the ones that restrict later capacity. */
function reconcile(ledger, { active, fleet, statusAt, pools }) {
  const replayed = active.observedAt < ledger.activeFloor || fleet.startedAt < ledger.fleetFloor
    || statusAt < ledger.quotaFloor || pools.some(({ lab, ceiling, checkedAt }) => ceiling > 0
      && checkedAt < Math.max(...floorsOf(ledger.quotaFloors, lab).filter((_, at) => at === TOP || at < ceiling)));
  const quotaFloors = raiseFloors(ledger.quotaFloors, { statusAt, pools }, replayed);
  if (replayed) return { replayed, next: { ...ledger, quotaFloors } };
  const scanned = Math.min(active.observedAt, fleet.startedAt);
  return { replayed, next: { activeFloor: active.observedAt, fleetFloor: fleet.startedAt, quotaFloor: statusAt,
    quotaFloors, admissions: ledger.admissions.filter(({ expiresAt }) => scanned < expiresAt) } };
}
/** Turns the claim itself into the ledger. Recovery unlinks the same unique name, so only one of the two succeeds. */
function commitLedger(handle, ledger, checkWindow) {
  const text = JSON.stringify(ledger);
  if (!isLedger(ledger, validHostName) || text.length > MAX_JSON_BYTES) hold('local admission capacity limit reached');
  fs.writeFileSync(handle.fd, text); // Never by path, which could recreate a claim that was recovered.
  const rename = () => isSameLock(handle) && fs.renameSync(handle.claimPath, handle.ledgerPath);
  if (!ownsLock(handle, checkWindow()) || !unlessRaced(rename)) hold('admission lock expired before recording');
}
/** Admits one wave under the same-host lock and records it. All evidence is judged by the time of this call. */
export async function scheduleReadOnlySpread(input, options) {
  const [{ admissionTtlMs }, clock, request] = [readTiming(options), startClock(options), readRequest(input)];
  const lockPath = absolutePath(own(options, 'lockPath'));
  const { workers, policy: { workerLoadCost: loadCost, workerMemGib: memCost } } = request;
  try {
    const evidence = readEvidence(input, request, clock.receipt);
    const handle = await acquireAdmissionLock(lockPath, options, clock);
    const lockedAt = clock.receipt + Number((handle.acquiredElapsed + NS_PER_MS - 1n) / NS_PER_MS);
    const expiresAt = Math.min(lockedAt + admissionTtlMs, evidence.validUntil);
    let plan;
    // Holds once the evidence, or the launch window of a pick, has less than one whole millisecond left.
    const checkWindow = () => {
      const [{ wall, elapsed }, picked] = [clock.sample(), plan?.action === 'pick'];
      const evidenceLeft = BigInt(evidence.validUntil - clock.receipt) * NS_PER_MS - elapsed;
      const launchLeft = BigInt(admissionTtlMs) * NS_PER_MS - (elapsed - handle.acquiredElapsed);
      const left = picked && launchLeft < evidenceLeft ? launchLeft : evidenceLeft;
      const admittedUntil = Math.min(picked ? expiresAt : evidence.validUntil, wall + Number(left / NS_PER_MS));
      return admittedUntil > wall ? { wall, elapsed, admittedUntil } : hold('evidence or launch window expired');
    };
    try {
      const ledger = readLedger(handle);
      checkWindow();
      const { replayed, next } = reconcile(ledger, evidence);
      plan = replayed ? spreadPlan('hold', workers, { reason: 'evidence is older than the last accepted evidence' })
        : planWorkers(request, evidence, ledger.admissions);
      next.admissions.push(...plan.assignments.map(({ host, lab }) => ({ host, lab, loadCost, memCost, expiresAt })));
      if (JSON.stringify(next) !== JSON.stringify(ledger)) commitLedger(handle, next, checkWindow);
    } finally { releaseAdmissionLock(handle); }
    // A pause during the release can end the window. The recorded rows then stay, which only reduces capacity.
    return plan.action === 'pick' ? { ...plan, admitted: true, admittedUntil: checkWindow().admittedUntil } : plan;
  } catch (error) { return holdInstead(request, error); }
}
const FILES = { request: 'request', fleetReport: 'fleet-report', quotaStatus: 'quota-file', activeRuns: 'active-file' };
const HELP = `Usage: read-only-spread.mjs --request FILE --fleet-report FILE --quota-file FILE --active-file FILE
Spreads shared read-only workers. Launches nothing, grants no authority. Rerun with fresh evidence for deferred workers.
  --request           {workers: [{lab, role?, id?}], role?, isolation?, remoteWriters?, purpose?, peerReview?, policy?}
                      policy: ${Object.keys(POLICY_FIELDS).join(' ')}
  --fleet-report, --quota-file  JSON from fleet/load.mjs and allocation/quota.mjs status
  --active-file       Complete scan: {observedAt, runs: [{host, lab, status?}]}
  --fleet-started-at  When the fleet probes began, as ISO or ms. Required unless the report has startedAt
  --lock-dir PATH     Lock beside PATH.admissions.json, in a private directory (default: under XDG_STATE_HOME or HOME)
  --dry-run           Preview without a lock or recorded admissions. Only a preview accepts --now ISO|MS
  --admission-ttl-ms N, --lock-stale-ms N, --lock-wait-ms N, --json, --help
Exit codes: 0 admitted (launch before admittedUntil) or previewed, 1 rejected request or invalid input, 2 hold.
`;
function parseOptions(args) {
  const durations = Object.entries(TIMING).map(([name, [flag]]) => [name, flag]);
  const text = [...Object.values(FILES), 'fleet-started-at', 'lock-dir', 'now', ...durations.map(([, flag]) => flag)];
  const { values, tokens } = parseArgs({ args, tokens: true, options: Object.fromEntries([
    ...text.map((flag) => [flag, { type: 'string' }]),
    ...['dry-run', 'json', 'help'].map((flag) => [flag, { type: 'boolean' }])]) });
  const wrong = tokens.find(({ name, value }, at) => value === '' || tokens.findIndex((t) => t.name === name) < at);
  if (wrong) throw new Error(`duplicate or empty --${wrong.name}`);
  if (values.now && !values['dry-run']) throw new Error('--now requires --dry-run');
  if (values['lock-dir'] !== undefined) absolutePath(values['lock-dir']);
  const number = (flag) => (/^\d+$/.test(values[flag]) ? Number(values[flag]) : values[flag]);
  const [now, fleetStartedAt] = ['now', 'fleet-started-at'].map((flag) => values[flag] && instant(number(flag)));
  if (Number.isNaN(now) || Number.isNaN(fleetStartedAt)) throw new Error('--now and --fleet-started-at need a time');
  const timing = Object.fromEntries(durations.map(([name, flag]) => [name, number(flag)]));
  return { ...values, now, fleetStartedAt, timing: readTiming(timing) };
}
async function main(options, { XDG_STATE_HOME, HOME } = process.env) {
  if (options.help) return [HELP, 0];
  const input = { fleetStartedAt: options.fleetStartedAt };
  for (const [key, flag] of Object.entries(FILES)) {
    if (!options[flag]) throw new Error(`--${flag} is required`);
    input[key] = readJson(options[flag], flag).value;
    validateReadOnlyRequest(input.request); // The request comes first, before any evidence file or lock is touched.
  }
  // A relative state directory would give each working directory its own lock.
  const state = [XDG_STATE_HOME, HOME && join(HOME, '.local/state')].find((path) => path && isAbsolute(path));
  const lockPath = options['lock-dir'] ?? (state && join(state, 'axstack/read-only-spread/lock'));
  const plan = options['dry-run'] ? { ...planReadOnlySpread(input, options.now), dryRun: true }
    : await scheduleReadOnlySpread(input, { ...options.timing, lockPath });
  return [`${JSON.stringify(plan, null, options.json ? 0 : 2)}\n`, plan.action === 'pick' ? 0 : 2];
}
if (import.meta.main) {
  const [text, status] = await Promise.try(() => main(parseOptions(process.argv.slice(2))))
    .catch(({ message }) => [`read-only-spread: ${message}\n`, 1]);
  (status === 1 ? process.stderr : process.stdout).write(text);
  process.exitCode = status;
}
