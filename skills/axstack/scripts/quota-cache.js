// Private read-through quota cache and manual holds. Account identities are hashed. Cooldowns use thread IDs.
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { identity, LABS, normalizeWindow, usable, WEEKLY_ONLY } from './quota-pace.js';

export const FRESH_TTL = 90_000;
export const STALE_TTL = 6 * 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const empty = () => ({ version: 1, fetchedAt: null, accounts: {}, holds: {} });
const LOCK_TRIES = 40;
const LOCK_STALE_MS = 30_000;

export function defaultCachePath(env = process.env) {
  return `${env.XDG_CACHE_HOME ?? `${env.HOME}/.cache`}/axstack/quota.json`;
}

export const accountKey = (a) => new Bun.CryptoHasher('sha256').update(identity(a)).digest('hex');

function refuseLink(path) {
  try {
    if (fs.lstatSync(path).isSymbolicLink()) throw Error(`quota cache symlink refused: ${path}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

// Every existing raw component is checked before `..` collapses, so that `alias/../q.json` cannot hide a symlink.
function refuseLinks(path) {
  const raw = nodePath.isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  for (const full of [raw, nodePath.resolve(path)]) {
    let at = '';
    for (const part of full.split('/').filter(Boolean)) {
      at = `${at}/${part}`;
      refuseLink(at);
    }
  }
}

export function readCache(path) {
  refuseLinks(path);
  let data;
  try { data = JSON.parse(fs.readFileSync(path, 'utf8')); }
  catch { return empty(); } // Missing or corrupt cache is only lost history.
  if (data?.version !== 1 || typeof data.accounts !== 'object' || typeof data.holds !== 'object') return empty();
  if (!data.rebalance || typeof data.rebalance !== 'object' || Array.isArray(data.rebalance)) delete data.rebalance;
  return { ...empty(), ...data };
}

export function writeCache(path, cache) {
  const dir = nodePath.dirname(nodePath.resolve(path));
  refuseLinks(path);
  // New directories are created 0700; an existing directory keeps its mode.
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  refuseLinks(path);
  const info = fs.lstatSync(dir);
  if (!info.isDirectory()) throw Error('quota cache directory invalid');
  const temp = `${dir}/.quota-${crypto.randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(cache)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, path);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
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
        try { fs.rmdirSync(path); } catch (gone) { if (gone.code !== 'ENOENT') throw gone; }
        continue;
      }
      if (i >= LOCK_TRIES) throw Error('quota cache locked');
      Bun.sleepSync(10 + 10 * Math.min(i, 5));
    }
  }
}

// Read-modify-write under a sibling lock, so that a concurrent hold is merged rather than overwritten.
export function updateCache(path, change) {
  const dir = nodePath.dirname(nodePath.resolve(path));
  refuseLinks(path);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  refuseLinks(`${path}.lock`);
  lock(`${path}.lock`);
  try {
    const next = change(readCache(path));
    writeCache(path, next);
    return next;
  } finally { fs.rmdirSync(`${path}.lock`); }
}

const age = (entry, now) => now - Date.parse(entry?.checkedAt);
const within = (entry, now) => age(entry, now) >= 0 && age(entry, now) <= STALE_TTL;
const canonical = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v)) && iso(Date.parse(v)) === v;
// Live restore needs one consistent original clock, so that an undated or mixed entry is never restored or relabeled.
const restorable = (e, now) => canonical(e?.checkedAt) && e.checkedAt === e.usageLimits?.checkedAt && within(e, now);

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

/** Drivers in `refreshed` had a successful inventory: their seats absent from `accounts` are pruned.
 * @param {any} cache @param {any[]} accounts @param {number} now @param {string[]} [refreshed] */
export function remember(cache, accounts, now, refreshed = []) {
  const present = new Set(accounts.map(accountKey));
  const kept = Object.entries(cache.accounts ?? {})
    .filter(([key, e]) => restorable(e, now) && (!refreshed.includes(e.driver) || present.has(key)));
  const next = { version: 1, fetchedAt: iso(now), accounts: Object.fromEntries(kept), holds: activeHolds(cache, now),
    ...(cache.rebalance ? { rebalance: cache.rebalance } : {}) };
  const seen = new Set();
  for (const a of accounts) {
    const key = accountKey(a);
    // First reading wins, as in pacePool; stale or unusable readings never replace last-good telemetry.
    if (seen.has(key)) continue;
    seen.add(key);
    const entry = !a.stale && usable(a, now) ? sanitize(a, now) : null;
    if (entry) next.accounts[key] = entry;
  }
  return next;
}

const restore = (base, entry, now) => ({ ...base, usageLimits: entry.usageLimits,
  ...(age(entry, now) > FRESH_TTL ? { stale: true } : {}) });

export function fromCache(cache, now, drivers = null) {
  return Object.entries(cache.accounts ?? {})
    .filter(([, e]) => within(e, now) && (!drivers || drivers.includes(e.driver)))
    .map(([key, e]) => restore({ id: key, driver: e.driver }, e, now));
}

/** Live callers read only restorable entries; offline fromCache readers keep their pinned behavior. */
export function restorableCache(cache, now) {
  return { ...cache, accounts: Object.fromEntries(Object.entries(cache.accounts ?? {}).filter(([, e]) => restorable(e, now))) };
}

export function fillFailed(cache, accounts, now) {
  return accounts.map((a) => {
    const entry = usable(a, now) ? null : cache.accounts?.[accountKey(a)];
    return entry && restorable(entry, now) ? restore(a, entry, now) : a;
  });
}

function lab(value) {
  if (!LABS.includes(value)) throw Error(`invalid lab ${value}; expected ${LABS.join('|')}`);
  return value;
}

export function activeHolds(cache, now) {
  return Object.fromEntries(Object.entries(cache.holds ?? {}).filter(([k, v]) => LABS.includes(k) && Date.parse(v) > now));
}

export function setHold(cache, name, until, now) {
  const at = typeof until === 'string' ? Date.parse(until) : Number.NaN;
  if (!Number.isFinite(at) || at <= now) throw Error('hold --until must be a future ISO time');
  return { ...cache, holds: { ...activeHolds(cache, now), [lab(name)]: iso(at) } };
}

export function clearHold(cache, name) {
  const holds = { ...cache.holds };
  delete holds[lab(name)];
  return { ...cache, holds };
}

// Plan against the latest cooldowns inside the writer lock, so that concurrent batches cannot lose updates.
export function recordRebalance(path, now, plan) {
  let result;
  updateCache(path, (cache) => {
    const history = cache.rebalance ?? {};
    result = plan(history);
    const keep = Object.entries(history).filter(([, at]) => Date.parse(at) >= now - 7 * 86400000);
    const changes = result.switches.map(({ threadId }) => [threadId, iso(now)]);
    return { ...cache, rebalance: Object.fromEntries([...keep, ...changes]) };
  });
  return result;
}
