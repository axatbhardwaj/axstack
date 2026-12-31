// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-sources.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Quota inputs: settings, catalogs, usage snapshots, live hub, native Antigravity cache and private cache.
import * as fs from 'node:fs';
import {
  accountKey, activeHolds, cohortFor, cohortsFor, FRESH_TTL, fillFailed, freshTtlFor, fromCache, mergeCache, readCacheState,
  reconcileDriverPool, remember, restorableCache, STALE_TTL, updateCache, validPersistedAt,
} from './quota-cache.mjs';
import { DRIVERS, LAB_OF, normalizeWindow, pacePool, pacePools, usable } from './quota-pace.mjs';
import { normalizeAntigravity, readAgy } from './agy-usage.mjs';
import { readHub } from './hub-usage.mjs';

const ALL_DRIVERS = Object.values(DRIVERS);
const HUB_DRIVERS = ['claudeAgent', 'codex'];
// A closed set of sanitized reasons, so that no raw upstream error string reaches stdout or the cache.
const HUB_REASONS = ['hub unavailable', 'hub management key missing or unsafe', 'hub usage unavailable', 'invalid usage snapshot'];
const reason = (error) => (HUB_REASONS.includes(error) ? error : 'hub unavailable');
const iso = (ms) => new Date(ms).toISOString();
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

// Enforce driver-specific fresh TTL (90s hub, 390s antigravity) and reject future or expired readings.
function aged(a, now) {
  const ttl = freshTtlFor(a.driver);
  const age = now - Date.parse(a.usageLimits?.checkedAt);
  if (!usable(a, now) || a.attempt?.ok === false) return { ...a, attempt: { at: iso(now), ok: false } };
  if (!(age >= 0 && age <= STALE_TTL)) {
    return { ...a, attempt: { at: iso(now), ok: false }, usageLimits: { windows: [], unavailable: { reason: 'stale' } } };
  }
  const attempt = { at: iso(now), ok: true };
  return age > ttl ? { ...a, stale: true, attempt } : { ...a, attempt };
}

const tokenize = (a) => (Array.isArray(a.usageLimits?.windows)
  ? { ...a, usageLimits: { ...a.usageLimits, windows: a.usageLimits.windows.map(normalizeWindow) } } : a);

function fromSnapshots(snapshots, now) {
  const accounts = [];
  let hubError = null;
  let hubSeen = false;
  let agyError = null;
  let agySeen = false;
  for (const s of snapshots) {
    if (s?.kind === 'antigravity') {
      if (s.error) agyError = 'antigravity usage unavailable';
      else {
        const a = normalizeAntigravity(s, now);
        if (a) {
          agySeen = true;
          accounts.push(a);
        }
      }
    } else if (s?.error) hubError = reason(s.error);
    else if (!Array.isArray(s?.accounts)) hubError = 'invalid usage snapshot';
    else {
      hubSeen = true;
      accounts.push(...s.accounts.filter((a) => HUB_DRIVERS.includes(a?.driver)));
    }
  }
  return { accounts: accounts.map((a) => aged(tokenize(a), now)), hubError, hubSeen, agyError, agySeen };
}

function summarySource({ hub, agy }) {
  if (hub === 'usage-file') return 'usage-file';
  const hubLive = hub === 'live';
  const agyLive = agy === 'live' || agy === 't3-cache';
  if (hub === 'cache' || agy === 'cache') return hubLive || agyLive ? 'mixed' : 'cache';
  if (hubLive) return 'hub';
  return agyLive ? 'agy' : 'unavailable';
}

/** Probe live/fixture quota inputs and read initial cache state outside any lock.
 * @param {{ settings?: any, settingsPath?: string, agySettingsPath?: string, usage?: any[] | null, cachePath?: string | null, noCache?: boolean, readOnly?: boolean,
 *   readingClock?: boolean, outlook?: boolean, now: number }} o */
