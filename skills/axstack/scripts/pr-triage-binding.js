import * as nodePath from 'node:path';
import { readPublishedAntigravity } from './agy-usage.js';
import {
  accountKey, activeHolds, cohortsFor, defaultCachePath, fromCache, mergeCache, readCacheState, reconcileDriverPool,
  restorableCache,
} from './quota-cache.js';
import { identity, LAB_OF, pacePools } from './quota-pace.js';
import { pick } from './quota-pick.js';
import { classificationTarget } from './classification.js';

const ID = /^[A-Za-z0-9:_-]{1,160}$/;
const HUB_DRIVERS = ['claudeAgent', 'codex'];
const iso = (ms) => new Date(ms).toISOString();
const observed = (binding) => ({ status: 'pass', binding });
const unknown = (reason) => ({ status: 'unknown', reason });

function baseDirFromRuntime(runtimeFile) {
  if (typeof runtimeFile !== 'string' || !runtimeFile) return null;
  const dir = nodePath.dirname(runtimeFile);
  return nodePath.basename(dir) === 'userdata' ? nodePath.dirname(dir) : dir;
}

async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function agyKeyResolver(providers) {
  const map = new Map();
  if (Array.isArray(providers)) {
    for (const p of providers) {
      if (p?.driver !== 'antigravity' || typeof p.instanceId !== 'string' || !p.instanceId) continue;
      const id = identity({ driver: 'antigravity', id: p.instanceId });
      if (!map.has(id)) map.set(id, await sha256Hex(id));
    }
  }
  return (a) => {
    const key = map.get(identity(a));
    if (!key) throw Error(`missing precomputed account key for ${identity(a)}`);
    return key;
  };
}

// Workflow hosts use the quota cache and T3's published Antigravity cache read-only.
// Never start a provider probe or write quota state from a scheduled workflow.
function workflowInputs(snapshot, providers, role, cachePath, t3BaseDir = undefined, keyOf = undefined) {
  if (!['axstack-owner', 'axstack-sweeper'].includes(role) || snapshot?.version !== 1 ||
      !Array.isArray(snapshot.roles) || !Array.isArray(providers)) return null;
  const matches = snapshot.roles.filter((r) => r?.id === role);
  const seat = matches[0];
  const effort = role === 'axstack-owner' ? 'high' : 'medium';
  if (matches.length !== 1 || seat.modeId !== 'full-access' || seat.thinkingOptionId !== effort ||
      seat.provider !== 'antigravity' || seat.model !== 'gemini-4-neon') return null;

  const ids = new Set();
  const catalogs = [];
  for (const p of providers) {
    if (!p?.instanceId || ids.has(p.instanceId)) return null;
    ids.add(p.instanceId);
    if (!p.enabled || !p.installed || !['available', 'ready'].includes(p.status) ||
        p.availability === 'unavailable' || p.supportsTextGeneration === false ||
        (p.supportedRuntimeModes && !p.supportedRuntimeModes.includes('full-access')) ||
        !Array.isArray(p.models)) continue;
    catalogs.push({ ...p, status: 'ready', models: p.models.filter((m) => m?.supportsTextGeneration !== false) });
  }
  // Keep all providers in providerInstances so enabled-instance ambiguity matches agy-usage.js and quota-pick.js.
  const providerInstances = Object.fromEntries(providers.map((p) => [p.instanceId, p]));
  const now = Date.now();
  const cacheState = readCacheState(cachePath);
  if (!cacheState.ok && !cacheState.missing) return null;
  const rawCache = cacheState.cache;
  const cache = restorableCache(rawCache, now);
  const holds = activeHolds(cache, now);
  const inventory = { ...(cache.inventory ?? {}) };
  let accounts;
  let agyLocalAccounts = [];
  if (typeof t3BaseDir === 'string' && t3BaseDir) {
    const hubAccounts = fromCache(cache, now, HUB_DRIVERS);
    // Count enabled Antigravity instances before readiness filtering so ambiguity rejects identically to agy-usage.js.
    const enabledAgy = providers.filter((p) => p?.enabled === true && p.driver === 'antigravity');
    const readyAgy = catalogs.filter((p) => p.driver === 'antigravity');
    if (enabledAgy.length === 1 && readyAgy.length === 1) {
      const probe = readPublishedAntigravity(t3BaseDir, readyAgy[0].instanceId, now);
      if (!probe.error && probe.accounts.length) {
        inventory.antigravity = { at: iso(now), ok: true };
        agyLocalAccounts = probe.accounts;
        accounts = [...hubAccounts, ...probe.accounts];
      } else {
        inventory.antigravity = { at: iso(now), ok: false };
        accounts = [...hubAccounts, ...fromCache(cache, now, ['antigravity'])];
      }
    } else {
      inventory.antigravity = { at: iso(now), ok: false };
      accounts = [...hubAccounts, ...fromCache(cache, now, ['antigravity'])];
    }
  } else {
    accounts = fromCache(cache, now);
  }
  const pools = pacePools(accounts, { now, holds, inventory, cohorts: cohortsFor(cache, now) });
  for (const driver of HUB_DRIVERS) {
    const lab = LAB_OF[driver];
    pools[lab] = reconcileDriverPool(
      driver, pools[lab], rawCache, [], now, holds[lab] ?? null, { live: false },
    ).pool;
  }
  if (typeof t3BaseDir === 'string' && t3BaseDir) {
    const agyAuthoritative = typeof keyOf === 'function'
      ? mergeCache(rawCache, agyLocalAccounts, now, {
        refreshed: agyLocalAccounts.length ? ['antigravity'] : [],
        inventoryUpdate: { antigravity: inventory.antigravity },
        keyOf,
      })
      : rawCache;
    pools.google = reconcileDriverPool(
      'antigravity', pools.google, agyAuthoritative, agyLocalAccounts, now, holds.google ?? null, { live: true, keyOf },
    ).pool;
  } else {
    pools.google = reconcileDriverPool(
      'antigravity', pools.google, rawCache, [], now, holds.google ?? null, { live: false },
    ).pool;
  }
  return { cache, now, request: { role, current: seat.model, pools, settings: { providerInstances }, catalogs } };
}

