import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as policy from '../runtime/fleet/capacity-policy.mjs';
import * as fleetCapacity from '../runtime/fleet/placement-capacity.mjs';
import { modelFamily as fleetModelFamily } from '../runtime/fleet/placement-identity.mjs';
import { STOPPED_STATUSES } from '../runtime/ready-idle.mjs';
import { modelFamily as reserveModelFamily } from '../runtime/reserve/model-binding.mjs';
import * as reserve from '../runtime/reserve/placement-capacity.mjs';

const SHARED_EXPORTS = [
  'ACTIVE_PLACEMENT_STATUSES',
  'AGY_QUOTA_MAX_AGE_MS',
  'FLEET_MAX_AGE_MS',
  'QUOTA_MAX_AGE_MS',
  'TRANSFER_MAX_AGE_MS',
  'validPlacementHost',
  'validPlacementPolicy',
];
const PLACEMENT_EXPORTS = [
  ...SHARED_EXPORTS,
  'accountLiveCapacity',
  'ageOf',
  'checkLiveTaskClasses',
  'exactProject',
  'liveEvidenceDigest',
  'liveRouteCapacity',
  'peerClock',
  'quotaCapture',
  'requiredClasses',
  'routeEvidenceExpiry',
].sort();

const hostNames = (count) => Array.from({ length: count }, (_, index) => `worker-${index}`);
const placementPolicy = (overrides = {}) => ({
  hosts: ['control-a', 'worker-a', 'worker-b'],
  localOnlyOrigins: ['worker-a'],
  closedLidHosts: ['worker-b'],
  ...overrides,
});

test('reserve and fleet expose the same 17 placement exports', () => {
  assert.equal(PLACEMENT_EXPORTS.length, 17);
  assert.deepEqual(Object.keys(fleetCapacity).sort(), PLACEMENT_EXPORTS);
  assert.deepEqual(Object.keys(reserve), Object.keys(fleetCapacity));
  for (const name of PLACEMENT_EXPORTS) {
    assert.equal(reserve[name], fleetCapacity[name], name);
  }
});

test('fleet re-exports the shared policy values instead of copies', () => {
  const shared = Object.keys(policy).filter((name) => Object.hasOwn(fleetCapacity, name));
  assert.deepEqual(shared.sort(), SHARED_EXPORTS);
  for (const name of shared) {
    assert.equal(fleetCapacity[name], policy[name], name);
  }
});

test('stateful placement limits keep their values and cannot be changed', () => {
  const { remoteWriters, ...maximums } = policy.STATEFUL_PLACEMENT_LIMITS;
  assert.equal(remoteWriters, false);
  assert.deepEqual(Object.entries(maximums), [
    ['maxPlacementWorkersPerHost', 1],
    ['maxPlacementWorkersFleet', 2],
    ['maxTotalActiveRunsPerLab', 4],
    ['maxTotalActiveRunsPerSharedPool', 4],
  ]);
  assert.ok(Object.isFrozen(policy.STATEFUL_PLACEMENT_LIMITS));
  assert.throws(() => { policy.STATEFUL_PLACEMENT_LIMITS.remoteWriters = true; }, TypeError);
});

test('freshness windows and size bounds keep their values', () => {
  assert.equal(policy.FLEET_MAX_AGE_MS, 120_000);
  assert.equal(policy.TRANSFER_MAX_AGE_MS, 60_000);
  assert.equal(policy.QUOTA_MAX_AGE_MS, 90_000);
  assert.equal(policy.AGY_QUOTA_MAX_AGE_MS, 390_000);
  assert.equal(policy.CLOCK_WIDTH_MS, 1000);
  assert.equal(policy.MAX_PLACEMENT_HOSTS, 64);
});

test('shared tables are frozen, including each class fact list', () => {
  const tables = [
    policy.ACTIVE_PLACEMENT_STATUSES,
    policy.TERMINAL_PLACEMENT_STATUSES,
    policy.QUOTA_DRIVERS,
    policy.LABS,
    policy.CLASS_FACTS,
    ...Object.values(policy.CLASS_FACTS),
  ];
  for (const table of tables) {
    assert.ok(Object.isFrozen(table), JSON.stringify(table));
  }
  assert.deepEqual(policy.LABS, ['openai', 'claude', 'google', 'grok']);
});

test('active and terminal statuses are disjoint, and terminal matches the idle check', () => {
  const terminal = new Set(policy.TERMINAL_PLACEMENT_STATUSES);
  assert.deepEqual(policy.ACTIVE_PLACEMENT_STATUSES.filter((status) => terminal.has(status)), []);
  assert.deepEqual([...terminal].sort(), [...STOPPED_STATUSES].sort());
});

