// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-cache.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Private read-through quota cache, probe provenance and manual holds. Account identities are hashed.
import { duplicateKeys } from './lib/duplicate-keys.mjs';
import { instantOf } from './lib/instant.mjs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  activeSeatBlockRank, AGY_FRESH_TTL, atLeast, BLOCK_RANK, carryReviewDeadline, DRIVERS, fableGate, FRESH_TTL, freshTtlFor,
  historicalSeatBlockRank, identity, LAB_OF, LABS, normalizeWindow, paceAccount, pacePool, pacePoolViews, poolBasis, STALE_TTL,
  usable, WEEKLY_ONLY,
} from './quota-pace.mjs';
import { advanceSeries, validSeries } from './quota-series.mjs';

export { AGY_FRESH_TTL, FRESH_TTL, freshTtlFor, STALE_TTL };
export const MAX_FUTURE_SKEW_MS = 5 * 60_000;

const ALL_DRIVERS = Object.values(DRIVERS);
const HUB_DRIVERS = ['claudeAgent', 'codex'];
const workBlockRank = (pool) => pool.state === 'emergency' ? 2 : (BLOCK_RANK[pool.state] ?? 0);
const iso = (ms) => new Date(ms).toISOString();
const empty = () => ({ version: 1, fetchedAt: null, accounts: {}, inventory: {}, holds: {} });
const plainObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const canonical = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && iso(Date.parse(v)) === v;
const lockWait = new Int32Array(new SharedArrayBuffer(4));
const LOCK_TRIES = 40;
const LOCK_STALE_MS = 30_000;

function sanitizeHistoryOnRead(raw) {
  if (!plainObj(raw)) return undefined;
  const out = {};
  for (const d of HUB_DRIVERS) {
    const h = raw[d];
    if (!plainObj(h)) continue;
    const next = {};
    if (canonical(h.listedAt)) next.listedAt = h.listedAt;
    if (canonical(h.measuredAt)) next.measuredAt = h.measuredAt;
    for (const field of ['goodAt', 'absentAt']) {
      if (!plainObj(h[field])) continue;
      const map = {};
      for (const [k, v] of Object.entries(h[field])) {
        if (typeof k === 'string' && k && canonical(v)) map[k] = v;
      }
      if (Object.keys(map).length) next[field] = map;
    }
    if (Object.keys(next).length) out[d] = next;
  }
  return Object.keys(out).length ? out : undefined;
}

export function defaultCachePath(env = process.env) {
  return `${env.XDG_CACHE_HOME ?? `${env.HOME}/.cache`}/axstack/quota.json`;
}

export const accountKey = (a) => createHash('sha256').update(identity(a)).digest('hex');

