import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as policy from '../runtime/fleet/capacity-policy.mjs';
import * as fleetCapacity from '../runtime/fleet/placement-capacity.mjs';
import { modelFamily as fleetModelFamily } from '../runtime/fleet/placement-identity.mjs';
import { rankPlacement } from '../runtime/fleet/ranking.mjs';
import { STOPPED_STATUSES } from '../runtime/ready-idle.mjs';
import { modelFamily as reserveModelFamily } from '../runtime/reserve/model-binding.mjs';
import * as reserve from '../runtime/reserve/placement-capacity.mjs';

const SHARED_EXPORTS = [
  'ACTIVE_PLACEMENT_STATUSES', 'AGY_QUOTA_MAX_AGE_MS', 'FLEET_MAX_AGE_MS', 'QUOTA_MAX_AGE_MS',
  'TRANSFER_MAX_AGE_MS', 'validPlacementHost', 'validPlacementPolicy',
];
const PLACEMENT_EXPORTS = [
  ...SHARED_EXPORTS, 'accountLiveCapacity', 'ageOf', 'checkLiveTaskClasses', 'exactProject', 'liveEvidenceDigest',
  'liveRouteCapacity', 'peerClock', 'quotaCapture', 'requiredClasses', 'routeEvidenceExpiry',
].sort();

const hostNames = (count) => Array.from({ length: count }, (_, index) => `worker-${index}`);
const placementPolicy = (overrides = {}) => ({
  hosts: ['control-a', 'worker-a', 'worker-b'],
  localOnlyOrigins: ['worker-a'],
  closedLidHosts: ['worker-b'],
  ...overrides,
});
const withIncludes = (names, includes) => Object.defineProperty(names, 'includes', { value: includes });
const admitsEvery = (names) => new Proxy(names, { get: (list, key) => (key === 'includes' ? () => true : list[key]) });
// A getter that counts its calls, so that a test can show validation never runs it.
const counted = (read) => {
  const get = () => read(get.calls += 1);
  return Object.assign(get, { calls: 0 });
};
const withGetter = (object, key, get) => Object.defineProperty(object, key, { get, enumerable: true });
// Arrays that pass a type and length check although their contents or methods are not plain stored data.
const alteredLists = (items, get) => Object.entries({
  'own includes': withIncludes([...items], () => true),
  'only holes': new Array(items.length),
  'no prototype': Object.setPrototypeOf([...items], null),
  'getter element': withGetter([...items], 0, get),
});

test('reserve and fleet expose the same 17 placement exports', () => {
  assert.equal(PLACEMENT_EXPORTS.length, 17);
  assert.deepEqual(Object.keys(fleetCapacity).sort(), PLACEMENT_EXPORTS);
  assert.deepEqual(Object.keys(reserve), Object.keys(fleetCapacity));
  for (const name of PLACEMENT_EXPORTS) assert.equal(reserve[name], fleetCapacity[name], name);
});

test('fleet re-exports the shared policy values instead of copies', () => {
  const shared = Object.keys(policy).filter((name) => Object.hasOwn(fleetCapacity, name));
  assert.deepEqual(shared.sort(), SHARED_EXPORTS);
  for (const name of shared) assert.equal(fleetCapacity[name], policy[name], name);
});

test('stateful placement limits keep their values and cannot be changed', () => {
  const { remoteWriters, ...maximums } = policy.STATEFUL_PLACEMENT_LIMITS;
  assert.equal(remoteWriters, false);
  assert.deepEqual(Object.entries(maximums), [
    ['maxPlacementWorkersPerHost', 1], ['maxPlacementWorkersFleet', 2],
    ['maxTotalActiveRunsPerLab', 4], ['maxTotalActiveRunsPerSharedPool', 4],
  ]);
  assert.ok(Object.isFrozen(policy.STATEFUL_PLACEMENT_LIMITS));
  assert.throws(() => { policy.STATEFUL_PLACEMENT_LIMITS.remoteWriters = true; }, TypeError);
});

