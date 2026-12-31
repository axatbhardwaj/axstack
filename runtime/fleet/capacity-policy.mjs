// Shared placement capacity limits. Extracted from Axstack 12.0.0, scripts/placement-capacity.js.
// Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { types } from 'node:util';

// One placement freshness limit for fleet, slot, history and probe facts.
export const FLEET_MAX_AGE_MS = 120_000;
export const TRANSFER_MAX_AGE_MS = 60_000;
export const QUOTA_MAX_AGE_MS = 90_000;
export const AGY_QUOTA_MAX_AGE_MS = 390_000;
export const CLOCK_WIDTH_MS = 1000;
export const MAX_PLACEMENT_HOSTS = 64;

export const ACTIVE_PLACEMENT_STATUSES = Object.freeze([
  'preparing', 'queued', 'starting', 'running', 'waiting',
]);
export const TERMINAL_PLACEMENT_STATUSES = Object.freeze([
  'idle', 'completed', 'interrupted', 'failed', 'cancelled', 'rolled_back',
]);

export const QUOTA_DRIVERS = Object.freeze({
  openai: 'codex',
  claude: 'claudeAgent',
  google: 'antigravity',
});
export const LABS = Object.freeze([...Object.keys(QUOTA_DRIVERS), 'grok']);

// The fleet classifier's fact requirements are checked against these rules in the placement suite.
export const CLASS_FACTS = Object.freeze({
  'browser-test': Object.freeze(['ardia.running', 'ardia.cli', 'display']),
  'teams-read': Object.freeze(['ardia.cli', 'display', 'container-access']),
  'android-emulator': Object.freeze(['kvm']),
  'heavy-cpu': Object.freeze(['cpus', 'mem.available.kib']),
  gpu: Object.freeze(['gpu']),
  unattended: Object.freeze(['ac']),
});

// Upper bounds for reserved, stateful placement. A grant may only tighten them.
export const STATEFUL_PLACEMENT_LIMITS = Object.freeze({
  remoteWriters: false,
  maxPlacementWorkersPerHost: 1,
  maxPlacementWorkersFleet: 2,
  maxTotalActiveRunsPerLab: 4,
  maxTotalActiveRunsPerSharedPool: 4,
});

// Defaults and upper bounds for shared, stateless read-only workers. A request may only tighten the ceilings.
export const READ_ONLY_SPREAD_POLICY = Object.freeze({
  remoteWriters: false, waveSize: 15, maxPoolCeiling: 4, singleAccountPoolCap: 2, runsPerViableAccount: 2,
  behindRunsPerViableAccount: 1, defaultWorkerLoadCost: 0.25, defaultWorkerMemGib: 0.25,
  defaultAdmissionTtlMs: 30_000, defaultLockStaleMs: 15_000, defaultLockWaitMs: 3_000,
  maxAdmissionTtlMs: 3_600_000, maxLockStaleMs: 3_600_000, maxLockWaitMs: 300_000,
  maxTimestampMs: 253_402_300_799_999, maxAdmissions: 6400, maxActiveRuns: 6400,
});
const LIMITS = READ_ONLY_SPREAD_POLICY; // Each duration below has its flag, minimum, maximum and default.
export const TIMING = Object.freeze({
  staleMs: Object.freeze(['lock-stale-ms', 1, LIMITS.maxLockStaleMs, LIMITS.defaultLockStaleMs]),
  waitMs: Object.freeze(['lock-wait-ms', 0, LIMITS.maxLockWaitMs, LIMITS.defaultLockWaitMs]),
  admissionTtlMs: Object.freeze(['admission-ttl-ms', 1, LIMITS.maxAdmissionTtlMs, LIMITS.defaultAdmissionTtlMs]),
});
/** Made for each request, so that a caller who changes one validated policy cannot change the next one. */
export const defaultSpreadPolicy = () => ({ overflowHosts: [], hostWorkerCaps: {}, maxFleetAgeMs: FLEET_MAX_AGE_MS,
  waveSize: READ_ONLY_SPREAD_POLICY.waveSize, workerLoadCost: READ_ONLY_SPREAD_POLICY.defaultWorkerLoadCost,
  workerMemGib: READ_ONLY_SPREAD_POLICY.defaultWorkerMemGib });
export const ALLOWED_READ_ONLY_ROLES = Object.freeze([
  'axstack-scout', 'axstack-elder', 'axstack-council', 'scout', 'elder', 'peer-review', 'research',
]);

// Refuse a proxy before any other check, because each later check could run one of its traps.
export const record = (v) => !types.isProxy(v) && v != null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

