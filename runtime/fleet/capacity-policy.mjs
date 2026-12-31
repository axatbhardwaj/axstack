// Shared placement capacity limits. Extracted from Axstack 12.0.0, scripts/placement-capacity.js.
// Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { types } from 'node:util';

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

// Refuse a proxy before any other check, because each later check could run one of its traps.
export const record = (v) => !types.isProxy(v) && v != null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

// Read a stored value through its descriptor, so that a getter is refused and never called.
const dataDescriptor = (object, key) => {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  return descriptor && descriptor.enumerable && Object.hasOwn(descriptor, 'value') ? descriptor : null;
};

// Return the elements of a plain array, or null. Its own keys must be the length and one stored value per index,
// because a hole, an extra key or another prototype can change what a later method call on the array returns.
function plainElements(list) {
  if (types.isProxy(list) || !Array.isArray(list) || Object.getPrototypeOf(list) !== Array.prototype
    || Reflect.ownKeys(list).length !== list.length + 1) return null;
  const elements = [];
  for (let index = 0; index < list.length; index += 1) {
    const descriptor = dataDescriptor(list, index);
    if (!descriptor) return null;
    elements.push(descriptor.value);
  }
  return elements;
}

export const own = (object, key) => (record(object) && typeof key === 'string'
  ? dataDescriptor(object, key)?.value : undefined);
export function exact(v, keys) {
  const names = plainElements(keys);
  if (!record(v) || !names || !names.every((key) => typeof key === 'string')) return false;
  const seen = new Set(names);
  return seen.size === names.length && Reflect.ownKeys(v).length === seen.size
    && names.every((key) => dataDescriptor(v, key) !== null);
}
// Accept only a plain array, because callers later index it and call its methods directly.
// Check the length first, so that an oversized array is refused without reading its elements.
export const bounded = (v, max) => !types.isProxy(v) && Array.isArray(v)
  && Number.isSafeInteger(max) && max >= 0 && v.length <= max && plainElements(v) !== null;

export const validPlacementHost = (name) => typeof name === 'string'
  && /^[a-z0-9][a-z0-9-]{0,62}(?![\s\S])/.test(name);

export function uniqueHosts(names, test) {
  return typeof test === 'function' && bounded(names, MAX_PLACEMENT_HOSTS)
    && new Set(names).size === names.length && names.every((name) => test(name));
}

// The caller supplies policy independently of the placement evidence.
export function validPlacementPolicy(policy) {
  const fields = ['hosts', 'localOnlyOrigins', 'closedLidHosts'];
  if (!exact(policy, fields)) return false;
  const [hosts, localOnlyOrigins, closedLidHosts] = fields
    .map((key) => Object.getOwnPropertyDescriptor(policy, key).value);
  if (!uniqueHosts(hosts, validPlacementHost) || hosts.length === 0) return false;
  const known = new Set(plainElements(hosts));
  const member = (host) => known.has(host);
  return uniqueHosts(localOnlyOrigins, member) && uniqueHosts(closedLidHosts, member);
}