test('freshness windows and size bounds keep their values', () => {
  const limits = { FLEET_MAX_AGE_MS: 120_000, TRANSFER_MAX_AGE_MS: 60_000, QUOTA_MAX_AGE_MS: 90_000,
    AGY_QUOTA_MAX_AGE_MS: 390_000, CLOCK_WIDTH_MS: 1000, MAX_PLACEMENT_HOSTS: 64 };
  for (const [name, value] of Object.entries(limits)) assert.equal(policy[name], value, name);
});

test('shared tables are frozen, including each class fact list', () => {
  const tables = [policy.ACTIVE_PLACEMENT_STATUSES, policy.TERMINAL_PLACEMENT_STATUSES, policy.QUOTA_DRIVERS,
    policy.LABS, policy.CLASS_FACTS, ...Object.values(policy.CLASS_FACTS)];
  for (const table of tables) assert.ok(Object.isFrozen(table), JSON.stringify(table));
  assert.deepEqual(policy.LABS, ['openai', 'claude', 'google', 'grok']);
});

test('active and terminal statuses are disjoint, and terminal matches the idle check', () => {
  const terminal = new Set(policy.TERMINAL_PLACEMENT_STATUSES);
  assert.deepEqual(policy.ACTIVE_PLACEMENT_STATUSES.filter((status) => terminal.has(status)), []);
  assert.deepEqual([...terminal].sort(), [...STOPPED_STATUSES].sort());
});