class CacheLink extends Error {}
function refuseLink(path) {
  try {
    if (fs.lstatSync(path).isSymbolicLink()) throw new CacheLink(`quota cache symlink refused: ${path}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

const absolutePath = path => nodePath.isAbsolute(path) ? path : `${process.cwd()}/${path}`;

// Every existing raw component is checked before `..` collapses, so that `alias/../q.json` cannot hide a symlink.
function refuseLinks(path) {
  const raw = absolutePath(path);
  for (const full of [raw, nodePath.resolve(path)]) {
    let at = '';
    for (const part of full.split('/').filter(Boolean)) {
      at = `${at}/${part}`;
      refuseLink(at);
    }
  }
}

function extensions(data) {
  const known = ['version', 'fetchedAt', 'accounts', 'inventory', 'cohorts', 'history', 'series', 'holds', 'rebalance'];
  return Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => !known.includes(key)));
}

export function checkEarlyHold(flags) {
  const path = flags['--cache-file'] ?? (flags['--usage-file'] ? null : defaultCachePath());
  if (path) readCacheState(path);
}

export class CacheDamage extends Error {}
const validTime = value => instantOf(value) && Number.isFinite(Date.parse(value));
const validHold = ([name, end]) => LABS.includes(name) && validTime(end);
const validSwitch = ([id, at]) => id.trim() && validTime(at);
const warning = 'Deleting the cache loses all holds. A missing file counts as first use.';
const decision = 'Only a person may decide to release an unproven hold. The tool cannot verify who decides.';
const restoreAdvice = investigate => 'Ask the host administrator to ' + (investigate ? 'find out who put it there, ' : '')
  + 'note the holds, restore a safe regular file and set the holds again immediately.';
const privateNotice = path => `Private file: ${absolutePath(path)}\nA person must open and read this file on this host before releasing any lab.`;
const quote = value => `'${value.replaceAll("'", "'\\''")}'`;
const command = path => `node ${quote(import.meta.dirname)}/quota.mjs repair --cache-file ${quote(absolutePath(path))}`;
function damage(path, reason, extra = '') {
  return new CacheDamage(`holds unknown, repair needed.\n${reason}.${extra ? ' ' + extra : ''}\nRun ${command(path)} to inspect holds without writing. ${decision} ${warning}`);
}

function inspect(path) {
  let info;
  let bytes;
  try {
    refuseLinks(path);
    info = fs.lstatSync(path);
    if (!info.isFile()) throw Error('not a regular file');
    bytes = fs.readFileSync(path, { flag: fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK });
  } catch (error) {
    if (!info && error.code === 'ENOENT') return { missing: true };
    const reason = error.code ? 'Unreadable cache (' + error.code + ')' : 'Link or non-regular cache path';
    const investigate = info?.isDirectory() || info?.isSymbolicLink() || error instanceof CacheLink || error.code === 'ELOOP';
    throw damage(path, reason, restoreAdvice(investigate) + '\n' + privateNotice(path));
  }
  const raw = decodeUtf8(bytes);
  if (!bytes.length) return { bytes, reason: 'Empty cache' };
  if (raw === null) return { bytes, reason: 'Invalid UTF-8' };
  let data;
  try { data = JSON.parse(raw); }
  catch { return { bytes, reason: 'Invalid JSON' }; }
  if (duplicateKeys(raw)) return { bytes, reason: 'Repeated JSON key' };
  if (!plainObj(data)) return { bytes, reason: 'Cache must be an object' };
  const faults = [];
  if (data.version !== 1) faults.push('Expected version 1');
  if (!plainObj(data.holds)) faults.push('Missing or invalid holds');
  else if (!Object.entries(data.holds).every(validHold)) faults.push('Unknown lab or invalid hold time');
  if (!plainObj(data.accounts)) faults.push('Missing or invalid accounts');
  if ('rebalance' in data && (!plainObj(data.rebalance) || !Object.entries(data.rebalance).every(validSwitch))) {
    faults.push('Invalid rebalance records');
  }
  return { bytes, data, reason: faults.join('. ') };
}

export function readCacheState(path, required = false) {
  const { missing, data, reason } = inspect(path);
  if (reason) throw damage(path, reason);
  if (missing) {
    if (required) throw damage(path, 'Cache disappeared', restoreAdvice(false));
    return { ok: false, missing: true, cache: empty() };
  }
  if (data.cohorts !== undefined && !plainObj(data.cohorts)) {
    delete data.cohorts;
  }
  if (data.history !== undefined) {
    const cleanHistory = sanitizeHistoryOnRead(data.history);
    if (cleanHistory) data.history = cleanHistory;
    else delete data.history;
  }
  if (data.series !== undefined) {
    const valid = ALL_DRIVERS.filter((d) => validSeries(data.series?.[d]));
    if (valid.length) data.series = Object.fromEntries(valid.map((d) => [d, data.series[d]]));
    else delete data.series;
  }
  if (!plainObj(data.inventory)) data.inventory = {};
  return { ok: true, missing: false, ioError: false, error: null, cache: { ...empty(), ...data } };
}

export function readCache(path) {
  return readCacheState(path).cache;
}

function atomicWrite(path, bytes, publish) {
  const dir = nodePath.dirname(nodePath.resolve(path));
  try { refuseLinks(path); } catch (error) { throw damage(path, 'Unsafe cache path', restoreAdvice(error instanceof CacheLink)); }
  const info = fs.lstatSync(dir);
  if (!info.isDirectory()) throw Error('quota cache directory invalid');
  const temp = `${dir}/.quota-${crypto.randomUUID()}.tmp`;
  let fd = fs.openSync(temp, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    publish(temp);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
}

function replace(path, cache, check) {
  atomicWrite(path, `${JSON.stringify(cache)}\n`, temp => {
    check();
    fs.renameSync(temp, path);
  });
}

function lock(path) {
  for (let i = 0; ; i++) {
    try { fs.mkdirSync(path, { mode: 0o700 }); return; }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      // A crashed writer leaves its lock behind; a writer holds it for milliseconds.
      let since;
      try { since = Date.now() - fs.lstatSync(path).mtimeMs; } catch (gone) { if (gone.code === 'ENOENT') continue; throw gone; }
      if (since > LOCK_STALE_MS) {
        try { fs.rmdirSync(path); } catch (gone) { if (gone.code === 'ENOENT') continue; throw gone; }
        continue;
      }
      if (i >= LOCK_TRIES) throw Error('quota cache locked');
      Atomics.wait(lockWait, 0, 0, 10 + 10 * Math.min(i, 5));
    }
  }
}

function locked(path, run) {
  const dir = nodePath.dirname(nodePath.resolve(path));
  try { refuseLinks(path); } catch (error) { throw damage(path, 'Unsafe cache path', restoreAdvice(error instanceof CacheLink)); }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  refuseLinks(`${path}.lock`);
  lock(`${path}.lock`);
  try { return run(); } finally { fs.rmdirSync(`${path}.lock`); }
}

// Re-read under the lock to include concurrent holds. Check again immediately before rename.
export function updateCache(path, change, { requireValid = false } = {}) {
  const wasPresent = requireValid || !readCacheState(path).missing;
  return locked(path, () => {
    const state = readCacheState(path, wasPresent);
    const next = change(state.cache);
    replace(path, next, () => readCacheState(path, !state.missing));
    return next;
  });
}

const healthyMessage = 'Cache is healthy. No repair needed.';
function recovery(path, state) {
  const { data, reason, missing } = state;
  if (!reason) throw Error(missing ? 'Cache missing. ' + warning : healthyMessage);
  const known = plainObj(data?.holds);
  const entries = known ? Object.entries(data.holds) : [];
  const now = Date.now();
  const holds = Object.fromEntries(entries.filter(entry => validHold(entry) && Date.parse(entry[1]) > now));
  const needed = LABS.filter(name => !(name in holds));
  const records = plainObj(data?.rebalance) ? Object.entries(data.rebalance) : [];
  const rebalance = Object.fromEntries(records.filter(validSwitch));
  const unknown = !data || ('rebalance' in data && !plainObj(data.rebalance));
  const kept = Object.keys(rebalance).length;
  const preview = [
    reason, privateNotice(path),
    known ? 'Proven holds: ' + JSON.stringify(holds) : 'Manual holds unknown.',
    ...needed.filter(name => known && Object.hasOwn(data.holds, name) && !validTime(data.holds[name]))
      .map(name => 'Unclear hold: ' + name),
    ...(entries.some(([name]) => !LABS.includes(name)) ? ['The file has an entry for an unknown lab.'] : []),
    'Switches kept: ' + (unknown ? 'unknown' : kept), 'Switches lost: ' + (unknown ? 'unknown' : records.length - kept),
    'Answers needed: ' + (needed.join(', ') || 'none'), decision, warning,
    'Use a future date-time with a zone for each TIME, or replace --hold LAB=TIME with --release LAB.',
    command(path) + ' --apply' + needed.map(name => ` --hold ${name}=TIME`).join(''),
  ].join('\n');
  return { preview, holds, needed, rebalance };
}

export function repairCache(path, apply, additions, releases) {
  const first = inspect(path);
  if (!apply && first.data && !first.reason) return healthyMessage;
  if (!apply || !first.reason) return recovery(path, first).preview;
  return locked(path, () => {
    const unchanged = () => {
      const current = inspect(path);
      if (!current.bytes?.equals(first.bytes)) {
        if (current.data && !current.reason) throw Error('Cache changed during repair and is healthy now. These answers were not applied.');
        const status = current.missing ? 'Cache missing. ' + restoreAdvice(false) : recovery(path, current).preview;
        throw damage(path, 'Cache changed during repair', status);
      }
      return current;
    };
    const state = unchanged();
    const { holds, needed, rebalance, preview } = recovery(path, state);
    const pending = new Set(needed);
    const invalid = () => damage(path, 'Give exactly one answer per unproven lab and none for proven holds', preview);
    for (const name of releases) if (!pending.delete(name)) throw invalid();
    for (const answer of additions) {
      const [name, end, extra] = answer.split('=');
      const utc = validTime(end) && futureHoldTime(end, Date.now());
      if (extra !== undefined || !pending.delete(name) || !utc) throw invalid();
      holds[name] = utc;
    }
    if (pending.size) throw invalid();
    const backup = path + '.original-' + crypto.randomUUID();
    // Publish only the complete private copy. linkSync fails if the name already exists.
    atomicWrite(path, state.bytes, temp => fs.linkSync(temp, backup));
    const next = { ...extensions(state.data), ...empty(), holds, rebalance };
    replace(path, next, unchanged);
    const saved = inspect(path);
    if (saved.reason || JSON.stringify(saved.data) !== JSON.stringify(next)) throw damage(path, 'Repair readback mismatch');
    return 'Repaired. Holds: ' + JSON.stringify(holds) + '\nPrivate original: ' + backup;
  });
}

const age = (entry, now) => now - Date.parse(entry?.checkedAt);
const within = (entry, now) => age(entry, now) >= 0 && age(entry, now) <= STALE_TTL;
const validAt = (ts, now) => canonical(ts) && now - Date.parse(ts) >= 0 && now - Date.parse(ts) <= STALE_TTL;
const validStamp = (record, now) => record !== null && typeof record === 'object' && !Array.isArray(record)
  && typeof record.ok === 'boolean' && validAt(record.at, now);
// Persisted stamps and entries may carry a bounded newer timestamp from a concurrent probe finishing ahead of an older one.
export const validPersistedAt = (ts, now) => canonical(ts)
  && now - Date.parse(ts) <= STALE_TTL && Date.parse(ts) - now <= MAX_FUTURE_SKEW_MS;
const persistedStamp = (record, now) => record !== null && typeof record === 'object' && !Array.isArray(record)
  && typeof record.ok === 'boolean' && validPersistedAt(record.at, now);
// Live restore needs one consistent original clock, so that an undated or mixed entry is never restored or relabeled.
const restorableWithWindows = (e, now) => canonical(e?.checkedAt) && e.checkedAt === e.usageLimits?.checkedAt && within(e, now);
const persistedWithWindows = (e, now) => canonical(e?.checkedAt) && e.checkedAt === e.usageLimits?.checkedAt
  && validPersistedAt(e.checkedAt, now);
const isVerifiedPersisted = (cache, entry, now) => Boolean(
  entry && persistedWithWindows(entry, now) && (
    entry.verified === true
    || (persistedStamp(entry.attempt, now) && entry.attempt.ok === true
      && persistedStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true)
  ),
);
const isPersistedHealthy = (cache, entry, now) => {
  if (!entry || !persistedWithWindows(entry, now)) return false;
  const healthyNow = within(entry, now) && age(entry, now) <= freshTtlFor(entry.driver)
    && validStamp(entry.attempt, now) && entry.attempt.ok === true
    && validStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true;
  if (healthyNow) return true;
  const checkedMs = Date.parse(entry.checkedAt);
  return checkedMs > now
    && persistedStamp(entry.attempt, now) && entry.attempt.ok === true
    && persistedStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true;
};

function persistedBlockRank(cache, entry, now) {
  if (!entry || !persistedWithWindows(entry, now)) return 0;
  if (isPersistedHealthy(cache, entry, now)) return activeSeatBlockRank(entry, now);
  return historicalSeatBlockRank(entry, Math.max(now, Date.parse(entry.checkedAt)), now);
}

function windowBlock(w, at, nonExhaustedRank, requireReset) {
  if (!w || typeof w.usedPercent !== 'number') return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  const resetMs = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : Number.NaN;
  const hasReset = Number.isFinite(resetMs);
  if (hasReset ? resetMs <= at : requireReset) return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  const rank = w.usedPercent >= 99
    ? BLOCK_RANK.exhausted
    : (!atLeast(100 - w.usedPercent, 10) ? nonExhaustedRank : 0);
  if (!rank) return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  return { rank, resetsAt: hasReset ? resetMs : Number.NEGATIVE_INFINITY };
}

function windowBlocks(account, at, requireReset = false) {
  const none = {
    weekly: { rank: 0, resetsAt: Number.NEGATIVE_INFINITY },
    session: { rank: 0, resetsAt: Number.NEGATIVE_INFINITY },
  };
  if (!account || paceAccount(account, at).unavailable) return none;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === 'weekly' && !String(w.id ?? '').startsWith('seven_day_'));
  const session = windows.find((w) => w?.kind === 'session') ?? null;
  return {
    weekly: windowBlock(weekly, at, BLOCK_RANK.reserve, requireReset),
    session: windowBlock(session, at, BLOCK_RANK.throttled, requireReset),
  };
}

function hasUncoveredBlock(prev, entry, at, prevRequireReset = false) {
  const p = windowBlocks(prev, at, prevRequireReset);
  const e = windowBlocks(entry, at, false);
  const uncovered = (pb, eb) => pb.rank > 0 && !(eb.rank >= pb.rank && eb.resetsAt >= pb.resetsAt);
  return uncovered(p.weekly, e.weekly) || uncovered(p.session, e.session);
}
const withVerified = (cache, entry, now) => (
  entry.verified !== true && isVerifiedPersisted(cache, entry, now) ? { ...entry, verified: true } : entry
);
function shrinkBlockedCohort(prevCohort, prevAccounts, nextAccounts, driver, now) {
  if (!cohortMembersIntact(prevCohort, prevAccounts, driver, now, persistedWithWindows)) return null;
  if (!prevCohort.members.every(({ key }) => {
    const prevEntry = prevAccounts[key];
    return historicalSeatBlockRank(prevEntry, Math.max(now, Date.parse(prevEntry.checkedAt)), now) > 0;
  })) return null;
  const remaining = prevCohort.members.filter(({ key, checkedAt }) => {
    if (!Object.hasOwn(nextAccounts, key)) return false;
    const entry = nextAccounts[key];
    return Boolean(entry && entry.driver === driver && persistedWithWindows(entry, now) && entry.checkedAt === checkedAt);
  });
  return remaining.length ? { at: prevCohort.at, members: remaining } : null;
}
const hasFailedAttempt = (e, now) => ALL_DRIVERS.includes(e?.driver) && validStamp(e?.attempt, now) && e.attempt.ok === false;
const hasPersistedFailedAttempt = (e, now) => ALL_DRIVERS.includes(e?.driver)
  && persistedStamp(e?.attempt, now) && e.attempt.ok === false;
const demoteFailed = (e) => ({ driver: e.driver, attempt: { at: e.attempt.at, ok: false } });

function validCohortEntry(c, now, checkTime) {
  if (!c || typeof c !== 'object' || Array.isArray(c)) return false;
  if (!checkTime(c.at, now) || !Array.isArray(c.members) || !c.members.length) return false;
  const seen = new Set();
  for (const m of c.members) {
    if (!m || typeof m !== 'object' || Array.isArray(m)) return false;
    if (typeof m.key !== 'string' || !m.key || seen.has(m.key)) return false;
    if (!checkTime(m.checkedAt, now)) return false;
    seen.add(m.key);
  }
  return true;
}

function cohortMembersIntact(cohort, accounts, driver, now, checkEntry) {
  if (!cohort || !accounts) return false;
  return cohort.members.every(({ key, checkedAt }) => {
    if (!Object.hasOwn(accounts, key)) return false;
    const entry = accounts[key];
    return Boolean(entry && entry.driver === driver && checkEntry(entry, now) && entry.checkedAt === checkedAt);
  });
}

function legacyCohort(cache, driver, now, isValid = restorableWithWindows) {
  if (!cache || cache.cohorts !== undefined) return null;
  const entries = Object.entries(cache.accounts ?? {})
    .filter(([, e]) => e?.driver === driver && isValid(e, now));
  if (!entries.length) return null;
  if (new Set(entries.map(([, e]) => e.checkedAt)).size !== 1) return null;
  return {
    at: entries[0][1].checkedAt,
    members: entries.map(([key, e]) => ({ key, checkedAt: e.checkedAt })),
  };
}

function mergeInventory(target, driver, candidate, now) {
  if (!ALL_DRIVERS.includes(driver) || !validStamp(candidate, now)) return;
  const prev = target[driver];
  if (prev && Date.parse(prev.at) > Date.parse(candidate.at)) return;
  target[driver] = { at: candidate.at, ok: candidate.ok };
}

// Copy only tokenized window metrics, so that no provider payload field can carry a secret into the cache.
// An undated or future reading is never cached, so that no fill gains an invented clock.
function sanitize(a, now) {
  const u = a.usageLimits;
  const at = Date.parse(u.checkedAt);
  if (!Number.isFinite(at) || at > now) return null;
  const checkedAt = iso(at);
  const verified = u.notApplicable?.session === WEEKLY_ONLY[a.driver] ? { notApplicable: { session: WEEKLY_ONLY[a.driver] } } : {};
  return { driver: a.driver, checkedAt, usageLimits: { checkedAt, windows: u.windows.map(normalizeWindow), ...verified } };
}

function sanitizeHistoryMap(map, now) {
  if (!plainObj(map)) return {};
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof k === 'string' && k && validPersistedAt(v, now)) out[k] = v;
  }
  return out;
}

function sanitizeDriverHistory(raw, now) {
  if (!plainObj(raw)) return { listedAt: undefined, measuredAt: undefined, goodAt: {}, absentAt: {} };
  return {
    listedAt: validPersistedAt(raw.listedAt, now) ? raw.listedAt : undefined,
    measuredAt: validPersistedAt(raw.measuredAt, now) ? raw.measuredAt : undefined,
    goodAt: sanitizeHistoryMap(raw.goodAt, now),
    absentAt: sanitizeHistoryMap(raw.absentAt, now),
  };
}

function mergeHubDriver({
  cache, driver, now, isRefreshed, incoming, invUpdate, prevAccounts, prevCohort, prevHist, inventory,
}) {
  const nextAccounts = { ...prevAccounts };
  let nextListedAt = prevHist.listedAt;
  let nextMeasuredAt = prevHist.measuredAt;
  const nextGoodAt = { ...prevHist.goodAt };
  const nextAbsentAt = { ...prevHist.absentAt };
  let nextCohort = prevCohort;
  let wroteVerified = false;

  const prevListedMs = nextListedAt ? Date.parse(nextListedAt) : Number.NEGATIVE_INFINITY;
  const prevMeasuredMs = nextMeasuredAt
    ? Date.parse(nextMeasuredAt)
    : (cache?.cohorts !== undefined && prevCohort ? Date.parse(prevCohort.at) : Number.NEGATIVE_INFINITY);

  // Derive incoming batch's own healthy basis before consulting cached windows.
  const incomingValid = incoming.filter((item) => item.entry);
  const successfulKeys = new Set(
    incomingValid.length
      ? poolBasis(
        LAB_OF[driver],
        incomingValid.map(({ key, entry }) => ({
          id: key,
          driver,
          attempt: { at: iso(now), ok: true },
          usageLimits: entry.usageLimits,
        })),
        { now, inventory: { [driver]: { at: iso(now), ok: true } } },
      ).healthy.map((h) => h.account.id)
      : [],
  );
  const successful = incomingValid.filter((item) => successfulKeys.has(item.key));
  const listedKeys = new Set(incoming.map((item) => item.key));
  const retroInvalidatedKeys = new Set();

  // Fact 1: Membership & absentAt (governed solely by history[driver].listedAt).
  if (isRefreshed) {
    if (now >= prevListedMs) {
      nextListedAt = iso(now);
      for (const [key, entry] of Object.entries(nextAccounts)) {
        if (listedKeys.has(key)) continue;
        const seatStampMs = Math.max(
          persistedStamp(entry.attempt, now) ? Date.parse(entry.attempt.at) : Number.NEGATIVE_INFINITY,
          isVerifiedPersisted(cache, entry, now) ? Date.parse(entry.checkedAt) : Number.NEGATIVE_INFINITY,
          validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Number.NEGATIVE_INFINITY,
        );
        if (!(seatStampMs > now)) delete nextAccounts[key];
      }
      if (Number.isFinite(prevListedMs) && prevListedMs < now) {
        for (const key of listedKeys) {
          if (Object.hasOwn(prevAccounts, key)) continue;
          const prevAbsMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
          if (prevListedMs > prevAbsMs) nextAbsentAt[key] = iso(prevListedMs);
        }
      }
    } else {
      for (const [key, entry] of Object.entries(nextAccounts)) {
        if (listedKeys.has(key)) continue;
        const prevAbsMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
        if (now > prevAbsMs) nextAbsentAt[key] = iso(now);
        const absMs = Date.parse(nextAbsentAt[key]);
        if (persistedWithWindows(entry, now)) {
          const winMs = validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Date.parse(entry.checkedAt);
          if (winMs <= absMs) {
            retroInvalidatedKeys.add(key);
            delete nextGoodAt[key];
            if (hasPersistedFailedAttempt(entry, now)) nextAccounts[key] = demoteFailed(entry);
            else delete nextAccounts[key];
          }
        }
      }
    }
  }

  // Fact 2: Inventory LWW by at (503 updates inventory only, never membership or listedAt).
  if (isRefreshed) mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
  if (invUpdate) mergeInventory(inventory, driver, invUpdate, now);

  // Facts 2 & 3: Seat failure provenance (LWW by attempt.at) and Windows (by probe time goodAt[key]).
  for (const { key, ok, entry } of incoming) {
    if (prevListedMs > now && !Object.hasOwn(nextAccounts, key)) continue;
    const absMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
    if (now <= absMs) continue;

    const prev = nextAccounts[key];
    const prevAttemptMs = persistedStamp(prev?.attempt, now) ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY;
    const prevHasWindows = Boolean(prev && persistedWithWindows(prev, now));

    if (entry && successfulKeys.has(key)) {
      let prevGoodMs = validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Number.NEGATIVE_INFINITY;
      if (prevGoodMs === Number.NEGATIVE_INFINITY && prev && isVerifiedPersisted(cache, prev, now)) {
        prevGoodMs = Math.max(
          Date.parse(prev.checkedAt),
          persistedStamp(prev.attempt, now) && prev.attempt.ok === true
            ? Date.parse(prev.attempt.at)
            : Number.NEGATIVE_INFINITY,
        );
      }
      if (now >= prevGoodMs) {
        const attempt = prevAttemptMs > now && prev?.attempt?.ok === false ? prev.attempt : { at: iso(now), ok: true };
        nextAccounts[key] = { ...entry, verified: true, attempt };
        nextGoodAt[key] = iso(now);
        wroteVerified = true;
        if (!isRefreshed && !invUpdate && !inventory[driver]) {
          mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
        }
      }
    } else if (!ok) {
      if (prevAttemptMs > now) continue;
      if (prevHasWindows) {
        const keepVerified = prev.verified === true || isVerifiedPersisted(cache, prev, now);
        nextAccounts[key] = {
          driver: prev.driver,
          checkedAt: prev.checkedAt,
          usageLimits: prev.usageLimits,
          ...(keepVerified ? { verified: true } : {}),
          attempt: { at: iso(now), ok: false },
        };
      } else {
        nextAccounts[key] = { driver, attempt: { at: iso(now), ok: false } };
      }
    }
  }

  // Fact 4: Indivisible Cohort (governed by measuredAt, never synthesized from merged keys).
  let cohortReplaced = false;
  if (successful.length > 0 && (prevListedMs > now ? now > prevMeasuredMs : now >= prevMeasuredMs)) {
    cohortReplaced = true;
    nextMeasuredAt = iso(now);
    const surviving = successful.filter(({ key, entry }) => {
      const saved = nextAccounts[key];
      return Boolean(
        saved && persistedWithWindows(saved, now)
        && saved.checkedAt === entry.checkedAt
        && nextGoodAt[key] === iso(now),
      );
    });
    if (surviving.length === successful.length) {
      nextCohort = {
        at: iso(now),
        members: successful.map(({ key, entry }) => ({ key, checkedAt: entry.checkedAt })),
      };
    } else {
      const evalAt = Math.max(now, prevListedMs);
      const allBlocked = successful.every(({ entry }) => historicalSeatBlockRank(entry, evalAt, evalAt) > 0);
      nextCohort = allBlocked && surviving.length > 0
        ? { at: iso(now), members: surviving.map(({ key, entry }) => ({ key, checkedAt: entry.checkedAt })) }
        : undefined;
    }
  }

  if (!cohortReplaced && nextCohort) {
    if (nextCohort.members.some((m) => retroInvalidatedKeys.has(m.key))
      || !cohortMembersIntact(nextCohort, nextAccounts, driver, now, persistedWithWindows)) {
      const evalAt = Math.max(now, prevListedMs);
      nextCohort = isRefreshed
        ? (shrinkBlockedCohort(nextCohort, cache.accounts ?? {}, nextAccounts, driver, evalAt) ?? undefined)
        : undefined;
    }
  }

  // Retain goodAt and absentAt only for surviving keys (bounded by validPersistedAt).
  const finalGoodAt = {};
  const finalAbsentAt = {};
  for (const [key, entry] of Object.entries(nextAccounts)) {
    if (persistedWithWindows(entry, now) && validPersistedAt(nextGoodAt[key], now)) {
      finalGoodAt[key] = nextGoodAt[key];
    }
    if (validPersistedAt(nextAbsentAt[key], now)) {
      finalAbsentAt[key] = nextAbsentAt[key];
    }
  }
  const nextHistory = {};
  if (validPersistedAt(nextListedAt, now)) nextHistory.listedAt = nextListedAt;
  if (validPersistedAt(nextMeasuredAt, now)) nextHistory.measuredAt = nextMeasuredAt;
  if (Object.keys(finalGoodAt).length) nextHistory.goodAt = finalGoodAt;
  if (Object.keys(finalAbsentAt).length) nextHistory.absentAt = finalAbsentAt;

  return {
    accounts: nextAccounts,
    cohort: nextCohort,
    history: Object.keys(nextHistory).length ? nextHistory : undefined,
    wroteVerified,
  };
}

// For one observation, keep the stricter native window that was binding when measured.
function keepEqualNativeRestrictions(previous, current, { keepLaterReset = false } = {}) {
  const observedAt = Date.parse(previous.checkedAt);
  const restricted = previous.windows.filter((w) => (
    ((w.kind === 'weekly' && w.id === 'gemini_weekly') || (w.kind === 'session' && w.id === 'gemini_5h'))
    && (w.resetsAt === undefined || (canonical(w.resetsAt) && Date.parse(w.resetsAt) > observedAt))
    && atLeast(10, 100 - w.usedPercent)
  ));
  if (!restricted.length) return current;

  const windows = current.windows.map((w) => {
    const prior = restricted.find((p) => p.kind === w.kind && p.id === w.id);
    if (!prior || prior.usedPercent < w.usedPercent) return w;
    const laterReset = keepLaterReset && prior.resetsAt !== undefined
      && (!canonical(w.resetsAt) || Date.parse(prior.resetsAt) > Date.parse(w.resetsAt));
    return prior.usedPercent > w.usedPercent || laterReset ? normalizeWindow(prior) : w;
  });
  const session = restricted.find((w) => w.kind === 'session');
  if (session && !windows.some((w) => w.kind === 'session')) windows.push(normalizeWindow(session));
  return windows.some((w, index) => w !== current.windows[index]) ? { ...current, windows } : current;
}

function mergeAntigravityDriver({
  cache, now, isRefreshed, incoming, invUpdate, prevAccounts, prevCohort, inventory,
}) {
  const driver = 'antigravity';
  const nextAccounts = { ...prevAccounts };
  let nextCohort = prevCohort;
  let wroteVerified = false;
  const prevInv = cache?.inventory?.[driver];
  const prevInvAt = persistedStamp(prevInv, now) ? Date.parse(prevInv.at) : Number.NEGATIVE_INFINITY;
  const listedKeys = new Set(incoming.map((item) => item.key));

  if (isRefreshed) {
    for (const [key, entry] of Object.entries(nextAccounts)) {
      if (listedKeys.has(key)) continue;
      const entryAt = Math.max(
        persistedStamp(entry.attempt, now) ? Date.parse(entry.attempt.at) : Number.NEGATIVE_INFINITY,
        isVerifiedPersisted(cache, entry, now) ? Date.parse(entry.checkedAt) : Number.NEGATIVE_INFINITY,
      );
      if (!(entryAt > now || prevInvAt > now)) delete nextAccounts[key];
    }
  }

  if (isRefreshed) mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
  if (invUpdate) mergeInventory(inventory, driver, invUpdate, now);

  const acceptedMembers = [];
  for (const { key, ok, entry } of incoming) {
    const prev = nextAccounts[key];
    const prevHasWindows = Boolean(prev && persistedWithWindows(prev, now));
    const prevVerified = Boolean(prev && isVerifiedPersisted(cache, prev, now));
    const prevCheckedMs = prevVerified ? Date.parse(prev.checkedAt) : Number.NEGATIVE_INFINITY;
    const prevAttemptMs = persistedStamp(prev?.attempt, now) ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY;

    if (entry) {
      const pubMs = Date.parse(entry.checkedAt);
      // Observation order takes precedence over write order for the same verified subscription.
      if (pubMs < prevCheckedMs) continue;
      const fresh = now - pubMs >= 0 && now - pubMs <= AGY_FRESH_TTL;
      const accept = (attempt, usageLimits = entry.usageLimits) => {
        nextAccounts[key] = { ...entry, usageLimits, verified: true, attempt };
        wroteVerified = true;
        if (fresh) acceptedMembers.push({ key, checkedAt: entry.checkedAt });
        if (!isRefreshed && !invUpdate && !inventory[driver]) {
          mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
        }
      };

      if (!prevVerified || pubMs > prevCheckedMs) {
        const attempt = prevAttemptMs > now ? prev.attempt : { at: iso(now), ok: true };
        accept(attempt);
      } else if (prevInvAt > now || prevAttemptMs > now) {
        if (fresh && Number.isFinite(prevInvAt) && prevInv.ok && Number.isFinite(prevAttemptMs)
          && prev.attempt.ok && usable(prev, now)) {
          // Tighten the shared observation without replacing the later probe's provenance.
          const usageLimits = keepEqualNativeRestrictions(entry.usageLimits, prev.usageLimits, { keepLaterReset: true });
          if (usageLimits !== prev.usageLimits) nextAccounts[key] = { ...prev, usageLimits };
          continue;
        }
        const evalAt = Math.max(now, prevCheckedMs);
        const prevRequireReset = !isPersistedHealthy(cache, prev, now);
        if (!hasUncoveredBlock(prev, entry, evalAt, prevRequireReset)
          && hasUncoveredBlock(entry, prev, evalAt, false)) {
          const attempt = prevAttemptMs > now && prev?.attempt?.ok === false ? prev.attempt : { at: iso(now), ok: true };
          accept(attempt);
        }
      } else {
        const usageLimits = isPersistedHealthy(cache, prev, now) && usable(prev, now)
          ? keepEqualNativeRestrictions(prev.usageLimits, entry.usageLimits)
          : entry.usageLimits;
        accept({ at: iso(now), ok: true }, usageLimits);
      }
    } else if (!ok) {
      if (prevAttemptMs > now) continue;
      if (prevHasWindows) {
        const keepVerified = prev.verified === true || prevVerified;
        nextAccounts[key] = {
          driver,
          checkedAt: prev.checkedAt,
          usageLimits: prev.usageLimits,
          ...(keepVerified ? { verified: true } : {}),
          attempt: { at: iso(now), ok: false },
        };
      } else {
        nextAccounts[key] = { driver, attempt: { at: iso(now), ok: false } };
      }
    }
  }

  if (acceptedMembers.length > 0) {
    nextCohort = { at: iso(now), members: acceptedMembers };
  } else if (nextCohort && !cohortMembersIntact(nextCohort, nextAccounts, driver, now, persistedWithWindows)) {
    nextCohort = isRefreshed
      ? (shrinkBlockedCohort(nextCohort, cache.accounts ?? {}, nextAccounts, driver, now) ?? undefined)
      : undefined;
  }

  return { accounts: nextAccounts, cohort: nextCohort, wroteVerified };
}

/**
 * Pure cache reducer shared by write mode, `--no-cache`, `readOnly`, and Node workflows.
 * Requires an explicit `keyOf` function for account identity hashing.
 * @param {any} cache @param {any[]} accounts @param {number} now
 * @param {{ refreshed?: string[], inventoryUpdate?: Record<string, { at: string, ok: boolean }>, keyOf?: (a: any) => string }} [opts]
 */
export function mergeCache(cache, accounts, now, { refreshed = [], inventoryUpdate = {}, keyOf } = {}) {
  if (typeof keyOf !== 'function') throw Error('mergeCache requires keyOf');
  const prevByDriver = Object.fromEntries(ALL_DRIVERS.map((d) => [d, {}]));
  for (const [key, e] of Object.entries(cache?.accounts ?? {})) {
    if (!ALL_DRIVERS.includes(e?.driver)) continue;
    const hasWin = persistedWithWindows(e, now);
    const hasFail = hasPersistedFailedAttempt(e, now);
    if (!hasWin && !hasFail) continue;
    prevByDriver[e.driver][key] = hasWin ? withVerified(cache, e, now) : demoteFailed(e);
  }

  const inventory = Object.fromEntries(
    Object.entries(cache?.inventory ?? {}).filter(([d, v]) => ALL_DRIVERS.includes(d) && persistedStamp(v, now)),
  );

  const prevCohorts = {};
  if (cache?.cohorts === undefined) {
    for (const d of ALL_DRIVERS) {
      const legacy = legacyCohort(cache, d, now, restorableWithWindows);
      if (legacy) prevCohorts[d] = legacy;
    }
  } else if (plainObj(cache.cohorts)) {
    for (const [d, c] of Object.entries(cache.cohorts)) {
      if (ALL_DRIVERS.includes(d) && validCohortEntry(c, now, validPersistedAt)) {
        prevCohorts[d] = { at: c.at, members: c.members.map(({ key, checkedAt }) => ({ key, checkedAt })) };
      }
    }
  }

  const incomingByDriver = Object.fromEntries(ALL_DRIVERS.map((d) => [d, []]));
  const seen = new Set();
  for (const a of accounts ?? []) {
    if (!ALL_DRIVERS.includes(a?.driver)) continue;
    const key = keyOf(a);
    // First reading wins, as in pacePool; stale or unusable readings never replace last-good telemetry.
    if (seen.has(key)) continue;
    seen.add(key);
    const ok = !a.stale && usable(a, now) && a.attempt?.ok !== false;
    const entry = ok ? sanitize(a, now) : null;
    incomingByDriver[a.driver].push({ key, ok, entry });
  }

  const nextAccounts = {};
  const nextCohorts = {};
  const nextHistory = {};
  let wroteVerified = false;

  for (const driver of HUB_DRIVERS) {
    const res = mergeHubDriver({
      cache,
      driver,
      now,
      isRefreshed: refreshed.includes(driver),
      incoming: incomingByDriver[driver],
      invUpdate: inventoryUpdate[driver],
      prevAccounts: prevByDriver[driver],
      prevCohort: prevCohorts[driver],
      prevHist: sanitizeDriverHistory(cache?.history?.[driver], now),
      inventory,
    });
    Object.assign(nextAccounts, res.accounts);
    if (res.cohort) nextCohorts[driver] = res.cohort;
    if (res.history) nextHistory[driver] = res.history;
    if (res.wroteVerified) wroteVerified = true;
  }

  const agyRes = mergeAntigravityDriver({
    cache,
    now,
    isRefreshed: refreshed.includes('antigravity'),
    incoming: incomingByDriver.antigravity,
    invUpdate: inventoryUpdate.antigravity,
    prevAccounts: prevByDriver.antigravity,
    prevCohort: prevCohorts.antigravity,
    inventory,
  });
  Object.assign(nextAccounts, agyRes.accounts);
  if (agyRes.cohort) nextCohorts.antigravity = agyRes.cohort;
  if (agyRes.wroteVerified) wroteVerified = true;

  const series = {};
  for (const driver of ALL_DRIVERS) {
    let entry = validSeries(cache?.series?.[driver]) ? cache.series[driver] : undefined;
    if (validStamp(inventoryUpdate[driver], now) && inventoryUpdate[driver].ok) {
      const rows = (accounts ?? []).filter((a) => a?.driver === driver);
      const basis = poolBasis(LAB_OF[driver], rows, { now, inventory: inventoryUpdate });
      entry = advanceSeries(entry, basis, keyOf, now);
    }
    if (entry) series[driver] = entry;
  }

  const prevFetchedValid = validPersistedAt(cache?.fetchedAt, now);
  const prevFetchedMs = prevFetchedValid ? Date.parse(cache.fetchedAt) : Number.NEGATIVE_INFINITY;
  const fetchedAt = (refreshed.length > 0 || wroteVerified)
    ? (prevFetchedMs > now ? cache.fetchedAt : iso(now))
    : (prevFetchedValid ? cache.fetchedAt : null);

  return {
    ...extensions(cache),
    version: 1,
    fetchedAt,
    accounts: nextAccounts,
    inventory,
    cohorts: nextCohorts,
    ...(Object.keys(nextHistory).length ? { history: nextHistory } : {}),
    ...(Object.keys(series).length ? { series } : {}),
    holds: activeHolds(cache ?? {}, now),
    ...(cache?.rebalance ? { rebalance: cache.rebalance } : {}),
  };
}

/**
 * Drivers in `refreshed` had a successful inventory: their seats absent from `accounts` are pruned.
 * Failed seats preserve last-good windows untouched and record `attempt: { at, ok: false }`;
 * failed seats with no prior reading persist a windowless entry retained up to 6h.
 * Never lets an older delayed probe overwrite strictly newer persisted attempt or inventory provenance.
 * @param {any} cache @param {any[]} accounts @param {number} now @param {string[]} [refreshed] @param {Record<string, { at: string, ok: boolean }>} [inventoryUpdate]
 */
export function remember(cache, accounts, now, refreshed = [], inventoryUpdate = {}) {
  return mergeCache(cache, accounts, now, { refreshed, inventoryUpdate, keyOf: accountKey });
}

function restoredAttempt(cache, entry, now) {
  const hasAtt = validStamp(entry?.attempt, now);
  const inv = cache?.inventory?.[entry.driver];
  const hasInv = validStamp(inv, now);
  // Pre-upgrade entries lacking attempt or driver inventory stay unverified until refreshed.
  const ok = hasAtt && hasInv && entry.attempt.ok === true && inv.ok === true;
  return { at: hasAtt ? entry.attempt.at : null, ok };
}

const restore = (base, entry, now, attempt) => ({
  ...base,
  attempt,
  usageLimits: entry.usageLimits,
  ...(age(entry, now) > freshTtlFor(entry.driver) ? { stale: true } : {}),
});

export function fromCache(cache, now, drivers = null) {
  const out = [];
  for (const [key, e] of Object.entries(cache.accounts ?? {})) {
    if (drivers && !drivers.includes(e?.driver)) continue;
    if (restorableWithWindows(e, now)) {
      out.push(restore({ id: key, driver: e.driver }, e, now, restoredAttempt(cache, e, now)));
    } else if (hasFailedAttempt(e, now)) {
      out.push({
        id: key,
        driver: e.driver,
        attempt: { at: e.attempt.at, ok: false },
        usageLimits: { windows: [], unavailable: { reason: 'probeFailed' } },
      });
    }
  }
  return out;
}

/** Live callers read only restorable entries (including windowless failures), valid inventory stamps and intact cohorts. */
export function restorableCache(cache, now) {
  const accounts = {};
  for (const [key, e] of Object.entries(cache.accounts ?? {})) {
    if (restorableWithWindows(e, now)) accounts[key] = e;
    else if (hasFailedAttempt(e, now)) accounts[key] = demoteFailed(e);
  }
  const inventory = Object.fromEntries(
    Object.entries(cache.inventory ?? {}).filter(([d, v]) => ALL_DRIVERS.includes(d) && validStamp(v, now)),
  );
  const out = { ...cache, accounts, inventory };
  if (cache.cohorts !== undefined) {
    const cohorts = {};
    if (cache.cohorts && typeof cache.cohorts === 'object' && !Array.isArray(cache.cohorts)) {
      for (const [d, c] of Object.entries(cache.cohorts)) {
        if (ALL_DRIVERS.includes(d) && validCohortEntry(c, now, validAt)
          && cohortMembersIntact(c, accounts, d, now, restorableWithWindows)) {
          cohorts[d] = c;
        }
      }
    }
    out.cohorts = cohorts;
  }
  return out;
}

/**
 * Resolve verified historical cohort accounts for a driver:
 * - `undefined`: no cache object supplied
 * - `null`: cache where this driver has no intact cohort (including mixed-epoch or empty legacy caches)
 * - `account[]`: exact intact cohort accounts from `cache.accounts` (derived from single-epoch legacy caches)
 */
export function cohortFor(cache, driver, now) {
  if (!cache || typeof cache !== 'object') return undefined;
  let cohort;
  if (cache.cohorts === undefined) {
    cohort = legacyCohort(cache, driver, now, restorableWithWindows);
  } else {
    if (!cache.cohorts || typeof cache.cohorts !== 'object' || Array.isArray(cache.cohorts)) return null;
    cohort = cache.cohorts[driver];
    if (!validCohortEntry(cohort, now, validAt)) return null;
  }
  if (!cohort || !cohortMembersIntact(cohort, cache.accounts, driver, now, restorableWithWindows)) return null;
  return cohort.members.map(({ key }) => {
    const entry = cache.accounts[key];
    return {
      id: key,
      driver: entry.driver,
      checkedAt: entry.checkedAt,
      usageLimits: entry.usageLimits,
    };
  });
}

export function cohortsFor(cache, now) {
  if (!cache || typeof cache !== 'object') return undefined;
  return Object.fromEntries(ALL_DRIVERS.map((d) => [d, cohortFor(cache, d, now)]));
}

/**
 * Return the authoritative reconciliation clock for a driver when `merged` holds a strictly newer
 * persisted stamp (within 5m skew) or, for live probes only, a strictly newer seat reading than `localAccounts`.
 * Returns `null` when the local probe was not superseded.
 * @param {any} merged @param {any[]} localAccounts @param {string} driver @param {number} now
 * @param {{ live?: boolean, keyOf?: (a: any) => string }} [opts]
 */
export function supersededClock(merged, localAccounts, driver, now, { live = false, keyOf } = {}) {
  if (!merged || typeof merged !== 'object' || !ALL_DRIVERS.includes(driver)) return null;
  let maxMs = Number.NEGATIVE_INFINITY;
  const bump = (ts) => {
    if (validPersistedAt(ts, now)) maxMs = Math.max(maxMs, Date.parse(ts));
  };
  if (persistedStamp(merged.inventory?.[driver], now)) bump(merged.inventory[driver].at);
  if (validCohortEntry(merged.cohorts?.[driver], now, validPersistedAt)) bump(merged.cohorts[driver].at);
  const hist = merged.history?.[driver];
  if (plainObj(hist)) {
    bump(hist.listedAt);
    bump(hist.measuredAt);
    if (plainObj(hist.goodAt)) for (const ts of Object.values(hist.goodAt)) bump(ts);
    if (plainObj(hist.absentAt)) for (const ts of Object.values(hist.absentAt)) bump(ts);
  }
  for (const e of Object.values(merged.accounts ?? {})) {
    if (e?.driver !== driver) continue;
    if (persistedStamp(e.attempt, now)) bump(e.attempt.at);
    if (isVerifiedPersisted(merged, e, now)) bump(e.checkedAt);
  }
  const newerStamp = maxMs > now;
  let newerLiveReading = false;
  if (live && Array.isArray(localAccounts)) {
    if (typeof keyOf !== 'function') throw Error('supersededClock requires keyOf for live reconciliation');
    for (const a of localAccounts) {
      if (a?.driver !== driver || a.attempt?.ok === false || !usable(a, now)) continue;
      const localMs = Date.parse(a.usageLimits?.checkedAt);
      if (!Number.isFinite(localMs)) continue;
      const k = keyOf(a);
      if (!Object.hasOwn(merged.accounts ?? {}, k)) continue;
      const e = merged.accounts[k];
      if (e?.driver === driver && isVerifiedPersisted(merged, e, now) && Date.parse(e.checkedAt) > localMs
        && (activeSeatBlockRank(a, now) < persistedBlockRank(merged, e, now)
          || hasUncoveredBlock(e, a, now, !isPersistedHealthy(merged, e, now)))) {
        newerLiveReading = true;
        break;
      }
    }
  }
  return (newerStamp || newerLiveReading) ? Math.max(now, maxMs) : null;
}

function verifiedCurrentRow(cache, key, driver, now) {
  const entry = cache.accounts?.[key];
  return entry?.driver === driver && restorableWithWindows(entry, now) && isPersistedHealthy(cache, entry, now)
    && usable(entry, now) ? entry : null;
}

// Keep any tied disagreement out of affirmative evidence, even when pacing retains the stricter row.
function tiedEvidenceConflict(driver, accounts, priorCache, now, keyOf) {
  if (!priorCache || typeof keyOf !== 'function') return false;
  const windows = (usage) => usage.windows.map((w) => JSON.stringify(normalizeWindow(w))).sort();
  return accounts.some((account) => {
    if (account.driver !== driver) return false;
    const saved = verifiedCurrentRow(priorCache, keyOf(account), driver, now);
    if (Date.parse(saved?.checkedAt) !== Date.parse(account.usageLimits?.checkedAt)) return false;
    return saved.usageLimits.notApplicable?.session !== account.usageLimits.notApplicable?.session
      || !isDeepStrictEqual(windows(saved.usageLimits), windows(account.usageLimits));
  });
}

function reconcileCurrentWork(driver, local, authoritative, priorCache, localAccounts, now, { keyOf, ...display }) {
  if (!local.workPool || !local.pool.knownAccounts || local.pool.hold || typeof keyOf !== 'function') return local;
  const lab = LAB_OF[driver];
  const rows = localAccounts.filter((a) => a.driver === driver);
  const basis = poolBasis(lab, rows, { now });
  if (basis.healthy.length !== local.pool.knownAccounts) return local;

  const replacements = new Map();
  let spliced = false;
  for (const { account, checkedMs } of basis.healthy) {
    const key = keyOf(account);
    const entry = verifiedCurrentRow(priorCache, key, driver, now);
    if (!entry || !verifiedCurrentRow(authoritative, key, driver, now)) continue;

    const cachedMs = Date.parse(entry.checkedAt);
    const absentMs = Date.parse(authoritative.history?.[driver]?.absentAt?.[key]);
    if (cachedMs < checkedMs || cachedMs <= absentMs) continue;
    if (driver === 'antigravity' && cachedMs > checkedMs) {
      // The newer native observation can omit a session. Keep its window set intact.
      replacements.set(account, { ...account, usageLimits: entry.usageLimits });
      continue;
    }
    // At the same measurement time, keep proven zeroes and binding native windows.
    if (cachedMs === checkedMs && activeSeatBlockRank(entry, now, 100) !== BLOCK_RANK.exhausted) {
      if (driver === 'antigravity') {
        const usageLimits = keepEqualNativeRestrictions(entry.usageLimits, account.usageLimits);
        if (usageLimits !== account.usageLimits) replacements.set(account, { ...account, usageLimits });
      }
      continue;
    }

    // Keep an applicable window from the local reading when the newer reading omits it.
    const windows = [...entry.usageLimits.windows];
    for (const w of account.usageLimits.windows) {
      if ((w.kind === 'session' || String(w.id ?? '').startsWith('seven_day_'))
          && !windows.some((r) => w.kind === 'session' ? r.kind === 'session' : r.id === w.id)) windows.push(w);
    }
    spliced ||= windows.length !== entry.usageLimits.windows.length;
    replacements.set(account, { ...account, usageLimits: { ...entry.usageLimits, windows } });
  }
  if (!replacements.size) return local;

  const next = pacePoolViews(lab, rows.map((row) => replacements.get(row) ?? row), { now, ...display });
  const { workPool } = next;
  const familyEvidence = !spliced && local.familyEvidence ? next.familyEvidence : null;
  if (workPool.fable) {
    // A delayed family hold cannot close the model allowance on a reconciled work pool.
    const localUsage = local.workPool.fable.used ?? fableGate(basis.healthy.map(({ paced }) => paced), workPool).used;
    workPool.fable.autoOk &&= local.workPool.fable.autoOk;
    workPool.fable.councilOk &&= Math.max(localUsage ?? 0, local.pool.fable.used ?? 0) < 95;
  }
  const effective = isDeepStrictEqual(workPool, local.workPool) ? local.workPool
    : isDeepStrictEqual(workPool, local.pool) ? local.pool : workPool;
  carryReviewDeadline(effective, workPool);
  return { ...local, workPool: effective, familyEvidence };
}

/**
 * Reconcile a driver's locally paced pool against a read-only authoritative cache snapshot when
 * the cache holds a strictly newer persisted stamp (within 5m skew) or, for live probes, a strictly
 * newer verified blocking seat reading than `localAccounts`.
 * @param {string} driver @param {any} localPool @param {any} authoritative @param {any[]} localAccounts
 * @param {number} now @param {string | null} [holdUntil]
 * @param {{ live?: boolean, readingClock?: boolean, outlook?: boolean, keyOf?: (a: any) => string, localWorkPool?: any, localFamilyEvidence?: any, priorCache?: any }} [opts]
 */
export function reconcileDriverPool(
  driver,
  localPool,
  authoritative,
  localAccounts,
  now,
  holdUntil = null,
  { live = false, readingClock = false, outlook = false, keyOf, localWorkPool, localFamilyEvidence, priorCache = authoritative } = {},
) {
  const familyEvidence = localFamilyEvidence && !tiedEvidenceConflict(driver, localAccounts, priorCache, now, keyOf)
    ? localFamilyEvidence : null;
  const local = { pool: localPool, superseded: false, ...(localWorkPool ? { workPool: localWorkPool, familyEvidence } : {}) };
  const clock = supersededClock(authoritative, localAccounts, driver, now, { live, keyOf });
  const lab = LAB_OF[driver];
  const pace = localWorkPool ? pacePoolViews : (...args) => ({ pool: pacePool(...args) });
  // Reconciled readings can describe the reset but cannot establish a current slope.
  const display = { readingClock, outlook: outlook ? {} : undefined };
  const currentWork = () => reconcileCurrentWork(driver, local, authoritative, priorCache, localAccounts, now, {
    keyOf, ...display,
  });
  if (clock === null) return currentWork();
  const cleanDisk = restorableCache(authoritative, clock);
  const diskRows = fromCache(cleanDisk, clock, [driver]);
  const disk = pace(lab, diskRows, {
    now: clock,
    decisionNow: now,
    holdUntil,
    inventory: cleanDisk.inventory,
    cohort: cohortFor(cleanDisk, driver, clock),
    ...display,
  });
  const diskPool = disk.pool;
  const diskRank = BLOCK_RANK[diskPool.state] ?? 0;
  const localRank = BLOCK_RANK[localPool.state] ?? 0;
  if (clock <= now) {
    if (localRank >= diskRank) return currentWork();
    if (localWorkPool && !familyEvidence) disk.familyEvidence = null;
    return { ...disk, superseded: true };
  }

  // Project the authoritative roster onto now without promoting future clocks or inventing capacity.
  const diskInventoryFailed = cleanDisk.inventory?.[driver]?.ok === false;
  const projInventory = diskInventoryFailed
    ? { [driver]: { at: iso(now), ok: false } }
    : (cleanDisk.inventory?.[driver]?.ok === true ? { [driver]: { at: iso(now), ok: true } } : {});

  const ownHealthyByKey = new Map();
  if (localPool.knownAccounts > 0) {
    const driverLocal = Array.isArray(localAccounts) ? localAccounts.filter((a) => a?.driver === driver) : [];
    if (driverLocal.length > 0) {
      if (typeof keyOf === 'function') {
        const localBasis = poolBasis(lab, driverLocal, { now, inventory: { [driver]: { at: iso(now), ok: true } } });
        for (const { account } of localBasis.healthy) ownHealthyByKey.set(keyOf(account), account);
      }
    } else {
      const cleanNow = restorableCache(authoritative, now);
      const cacheBasis = poolBasis(lab, fromCache(cleanNow, now, [driver]), { now, inventory: cleanNow.inventory });
      for (const { account } of cacheBasis.healthy) ownHealthyByKey.set(account.id, account);
    }
  }

  const workBlocked = new Set();
  const projectedAccounts = diskRows.map((r) => {
    const localRow = ownHealthyByKey.get(r.id);
    if (
      !diskInventoryFailed
      && r.attempt?.ok === true
      && localRow != null
      && activeSeatBlockRank(r, now) <= activeSeatBlockRank(localRow, now)
    ) {
      // The legacy rank treats 99% and 100% as equal. Carry forward verified zeroes for new work.
      if (localWorkPool && activeSeatBlockRank(r, now, 100) === BLOCK_RANK.exhausted) workBlocked.add(r.id);
      return { id: r.id, driver, attempt: { at: iso(now), ok: true }, usageLimits: localRow.usageLimits };
    }
    const keepUsage = Boolean(r.usageLimits?.windows?.length) && Date.parse(r.usageLimits.checkedAt) <= now;
    return {
      id: r.id,
      driver,
      attempt: { at: iso(now), ok: false },
      usageLimits: keepUsage ? r.usageLimits : { windows: [], unavailable: { reason: 'probeFailed' } },
    };
  });

  const projection = pace(lab, projectedAccounts, {
    now,
    decisionNow: now,
    holdUntil,
    inventory: projInventory,
    cohort: cohortFor(cleanDisk, driver, now),
    workBlocked,
    ...display,
  });
  const projected = projection.pool;

  const duplicates = localPool.duplicates ?? 0;
  const sanitizeFable = (pool, boundary = diskPool) => {
    if (lab !== 'claude' || !pool.fable) return pool;
    if (pool.knownAccounts === 0) {
      const gate = fableGate([], pool);
      return { ...pool, fable: { ...gate, councilOk: gate.councilOk && boundary.fable?.councilOk !== false } };
    }
    if (boundary.fable?.councilOk === false) {
      return { ...pool, fable: { ...pool.fable, autoOk: false, councilOk: false } };
    }
    return pool;
  };
  const collapseBlock = (state) => {
    const degradedRoster = diskRows.map((d) => ({
      id: d.id,
      driver,
      attempt: { at: iso(now), ok: false },
      usageLimits: { windows: [], unavailable: { reason: 'probeFailed' } },
    }));
    const base = pacePool(lab, degradedRoster, { now, decisionNow: now, holdUntil, inventory: projInventory, ...display });
    const pool = sanitizeFable({ ...base, state, stale: true, degraded: true, historicalBlock: true, duplicates });
    return { pool, superseded: false, ...(localWorkPool ? { workPool: pool, familyEvidence: null } : {}) };
  };

  const projectedRank = BLOCK_RANK[projected.state] ?? 0;
  const localLiveRank = localPool.historicalBlock === true ? 0 : localRank;
  const diskLiveRank = diskPool.historicalBlock === true ? 0 : diskRank;
  if (!projected.hold) {
    if (diskRank > projectedRank) return collapseBlock(diskPool.state);
    if (diskInventoryFailed && localLiveRank > Math.max(diskRank, projectedRank) && ownHealthyByKey.size > 0) {
      const diskById = new Map(diskRows.map((r) => [r.id, r]));
      const corroborated = [...ownHealthyByKey.entries()].every(([k, localRow]) => {
        const r = diskById.get(k);
        if (!r) return false;
        const diskMs = Date.parse(r.usageLimits?.checkedAt);
        const localMs = Date.parse(localRow.usageLimits?.checkedAt);
        return !(diskMs > localMs && activeSeatBlockRank(r, now) === 0);
      });
      if (corroborated) return collapseBlock(localPool.state);
    }
    if (projectedRank > 0 && projected.historicalBlock !== true) {
      const agreed = !diskInventoryFailed
        && projectedRank === localLiveRank
        && projectedRank === diskLiveRank
        && projected.knownAccounts === localPool.knownAccounts
        && projected.degradedAccounts === localPool.degradedAccounts;
      if (!agreed) return collapseBlock(projected.state);
    }
  }

  const out = { ...projected, duplicates };
  if (out.knownAccounts === 0) {
    out.stale = out.stale || diskPool.stale;
    out.degraded = true;
  }
  const pool = sanitizeFable(out);
  if (!localWorkPool) return { pool, superseded: false };

  let workPool = projection.workPool === projected ? pool : sanitizeFable({ ...projection.workPool, duplicates }, disk.workPool);
  carryReviewDeadline(workPool, projection.workPool);
  // The newer disk clock may tighten the work tier even when the legacy ranks agree. Keep the
  // block without counting a future-dated reading as capacity or upgrading the older projection.
  if (workBlockRank(disk.workPool) > workBlockRank(workPool)) workPool = collapseBlock(disk.workPool.state).pool;
  return { pool, workPool, superseded: false, familyEvidence: null };
}

export function fillFailed(cache, accounts, now) {
  return accounts.map((a) => {
    if (usable(a, now) && a.attempt?.ok !== false) return a;
    const failedAttempt = { at: a.attempt?.at ?? iso(now), ok: false };
    const entry = cache.accounts?.[accountKey(a)];
    return entry && restorableWithWindows(entry, now)
      ? restore(a, entry, now, failedAttempt)
      : { ...a, attempt: failedAttempt };
  });
}

function lab(value) {
  if (!LABS.includes(value)) throw Error(`invalid lab ${value}; expected ${LABS.join('|')}`);
  return value;
}

export function activeHolds(cache, now) {
  return Object.fromEntries(Object.entries(cache.holds ?? {}).filter(([k, v]) => LABS.includes(k) && Date.parse(v) > now));
}

function futureHoldTime(until, now) {
  const at = typeof until === 'string' ? Date.parse(until) : Number.NaN;
  return Number.isFinite(at) && validTime(iso(at)) && at > now ? iso(at) : null;
}

export function setHold(cache, name, until, now) {
  const utc = futureHoldTime(until, now);
  if (!utc) throw Error('hold --until must be a future ISO time');
  return { ...cache, holds: { ...activeHolds(cache, now), [lab(name)]: utc } };
}

export function clearHold(cache, name) {
  const holds = { ...cache.holds };
  delete holds[lab(name)];
  return { ...cache, holds };
}

// Plan against the latest cooldowns inside the writer lock, so that concurrent batches cannot lose updates.
export function recordRebalance(path, now, plan, { requireValid = false } = {}) {
  let result;
  updateCache(path, (cache) => {
    const history = cache.rebalance ?? {};
    result = plan(history, activeHolds(cache, now));
    const keep = Object.entries(history).filter(([, at]) => Date.parse(at) >= now - 7 * 86400000);
    const changes = result.switches.map(({ threadId }) => [threadId, iso(now)]);
    return { ...cache, rebalance: Object.fromEntries([...keep, ...changes]) };
  }, { requireValid });
  return result;
}
