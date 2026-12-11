// Quota inputs: settings, catalogs, usage snapshots, live hub and cache. Returns paced pools.
import * as fs from 'node:fs';
import { activeHolds, FRESH_TTL, fillFailed, fromCache, readCache, remember, STALE_TTL, writeCache } from './quota-cache.js';
import { pacePools } from './quota-pace.js';
import { readHub } from './hub-usage.js';

const HUB_DRIVERS = ['claudeAgent', 'codex'];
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

// agy `/usage`: only native Gemini/Neon weekly buckets pace Google; 3p buckets describe other labs.
export function normalizeAntigravity(s, now) {
  const groups = s.groups ?? s.command?.data?.groups ?? s.data?.groups ?? [];
  const buckets = [...(Array.isArray(s.buckets) ? s.buckets : []),
    ...(Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : [])) : [])];
  const native = buckets.filter((b) => /^(gemini-|neon)/.test(b?.id ?? '') && b.window === 'weekly'
    && typeof b.remaining_fraction === 'number' && b.remaining_fraction >= 0 && b.remaining_fraction <= 1);
  if (!native.length) return null;
  const worst = native.reduce((a, b) => (b.remaining_fraction < a.remaining_fraction ? b : a));
  return { id: s.id ?? 'antigravity', driver: 'antigravity', usageLimits: { checkedAt: s.checkedAt ?? iso(now),
    windows: [{ id: worst.id, kind: 'weekly', label: worst.id, usedPercent: 100 * (1 - worst.remaining_fraction),
      ...(typeof worst.reset_time === 'string' ? { resetsAt: worst.reset_time } : {}), windowDurationMins: 10080 }] } };
}

// Old readings are stale; very old ones are unknown rather than silently trusted.
function aged(a, now) {
  const age = now - Date.parse(a.usageLimits?.checkedAt);
  if (!(age >= -FRESH_TTL && age <= STALE_TTL)) return { ...a, usageLimits: { windows: [], unavailable: { reason: 'stale' } } };
  return age > FRESH_TTL ? { ...a, stale: true } : a;
}

function fromSnapshots(snapshots, now) {
  const accounts = [];
  let hubError = null;
  for (const s of snapshots) {
    if (s?.kind === 'antigravity') {
      const a = normalizeAntigravity(s, now);
      if (a) accounts.push(a);
    } else if (s?.error || !Array.isArray(s?.accounts)) hubError = s?.error ?? 'malformed usage snapshot';
    else accounts.push(...s.accounts.filter((a) => HUB_DRIVERS.includes(a?.driver)));
  }
  return { accounts: accounts.map((a) => aged(a, now)), hubError };
}

/** @param {{ settings?: any, settingsPath?: string, usage?: any[] | null, cachePath?: string | null, noCache?: boolean,
 *   now: number }} o */
export async function gather(o) {
  const warnings = [];
  let cache = null;
  if (o.cachePath) {
    try { cache = readCache(o.cachePath); } catch (error) { warnings.push(error.message); }
  }
  const holds = cache ? activeHolds(cache, o.now) : {};
  let source = 'usage-file';
  let accounts;
  let hubError = null;
  if (o.usage) ({ accounts, hubError } = fromSnapshots(o.usage, o.now));
  else if (cache && !o.noCache && o.now - Date.parse(cache.fetchedAt) >= 0 && o.now - Date.parse(cache.fetchedAt) <= FRESH_TTL) {
    source = 'cache';
    accounts = fromCache(cache, o.now, HUB_DRIVERS);
  } else {
    source = 'hub';
    try {
      if (!o.settings) throw Error('settings unavailable');
      ({ accounts, hubError } = fromSnapshots(await readHub(o.settings, o.now, o.settingsPath), o.now));
    } catch (error) { hubError = error.message; accounts = []; }
    if (hubError && cache) accounts = fromCache(cache, o.now, HUB_DRIVERS);
  }
  if (cache) {
    accounts = fillFailed(cache, accounts, o.now);
    // A cache hit never rewrites the cache, so that freshness cannot extend itself.
    if (!hubError && source !== 'cache') {
      try { writeCache(o.cachePath, remember(cache, accounts.filter((a) => !a.stale), o.now)); }
      catch (error) { warnings.push(error.message); }
    }
  }
  const pools = pacePools(accounts, { now: o.now, holds });
  if (hubError) for (const lab of ['claude', 'openai']) pools[lab].degraded = true;
  return { source, pools, holds, ...(hubError ? { hubError } : {}), ...(warnings.length ? { warnings } : {}) };
}