export async function probeQuota(o) {
  const warnings = [];
  let initialCache = null;
  let initialCachePresent = false;
  let initialError = null;
  if (o.cachePath) {
    try {
      const initial = readCacheState(o.cachePath);
      initialCachePresent = !initial.missing;
      if (!initial.ok && !initial.missing && initial.error && !warnings.includes(initial.error)) {
        warnings.push(initial.error);
      }
      initialCache = restorableCache(initial.cache, o.now);
    } catch (error) {
      initialCachePresent = true;
      initialError = error;
      if (!warnings.includes(error.message)) warnings.push(error.message);
    }
  }
  const initialHolds = initialCache ? activeHolds(initialCache, o.now) : {};
  const sources = { hub: 'usage-file', agy: 'usage-file' };
  let accounts = [];
  let hubError = null;
  let agyError = null;
  let hubSeen = false;
  const refreshed = [];
  const inventoryUpdate = {};
  if (o.usage != null) {
    if (!Array.isArray(o.usage)) throw Error('usage must be a snapshot array');
    let agySeen = false;
    ({ accounts, hubError, hubSeen, agyError, agySeen } = fromSnapshots(o.usage, o.now));
    if (hubError) {
      for (const d of HUB_DRIVERS) inventoryUpdate[d] = { at: iso(o.now), ok: false };
    } else if (hubSeen) {
      for (const d of HUB_DRIVERS) inventoryUpdate[d] = { at: iso(o.now), ok: true };
    }
    if (agyError) {
      inventoryUpdate.antigravity = { at: iso(o.now), ok: false };
    } else if (agySeen) {
      const hasValidAgy = accounts.some((a) => a.driver === 'antigravity' && a.attempt?.ok === true);
      inventoryUpdate.antigravity = { at: iso(o.now), ok: hasValidAgy };
    }
  } else {
    // Read T3's local Antigravity publication BEFORE awaiting the hub so a mid-probe T3 publish never looks future-clocked.
    const probe = readAgy(o.settings, o.now, o.agySettingsPath ?? o.settingsPath);

    const hubAge = o.now - Date.parse(initialCache?.fetchedAt);
    if (!o.noCache && hubAge >= 0 && hubAge <= FRESH_TTL) {
      sources.hub = 'cache';
    } else {
      sources.hub = 'live';
      try {
        ({ accounts, hubError, hubSeen } = fromSnapshots(await readHub(o.settings, o.now, o.settingsPath), o.now));
      } catch { hubError = 'hub unavailable'; }
      if (hubError) {
        for (const d of HUB_DRIVERS) inventoryUpdate[d] = { at: iso(o.now), ok: false };
      } else if (hubSeen) {
        for (const d of HUB_DRIVERS) inventoryUpdate[d] = { at: iso(o.now), ok: true };
      }
    }

    if (probe.error) {
      agyError = probe.error;
      inventoryUpdate.antigravity = { at: iso(o.now), ok: false };
    } else {
      sources.agy = 't3-cache';
      refreshed.push('antigravity');
      inventoryUpdate.antigravity = { at: iso(o.now), ok: true };
      accounts.push(...probe.accounts.map((a) => aged(a, o.now)));
    }
  }
  if (hubSeen && !hubError) refreshed.push(...HUB_DRIVERS);
  const shouldMerge = refreshed.length > 0 || Object.keys(inventoryUpdate).length > 0 || Boolean(o.usage && !hubError);
  return {
    o,
    initialCache,
    initialCachePresent,
    initialError,
    initialHolds,
    warnings,
    sources,
    accounts,
    hubError,
    agyError,
    hubSeen,
    refreshed,
    inventoryUpdate,
    shouldMerge,
  };
}

export function mergeProbeIntoDisk(probe, disk, useRemember = false) {
  if (!probe.shouldMerge) return useRemember ? { ...disk } : disk;
  const merged = useRemember
    ? remember(disk, probe.accounts, probe.o.now, probe.refreshed, probe.inventoryUpdate)
    : mergeCache(disk, probe.accounts, probe.o.now, {
      refreshed: probe.refreshed,
      inventoryUpdate: probe.inventoryUpdate,
      keyOf: accountKey,
    });
  if (!probe.hubSeen || probe.hubError) {
    merged.fetchedAt = validPersistedAt(disk.fetchedAt, probe.o.now) ? disk.fetchedAt : null;
  }
  return merged;
}

