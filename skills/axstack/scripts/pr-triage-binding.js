import { activeHolds, defaultCachePath, fromCache, readCache } from './quota-cache.js';
import { pacePools } from './quota-pace.js';
import { pick } from './quota-pick.js';
import { classificationTarget } from './classification.js';
import { RECENT_READING_MS, publishedAntigravity } from './agy-usage.js';

const ID = /^[A-Za-z0-9:_-]{1,160}$/;
const observed = (binding) => ({ status: 'pass', binding });
const unknown = (reason) => ({ status: 'unknown', reason });

// Workflow hosts use the quota cache read-only. Never start a provider probe or
// write quota state from a scheduled workflow.
function workflowInputs(snapshot, providers, role, cachePath) {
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
    // Ignore the provider's supportsTextGeneration, because it covers only T3's own background text and not agent threads.
    if (!p.enabled || !p.installed || !['available', 'ready'].includes(p.status) ||
        p.availability === 'unavailable' || p.auth?.status === 'unauthenticated' ||
        (p.supportedRuntimeModes && !p.supportedRuntimeModes.includes('full-access')) ||
        !Array.isArray(p.models)) continue;
    catalogs.push({ ...p, status: 'ready', models: p.models.filter((m) => m?.supportsTextGeneration !== false) });
  }
  const providerInstances = Object.fromEntries(catalogs.map((p) => [p.instanceId, p]));
  const cache = readCache(cachePath);
  const now = Date.now();
  const pools = pacePools(fromCache(cache, now), { now, holds: activeHolds(cache, now) });
  return { cache, now, request: { role, current: seat.model, pools, settings: { providerInstances }, catalogs } };
}

export function workflowSeat(snapshot, providers, role, cachePath = defaultCachePath()) {
  const inputs = workflowInputs(snapshot, providers, role, cachePath);
  if (!inputs) return null;
  const result = pick({ ...inputs.request, scheduled: true });
  return result.action === 'pick' && 'target' in result ? bindingFor(result.target) : null;
}

function bindingFor({ providerInstanceId, model, options }) {
  return { model: { instanceId: providerInstanceId, model,
    options: Object.entries(options).map(([id, value]) => ({ id, value })) }, runtimeMode: 'full-access' };
}

// Check even entries dropped by fromCache, because one fresh account can hide a broken reading.
function recentGoogleQuota(cache, now) {
  const google = Object.values(cache.accounts).filter((entry) => entry.driver === 'antigravity');
  return google.length > 0 && google.every(({ checkedAt, usageLimits }) => {
    const time = Date.parse(checkedAt);
    return Number.isFinite(time) && new Date(time).toISOString() === checkedAt &&
      usageLimits?.checkedAt === checkedAt && time <= now && now - time <= RECENT_READING_MS;
  });
}

// Prefer the reading T3 publishes in the same config reply, because the cache depends on a separate timer and login.
function withPublishedQuota(inputs) {
  const { cache, now, request } = inputs;
  const google = request.catalogs.filter((p) => p.driver === 'antigravity');
  const reading = google.length === 1 && publishedAntigravity(google[0].instanceId, google[0].usageLimits, now);
  if (!reading) return inputs;
  const { driver, usageLimits } = reading;
  const current = { ...cache, accounts: { published: { driver, checkedAt: usageLimits.checkedAt, usageLimits } } };
  const pools = pacePools(fromCache(current, now), { now, holds: activeHolds(cache, now) });
  return { ...inputs, cache: current, request: { ...request, pools } };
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
  const seatInputs = workflowInputs(roles, config?.providers, 'axstack-sweeper', defaultCachePath());
  const inputs = seatInputs && withPublishedQuota(seatInputs);
  const target = inputs && recentGoogleQuota(inputs.cache, inputs.now) && classificationTarget(inputs.request, { recentReport: true });
  const seat = target && bindingFor(target);
  return seat ? observed(seat) : unknown('report catalog or Google quota requires verification');
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args.length === 1 && args[0] === '--help') {
    console.log(`Usage: bun --no-env-file pr-triage-binding.js RUNTIME_JSON REGISTRY_TOKEN_FILE ROLES_JSON [THREAD_ID]
Read local T3 runtime metadata, a private read-scoped token, installed roles and quota cache.
Prefer the recent Google reading T3 publishes over the cache. Manual holds in the cache still apply.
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