test('fleet and reserve resolve every model to the same family', () => {
  const families = [
    ['gemini-4-neon', 'google'],
    ['gemini-helium', 'google'],
    ['gemini-4-hydrogen', 'google'],
    ['claude-opus-5-6', 'claude'],
    ['claude-sonnet-5-6', 'claude'],
    ['gpt-6.3-astra', 'codex'],
    ['grok-4', 'grok'],
    ['unknown-model', null],
    ['', null],
    [null, null],
    [undefined, null],
    [42, null],
    [{ model: 'gpt-6.3-astra' }, null],
    [['claude-opus-5-6'], null],
  ];
  for (const [model, family] of families) {
    assert.equal(fleetModelFamily(model), family, `fleet: ${String(model)}`);
    assert.equal(reserveModelFamily(model), family, `reserve: ${String(model)}`);
  }
});

test('a placement policy needs exact keys and unique, known hosts', () => {
  const { closedLidHosts, ...missingKey } = placementPolicy();
  const valid = [
    placementPolicy(),
    placementPolicy({ localOnlyOrigins: [], closedLidHosts: [] }),
    placementPolicy({ hosts: hostNames(64), localOnlyOrigins: [], closedLidHosts: ['worker-63'] }),
    Object.assign(Object.create(null), placementPolicy()),
  ];
  const invalid = {
    'null policy': null,
    'array policy': [],
    'missing key': missingKey,
    'extra key': placementPolicy({ extra: true }),
    'renamed key': { ...missingKey, closedLid: closedLidHosts },
    'inherited key': Object.assign(Object.create({ closedLidHosts }), missingKey),
    'no hosts': placementPolicy({ hosts: [], localOnlyOrigins: [], closedLidHosts: [] }),
    'hosts not an array': placementPolicy({ hosts: 'worker-a' }),
    'too many hosts': placementPolicy({ hosts: hostNames(65), localOnlyOrigins: [], closedLidHosts: [] }),
    'duplicate host': placementPolicy({ hosts: ['control-a', 'worker-a', 'worker-b', 'worker-a'] }),
    'invalid host name': placementPolicy({ hosts: ['control-a', 'worker-a', 'worker-b', 'Worker_C'] }),
    'sparse hosts': placementPolicy({ hosts: ['control-a', , 'worker-a', 'worker-b'] }),
    'sparse local origins': placementPolicy({ localOnlyOrigins: [, 'worker-a'] }),
    'sparse closed-lid hosts': placementPolicy({ closedLidHosts: ['worker-b', , ] }),
    'duplicate local origin': placementPolicy({ localOnlyOrigins: ['worker-a', 'worker-a'] }),
    'unknown local origin': placementPolicy({ localOnlyOrigins: ['worker-c'] }),
    'unknown closed-lid host': placementPolicy({ closedLidHosts: ['worker-c'] }),
  };
  for (const candidate of valid) {
    assert.equal(policy.validPlacementPolicy(candidate), true);
  }
  for (const [reason, candidate] of Object.entries(invalid)) {
    assert.equal(policy.validPlacementPolicy(candidate), false, reason);
  }
});

test('a placement policy rejects holes filled by an array prototype', () => {
  const inheritSecond = (names) => Object.setPrototypeOf(
    names,
    Object.assign(Object.create(Array.prototype), { 1: 'compute' }),
  );
  const complete = { hosts: ['fixture', 'compute'], localOnlyOrigins: [], closedLidHosts: [] };
  assert.equal(policy.validPlacementPolicy(complete), true);
  for (const field of Object.keys(complete)) {
    const names = inheritSecond(['fixture', , ]);
    assert.equal(names[1], 'compute');
    assert.equal(policy.validPlacementPolicy({ ...complete, [field]: names }), false, field);
  }
});

test('a placement policy rejects a required key that is hidden from enumeration', () => {
  for (const key of Object.keys(placementPolicy())) {
    const candidate = Object.defineProperty(placementPolicy(), key, { enumerable: false });
    assert.equal(policy.validPlacementPolicy(candidate), false, key);
  }
});

test('a placement policy checks membership without an overridden includes', () => {
  const withIncludes = (result) => Object.defineProperty(placementPolicy().hosts, 'includes', { value: () => result });
  for (const field of ['localOnlyOrigins', 'closedLidHosts']) {
    const unknown = placementPolicy({ hosts: withIncludes(true), [field]: ['worker-z'] });
    assert.equal(policy.validPlacementPolicy(unknown), false, field);
  }
  assert.equal(policy.validPlacementPolicy(placementPolicy({ hosts: withIncludes(false) })), true);
});