export function finalizeQuota(probe, authoritative, holds, extraWarnings = []) {
  const { o, agyError, inventoryUpdate } = probe;
  const sources = { ...probe.sources };
  let accounts = [...probe.accounts];
  let hubError = probe.hubError;
  const cached = [];
  const cleanAuth = authoritative ? restorableCache(authoritative, o.now) : null;
  const fallbackCache = cleanAuth;
  const hubCacheUnavailable = sources.hub === 'cache'
    && (!fallbackCache || !validPersistedAt(fallbackCache.fetchedAt, o.now));
  if (hubCacheUnavailable) {
    sources.hub = 'unavailable';
    hubError = hubError ?? 'quota cache unavailable';
  }
  if (fallbackCache) accounts = fillFailed(fallbackCache, accounts, o.now);
  if (sources.hub === 'cache' && fallbackCache) {
    cached.push(...fromCache(fallbackCache, o.now, HUB_DRIVERS));
  }
  if (hubError && !hubCacheUnavailable) {
    const hubCached = fallbackCache ? fromCache(fallbackCache, o.now, HUB_DRIVERS) : [];
    cached.push(...hubCached);
    if (o.usage == null) sources.hub = hubCached.length ? 'cache' : 'unavailable';
  }
  if (agyError) {
    const googleCached = fallbackCache ? fromCache(fallbackCache, o.now, ['antigravity']) : [];
    cached.push(...googleCached);
    if (o.usage == null) {
      const histGoogle = pacePool('google', googleCached, {
        now: o.now,
        inventory: { antigravity: inventoryUpdate.antigravity },
        cohort: fallbackCache ? cohortFor(fallbackCache, 'antigravity', o.now) : undefined,
      });
      sources.agy = histGoogle.historicalBlock ? 'cache' : 'unavailable';
    }
  }
  const cohorts = fallbackCache ? cohortsFor(fallbackCache, o.now) : undefined;
  const effectiveInventory = { ...(fallbackCache?.inventory ?? {}), ...inventoryUpdate };
  const all = [...accounts, ...cached];
  const resolvedHolds = holds ?? {};
  const pools = pacePools(all, {
    now: o.now,
    holds: resolvedHolds,
    inventory: effectiveInventory,
    cohorts,
    readingClock: o.readingClock,
    // Restored rows already carry hashed keys. Live identities must be hashed exactly once.
    outlook: o.outlook ? { series: cleanAuth?.series, keyOf: (a) => cached.includes(a) ? a.id : accountKey(a) } : undefined,
  });
  const supersededLabs = new Set();
  if (authoritative) {
    for (const d of ALL_DRIVERS) {
      const lab = LAB_OF[d];
      const reconciled = reconcileDriverPool(
        d, pools[lab], authoritative, accounts, o.now, resolvedHolds[lab] ?? null,
        { live: o.usage == null, readingClock: o.readingClock, outlook: o.outlook, keyOf: accountKey },
      );
      pools[lab] = reconciled.pool;
      if (reconciled.superseded) supersededLabs.add(lab);
    }
  }
  if (hubError) for (const lab of ['claude', 'openai']) if (!supersededLabs.has(lab)) pools[lab].degraded = true;
  if (agyError && !supersededLabs.has('google')) pools.google.degraded = true;
  const warnings = [...new Set([...probe.warnings, ...extraWarnings.filter(Boolean)])];
  return {
    source: summarySource(sources),
    sources,
    pools,
    holds: resolvedHolds,
    ...(hubError ? { hubError } : {}),
    ...(agyError ? { agyError } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

/** readingClock adds pools[lab].oldestCheckedAt for quota status only, so that other callers keep their output bytes.
 * @param {{ settings?: any, settingsPath?: string, agySettingsPath?: string, usage?: any[] | null, cachePath?: string | null, noCache?: boolean, readOnly?: boolean,
 *   readingClock?: boolean, outlook?: boolean, now: number }} o */
export async function gather(o) {
  const probe = await probeQuota(o);
  const extraWarnings = [];
  const warn = (message) => {
    if (message && !probe.warnings.includes(message) && !extraWarnings.includes(message)) {
      extraWarnings.push(message);
    }
  };
  let holds = { ...probe.initialHolds };
  let authoritative = null;
  const reloadInMemory = (merge) => {
    const state = readCacheState(o.cachePath);
    if (!state.ok) {
      if (!(state.missing && !probe.initialCachePresent)) warn(state.error);
      holds = { ...holds, ...activeHolds(state.cache, o.now) };
      authoritative = null;
      return;
    }
    const disk = state.cache;
    holds = activeHolds(disk, o.now);
    authoritative = merge ? mergeProbeIntoDisk(probe, disk, false) : disk;
  };
  if (probe.initialCache) {
    if (o.readOnly || o.noCache) {
      // A hold may have changed during either probe. Merge purely in memory with zero disk writes.
      try {
        reloadInMemory(probe.shouldMerge);
      } catch (error) {
        warn(error.message);
        authoritative = null;
      }
    } else if (probe.shouldMerge) {
      // Merge concurrent holds under the lock. Only a successful hub inventory renews the hub clock.
      try {
        const next = updateCache(
          o.cachePath,
          (disk) => mergeProbeIntoDisk(probe, disk, true),
          { requireValid: probe.initialCachePresent },
        );
        authoritative = next;
        holds = activeHolds(next, o.now);
      } catch (error) {
        warn(error.message);
        try {
          reloadInMemory(true);
        } catch (readError) {
          warn(readError.message);
          authoritative = null;
        }
      }
    } else {
      authoritative = probe.initialCache;
    }
  }
  return finalizeQuota(probe, authoritative, holds, extraWarnings);
}