// Read a stored value through its descriptor, so that a getter is refused and never called.
const dataDescriptor = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};

// Return the elements of a plain array, or null. Its own keys must be the length and one stored value per index,
// because a hole, an extra key or another prototype can change what a later method call on the array returns.
function plainElements(list) {
  if (types.isProxy(list) || !Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype
    || Reflect.ownKeys(list).length !== list.length + 1) return null;
  const elements = [];
  for (let index = 0; index < list.length; index += 1) {
    const descriptor = dataDescriptor(list, index);
    if (!descriptor) return null;
    elements.push(descriptor.value);
  }
  return elements;
}

// Whether a field is absent or stored data. One that is present but unreadable could hide a contradiction.
const readable = (object, key) => !Object.hasOwn(object, key) || dataDescriptor(object, key) !== null;

export const own = (object, key) => (record(object) && typeof key === 'string'
  ? dataDescriptor(object, key)?.value : undefined);
export function exact(v, keys) {
  const names = plainElements(keys);
  if (!record(v) || !names || !names.every((key) => typeof key === 'string')) return false;
  const seen = new Set(names);
  return seen.size === names.length && Reflect.ownKeys(v).length === seen.size
    && names.every((key) => dataDescriptor(v, key) !== null);
}
// Accept only a plain array, because callers later index it and call its methods directly.
// Check the length first, so that an oversized array is refused without reading its elements.
export const bounded = (v, max) => !types.isProxy(v) && Array.isArray(v)
  && Number.isSafeInteger(max) && max >= 0 && v.length <= max && plainElements(v) !== null;

export const validPlacementHost = (name) => typeof name === 'string'
  && /^[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/.test(name);

export function uniqueHosts(names, test) {
  return typeof test === 'function' && bounded(names, MAX_PLACEMENT_HOSTS)
    && new Set(names).size === names.length && names.every((name) => test(name));
}

// The caller supplies policy independently of the placement evidence.
export function validPlacementPolicy(policy) {
  const fields = ['hosts', 'localOnlyOrigins', 'closedLidHosts'];
  if (!exact(policy, fields)) return false;
  const [hosts, localOnlyOrigins, closedLidHosts] = fields
    .map((key) => Object.getOwnPropertyDescriptor(policy, key).value);
  if (!uniqueHosts(hosts, validPlacementHost) || hosts.length === 0) return false;
  const known = new Set(plainElements(hosts));
  const member = (host) => known.has(host);
  return uniqueHosts(localOnlyOrigins, member) && uniqueHosts(closedLidHosts, member);
}

/** Copies plain data without undefined fields. Returns undefined for any proxy, getter, hidden key or other type. */
export function plainCopy(value, maxValues = 100_000) {
  let left = maxValues;
  const copy = (given, depth) => {
    left -= 1;
    if (left < 0 || depth > 16) throw new TypeError('too large');
    if (given === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof given)) return given;
    if (bounded(given, left)) return plainElements(given).map((element) => copy(element, depth + 1));
    const keys = record(given) ? Reflect.ownKeys(given) : [null];
    if (!keys.every((key) => typeof key === 'string' && dataDescriptor(given, key))) throw new TypeError('not plain');
    return keys.filter((key) => own(given, key) !== undefined).reduce((result, key) => Object.assign(result,
      { [key]: copy(own(given, key), depth + 1) }), Object.create(null));
  };
  try { return copy(value, 0); } catch { return undefined; }
}
export const count = (v) => Number.isSafeInteger(v) && v >= 0;
/** Stored times are whole milliseconds only, because an ISO string fails every numeric comparison without an error. */
export const isMs = (v) => count(v) && v <= READ_ONLY_SPREAD_POLICY.maxTimestampMs;
export const isText = (v) => typeof v === 'string' && v.trim().length > 0;
export const positive = (v) => Number.isFinite(v) && v > 0;
export const amount = (v) => v === 0 || positive(v);
/** Reads whole milliseconds or a canonical ISO time. Anything else is NaN, which fails every comparison. */
export function instant(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  return isMs(ms) && (ms === value || new Date(ms).toISOString() === value) ? ms : NaN;
}
/** Names the first unknown or invalid field of a plainCopy result, or returns undefined. */
export const invalidField = (value, checks) => Object.keys(value)
  .find((key) => !Object.hasOwn(checks, key) || !checks[key](value[key]));
export const upTo = (max) => (v) => positive(v) && v <= max;
export const mapOf = (validKey, validValue) => (v) => record(v) && exact(v, Reflect.ownKeys(v))
  && uniqueHosts(Object.keys(v), validKey) && Object.keys(v).every((key) => validValue(own(v, key)));