test('fleet and reserve resolve every model to the same family', () => {
  const families = [
    ['gemini-4-neon', 'google'], ['gemini-helium', 'google'], ['gemini-4-hydrogen', 'google'],
    ['claude-opus-5-6', 'claude'], ['claude-sonnet-5-6', 'claude'], ['gpt-6.3-astra', 'codex'], ['grok-4', 'grok'],
    ['unknown-model', null], ['', null], [null, null], [undefined, null], [42, null],
    [{ model: 'gpt-6.3-astra' }, null], [['claude-opus-5-6'], null],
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
  for (const candidate of valid) assert.equal(policy.validPlacementPolicy(candidate), true);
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

test('a placement policy rejects an overridden includes, a hidden host or a hidden key', () => {
  for (const [field, names] of Object.entries(placementPolicy())) {
    const hiddenKey = Object.defineProperty(placementPolicy(), field, { enumerable: false });
    assert.equal(policy.validPlacementPolicy(hiddenKey), false, field);
    const altered = [
      withIncludes([...names], () => true),
      withIncludes([...names], () => false),
      Object.defineProperty([...names], 0, { enumerable: false }),
    ];
    for (const [index, list] of altered.entries()) {
      assert.equal(policy.validPlacementPolicy(placementPolicy({ [field]: list })), false, `${field} ${index}`);
    }
  }
});

test('shared validators refuse a proxy without running its traps', () => {
  const throwing = new Proxy({}, { get: () => () => { throw new Error('trap called'); } });
  const proxies = (target) => {
    const revoked = Proxy.revocable(target, {});
    revoked.revoke();
    return [new Proxy(target, {}), new Proxy(target, throwing), revoked.proxy];
  };
  for (const list of [...proxies(['a']), admitsEvery(['a'])]) {
    assert.equal(policy.bounded(list, 1), false);
    assert.equal(policy.uniqueHosts(list, () => true), false);
    assert.equal(policy.exact({ a: 1 }, list), false);
  }
  for (const value of proxies(placementPolicy())) {
    assert.equal(policy.record(value), false);
    assert.equal(policy.own(value, 'hosts'), undefined);
    assert.equal(policy.validPlacementPolicy(value), false);
  }
  for (const [field, names] of Object.entries(placementPolicy())) {
    const results = proxies(names).map((list) => policy.validPlacementPolicy(placementPolicy({ [field]: list })));
    assert.deepEqual(results, [false, false, false], field);
  }
});

test('a placement policy accepts frozen plain data', () => {
  const frozen = Object.fromEntries(Object.entries(placementPolicy())
    .map(([field, names]) => [field, Object.freeze(names)]));
  assert.equal(policy.validPlacementPolicy(Object.freeze(frozen)), true);
});

test('a placement policy rejects getters without calling them', () => {
  const fail = () => { throw new Error('getter called'); };
  for (const [field, names] of Object.entries(placementPolicy())) {
    const onField = (get) => withGetter(placementPolicy(), field, get);
    const onHost = (get) => placementPolicy({ [field]: withGetter([...names], 0, get) });
    const changingField = (call) => (call > 1 ? ['other'] : names);
    const changingHost = (call) => (call > 1 ? 'other' : names[0]);
    for (const [build, read] of [[onField, changingField], [onField, fail], [onHost, changingHost], [onHost, fail]]) {
      const get = counted(read);
      assert.equal(policy.validPlacementPolicy(build(get)), false, field);
      assert.equal(get.calls, 0, field);
    }
  }
});

const peerPolicy = () => ({ hosts: ['fixture', 'compute'], localOnlyOrigins: [], closedLidHosts: [] });
// An unattended peer route that a plain, unrestricted policy admits. Its lid is open, so a closed-lid rule blocks it.
function peerPlacement(now) {
  const local = { host: 'fixture', environmentId: 'fixture-env', projectId: 'project', checkoutPath: '/fixture' };
  const peer = { host: 'compute', environmentId: 'compute-env', projectId: 'compute-project' };
  const target = { role: 'axstack-scout', model: 'gpt-6.3-astra', options: {}, runtimeMode: 'full-access' };
  const scope = { parentThreadId: 'driver', grantId: 'grant', briefDigest: 'a'.repeat(64),
    repo: 'github.com/example/project', base: 'b'.repeat(40), requiredHead: 'b'.repeat(40),
    ref: 'refs/heads/main', dependencies: [], paths: [] };
  const binding = { ...target, environmentId: peer.environmentId, projectId: peer.projectId,
    providerInstanceId: 'codex', lab: 'openai', quotaPoolId: 'openai', isolation: 'shared' };
  const observedAt = now - 50;
  const stamp = (clock) => ({ clock, observedAt, expiresAt: now + 60_000 });
  const checkoutPath = '/scratch/compute';
  const route = {
    ...peer, binding,
    clockBrackets: [now - 100, now - 10].map((at) => ({ sentAt: at, receivedAt: at, peerAt: at })),
    fleet: {
      ...stamp('peer'), policy: { state: 'observed', accepts: ['unattended'], denies: [] },
      projects: [{ cursor: null, nextCursor: null, entries: [{ id: peer.projectId, repo: scope.repo, checkoutPath }] }],
      access: { parentEnvironmentId: local.environmentId, tailnet: true, delegate: true, parentRead: true },
      unattended: { ac: true, closedLid: false, ssh: true, t3: true },
      inputs: { scope, checkoutPath, immutable: true, basePublished: true, headPublished: true, stacked: false },
    },
    dispatch: { ...stamp('peer'), source: 'axstack-dispatch', binding },
  };
  const slot = (scope) => ({ ...stamp('driver'), scope, authority: 'fixture', source: 'placement-fixture',
    limit: 1, occupied: 0, reserved: 0 });
  const evidence = {
    schemaVersion: 1, local, routes: [route],
    work: { actor: 'driver', grantVerified: true, remoteAllowed: true, scope, target,
      runtime: 'standard', heavyCpu: false, unattended: true, additionalClasses: [], writerLabs: [] },
    slots: [slot({ host: peer.host }), slot({ lab: 'openai' })],
    quotaPools: [{ ...stamp('driver'), id: 'openai', lab: 'openai', source: 'axstack-quota', state: 'ok',
      quotaPressure: 0.5, remainingPct: 90 }],
  };
  const fact = (value) => ({ state: 'observed', observedAt, value });
  const classObservations = [{ clock: 'peer', host: peer.host, environmentId: peer.environmentId,
    observation: { host: peer.host, observedAt, facts: { ac: fact(true), lid: fact('open') } } }];
  const sample = { ok: true, probe: 'fixture', sampledAt: now - 10, cpus: 8, load: [0, 0, 0],
    memTotalBytes: 2 ** 35, memAvailableBytes: 2 ** 34, diskIops: 0, ioPsi: [0, 0, 0] };
  const capacity = { manifest: [{ hostname: 'compute' }], pool: ['compute'], samples: { compute: sample },
    maxLoad: 1, minMemGib: 1 };
  return { evidence, route, capacity, live: { ...evidence, live: { nonRepositories: [], classObservations } } };
}

test('route expiry, class checks and ranking hold when a host list is altered', () => {
  const now = 100_000;
  const { evidence, live, capacity, route } = peerPlacement(now);
  const admissions = (placementPolicy) => ({
    expiry: reserve.routeEvidenceExpiry(live, now, placementPolicy) > now,
    classes: reserve.checkLiveTaskClasses(route, evidence.work, 'fixture', live.live.classObservations, now,
      placementPolicy).reasons.length === 0,
    ranking: rankPlacement({ ...capacity, evidence, localHost: 'fixture', now, placementPolicy }).recommendation?.host,
  });
  const plain = peerPolicy();
  assert.deepEqual(admissions(plain), { expiry: true, classes: true, ranking: 'compute' });

  const altered = {
    'hosts admit all but one name': { hosts: withIncludes(['fixture'], (host) => host !== 'other') },
    'hosts admit every name': { hosts: withIncludes(['fixture'], () => true) },
    'local-only origins hide the origin': { localOnlyOrigins: withIncludes(['fixture'], () => false) },
    'closed-lid hosts hide the peer': { closedLidHosts: withIncludes(['compute'], () => false) },
    'hosts are a proxy that admits every name': { hosts: admitsEvery(['fixture']) },
    'hosts have no prototype': { hosts: Object.setPrototypeOf(['fixture'], null) },
  };
  for (const [reason, overrides] of Object.entries(altered)) {
    const candidate = { ...plain, ...overrides };
    assert.equal(policy.validPlacementPolicy(candidate), false, reason);
    assert.deepEqual(admissions(candidate), { expiry: false, classes: false, ranking: undefined }, reason);
  }
});

test('class checks and clock brackets hold when an evidence array is altered', () => {
  const now = 100_000;
  const { evidence, live, route } = peerPlacement(now);
  const reasons = (accepts, denies) => fleetCapacity.checkLiveTaskClasses(
    { ...route, fleet: { ...route.fleet, policy: { state: 'observed', accepts, denies } } },
    evidence.work, 'fixture', live.live.classObservations, now, peerPolicy(),
  ).reasons;
  const unverified = ['host class eligibility unverified: unattended'];
  assert.deepEqual(reasons(['unattended'], []), []);
  assert.deepEqual(reasons(withIncludes(['gpu'], () => true), []), unverified, 'accepts');
  assert.deepEqual(reasons(['unattended'], withIncludes(['unattended'], () => false)), unverified, 'denies');

  const get = counted(() => route.clockBrackets[0]);
  assert.equal(fleetCapacity.peerClock(route.clockBrackets, now)?.through, now - 10);
  for (const [reason, brackets] of alteredLists(route.clockBrackets, get)) {
    assert.equal(fleetCapacity.peerClock(brackets, now), null, reason);
  }
  assert.equal(get.calls, 0);
});

test('capacity accounting holds on revoked live evidence', () => {
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  assert.deepEqual(fleetCapacity.accountLiveCapacity({ live: proxy }, 100_000, placementPolicy()),
    { hold: 'sole authorized placement origin or grant unverified', slots: [], pools: [], fleet: null });
});

test('host names are short lowercase labels with no trailing newline', () => {
  for (const name of ['a', '0', 'worker-a', 'a'.repeat(63)]) assert.equal(policy.validPlacementHost(name), true, name);
  const invalid = ['', '-worker', 'Worker', 'worker_a', 'worker.a', 'worker-a\n', 'a'.repeat(64), null, undefined, 7];
  for (const name of invalid) assert.equal(policy.validPlacementHost(name), false, String(name));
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
  assert.deepEqual([undefined, null, {}].map((test) => policy.uniqueHosts([], test)), [false, false, false]);
});

test('uniqueHosts rejects a custom iterator without calling it', () => {
  const iterator = counted(() => ['worker-a', 'worker-b'].values());
  for (const names of [['worker-a', 'worker-a'], ['worker-a', 'worker-b']]) {
    Object.defineProperty(names, Symbol.iterator, { value: iterator });
    assert.equal(policy.uniqueHosts(names, () => true), false);
  }
  assert.equal(iterator.calls, 0);
});

test('record helpers read own properties of plain objects only', () => {
  const bare = Object.assign(Object.create(null), { host: 'worker-a' });
  const inherited = Object.create({ host: 'worker-a' });
  class Host { host = 'worker-a'; }

  for (const value of [{}, { host: 'worker-a' }, bare]) assert.equal(policy.record(value), true);
  const bareArray = Object.setPrototypeOf([], null);
  for (const value of [null, undefined, 'host', 1, [], bareArray, new Map(), new Host(), inherited]) {
    assert.equal(policy.record(value), false);
  }

  assert.equal(policy.own({ host: 'worker-a' }, 'host'), 'worker-a');
  assert.equal(policy.own(bare, 'host'), 'worker-a');
  const notOwned = [[inherited, 'host'], [new Host(), 'host'], [{}, 'toString'], [null, 'host'], [[1], '0'],
    [{ 1: 'worker-a' }, 1]];
  for (const [value, key] of notOwned) assert.equal(policy.own(value, key), undefined, String(key));

  assert.equal(policy.exact({ host: 'worker-a', lab: 'claude' }, ['lab', 'host']), true);
  assert.equal(policy.exact(bare, ['host']), true);
  assert.equal(policy.exact({ host: 'worker-a' }, ['host', 'lab']), false);
  assert.equal(policy.exact({ host: 'worker-a', lab: 'claude' }, ['host']), false);
  assert.equal(policy.exact({ host: 'worker-a' }, ['toString']), false);
  assert.equal(policy.exact(inherited, ['host']), false);
});

test('exact needs a plain list of distinct string keys and no extra keys', () => {
  const value = { a: 1, b: 2 };
  assert.equal(policy.exact(value, ['a', 'b']), true);
  assert.equal(policy.exact({}, []), true);
  const invalid = [
    ['a', 'a'], ['a', 1], ['a', , ], 'ab', undefined, Object.setPrototypeOf(['a', 'b'], null),
    Object.defineProperty(['a', 'c'], 'every', { value: () => true }),
  ];
  for (const [index, keys] of invalid.entries()) assert.equal(policy.exact(value, keys), false, `list ${index}`);
  assert.equal(policy.exact({ 1: 'worker-a' }, [1]), false, 'numeric key');
  const extraHidden = Object.defineProperty({ host: 'worker-a' }, 'lab', { value: 'claude' });
  assert.equal(policy.exact(extraHidden, ['host']), false, 'extra non-enumerable key');
  assert.equal(policy.exact({ host: 'worker-a', [Symbol('lab')]: 'claude' }, ['host']), false, 'extra symbol key');
});

test('exact and own never call a getter or read a hidden property', () => {
  const get = counted(() => 'worker-a');
  const accessor = withGetter({}, 'host', get);
  const hidden = Object.defineProperty({}, 'host', { value: 'worker-a' });
  for (const value of [accessor, hidden]) {
    assert.equal(policy.exact(value, ['host']), false);
    assert.equal(policy.own(value, 'host'), undefined);
  }
  assert.equal(get.calls, 0);
});

test('bounded accepts only arrays up to the limit', () => {
  assert.equal(policy.bounded([], 0), true);
  assert.equal(policy.bounded([1, 2], 2), true);
  assert.equal(policy.bounded([1, 2, 3], 2), false);
  for (const value of ['ab', { length: 1 }, new Set(), null, undefined]) assert.equal(policy.bounded(value, 2), false);
  for (const max of [null, undefined, -1, NaN, 1.5, Infinity, '1']) {
    assert.equal(policy.bounded([], max), false, String(max));
  }
});

test('bounded rejects altered arrays without calling a getter', () => {
  const get = counted(() => { throw new Error('getter called'); });
  for (const [reason, list] of alteredLists(['a'], get)) assert.equal(policy.bounded(list, 1), false, reason);
  assert.equal(get.calls, 0);
});
