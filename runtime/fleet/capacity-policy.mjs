// Shared placement capacity limits. Extracted from Axstack 12.0.0, scripts/placement-capacity.js.
// Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).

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

export const record = (v) => v != null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));
export const own = (object, key) => (record(object) && Object.hasOwn(object, key) ? object[key] : undefined);
export const exact = (v, keys) => record(v) && Reflect.ownKeys(v).length === keys.length
  && keys.every((key) => Object.prototype.propertyIsEnumerable.call(v, key));
export const bounded = (v, max) => Array.isArray(v) && v.length <= max;

export const validPlacementHost = (name) => typeof name === 'string'
  && /^[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/.test(name);

// Every index must be an own element, because a hole reads through to the array's prototype.
export function uniqueHosts(names, test) {
  if (!bounded(names, MAX_PLACEMENT_HOSTS)) return false;
  const seen = new Set();
  for (let index = 0; index < names.length; index += 1) {
    if (!Object.hasOwn(names, index)) return false;
    const name = names[index];
    if (!test(name) || seen.has(name)) return false;
    seen.add(name);
  }
  return true;
}

// The caller supplies policy independently of the placement evidence.
export function validPlacementPolicy(policy) {
  if (!exact(policy, ['hosts', 'localOnlyOrigins', 'closedLidHosts'])
    || !uniqueHosts(policy.hosts, validPlacementHost) || policy.hosts.length === 0) return false;
  const member = (host) => Array.prototype.includes.call(policy.hosts, host);
  return uniqueHosts(policy.localOnlyOrigins, member) && uniqueHosts(policy.closedLidHosts, member);
}