export function workflowSeat(snapshot, providers, role, cachePath = defaultCachePath(), t3BaseDir = undefined, keyOf = accountKey) {
  const inputs = workflowInputs(snapshot, providers, role, cachePath, t3BaseDir, keyOf);
  if (!inputs) return null;
  const result = pick({ ...inputs.request, scheduled: true });
  return result.action === 'pick' && 'target' in result ? bindingFor(result.target) : null;
}

export async function resolveWorkflowSeat(snapshot, providers, role, cachePath = defaultCachePath(), t3BaseDir = undefined) {
  const keyOf = typeof t3BaseDir === 'string' && t3BaseDir ? await agyKeyResolver(providers) : undefined;
  const inputs = workflowInputs(snapshot, providers, role, cachePath, t3BaseDir, keyOf);
  if (!inputs) return null;
  const result = pick({ ...inputs.request, scheduled: true });
  return result.action === 'pick' && 'target' in result ? bindingFor(result.target) : null;
}

function bindingFor({ providerInstanceId, model, options }) {
  return { model: { instanceId: providerInstanceId, model,
    options: Object.entries(options).map(([id, value]) => ({ id, value })) }, runtimeMode: 'full-access' };
}

async function readBinding(runtimeFile, registryTokenFile, rolesFile, threadId = undefined) {
  // Only the standalone Bun helper loads RPC code. T3 embeds its own copy as text.
  const { readWorkflowRpc } = await import(new URL('./t3-workflow-read.js', import.meta.url).href);
  const runtime = await Bun.file(runtimeFile).json().catch(() => null);
  if (typeof runtime?.origin !== 'string') return unknown('local T3 runtime metadata is unreadable');
  const { origin } = runtime;
  if (threadId) {
    if (!ID.test(threadId)) return unknown('report thread ID is invalid');
    const projection = await readWorkflowRpc(origin, registryTokenFile, 'orchestration.getThreadProjection', { threadId });
    const thread = projection?.thread;
    if (thread?.id !== threadId || !thread.modelSelection || typeof thread.runtimeMode !== 'string') {
      return unknown('effective report thread binding is unreadable');
    }
    return observed({ model: thread.modelSelection, runtimeMode: thread.runtimeMode });
  }
  const [roles, config] = await Promise.all([
    Bun.file(rolesFile).json().catch(() => null), readWorkflowRpc(origin, registryTokenFile, 'server.getConfig', {}),
  ]);
  if (!roles) return unknown('installed role snapshot is unreadable');
  const t3BaseDir = baseDirFromRuntime(runtimeFile);
  const keyOf = t3BaseDir ? await agyKeyResolver(config?.providers) : undefined;
  const inputs = workflowInputs(roles, config?.providers, 'axstack-sweeper', defaultCachePath(), t3BaseDir, keyOf);
  const target = inputs && classificationTarget(inputs.request);
  const seat = target && bindingFor(target);
  return seat ? observed(seat) : unknown('report catalog or Google quota requires verification');
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log(`Usage: bun --no-env-file pr-triage-binding.js RUNTIME_JSON REGISTRY_TOKEN_FILE ROLES_JSON [THREAD_ID]
Read local T3 runtime metadata, a private read-scoped token, installed roles, T3's published Antigravity cache and quota cache.
With THREAD_ID, read the effective thread binding instead of resolving the report seat.
Queries loopback T3 and writes only the binding observation to stdout.
Exit 0 for an observed binding, 2 for incomplete evidence, 1 for invalid arguments.`);
  } else if (![3, 4].includes(args.length) || !args.slice(0, 3).every((path) => path.startsWith('/'))) {
    console.error('Expected three absolute file paths and an optional thread ID. See --help.');
    process.exitCode = 1;
  } else {
    const result = await readBinding(args[0], args[1], args[2], args[3])
      .catch(() => unknown('report binding evidence is unreadable'));
    console.log(JSON.stringify(result));
    if (result.status === 'unknown') process.exitCode = 2;
  }
}
