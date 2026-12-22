// Quota inputs: settings, catalogs, usage snapshots, live hub and cache. Returns paced pools.
import * as fs from 'node:fs';
import { activeHolds, FRESH_TTL, fillFailed, fromCache, readCache, remember, restorableCache, STALE_TTL, updateCache } from './quota-cache.js';
import { identity, normalizeWindow, pacePools, usable } from './quota-pace.js';
import { normalizeAntigravity, readAgy } from './agy-usage.js';
import { readHub } from './hub-usage.js';

const HUB_DRIVERS = ['claudeAgent', 'codex'];
// A closed set of sanitized reasons, so that no raw upstream error string reaches stdout or the cache.
const HUB_REASONS = ['hub unavailable', 'hub management key missing or unsafe', 'hub usage unavailable', 'invalid usage snapshot'];
const reason = (error) => (HUB_REASONS.includes(error) ? error : 'hub unavailable');
export { normalizeAntigravity };

export function loadSettings(requested) {
  const info = fs.lstatSync(requested);
  if (!info.isFile() || info.isSymbolicLink()) throw Error('settings must be a regular file');
  const path = fs.realpathSync(requested);
  const original = fs.readFileSync(path, 'utf8');
  return { path, original, settings: JSON.parse(original) };
}

// Missing catalogs stay missing; the resolver then excludes those candidates by name.
export function loadCatalogs(settings, dir) {
  const ids = settings ? Object.entries(settings.providerInstances ?? {})
    .filter(([, p]) => p?.enabled === true && ['antigravity', 'codex', 'claudeAgent'].includes(p.driver)).map(([id]) => id)
    : ['antigravity', 'codex', 'claudeAgent'];
  const catalogs = [];
  for (const id of ids) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('invalid instance ID');
    try { catalogs.push(JSON.parse(fs.readFileSync(`${dir}/${id}.json`, 'utf8'))); } catch { /* excluded later */ }
  }
  return catalogs;
}

// Old readings are stale; very old ones are unknown rather than silently trusted.
function aged(a, now) {
  const age = now - Date.parse(a.usageLimits?.checkedAt);
  if (!(age >= -FRESH_TTL && age <= STALE_TTL)) return { ...a, usageLimits: { windows: [], unavailable: { reason: 'stale' } } };
  return age > FRESH_TTL ? { ...a, stale: true } : a;
}

const tokenize = (a) => (Array.isArray(a.usageLimits?.windows)
  ? { ...a, usageLimits: { ...a.usageLimits, windows: a.usageLimits.windows.map(normalizeWindow) } } : a);

function fromSnapshots(snapshots, now) {
  const accounts = [];
  let hubError = null;
  let hubSeen = false;
  for (const s of snapshots) {
    if (s?.kind === 'antigravity') {
      const a = normalizeAntigravity(s, now);
      if (a) accounts.push(a);
    } else if (s?.error) hubError = reason(s.error);
    else if (!Array.isArray(s?.accounts)) hubError = 'invalid usage snapshot';
    else {
      hubSeen = true;
      accounts.push(...s.accounts.filter((a) => HUB_DRIVERS.includes(a?.driver)));
    }
  }
  return { accounts: accounts.map((a) => aged(tokenize(a), now)), hubError, hubSeen };
}

// The oldest reading among the pool's known accounts, so that a filled or cached reading never inherits the command clock.
// Keep the first row per identity before usability as pacePool does, so that an ignored duplicate never ages the pool.
// A count mismatch, missing or future clock is unproven, so that placement can exclude it.
function oldestCheckedAt(accounts, pool, now) {
  const seen = new Set();
  const known = accounts.filter((a) => a.driver === pool.driver && !seen.has(identity(a)) && seen.add(identity(a)))
    .filter((a) => usable(a, now));
  const times = known.map((a) => Date.parse(a.usageLimits?.checkedAt));
  if (!times.length || times.length !== pool.knownAccounts || times.some((t) => !Number.isFinite(t) || t > now)) return null;
  return new Date(Math.min(...times)).toISOString();
}

