// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-sources.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Quota inputs: settings, catalogs, usage snapshots, live hub, native Antigravity cache and private cache.
import * as fs from 'node:fs';
import {
  accountKey, activeHolds, CacheDamage, cohortFor, cohortsFor, FRESH_TTL, fillFailed, freshTtlFor, fromCache, mergeCache, readCacheState,
  reconcileDriverPool, remember, restorableCache, STALE_TTL, updateCache, validPersistedAt,
} from './quota-cache.mjs';
import { DRIVERS, LAB_OF, normalizeWindow, pacePool, pacePoolViews, poolBasis,
  pooledReviewDeadline, reviewDeadlineForBasis, usable } from './quota-pace.mjs';
import { normalizeAntigravity, readAgy } from './agy-usage.mjs';
import { readHub } from './hub-usage.mjs';

/** @typedef {{ category: string, status?: number, retryAfter: boolean }} HubFailure */

const ALL_DRIVERS = Object.values(DRIVERS);
const HUB_DRIVERS = ['claudeAgent', 'codex'];
// A closed set of sanitized reasons, so that no raw upstream error string reaches stdout or the cache.
const HUB_REASONS = ['hub unavailable', 'hub management key missing or unsafe', 'hub usage unavailable', 'invalid usage snapshot'];
const reason = (error) => (HUB_REASONS.includes(error) ? error : 'hub unavailable');
const iso = (ms) => new Date(ms).toISOString();
const reviewReadings = new WeakMap();
export { normalizeAntigravity };

export function ordinaryReviewDeadline(g, lab, now) {
  const proof = reviewReadings.get(g);
  const reading = proof?.readings[lab];
  const pool = (g?.workPools ?? g?.pools)?.[lab];
  if (!reading || now < proof.now || pool !== reading.pool || JSON.stringify(pool) !== reading.snapshot ||
      g.familyEvidence !== proof.familyEvidence || JSON.stringify(g.familyEvidence) !== proof.evidence) return NaN;
  return reading.deadline;
}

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
 *   readingClock?: boolean, outlook?: boolean, onHubFailure?: (failure: HubFailure) => void, now: number }} o */
export async function probeQuota(o) {
  let initialCache = null;
  let initialCachePresent = false;
  if (o.cachePath) {
    const initial = readCacheState(o.cachePath);
    initialCachePresent = !initial.missing;
    initialCache = restorableCache(initial.cache, o.now);
  }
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
        ({ accounts, hubError, hubSeen } = fromSnapshots(await readHub(o.settings, o.now, o.settingsPath, o.onHubFailure), o.now));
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

export function finalizeQuota(probe, authoritative, holds, extraWarnings = [], priorCache = authoritative) {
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
  const pools = {};
  const workPools = {};
  const familyEvidence = {};
  const readings = {};
  // Restored rows already carry hashed keys. Live identities must be hashed exactly once.
  const outlook = o.outlook ? { series: cleanAuth?.series, keyOf: (a) => cached.includes(a) ? a.id : accountKey(a) } : undefined;
  for (const driver of ALL_DRIVERS) {
    const lab = LAB_OF[driver];
    const holdUntil = resolvedHolds[lab] ?? null;
    const local = pacePoolViews(lab, all.filter((a) => a.driver === driver), {
      now: o.now, holdUntil, inventory: effectiveInventory, cohort: cohorts ? (cohorts[driver] ?? null) : undefined,
      readingClock: o.readingClock, outlook,
    });
    const { pool, workPool, superseded, familyEvidence: evidence } = authoritative
      ? reconcileDriverPool(
        driver, local.pool, authoritative, accounts, o.now, holdUntil,
        { live: o.usage == null, readingClock: o.readingClock, outlook: o.outlook, keyOf: accountKey,
          localWorkPool: local.workPool, localFamilyEvidence: local.familyEvidence, priorCache },
      ) : local;
    const sourceFailed = !superseded && (driver === 'antigravity' ? agyError : hubError);
    if (sourceFailed) {
      pool.degraded = true;
      workPool.degraded = true;
    }
    pools[lab] = pool;
    workPools[lab] = workPool;
    familyEvidence[lab] = sourceFailed ? null : evidence;
    if (inventoryUpdate[driver]?.ok === true && !sourceFailed && !workPool.hold) {
      // Only a direct observation can prove capacity. Reconciliation may shorten its deadline.
      const direct = poolBasis(lab, probe.accounts.filter(row => row.driver === driver), { now: o.now });
      if (direct.healthy.some(({ account, paced }) => paced.workViable && typeof account.id === 'string' && account.id.trim())) {
        const deadline = Math.min(reviewDeadlineForBasis(direct, o.now), pooledReviewDeadline(workPool));
        if (deadline > o.now) readings[lab] = { pool: workPool, snapshot: JSON.stringify(workPool), deadline };
      }
    }
  }
  // The legacy cache can collapse distinct hub logins. Its restored rows
  // can pace work but cannot prove the inventory needed to omit a family.
  if (!probe.hubSeen) Object.defineProperty(familyEvidence, 'missingCurrentHubInventory', { value: true });
  const warnings = [...new Set(extraWarnings.filter(Boolean))];
  // Keep the gathered decision evidence available to callers without changing CLI status/default/idle output.
  const gathered = Object.defineProperty({
    source: summarySource(sources),
    sources,
    pools,
    ...(Object.keys(pools).some((lab) => pools[lab] !== workPools[lab]) ? { workPools } : {}),
    familyEvidence,
    holds: resolvedHolds,
    ...(hubError ? { hubError } : {}),
    ...(agyError ? { agyError } : {}),
    ...(warnings.length ? { warnings } : {}),
  }, 'familyEvidence', { enumerable: false });
  reviewReadings.set(gathered, { now: o.now, readings, familyEvidence, evidence: JSON.stringify(familyEvidence) });
  return gathered;
}

/** readingClock adds pools[lab].oldestCheckedAt for quota status only, so that other callers keep their output bytes.
 * @param {{ settings?: any, settingsPath?: string, agySettingsPath?: string, usage?: any[] | null, cachePath?: string | null, noCache?: boolean, readOnly?: boolean,
 *   readingClock?: boolean, outlook?: boolean, onHubFailure?: (failure: HubFailure) => void, now: number }} o */
export async function gather(o, rememberPresence = undefined) {
  const probe = await probeQuota(o);
  let authoritative = null;
  let priorCache = null;
  const warnings = [];
  const merge = (disk, write) => {
    // The legacy merge can replace quota windows from a newer measurement with an older publication.
    priorCache = disk;
    return mergeProbeIntoDisk(probe, disk, write);
  };
  if (probe.initialCache) {
    if (!o.readOnly && !o.noCache && probe.shouldMerge) {
      try {
        authoritative = updateCache(o.cachePath, disk => merge(disk, true),
          { requireValid: probe.initialCachePresent });
      } catch (error) {
        if (error instanceof CacheDamage) throw error;
        warnings.push(error.message);
      }
    }
    // A healthy cache can still be locked. Merge in memory only after verifying it again.
    if (!authoritative) {
      const state = readCacheState(o.cachePath, probe.initialCachePresent);
      if (!state.missing) authoritative = merge(state.cache, false);
    }
  }
  rememberPresence?.(probe.initialCachePresent || Boolean(authoritative));
  return finalizeQuota(probe, authoritative, activeHolds(authoritative ?? {}, o.now), warnings, priorCache);
}
