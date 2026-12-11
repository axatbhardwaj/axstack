// Quota inputs: settings, catalogs, usage snapshots, live hub and cache. Returns paced pools.
import * as fs from 'node:fs';
import { activeHolds, FRESH_TTL, fillFailed, fromCache, readCache, remember, STALE_TTL, updateCache } from './quota-cache.js';
import { normalizeWindow, pacePools } from './quota-pace.js';
import { readHub } from './hub-usage.js';

const HUB_DRIVERS = ['claudeAgent', 'codex'];
// A closed set of sanitized reasons, so that no raw upstream error string reaches stdout or the cache.
const HUB_REASONS = ['hub unavailable', 'hub management key missing or unsafe', 'hub usage unavailable', 'invalid usage snapshot'];
const reason = (error) => (HUB_REASONS.includes(error) ? error : 'hub unavailable');
const iso = (ms) => new Date(ms).toISOString();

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

// agy `/usage`: only native Google weekly buckets pace Google; 3p buckets describe other labs.
export function normalizeAntigravity(s, now) {
  const groups = s.groups ?? s.command?.data?.groups ?? s.data?.groups ?? [];
  const buckets = [...(Array.isArray(s.buckets) ? s.buckets : []),
    ...(Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : [])) : [])];
  const native = buckets.filter((b) => /^(gemini-|neon)/.test(b?.id ?? '') && b.window === 'weekly'
    && typeof b.remaining_fraction === 'number' && b.remaining_fraction >= 0 && b.remaining_fraction <= 1);
  if (!native.length) return null;
  const worst = native.reduce((a, b) => (b.remaining_fraction < a.remaining_fraction ? b : a));
  return { id: s.id ?? 'antigravity', driver: 'antigravity', usageLimits: { checkedAt: s.checkedAt ?? iso(now),
    windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100 * (1 - worst.remaining_fraction),
      ...(typeof worst.reset_time === 'string' ? { resetsAt: worst.reset_time } : {}), windowDurationMins: 10080 }] } };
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

/** @param {{ settings?: any, settingsPath?: string, usage?: any[] | null, cachePath?: string | null, noCache?: boolean,
 *   readOnly?: boolean, now: number }} o */
export async function gather(o) {
  const warnings = [];
  let cache = null;
  if (o.cachePath) {
    try { cache = readCache(o.cachePath); } catch (error) { warnings.push(error.message); }
  }
  let holds = cache ? activeHolds(cache, o.now) : {};
  let source = 'usage-file';
  let accounts;
  let hubError = null;
  let hubSeen = false;
  if (o.usage != null && !Array.isArray(o.usage)) throw Error('usage must be a snapshot array');
  if (o.usage) ({ accounts, hubError, hubSeen } = fromSnapshots(o.usage, o.now));
  else if (cache && !o.noCache && o.now - Date.parse(cache.fetchedAt) >= 0 && o.now - Date.parse(cache.fetchedAt) <= FRESH_TTL) {
    source = 'cache';
    accounts = fromCache(cache, o.now, HUB_DRIVERS);
  } else {
    source = 'hub';
    try {
      if (!o.settings) throw Error('settings unavailable');
      ({ accounts, hubError, hubSeen } = fromSnapshots(await readHub(o.settings, o.now, o.settingsPath), o.now));
    } catch { hubError = 'hub unavailable'; accounts = []; }
    if (hubError && cache) accounts = fromCache(cache, o.now, HUB_DRIVERS);
  }
  if (cache) {
    accounts = fillFailed(cache, accounts, o.now);
    // A cache hit or read-only caller never rewrites the cache, so that freshness cannot extend itself or mutate disk.
    if (!o.readOnly && !hubError && source !== 'cache') {
      // A successful hub inventory is authoritative for which hub seats still exist.
      const refreshed = hubSeen ? HUB_DRIVERS : [];
      // The merged cache carries holds committed while the hub request ran, so that an in-flight pick honors them.
      try { holds = activeHolds(updateCache(o.cachePath, (disk) => remember(disk, accounts, o.now, refreshed)), o.now); }
      catch (error) { warnings.push(error.message); }
    }
  }
  const pools = pacePools(accounts, { now: o.now, holds });
  if (hubError) for (const lab of ['claude', 'openai']) pools[lab].degraded = true;
  return { source, pools, holds, ...(hubError ? { hubError } : {}), ...(warnings.length ? { warnings } : {}) };
}