function summarySource({ hub, agy }) {
  if (hub === 'usage-file') return 'usage-file';
  if (hub === 'cache' || agy === 'cache') return hub === 'live' || agy === 'live' ? 'mixed' : 'cache';
  if (hub === 'live') return 'hub';
  return agy === 'live' ? 'agy' : 'unavailable';
}

/** readingClock adds pools[lab].oldestCheckedAt for quota status only, so that other callers keep their output bytes.
 * @param {{ settings?: any, settingsPath?: string, agySettingsPath?: string, usage?: any[] | null, cachePath?: string | null, noCache?: boolean, readOnly?: boolean,
 *   readingClock?: boolean, now: number }} o */
export async function gather(o) {
  const warnings = [];
  let cache = null;
  if (o.cachePath) {
    try { cache = restorableCache(readCache(o.cachePath), o.now); } catch (error) { warnings.push(error.message); }
  }
  let holds = cache ? activeHolds(cache, o.now) : {};
  const sources = { hub: 'usage-file', agy: 'usage-file' };
  let accounts = [];
  let hubError = null;
  let agyError = null;
  let hubSeen = false;
  const cached = [];
  const refreshed = [];
  if (o.usage != null) {
    if (!Array.isArray(o.usage)) throw Error('usage must be a snapshot array');
    ({ accounts, hubError, hubSeen } = fromSnapshots(o.usage, o.now));
  } else {
    const age = o.now - Date.parse(cache?.fetchedAt);
    if (!o.noCache && age >= 0 && age <= FRESH_TTL) sources.hub = 'cache';
    else {
      sources.hub = 'live';
      try {
        ({ accounts, hubError, hubSeen } = fromSnapshots(await readHub(o.settings, o.now, o.settingsPath), o.now));
      } catch { hubError = 'hub unavailable'; }
    }
    if (cache && (sources.hub === 'cache' || hubError)) cached.push(...fromCache(cache, o.now, HUB_DRIVERS));
    if (hubError) sources.hub = cached.length ? 'cache' : 'unavailable';

    // The hub and agy can fail independently. Never re-hash cached identities as new readings.
    const google = cache ? fromCache(cache, o.now, ['antigravity']) : [];
    sources.agy = google.length ? 'cache' : 'unavailable';
    if (!o.noCache && google.some((a) => !a.stale)) cached.push(...google);
    else {
      const probe = readAgy(o.settings, o.now, o.agySettingsPath ?? o.settingsPath);
      if (probe.error) {
        agyError = probe.error;
        cached.push(...google);
      } else {
        sources.agy = 'live';
        refreshed.push('antigravity');
        accounts.push(...probe.accounts.map((a) => aged(a, o.now)));
      }
    }
  }
  if (hubSeen && !hubError) refreshed.push(...HUB_DRIVERS);
  if (cache) {
    accounts = fillFailed(cache, accounts, o.now);
    if (o.readOnly) {
      // A hold may have changed during either probe. Never refresh cache bytes for a read-only caller.
      holds = activeHolds(readCache(o.cachePath), o.now);
    } else if (refreshed.length || (o.usage && !hubError)) {
      // Merge concurrent holds under the lock. Only a hub inventory renews the hub clock.
      try {
        const next = updateCache(o.cachePath, (disk) => {
          const merged = remember(disk, accounts, o.now, refreshed);
          if (!hubSeen || hubError) merged.fetchedAt = disk.fetchedAt;
          return merged;
        });
        holds = activeHolds(next, o.now);
      } catch (error) { warnings.push(error.message); }
    }
  }
  const all = [...accounts, ...cached];
  const pools = pacePools(all, { now: o.now, holds });
  if (o.readingClock) for (const pool of Object.values(pools)) pool.oldestCheckedAt = oldestCheckedAt(all, pool, o.now);
  if (hubError) for (const lab of ['claude', 'openai']) pools[lab].degraded = true;
  if (agyError) pools.google.degraded = true;
  return { source: summarySource(sources), sources, pools, holds, ...(hubError ? { hubError } : {}), ...(agyError ? { agyError } : {}),
    ...(warnings.length ? { warnings } : {}) };
}