export const isLab = (v) => LABS.includes(v);
export const SHARED_FIELDS = Object.freeze({ role: (v) => typeof v === 'string', isolation: (v) => v === 'shared',
  remoteWriters: (v) => v === false, purpose: (v) => typeof v === 'string',
  peerReview: (v) => typeof v === 'boolean' });
export const WORKER_FIELDS = Object.freeze({ ...SHARED_FIELDS, lab: isLab,
  id: (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v) });
export const isTime = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
export const POOL_FIELDS = Object.freeze({
  state: (v) => ['ok', 'behind', 'exhausted', 'throttled', 'reserve', 'unknown'].includes(v),
  knownAccounts: count, viableAccounts: count, stale: (v) => typeof v === 'boolean',
  hold: (v) => v === null || isTime(v), remaining: (v) => v === null || (amount(v) && v <= 100),
  oldestCheckedAt: (v) => v == null || instant(v) >= 0 });
// Check each field before comparing two of them, because comparing a plain object with a number throws.
export const isPoolReading = (pool, lab) => isLab(lab) && record(pool) && own(pool, 'lab') === lab
  && Object.entries(POOL_FIELDS).every(([key, check]) => readable(pool, key) && check(own(pool, key)))
  && own(pool, 'viableAccounts') <= own(pool, 'knownAccounts');

/** Own-PR reviewers stay local, so axstack-reviewer needs a peer marker, and no marker may contradict another. */
export function isReadOnlyRole(role, given = {}) {
  if (!record(given) || !readable(given, 'peerReview') || !readable(given, 'purpose')) return false;
  const [peerReview, purpose] = [own(given, 'peerReview'), own(given, 'purpose')];
  const known = [undefined, 'peer', 'research', 'investigation'].includes(purpose);
  if (!known || ![undefined, true, false].includes(peerReview)) return false;
  const peer = peerReview === true || purpose === 'peer';
  const local = peerReview === false || !['peer', undefined].includes(purpose);
  if (local && (peer || role === 'peer-review')) return false;
  return role === 'axstack-reviewer' ? peer : ALLOWED_READ_ONLY_ROLES.includes(role);
}

/** Concurrent read-only runs that one quota pool may hold. Unproven, stale or blocked pools hold none. */
export function poolConcurrencyCeiling(pool, overrideCap) {
  const [state, remaining, viable, known] = ['state', 'remaining', 'viableAccounts', 'knownAccounts']
    .map((key) => own(pool, key));
  if (own(pool, 'hold') !== null || own(pool, 'stale') !== false || !['ok', 'behind'].includes(state)) return 0;
  if (!positive(remaining) || remaining > 100) return 0;
  if (!count(viable) || !count(known) || viable < 1 || known < viable) return 0;
  const perAccount = state === 'behind' ? LIMITS.behindRunsPerViableAccount : LIMITS.runsPerViableAccount;
  const cap = viable === 1 ? LIMITS.singleAccountPoolCap : LIMITS.maxPoolCeiling;
  const calculated = Math.min(cap, viable * perAccount);
  if (overrideCap === undefined) return calculated;
  return count(overrideCap) && overrideCap > 0 ? Math.min(calculated, overrideCap) : 0;
}

/** Whether a host takes workers at all. The ranker's recommendation and the scheduler's own choice both need this. */
export const isOpenHost = (row) => ['reachable', 'inPool', 'eligible', 'headroom']
  .every((key) => own(row, key) === true) && readable(row, 'hold') && !own(row, 'hold');
/** Returns the host after one more worker, or undefined if that worker would exceed a limit. */
export function addWorker(host, { workerLoadCost, workerMemGib }) {
  const rounding = 1e-9; // A share of each limit, because a fixed amount could exceed a tiny limit many times over.
  const next = { ...host, runs: host.runs + 1, load: host.load + workerLoadCost / host.cores,
    memGib: host.memGib - workerMemGib };
  const room = host.runs < host.cap && host.load < host.loadCap && host.memGib > host.minMemGib;
  return room && next.load <= host.loadCap * (1 + rounding) && next.memGib >= host.minMemGib * (1 - rounding)
    ? next : undefined;
}
/** Overflow hosts come last. Then configured priority, projected utilization, free memory and name decide. */
export const preferHost = (a, b) => a.overflow - b.overflow || a.rank - b.rank
  || a.load / a.loadCap - b.load / b.loadCap || b.memGib - a.memGib || (a.host < b.host ? -1 : a.host > b.host ? 1 : 0);
