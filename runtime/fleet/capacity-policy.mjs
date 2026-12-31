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

// Defaults and upper bounds for shared, stateless read-only workers. A request may only tighten the ceilings.
export const READ_ONLY_SPREAD_POLICY = Object.freeze({
  remoteWriters: false, waveSize: 15, maxPoolCeiling: 4, singleAccountPoolCap: 2, runsPerViableAccount: 2,
  behindRunsPerViableAccount: 1, defaultWorkerLoadCost: 0.25, defaultWorkerMemGib: 0.25,
  defaultAdmissionTtlMs: 30_000, defaultLockStaleMs: 15_000, defaultLockWaitMs: 3_000,
  maxAdmissionTtlMs: 3_600_000, maxLockStaleMs: 3_600_000, maxLockWaitMs: 300_000,
  maxTimestampMs: 253_402_300_799_999, maxAdmissions: 6400, maxActiveRuns: 6400,
});
export const ALLOWED_READ_ONLY_ROLES = Object.freeze([
  'axstack-scout', 'axstack-elder', 'axstack-council', 'scout', 'elder', 'peer-review', 'research',
]);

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

/** Copies plain data without undefined fields. Returns undefined for any proxy, getter, hidden key or other type. */
export function plainCopy(value, maxValues = 100_000) {
  let left = maxValues;
  const copy = (given, depth) => {
    left -= 1;
    if (left < 0 || depth > 16) throw new TypeError('too large');
    if (given === null || ['string', 'number', 'boolean', 'undefined'].includes(typeof given)) return given;
    if (bounded(given, left)) return plainElements(given).map((element) => copy(element, depth + 1));
    const keys = record(given) ? Reflect.ownKeys(given) : [null];
    if (!keys.every((key) => typeof key === 'string' && dataDescriptor(given, key))) throw new TypeError('not plain');
    return keys.filter((key) => own(given, key) !== undefined).reduce((result, key) => Object.assign(result,
      { [key]: copy(own(given, key), depth + 1) }), Object.create(null));
  };
  try { return copy(value, 0); } catch { return undefined; }
}
export const count = (v) => Number.isSafeInteger(v) && v >= 0;
export const positive = (v) => Number.isFinite(v) && v > 0;
export const amount = (v) => v === 0 || positive(v);
/** Reads whole milliseconds or a canonical ISO time. Anything else is NaN, which fails every comparison. */
export function instant(value) {
  const ms = typeof value === 'string' ? Date.parse(value) : value;
  const valid = count(ms) && ms <= READ_ONLY_SPREAD_POLICY.maxTimestampMs;
  return valid && (ms === value || new Date(ms).toISOString() === value) ? ms : NaN;
}
/** Names the first unknown or invalid field of a plainCopy result, or returns undefined. */
export const invalidField = (value, checks) => Object.keys(value)
  .find((key) => !Object.hasOwn(checks, key) || !checks[key](value[key]));
export const upTo = (max) => (v) => positive(v) && v <= max;
export const mapOf = (validKey, validValue) => (v) => record(v) && uniqueHosts(Object.keys(v), validKey)
  && Object.values(v).every(validValue);
export const isLab = (v) => LABS.includes(v);
export const SHARED_FIELDS = { role: (v) => typeof v === 'string', isolation: (v) => v === 'shared',
  remoteWriters: (v) => v === false, purpose: (v) => typeof v === 'string', peerReview: (v) => typeof v === 'boolean' };
export const WORKER_FIELDS = { ...SHARED_FIELDS, lab: isLab,
  id: (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v) };
export const isTime = (v) => typeof v === 'string' && Number.isFinite(Date.parse(v));
export const POOL_FIELDS = {
  state: (v) => ['ok', 'behind', 'exhausted', 'throttled', 'reserve', 'unknown'].includes(v),
  knownAccounts: count, viableAccounts: count, stale: (v) => typeof v === 'boolean',
  hold: (v) => v === null || isTime(v), remaining: (v) => v === null || (amount(v) && v <= 100),
  oldestCheckedAt: (v) => v === null || instant(v) >= 0 };

/** Own-PR reviewers stay local, so axstack-reviewer needs a peer marker, and no marker may contradict another. */
export function isReadOnlyRole(role, given = {}) {
  // A marker that is present but not stored data could hide a contradiction, so it counts as invalid.
  const readable = (key) => !Object.hasOwn(given, key) || dataDescriptor(given, key) !== null;
  if (!record(given) || !readable('peerReview') || !readable('purpose')) return false;
  const [peerReview, purpose] = [own(given, 'peerReview'), own(given, 'purpose')];
  const known = [undefined, 'peer', 'research', 'investigation'].includes(purpose);
  if (!known || ![undefined, true, false].includes(peerReview)) return false;
  const peer = peerReview === true || purpose === 'peer';
  const local = peerReview === false || !['peer', undefined].includes(purpose);
  if (local && (peer || role === 'peer-review')) return false;
  return role === 'axstack-reviewer' ? peer : ALLOWED_READ_ONLY_ROLES.includes(role);
}

/** Concurrent read-only runs that one quota pool may hold. Unproven, stale or blocked pools hold none. */
export function poolConcurrencyCeiling(pool, overrideCap) {
  const limits = READ_ONLY_SPREAD_POLICY;
  const [state, remaining, viable, known] = ['state', 'remaining', 'viableAccounts', 'knownAccounts']
    .map((key) => own(pool, key));
  if (own(pool, 'hold') !== null || own(pool, 'stale') !== false || !['ok', 'behind'].includes(state)) return 0;
  if (!positive(remaining) || remaining > 100) return 0;
  if (!count(viable) || viable < 1 || !count(known) || known < viable) return 0;
  const perAccount = state === 'behind' ? limits.behindRunsPerViableAccount : limits.runsPerViableAccount;
  const cap = viable === 1 ? limits.singleAccountPoolCap : limits.maxPoolCeiling;
  const calculated = Math.min(cap, viable * perAccount);
  if (overrideCap === undefined) return calculated;
  return count(overrideCap) && overrideCap > 0 ? Math.min(calculated, overrideCap) : 0;
}

/** Returns the host after one more worker, or undefined if that worker would exceed a limit. */
export function addWorker(host, { workerLoadCost, workerMemGib }, rounding = 1e-9) {
  const next = { ...host, runs: host.runs + 1, load: host.load + workerLoadCost / host.cores,
    memGib: host.memGib - workerMemGib };
  const room = host.runs < host.cap && host.load < host.loadCap && host.memGib > host.minMemGib;
  return room && next.load <= host.loadCap + rounding && next.memGib >= host.minMemGib - rounding ? next : undefined;
}
/** Overflow hosts come last. Then configured priority, projected utilization, free memory and name decide. */
export const preferHost = (a, b) => a.overflow - b.overflow || a.rank - b.rank
  || a.load / a.loadCap - b.load / b.loadCap || b.memGib - a.memGib || (a.host < b.host ? -1 : 1);
/** Every plan has this shape. It never grants authority, and only a recorded admission sets `admitted`. */
export const spreadPlan = (action, workers, fields) => ({ action, admitted: false, grantsAuthority: false,
  remoteWriters: false, immediateCount: 0, assignments: [], deferredCount: workers.length,
  deferred: workers.map(({ id }) => id), subBatched: false, ...fields });