test('host names are short lowercase labels with no trailing newline', () => {
  for (const name of ['a', '0', 'worker-a', 'a'.repeat(63)]) {
    assert.equal(policy.validPlacementHost(name), true, name);
  }
  const invalid = ['', '-worker', 'Worker', 'worker_a', 'worker.a', 'worker-a\n', 'a'.repeat(64), null, undefined, 7];
  for (const name of invalid) {
    assert.equal(policy.validPlacementHost(name), false, String(name));
  }
});

test('uniqueHosts rejects sparse holes, duplicates and oversized lists', () => {
  const accept = () => true;
  const isString = (name) => typeof name === 'string';
  assert.equal(policy.uniqueHosts([], isString), true);
  assert.equal(policy.uniqueHosts(['worker-a', 'worker-b'], isString), true);
  assert.equal(policy.uniqueHosts(hostNames(64), accept), true);
  assert.equal(policy.uniqueHosts(hostNames(65), accept), false);
  assert.equal(policy.uniqueHosts(['worker-a', 'worker-a'], accept), false);
  assert.equal(policy.uniqueHosts(['worker-a', , 'worker-b'], isString), false);
  assert.equal(policy.uniqueHosts(new Array(1), isString), false);
  assert.equal(policy.uniqueHosts(new Array(1), accept), false);
  assert.equal(policy.uniqueHosts(new Set(['worker-a']), accept), false);
});

test('uniqueHosts checks the stored elements, not a custom iterator', () => {
  let iterations = 0;
  const withIterator = (names) => Object.defineProperty(names, Symbol.iterator, {
    value: () => {
      iterations += 1;
      return ['worker-a', 'worker-b'].values();
    },
  });
  assert.equal(policy.uniqueHosts(withIterator(['worker-a', 'worker-a']), () => true), false);
  assert.equal(policy.uniqueHosts(withIterator(['worker-a', 'worker-b']), () => true), true);
  assert.equal(iterations, 0);
});

test('record helpers read own properties of plain objects only', () => {
  const bare = Object.assign(Object.create(null), { host: 'worker-a' });
  const inherited = Object.create({ host: 'worker-a' });
  class Host { host = 'worker-a'; }

  for (const value of [{}, { host: 'worker-a' }, bare]) {
    assert.equal(policy.record(value), true);
  }
  for (const value of [null, undefined, 'host', 1, [], new Map(), new Host(), inherited]) {
    assert.equal(policy.record(value), false);
  }

  assert.equal(policy.own({ host: 'worker-a' }, 'host'), 'worker-a');
  assert.equal(policy.own(bare, 'host'), 'worker-a');
  const notOwned = [[inherited, 'host'], [new Host(), 'host'], [{}, 'toString'], [null, 'host'], [[1], '0']];
  for (const [value, key] of notOwned) {
    assert.equal(policy.own(value, key), undefined, key);
  }

  assert.equal(policy.exact({ host: 'worker-a', lab: 'claude' }, ['lab', 'host']), true);
  assert.equal(policy.exact(bare, ['host']), true);
  assert.equal(policy.exact({ host: 'worker-a' }, ['host', 'lab']), false);
  assert.equal(policy.exact({ host: 'worker-a', lab: 'claude' }, ['host']), false);
  assert.equal(policy.exact({ host: 'worker-a' }, ['toString']), false);
  assert.equal(policy.exact(inherited, ['host']), false);
});

test('record rejects an array without a prototype', () => {
  assert.equal(policy.record(Object.setPrototypeOf([], null)), false);
});

test('exact counts hidden and symbol keys as extra keys', () => {
  const hidden = Object.defineProperty({ host: 'worker-a' }, 'lab', { value: 'claude' });
  assert.equal(policy.exact(hidden, ['host']), false, 'non-enumerable key');
  assert.equal(policy.exact({ host: 'worker-a', [Symbol('lab')]: 'claude' }, ['host']), false, 'symbol key');
});

test('exact rejects an expected key that is not enumerable', () => {
  const hidden = Object.defineProperty({ host: 'worker-a', lab: 'claude' }, 'lab', { enumerable: false });
  assert.equal(policy.exact(hidden, ['host', 'lab']), false);
});

test('bounded accepts only arrays up to the limit', () => {
  assert.equal(policy.bounded([], 0), true);
  assert.equal(policy.bounded([1, 2], 2), true);
  assert.equal(policy.bounded([1, 2, 3], 2), false);
  for (const value of ['ab', { length: 1 }, new Set(), null, undefined]) {
    assert.equal(policy.bounded(value, 2), false);
  }
});