/** Whether other users cannot replace an entry of theirs in it. The sticky bit, as on /tmp, also prevents that. */
export const isGuardedMode = (mode) => (mode & 0o022) === 0 || (mode & 0o1000) !== 0;
/** A directory's owner can always replace its entries, so only root or this user may own one on the way to a lock. */
export const isSafeDirectory = (stat, isPrivate, uid = process.getuid()) => stat.isDirectory() && (isPrivate
  ? stat.uid === uid && (stat.mode & 0o077) === 0 : [0, uid].includes(stat.uid) && isGuardedMode(stat.mode));
/** Whether every own key is a stored, visible value with a listed name. Nothing that this refuses is skipped later. */
export function hasOnly(value, names) {
  const keys = record(value) ? Reflect.ownKeys(value) : [null];
  return exact(value, keys) && keys.every((key) => names.includes(key));
}
/** The ranker names one open host, or states why none is open. Any other answer contradicts its own rows. */
export function isConsistentRanking({ recommendation, noHeadroom, hosts }) {
  const open = hosts.filter(isOpenHost);
  if (noHeadroom !== null) return isText(noHeadroom) && recommendation === null && open.length === 0;
  return open.some(({ host }) => host === own(recommendation, 'host')) && isText(own(recommendation, 'reason'));
}
const RUN_STATUSES = [undefined, ...ACTIVE_PLACEMENT_STATUSES, ...TERMINAL_PLACEMENT_STATUSES];
/** Checks an active run scan. An unknown field could mark a partial scan, so it is refused as well. */
export function isCompleteScan(scan, isHost) {
  const isRun = (run) => isHost(own(run, 'host')) && isLab(own(run, 'lab'))
    && readable(run, 'status') && RUN_STATUSES.includes(own(run, 'status'));
  const fields = { runs: (v) => bounded(v, READ_ONLY_SPREAD_POLICY.maxActiveRuns) && v.every(isRun),
    observedAt: (v) => instant(v) >= 0, nextCursor: (v) => v === null, complete: (v) => v === true,
    truncated: (v) => v === false, hasMore: (v) => v === false };
  return hasOnly(scan, Object.keys(fields)) && ['runs', 'observedAt'].every((key) => own(scan, key) !== undefined)
    && invalidField(scan, fields) === undefined;
}
export const NEW_LEDGER = Object.freeze({ activeFloor: 0, fleetFloor: 0, quotaFloor: 0,
  quotaFloors: Object.freeze({}), admissions: Object.freeze([]) });
const isAdmission = (v, isHost) => exact(v, ['host', 'lab', 'loadCost', 'memCost', 'expiresAt']) && isHost(v.host)
  && isLab(v.lab) && positive(v.loadCost) && positive(v.memCost) && isMs(v.expiresAt);
/** Checks recorded admissions. Each lab keeps one time floor for every pool ceiling from zero to the maximum. */
export function isLedger(v, isHost) {
  const [maxRows, size] = [LIMITS.maxAdmissions, LIMITS.maxPoolCeiling + 1];
  const isFloors = (list) => bounded(list, size) && list.length === size && list.every(isMs);
  return exact(v, Object.keys(NEW_LEDGER))
    && [v.activeFloor, v.fleetFloor, v.quotaFloor].every(isMs) && mapOf(isLab, isFloors)(v.quotaFloors)
    && bounded(v.admissions, maxRows) && v.admissions.every((row) => isAdmission(row, isHost));
}
export const floorsOf = (quotaFloors, lab) => quotaFloors[lab] ?? Array(LIMITS.maxPoolCeiling + 1).fill(0);
/** Raises the floors of each pool. A replay may add only the ones that restrict later capacity. */
export function raiseFloors(quotaFloors, { statusAt, pools }, replayed) {
  const raised = pools.map(({ lab, ceiling, checkedAt }) => {
    const [floors, top] = [[...floorsOf(quotaFloors, lab)], READ_ONLY_SPREAD_POLICY.maxPoolCeiling];
    if (ceiling < top) floors[ceiling] = Math.max(floors[ceiling], statusAt);
    if (!replayed) floors[top] = Math.max(floors[top], checkedAt);
    return [lab, floors];
  });
  return { ...quotaFloors, ...Object.fromEntries(raised.filter(([, floors]) => floors.some(Boolean))) };
}
/** Every plan has this shape. It never grants authority, and only a recorded admission sets `admitted`. */
export const spreadPlan = (action, workers, fields) => ({ action, admitted: false, grantsAuthority: false,
  remoteWriters: false, immediateCount: 0, assignments: [], deferredCount: workers.length,
  deferred: workers.map(({ id }) => id), subBatched: false, ...fields });
