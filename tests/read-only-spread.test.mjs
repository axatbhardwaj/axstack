import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { pacePools } from '../runtime/allocation/quota-pace.mjs';
import * as policy from '../runtime/fleet/capacity-policy.mjs';
import * as fleetCapacity from '../runtime/fleet/placement-capacity.mjs';
import { modelFamily as fleetModelFamily } from '../runtime/fleet/placement-identity.mjs';
import { rankHosts, rankPlacement } from '../runtime/fleet/ranking.mjs';
import { acquireAdmissionLock, planReadOnlySpread, ReadOnlyViolationError, releaseAdmissionLock,
  scheduleReadOnlySpread, validateReadOnlyRequest } from '../runtime/fleet/read-only-spread.mjs';
import { STOPPED_STATUSES } from '../runtime/ready-idle.mjs';
import { modelFamily as reserveModelFamily } from '../runtime/reserve/model-binding.mjs';
import * as reserve from '../runtime/reserve/placement-capacity.mjs';
import { openHolds } from './fleet-holds.test.mjs';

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
    holds: openHolds(['fixture', 'compute'], 'fixture'),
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

const NOW = Date.parse('2026-01-01T00:00:00.000Z');
const CLI = fileURLToPath(new URL('../runtime/fleet/read-only-spread.mjs', import.meta.url));
const GIB = 1024 ** 3;
const iso = (ms) => new Date(ms).toISOString();
const scouts = (total, ...labs) => Array.from({ length: total }, (_, index) => (
  { role: 'axstack-scout', lab: labs[index % labs.length] ?? 'claude' }));

const holdsCache = new Map([['worker-a'], ['worker-a', 'worker-b']].map((hosts) => [hosts.join(','), openHolds(hosts)]));
const holdsFor = (names) => holdsCache.get(names.join(',')) ?? holdsCache.set(names.join(','), openHolds(names)).get(names.join(','));
// Every row comes from the real ranker, so that a changed report shape fails here.
function fleetReport(hosts, { at = NOW, startedAt = at, maxLoad = 0.8, minMemGib = 2, ...limits } = {}) {
  const names = Object.keys(hosts);
  const samples = Object.fromEntries(names.map((name) => {
    const { load = 0.1, cpus = 16, mem = 16, ok = true } = hosts[name];
    return [name, { ok, probe: 'ssh', error: 'fixture', cpus, load: Array(3).fill(load * cpus),
      memTotalBytes: 32 * GIB, memAvailableBytes: mem * GIB, diskIops: 0, ioPsi: [0, 0, 0] }];
  }));
  const loadCaps = Object.fromEntries(names.filter((name) => hosts[name].cap).map((name) => [name, hosts[name].cap]));
  const ranked = rankHosts({ manifest: names.map((hostname) => ({ hostname, role: 'worker' })),
    pool: names.filter((name) => hosts[name].inPool !== false), samples, maxLoad, minMemGib, loadCaps,
    holds: holdsFor(names), ...limits });
  return { startedAt: iso(startedAt), generatedAt: iso(at), ...ranked };
}
const quotaPool = (lab, fields = {}) => ({ lab, state: 'ok', knownAccounts: 4, viableAccounts: 4, stale: false,
  hold: null, remaining: 60, oldestCheckedAt: iso(NOW), ...fields });
const quotaStatus = (pools = {}, { at = NOW, holds = {} } = {}) => ({ now: iso(at), holds,
  pools: Object.fromEntries(['claude', 'openai', 'google'].map((lab) => [lab,
    quotaPool(lab, { oldestCheckedAt: iso(at), ...pools[lab] })])) });
const activeRuns = (runs = [], at = NOW) => ({ observedAt: iso(at), runs });
const inputs = (workers, fields = {}, at = NOW) => ({ request: { workers }, activeRuns: activeRuns([], at),
  fleetReport: fleetReport({ 'worker-a': {}, 'worker-b': {} }, { at }), quotaStatus: quotaStatus({}, { at }),
  ...fields });
const preview = (workers, fields) => planReadOnlySpread(inputs(workers, fields), NOW);
const perHost = ({ assignments }) => Object.fromEntries(Object.entries(
  Object.groupBy(assignments, ({ host }) => host)).map(([host, rows]) => [host, rows.length]));

function scratch(t) {
  const directory = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'axstack-spread-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}
/** A lock path with its own controllable wall and monotonic clocks. */
function fixture(t) {
  const lockPath = join(scratch(t), 'lock');
  const ledgerPath = `${lockPath}.admissions.json`;
  const clock = { wall: NOW, mono: 0n };
  const time = { wallNow: () => clock.wall, monoNow: () => clock.mono };
  const advance = (ms) => { clock.wall += ms; clock.mono += BigInt(ms) * 1_000_000n; };
  const schedule = (given, options) => scheduleReadOnlySpread(given, { lockPath, ...time, ...options });
  const read = () => (fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : null);
  return { lockPath, ledgerPath, clock, time, advance, schedule, read, ledger: () => JSON.parse(read()) };
}
const originalFs = { ...fs };
/** Runs an action around the next matching call of one file system function, as if the process had paused there. */
function pauseAt(t, name, { before = () => {}, after = () => {}, when = () => true }) {
  const original = originalFs[name];
  const restore = () => { fs[name] = original; syncBuiltinESMExports(); };
  fs[name] = (...args) => {
    if (!when(...args)) return original(...args);
    restore();
    before();
    try { return original(...args); } finally { after(); }
  };
  syncBuiltinESMExports();
  t.after(restore);
}

const WRITERS = ['axstack-author', 'axstack-driver', 'axstack-owner', 'axstack-reviewer', 'writer', 'toString', ''];
const VIOLATIONS = [
  ...WRITERS.map((role) => ({ role })),
  { isolation: 'worktree' }, { isolation: null }, { remoteWriters: true }, { remoteWriters: 'false' },
  { purpose: 'implementation' }, { peerReview: 'true' }, { peerReview: false, purpose: 'peer' }, { writable: true },
  { role: 'axstack-reviewer', peerReview: false }, { role: 'axstack-reviewer', purpose: 'research' },
  { role: 'axstack-reviewer', peerReview: true, purpose: 'research' }, { role: 'peer-review', peerReview: false },
];
const MARKER_CONFLICTS = [
  [{ peerReview: false }, { role: 'axstack-reviewer', peerReview: true }],
  [{ purpose: 'research' }, { role: 'axstack-reviewer', purpose: 'peer' }],
  [{ peerReview: true }, { role: 'peer-review', peerReview: false }],
  [{ peerReview: false }, { role: 'peer-review' }],
];

test('writer roles, worktrees and remote writers are rejected in the request and in any worker', () => {
  const scout = { role: 'scout', lab: 'claude' };
  const requests = [
    ...VIOLATIONS.flatMap((fields) => [{ ...fields, workers: [scout] }, { workers: [scout, { ...scout, ...fields }] }]),
    ...MARKER_CONFLICTS.map(([request, worker]) => ({ ...request, workers: [{ lab: 'claude', ...worker }] })),
    { workers: [scout], policy: { remoteWriters: true } },
    { workers: [scout], policy: { waveSize: 16 } }, { workers: [scout], policy: { workerLoadCost: 0 } },
    { workers: [] }, { workers: [{ role: 'scout' }] }, { workers: [{ lab: 'claude' }] },
    { workers: [{ ...scout, id: 'same' }, { ...scout, id: 'same' }] }, {}, null, [],
  ];
  for (const request of requests) {
    assert.throws(() => validateReadOnlyRequest(request), ReadOnlyViolationError, JSON.stringify(request));
  }
});

test('read-only roles pass, and an own-PR reviewer passes only with a peer marker', () => {
  const allowed = ['axstack-scout', 'axstack-elder', 'axstack-council', 'scout', 'elder', 'peer-review', 'research'];
  assert.deepEqual(policy.ALLOWED_READ_ONLY_ROLES, allowed);
  const reviewers = [{ peerReview: true }, { purpose: 'peer' }, { peerReview: true, purpose: 'peer' }]
    .map((markers) => ({ role: 'axstack-reviewer', ...markers }));
  for (const fields of [...allowed.map((role) => ({ role })), ...reviewers]) {
    const request = { isolation: 'shared', remoteWriters: false, workers: [{ lab: 'openai', ...fields }] };
    assert.deepEqual(validateReadOnlyRequest(request).workers, [{ id: 'worker-1', role: fields.role, lab: 'openai' }]);
  }
  const hidden = Object.defineProperty({ purpose: 'peer' }, 'peerReview', { value: false });
  assert.equal(policy.isReadOnlyRole('axstack-reviewer', hidden), false);
});

test('requests refuse proxies, getters, hidden keys and altered lists without running them', () => {
  const get = counted(() => 'shared');
  const scout = { role: 'scout', lab: 'claude' };
  const trapped = (target) => new Proxy(target, { get: () => get(), ownKeys: () => get() });
  const requests = [
    trapped({ workers: [scout] }), { workers: trapped([scout]) }, { workers: [trapped(scout)] },
    withGetter({ workers: [scout] }, 'isolation', get), { workers: [withGetter({ ...scout }, 'isolation', get)] },
    { workers: [Object.defineProperty({ ...scout }, 'isolation', { value: 'worktree' })] },
    { workers: [{ ...scout, [Symbol('writer')]: true }] }, { workers: [scout, , scout] },
    { workers: [scout], policy: { hostPriority: withIncludes(['worker-a'], () => true) } },
  ];
  for (const [index, request] of requests.entries()) {
    assert.throws(() => validateReadOnlyRequest(request), ReadOnlyViolationError, `request ${index}`);
  }
  assert.equal(get.calls, 0);
});

test('changing one validated policy does not change the defaults of the next request', () => {
  const validate = () => validateReadOnlyRequest({ workers: scouts(1) }).policy;
  const first = validate();
  first.overflowHosts.push('worker-a');
  first.hostWorkerCaps['worker-a'] = 0;
  const { overflowHosts, hostWorkerCaps } = structuredClone(validate());
  // Undo the change, so that shared defaults fail only this test.
  first.overflowHosts.pop();
  delete first.hostWorkerCaps['worker-a'];
  assert.deepEqual([overflowHosts, hostWorkerCaps], [[], {}]);
});

test('pool ceilings follow account count and state, and a caller may only tighten them', () => {
  const ceiling = (fields, cap) => policy.poolConcurrencyCeiling(quotaPool('claude', fields), cap);
  const cases = [
    [2, { viableAccounts: 1 }], [1, { viableAccounts: 1, state: 'behind' }], [4, { viableAccounts: 2 }],
    [2, { viableAccounts: 2, state: 'behind' }], [4, { viableAccounts: 4, state: 'behind' }], [4, {}],
    [0, { hold: iso(NOW) }], [0, { stale: true }], [0, { state: 'throttled' }], [0, { remaining: 0 }],
    [0, { remaining: 101 }], [0, { remaining: null }], [0, { viableAccounts: 0 }], [0, { viableAccounts: 5 }],
    [0, { viableAccounts: 1.5 }],
  ];
  for (const [expected, fields] of cases) assert.equal(ceiling(fields), expected, JSON.stringify(fields));
  assert.deepEqual([1, 9, 0, -1, 1.5, null].map((cap) => ceiling({}, cap)), [1, 4, 0, 0, 0, 0]);
  const get = counted(() => 'ok');
  assert.equal(policy.poolConcurrencyCeiling(withGetter(quotaPool('claude'), 'state', get)), 0);
  assert.equal(get.calls, 0);
  assert.ok(Object.isFrozen(policy.READ_ONLY_SPREAD_POLICY) && Object.isFrozen(policy.ALLOWED_READ_ONLY_ROLES));
});

test('workers fill hosts in configured priority, and overflow hosts only take what is left', () => {
  // A cap of 0.2 leaves room for four workers on 10 CPUs at a load of 0.1.
  const host = { cap: 0.2, cpus: 10 };
  const hosts = { 'control-a': host, 'worker-a': host, 'worker-b': host };
  const spread = (total, limits, request = {}) => perHost(preview([], {
    request: { workers: scouts(total, 'claude', 'openai', 'google'), ...request },
    fleetReport: fleetReport(hosts, limits) }));
  assert.deepEqual(spread(6, { hostPriority: ['worker-b', 'worker-a'] }), { 'worker-b': 4, 'worker-a': 2 });
  assert.deepEqual(spread(6), { 'control-a': 2, 'worker-a': 2, 'worker-b': 2 });
  const overflow = { policy: { hostPriority: ['control-a', 'worker-a'], overflowHosts: ['control-a'] } };
  assert.deepEqual(spread(8, {}, overflow), { 'worker-a': 4, 'worker-b': 4 });
  assert.deepEqual(spread(10, {}, overflow), { 'worker-a': 4, 'worker-b': 4, 'control-a': 2 });
});

test('host preference is a consistent order, so a host equals itself', () => {
  const host = { host: 'worker-a', overflow: false, rank: 0, load: 0.1, loadCap: 0.8, memGib: 16 };
  const other = { ...host, host: 'worker-b' };
  const order = [policy.preferHost(host, host), policy.preferHost(host, other), policy.preferHost(other, host)];
  assert.deepEqual(order, [0, -1, 1]);
});

test('load, ceiling, memory and worker caps bound each host', () => {
  const admitted = (host, { limits, policy: rules, runs = [] } = {}) => preview([], {
    request: { workers: scouts(12, 'claude', 'openai', 'google'), policy: rules }, activeRuns: activeRuns(runs),
    fleetReport: fleetReport({ 'worker-a': host }, limits) }).immediateCount;
  assert.equal(admitted({ cap: 0.5, load: 0.25, cpus: 4 }), 4);
  assert.equal(admitted({ cap: 0.5, load: 0.3, cpus: 4 }), 3);
  assert.equal(admitted({ cap: 0.5, load: 0.5, cpus: 4 }), 0);
  assert.equal(admitted({ load: 0.25, cpus: 4 }, { limits: { maxLoad: 0.5 } }), 4);
  // A 0.5 ceiling doubles the reported pressure, so each worker also counts double.
  assert.equal(admitted({ load: 0.2, cpus: 4, mem: 30 }, { limits: { hostCeilings: { 'worker-a': 0.5 } } }), 3);
  assert.equal(admitted({ mem: 2.5 }), 2);
  assert.equal(admitted({}, { policy: { hostWorkerCaps: { 'worker-a': 3 } } }), 3);
  assert.equal(admitted({}, { policy: { hostWorkerCaps: { 'worker-a': 3 } },
    runs: [{ host: 'worker-a', lab: 'claude', status: 'running' }] }), 2);
});

test('assignments report the projected load, utilization and free memory', () => {
  const report = fleetReport({ 'worker-a': { load: 0.25, cpus: 4, cap: 0.5 } });
  const { assignments } = preview(scouts(2), { fleetReport: report });
  assert.deepEqual(assignments.map(({ projectedLoad, utilization, usableMemGib }) =>
    [projectedLoad, utilization, usableMemGib]), [[0.3125, 0.625, 15.75], [0.375, 0.75, 15.5]]);
});

test('a host at its load or memory limit takes no worker, however small', () => {
  const [row] = fleetReport({ 'worker-a': {} }).hosts;
  const tiny = { workers: scouts(1), policy: { workerLoadCost: 1e-12, workerMemGib: 1e-12 } };
  const plan = (fields) => preview([], { request: tiny,
    fleetReport: { ...fleetReport({ 'worker-a': {} }), hosts: [{ ...row, ...fields }] } }).action;
  assert.deepEqual([plan({}), plan({ pressure: 0.8 }), plan({ usableMemGib: 2 })], ['pick', 'hold', 'hold']);
});

test('rounding room follows the size of the limit, so a tiny limit stays strict', () => {
  const tiny = fleetReport({ 'worker-a': { load: 0, cpus: 4 } }, { maxLoad: 1e-12 });
  const request = { workers: scouts(1), policy: { workerLoadCost: 4e-9 } };
  assert.equal(preview([], { request, fleetReport: tiny }).action, 'hold');
  const host = { runs: 0, cap: 1, cores: 1, load: 0.1, loadCap: 0.3, memGib: 0.3, minMemGib: 0.1 };
  const worker = { workerLoadCost: 0.2, workerMemGib: 0.2 };
  const fits = (fields) => policy.addWorker({ ...host, ...fields }, worker) !== undefined;
  // In binary, 0.1 + 0.2 is just above 0.3 and 0.3 - 0.2 is just below 0.1.
  assert.deepEqual([fits({}), fits({ load: 0.1001 }), fits({ memGib: 0.2999 })], [true, false, false]);
  assert.equal(fits({ memGib: 0.2 + 1e-12, minMemGib: 1e-11 }), false);
});

test('ineligible, held, unreachable and overloaded hosts receive no worker', () => {
  const report = fleetReport({ 'worker-a': {}, 'worker-b': { inPool: false }, 'worker-c': { ok: false },
    'worker-d': { load: 0.9 }, 'worker-e': {}, 'worker-f': {} });
  const altered = { 'worker-e': { eligible: false }, 'worker-f': { hold: { kind: 'full' } } };
  const hosts = report.hosts.map((row) => ({ ...row, ...altered[row.host] }));
  assert.deepEqual(perHost(preview(scouts(4), { fleetReport: { ...report, hosts } })), { 'worker-a': 4 });
  const none = preview(scouts(4), { fleetReport: { ...report, recommendation: null } });
  assert.deepEqual([none.action, none.assignments], ['hold', []]);
});

test('a fleet report that omits or contradicts a limit holds', () => {
  const report = fleetReport({ 'worker-a': { cap: 0.5 } });
  const { thresholds, hosts: [row] } = report;
  const altered = Object.keys(thresholds).map((key) => {
    const { [key]: _, ...rest } = thresholds;
    return [`thresholds without ${key}`, { thresholds: rest }];
  });
  altered.push(
    ['no thresholds', { thresholds: undefined }],
    ['row without its cap', { hosts: [{ ...row, loadCap: null }] }],
    ['cap missing from thresholds', { thresholds: { ...thresholds, loadCaps: {} } }],
    ['cap for an unreported host', { thresholds: { ...thresholds, loadCaps: { 'worker-a': 0.5, 'worker-z': 1 } } }],
    ['looser ceiling', { hosts: [{ ...row, ceiling: 1.5 }] }],
    ['duplicate host', { hosts: [row, row] }],
    ['fractional CPUs', { hosts: [{ ...row, cpus: 2.5 }] }],
    ['no recommendation field', { recommendation: undefined }],
    ['no start time', { startedAt: undefined }],
    ['start after the report', { startedAt: iso(NOW - 10), generatedAt: iso(NOW - 20) }],
  );
  assert.equal(preview(scouts(1), { fleetReport: report }).action, 'pick');
  for (const [reason, fields] of altered) {
    const plan = preview(scouts(1), { fleetReport: { ...report, ...fields } });
    assert.deepEqual([plan.action, plan.assignments], ['hold', []], reason);
  }
});

test('a recommendation that is incomplete or contradicts the host rows holds', () => {
  const report = fleetReport({ 'worker-a': {}, 'worker-b': { inPool: false }, 'worker-c': { ok: false },
    'worker-d': { load: 0.9 } });
  const full = fleetReport({ 'worker-a': { load: 0.9 } });
  const reason = 'rank 1';
  const contradictions = [
    [report, { recommendation: {} }], [report, { recommendation: { host: 'worker-a' } }],
    [report, { recommendation: { host: 'worker-a', reason: ' ' } }], [report, { recommendation: 'worker-a' }],
    ...['absent', 'worker-b', 'worker-c', 'worker-d'].map((host) => [report, { recommendation: { host, reason } }]),
    [report, { noHeadroom: 'no headroom' }], [report, { recommendation: null, noHeadroom: 'no headroom' }],
    [report, { recommendation: null }], [report, { noHeadroom: undefined }],
    [full, { noHeadroom: null }], [full, { noHeadroom: '' }], [full, { recommendation: { host: 'worker-a', reason } }],
  ];
  for (const [base, fields] of contradictions) {
    const plan = preview(scouts(1), { fleetReport: { ...base, ...fields } });
    assert.deepEqual([plan.action, plan.reason], ['hold', 'fleet recommendation contradicts its hosts'],
      JSON.stringify(fields));
  }
  assert.equal(preview(scouts(1), { fleetReport: report }).action, 'pick');
  assert.equal(preview(scouts(1), { fleetReport: full }).reason, 'no free host or pool capacity');
});

test('a recommended host that is held or outside the pool holds before any lock', async (t) => {
  const { schedule, lockPath } = fixture(t);
  const report = fleetReport({ 'worker-a': {}, 'worker-b': {} });
  const altered = (fields) => report.hosts.map((row) => (
    row.host === report.recommendation.host ? { ...row, ...fields } : row));
  for (const fields of [{ inPool: false }, { hold: { kind: 'full' } }]) {
    const plan = await schedule(inputs(scouts(1), { fleetReport: { ...report, hosts: altered(fields) } }),
      { lockPath: join(`${lockPath}-parent`, 'lock') });
    assert.equal(plan.reason, 'fleet recommendation contradicts its hosts', JSON.stringify(fields));
    assert.equal(fs.existsSync(`${lockPath}-parent`), false);
  }
  const hosts = report.hosts.map((row) => ({ ...row, hold: { kind: 'full' } }));
  const full = { ...report, hosts, recommendation: null, noHeadroom: 'every host is held' };
  assert.equal(preview(scouts(1), { fleetReport: full }).reason, 'no free host or pool capacity');
});

test('the earlier of two fleet start times counts, and each must be valid', () => {
  const plan = (startedAt, flag) => preview(scouts(1), { fleetStartedAt: flag,
    fleetReport: fleetReport({ 'worker-a': {} }, { startedAt }) }).action;
  assert.equal(plan(NOW, NOW - 120_000), 'pick');
  assert.equal(plan(NOW, NOW - 120_001), 'hold');
  assert.equal(plan(NOW - 120_001, NOW), 'hold');
  assert.equal(plan(NOW, NOW + 1), 'hold');
});

test('active and terminal runs count correctly, and an incomplete scan holds', () => {
  const run = (status) => ({ host: 'worker-z', lab: 'claude', status });
  const headroom = (runs) => preview(scouts(9), { activeRuns: activeRuns(runs) }).poolHeadroom.claude;
  assert.equal(headroom([run('running'), run('queued'), run(undefined)]), 1);
  assert.equal(headroom([run('completed'), run('idle')]), 4);
  const scan = activeRuns([]);
  const incomplete = [
    undefined, {}, { observedAt: iso(NOW) }, { ...scan, truncated: true }, { ...scan, hasMore: true },
    { ...scan, nextCursor: 'next' }, { ...scan, complete: false }, { ...scan, partial: true },
    { ...scan, runs: [run('unheard-of')] }, { ...scan, runs: [{ host: 'worker-a' }] }, { ...scan, runs: [,] },
    { ...scan, runs: Array(6401).fill(run('idle')) }, activeRuns([], NOW + 1), activeRuns([], NOW - 120_001),
  ];
  for (const [index, given] of incomplete.entries()) {
    assert.equal(preview(scouts(1), { activeRuns: given }).action, 'hold', `scan ${index}`);
  }
  const complete = { ...scan, truncated: false, hasMore: false, nextCursor: null, complete: true };
  assert.equal(preview(scouts(1), { activeRuns: complete }).action, 'pick');
});

test('direct scan, pool and ledger checks refuse getters without calling them', () => {
  const get = counted(() => 'claude');
  const [scan, run] = [activeRuns([]), { host: 'worker-a', lab: 'claude', status: 'running' }];
  const complete = (given) => policy.isCompleteScan(given, policy.validPlacementHost);
  assert.deepEqual([complete({ ...scan, runs: [run] }), complete({ runs: [] })], [true, false]);
  for (const key of Object.keys(run)) {
    assert.equal(complete({ ...scan, runs: [withGetter({ ...run }, key, get)] }), false, key);
  }
  assert.equal(complete(withGetter({ ...scan }, 'truncated', get)), false);
  for (const key of ['lab', ...Object.keys(policy.POOL_FIELDS)]) {
    assert.equal(policy.isPoolReading(withGetter(quotaPool('claude'), key, get), 'claude'), false, key);
  }
  const floors = { value: [0, 0, 0, 0, NOW], enumerable: true };
  const ledger = (key, field) => policy.isLedger({ ...policy.NEW_LEDGER,
    quotaFloors: Object.defineProperty({}, key, field) }, policy.validPlacementHost);
  assert.deepEqual([ledger('claude', floors), ledger('claude', { get, enumerable: true }),
    ledger('claude', { ...floors, enumerable: false }), ledger(Symbol('claude'), floors)], [true, false, false, false]);
  assert.equal(get.calls, 0);
});

test('a scan at the first valid millisecond is a time, not a missing value', () => {
  const given = inputs(scouts(1), { activeRuns: { observedAt: 0, runs: [] } }, 0);
  assert.equal(planReadOnlySpread(given, 0).action, 'pick');
});

test('single-account and shared pools cap a wave, and the rest is deferred', () => {
  const total = (fields) => preview(scouts(9), { quotaStatus: quotaStatus({ claude: fields }) }).immediateCount;
  assert.equal(total({ viableAccounts: 1 }), 2);
  assert.equal(total({ viableAccounts: 1, state: 'behind' }), 1);
  assert.equal(total({}), 4);
  const workers = scouts(20, 'claude', 'openai', 'google');
  const wave = preview(workers);
  assert.deepEqual([wave.immediateCount, wave.deferredCount, wave.subBatched], [12, 8, true]);
  assert.deepEqual(wave.deferred, workers.map((_, index) => `worker-${index + 1}`).slice(12));
  const request = { workers, policy: { waveSize: 5, poolCeilings: { claude: 1 } } };
  const smaller = preview(workers, { request }).assignments.map(({ lab }) => lab);
  assert.deepEqual([smaller.length, smaller.filter((lab) => lab === 'claude').length], [5, 1]);
});

test('a blocked pool has no capacity, while a malformed requested pool holds the whole wave', () => {
  const workers = scouts(4, 'claude', 'openai');
  const labs = (status) => [...new Set(preview(workers, { quotaStatus: status }).assignments.map(({ lab }) => lab))];
  const blocked = { state: 'exhausted', viableAccounts: 0, remaining: null, oldestCheckedAt: null };
  assert.deepEqual(labs(quotaStatus({ claude: blocked })), ['openai']);
  assert.deepEqual(labs(quotaStatus({}, { holds: { claude: iso(NOW + 1) } })), ['openai']);
  const malformed = [{ state: 'fine' }, { lab: 'openai' }, { viableAccounts: 9 }, { oldestCheckedAt: null },
    { oldestCheckedAt: iso(NOW + 1) }, { oldestCheckedAt: iso(NOW - 90_001) }, { remaining: '60' }];
  for (const fields of malformed) {
    assert.deepEqual(labs(quotaStatus({ claude: fields })), [], JSON.stringify(fields));
    assert.deepEqual(labs(quotaStatus({ google: fields })), ['claude', 'openai'], 'an unrequested pool is ignored');
  }
  assert.deepEqual(labs(quotaStatus({}, { holds: { claude: 'soon' } })), []);
  const later = quotaStatus({ claude: { oldestCheckedAt: iso(NOW - 5) } }, { at: NOW - 10 });
  assert.deepEqual(labs(later), [], 'a reading cannot be newer than its status');
  // Google readings come from a cache that stays valid for longer than the other two.
  const google = (age) => preview(scouts(1, 'google'), {
    quotaStatus: quotaStatus({ google: { oldestCheckedAt: iso(NOW - age) } }) }).action;
  assert.deepEqual([google(390_000), google(390_001)], ['pick', 'hold']);
});

test('an account count that is not a number holds instead of throwing', () => {
  for (const fields of [{ knownAccounts: {} }, { viableAccounts: {} }]) {
    assert.equal(policy.poolConcurrencyCeiling(quotaPool('claude', fields)), 0);
    assert.equal(preview(scouts(1), { quotaStatus: quotaStatus({ claude: fields }) }).action, 'hold');
  }
});

test('two pool reading times must agree, and the earliest limits the launch window', async (t) => {
  const { schedule, read } = fixture(t);
  const wave = (oldest, checked) => schedule(inputs(scouts(1), { quotaStatus: quotaStatus({
    claude: { oldestCheckedAt: iso(NOW - oldest), checkedAt: iso(NOW - checked) } }) }));
  for (const checked of [1, 89_999]) assert.equal((await wave(0, checked)).action, 'hold', `${checked} ms`);
  assert.equal(read(), null);
  assert.equal((await wave(89_000, 0)).admittedUntil, NOW + 1000);
});

test('real pool pacing output drives the pool limits', () => {
  const account = (driver, id, usedPercent) => ({ id, driver, attempt: { ok: true }, usageLimits: {
    checkedAt: iso(NOW), windows: [
      { kind: 'session', usedPercent: 0, windowDurationMins: 300, resetsAt: iso(NOW + 3_600_000) },
      { kind: 'weekly', usedPercent, windowDurationMins: 10_080, resetsAt: iso(NOW + 3.5 * 86_400_000) },
    ] } });
  const accounts = [account('claudeAgent', 'first', 10), account('codex', 'second', 100)];
  const pools = pacePools(accounts, { now: NOW, readingClock: true });
  const plan = preview(scouts(6, 'claude', 'openai'), { quotaStatus: { now: iso(NOW), pools, holds: {} } });
  assert.deepEqual(plan.poolHeadroom, { claude: 2, openai: 0 });
  assert.deepEqual(plan.assignments.map(({ lab }) => lab), ['claude', 'claude']);
});

test('the scheduler refuses a chosen clock and unknown options', async (t) => {
  const { schedule, lockPath, time } = fixture(t);
  await assert.rejects(schedule(inputs(scouts(1)), { now: NOW }), /only accepts/);
  await assert.rejects(schedule(inputs(scouts(1)), { ttl: 1 }), /only accepts/);
  const hidden = (key) => Object.defineProperty({ lockPath, ...time }, key, { value: 0 });
  for (const options of [hidden('now'), hidden('ttl'), hidden('waitMs'), hidden(Symbol('now')),
    { lockPath, ...time, now: undefined }]) {
    await assert.rejects(scheduleReadOnlySpread(inputs(scouts(1)), options), /only accepts/);
  }
  await assert.rejects(schedule(inputs(scouts(1)), { wallNow: () => 1.5 }), /clock/);
  await assert.rejects(schedule(inputs(scouts(1)), { monoNow: () => 1 }), /clock/);
  await assert.rejects(schedule({ ...inputs(scouts(1)), admissions: [] }), /only accepts/);
  await assert.rejects(schedule(inputs([{ role: 'writer', lab: 'claude' }])), ReadOnlyViolationError);
  assert.equal(fs.existsSync(lockPath), false);
});

test('an admission records its workers, and the next wave counts them until newer scans start', async (t) => {
  const { schedule, ledger, advance, lockPath, ledgerPath } = fixture(t);
  const first = await schedule(inputs(scouts(3)));
  assert.deepEqual([first.action, first.admitted, first.immediateCount], ['pick', true, 3]);
  assert.deepEqual([first.grantsAuthority, first.remoteWriters, first.admittedUntil], [false, false, NOW + 30_000]);
  assert.deepEqual(ledger().admissions[0],
    { host: 'worker-a', lab: 'claude', loadCost: 0.25, memCost: 0.25, expiresAt: NOW + 30_000 });
  assert.equal(fs.statSync(ledgerPath).mode & 0o777, 0o600);
  assert.equal(fs.existsSync(lockPath), false);
  assert.equal((await schedule(inputs(scouts(3)))).immediateCount, 1);
  advance(29_999);
  assert.equal((await schedule(inputs(scouts(3), {}, NOW + 29_999))).action, 'hold');
  advance(1);
  const later = await schedule(inputs(scouts(3), {}, NOW + 30_000));
  assert.deepEqual([later.immediateCount, ledger().admissions.length], [3, 3]);
});

test('pending admissions also use host load, memory and worker caps', async (t) => {
  const { schedule } = fixture(t);
  const report = fleetReport({ 'worker-a': { cap: 0.5, load: 0.25, cpus: 4 } });
  const wave = (lab) => schedule(inputs(scouts(3, lab), { fleetReport: report }));
  assert.deepEqual([(await wave('claude')).immediateCount, (await wave('openai')).immediateCount], [3, 1]);
  assert.equal((await wave('google')).action, 'hold');
});

test('evidence from the future stays held through a lock wait and writes nothing', async (t) => {
  const { schedule, read, advance, lockPath } = fixture(t);
  const future = [
    { activeRuns: activeRuns([], NOW + 5) }, { quotaStatus: quotaStatus({}, { at: NOW + 5 }) },
    { fleetReport: fleetReport({ 'worker-a': {} }, { at: NOW + 5 }) },
  ];
  for (const fields of future) {
    pauseAt(t, 'mkdirSync', { after: () => advance(1000) });
    assert.equal((await schedule(inputs(scouts(1), fields))).action, 'hold');
  }
  assert.deepEqual([read(), fs.existsSync(lockPath)], [null, false]);
});

test('evidence that expires during a lock wait holds and writes nothing', async (t) => {
  const { schedule, read, advance, lockPath } = fixture(t);
  const at = NOW - 89_000;
  pauseAt(t, 'mkdirSync', { when: (path) => path === lockPath, after: () => advance(1000) });
  const plan = await schedule(inputs(scouts(1), { quotaStatus: quotaStatus({}, { at }) }));
  assert.deepEqual([plan.action, read()], ['hold', null]);
});

test('the launch window never outlives the evidence', async (t) => {
  const { schedule, ledger } = fixture(t);
  const plan = await schedule(inputs(scouts(1), { quotaStatus: quotaStatus({}, { at: NOW - 89_000 }) }));
  assert.deepEqual([plan.admittedUntil, ledger().admissions[0].expiresAt], [NOW + 1000, NOW + 1000]);
  const other = fixture(t);
  const early = await other.schedule(inputs(scouts(1), { fleetStartedAt: NOW - 119_000 }));
  assert.deepEqual([early.admittedUntil, other.ledger().fleetFloor], [NOW + 1000, NOW - 119_000]);
});

test('time spent waiting for the lock ages the evidence and moves the launch window', async (t) => {
  const { schedule, ledger, advance, lockPath } = fixture(t);
  pauseAt(t, 'mkdirSync', { when: (path) => path === lockPath, after: () => advance(2000) });
  const plan = await schedule(inputs(scouts(1)));
  assert.deepEqual([plan.admittedUntil, ledger().admissions[0].expiresAt], [NOW + 32_000, NOW + 32_000]);
});

test('wall clock steps never stretch the launch window', async (t) => {
  // Each offset applies from one file system step on, while monotonic time stands still.
  const cases = [
    ['backward', [['writeFileSync', -5000]], {}, NOW + 25_000],
    ['forward, then backward', [['writeFileSync', 9000], ['renameSync', 0]], {}, NOW + 21_000],
    ['backward with 1 s of evidence', [['writeFileSync', -5000]], { fleetStartedAt: NOW - 119_000 }, NOW - 4000],
  ];
  for (const [reason, steps, fields, expected] of cases) {
    const { schedule, clock } = fixture(t);
    for (const [name, offset] of steps) pauseAt(t, name, { after: () => { clock.wall = NOW + offset; } });
    assert.equal((await schedule(inputs(scouts(1), fields))).admittedUntil, expected, reason);
  }
});

test('less than one whole millisecond of launch window holds', async (t) => {
  for (const [spent, action] of [[29_999_000_000n, 'pick'], [29_999_000_010n, 'hold']]) {
    const { schedule, clock, read } = fixture(t);
    pauseAt(t, 'writeFileSync', { after: () => { clock.mono += spent; } });
    const plan = await schedule(inputs(scouts(1)), { staleMs: 60_000 });
    assert.deepEqual([plan.action, read() !== null], [action, action === 'pick']);
  }
});

test('a release that outlasts the launch window holds but keeps the reservation', async (t) => {
  const { schedule, ledger, advance } = fixture(t);
  pauseAt(t, 'renameSync', { after: () => advance(30_000) });
  const plan = await schedule(inputs(scouts(2)));
  assert.deepEqual([plan.action, plan.admitted, plan.assignments], ['hold', false, []]);
  assert.equal(ledger().admissions.length, 2);
});

test('older scans or account readings hold and change nothing', async (t) => {
  const { schedule, read, advance } = fixture(t);
  assert.equal((await schedule(inputs(scouts(1)))).action, 'pick');
  const recorded = read();
  advance(10);
  const at = NOW + 10;
  const replays = [
    { activeRuns: activeRuns([], NOW - 1) }, { quotaStatus: quotaStatus({}, { at: NOW - 1 }) },
    { fleetReport: fleetReport({ 'worker-a': {} }, { at, startedAt: NOW - 1 }) },
    { quotaStatus: quotaStatus({ claude: { oldestCheckedAt: iso(NOW - 1) } }, { at }) },
  ];
  for (const [index, fields] of replays.entries()) {
    assert.equal((await schedule(inputs(scouts(1), fields, at))).action, 'hold', `replay ${index}`);
    assert.equal(read(), recorded, `replay ${index}`);
  }
});

test('a replayed wave still records a newly exhausted pool, which blocks its older readings', async (t) => {
  const { schedule, ledger, advance } = fixture(t);
  await schedule(inputs(scouts(1, 'claude')));
  const before = ledger();
  advance(20);
  const exhausted = { state: 'exhausted', viableAccounts: 0, remaining: null };
  const mixed = quotaStatus({ claude: { oldestCheckedAt: iso(NOW - 1) }, openai: exhausted }, { at: NOW + 20 });
  const held = await schedule(inputs(scouts(2, 'claude', 'openai'), { quotaStatus: mixed }, NOW + 20));
  assert.equal(held.action, 'hold');
  assert.deepEqual(ledger(), { ...before,
    quotaFloors: { ...before.quotaFloors, openai: [NOW + 20, 0, 0, 0, 0] } });
  const openai = (checkedAt) => schedule(inputs(scouts(1, 'openai'), {
    quotaStatus: quotaStatus({ openai: { oldestCheckedAt: iso(checkedAt) } }, { at: NOW + 30 }) }, NOW + 30));
  advance(10);
  assert.equal((await openai(NOW + 19)).action, 'hold');
  assert.equal((await openai(NOW + 20)).action, 'pick');
});

test('an expired or future reading of a blocked pool holds and changes nothing', async (t) => {
  const { schedule, read, advance } = fixture(t);
  const exhausted = { state: 'exhausted', viableAccounts: 0, remaining: null };
  const wave = (claude, { at = NOW, runsAt = at, holds } = {}) => schedule(inputs(scouts(2, 'claude', 'openai'), {
    activeRuns: activeRuns([], runsAt), quotaStatus: quotaStatus({ claude }, { at, holds }) }, at));
  assert.equal((await schedule(inputs(scouts(1, 'openai')))).action, 'pick');
  const recorded = read();
  advance(100_000);
  const at = NOW + 100_000;
  const aged = (age) => ({ ...exhausted, oldestCheckedAt: iso(at - age) });
  const held = { oldestCheckedAt: iso(at - 90_001) };
  for (const [fields, options] of [[aged(90_001)], [aged(90_001), { runsAt: NOW - 1 }], [aged(-1)],
    [{ ...exhausted, oldestCheckedAt: null, checkedAt: held.oldestCheckedAt }],
    [held, { holds: { claude: iso(at + 1) } }]]) {
    const plan = await wave(fields, { at, ...options });
    assert.deepEqual([plan.action, plan.assignments, read()], ['hold', [], recorded], JSON.stringify(fields));
  }
  for (const fields of [aged(90_000), { ...exhausted, oldestCheckedAt: null },
    { ...exhausted, oldestCheckedAt: undefined }]) {
    const other = fixture(t);
    other.advance(100_000);
    const plan = await other.schedule(inputs(scouts(2, 'claude', 'openai'), {
      quotaStatus: quotaStatus({ claude: fields }, { at }) }, at), { admissionTtlMs: 1 });
    assert.deepEqual(plan.assignments.map(({ lab }) => lab), ['openai'], JSON.stringify(fields));
    assert.equal(other.ledger().quotaFloors.claude[0], at);
  }
});

test('a lower ceiling persists, so an older reading cannot restore the higher one', async (t) => {
  for (const [lower, index] of [[{ state: 'behind', viableAccounts: 2 }, 2], [{ viableAccounts: 1 }, 2],
    [{ state: 'behind', viableAccounts: 1 }, 1]]) {
    const { schedule, ledger, advance } = fixture(t);
    const wave = (fields, at) => schedule(inputs(scouts(1), {
      quotaStatus: quotaStatus({ claude: { oldestCheckedAt: iso(NOW - 5), ...fields } }, { at }) }, at));
    assert.equal((await wave(lower, NOW)).action, 'pick');
    assert.equal(ledger().quotaFloors.claude[index], NOW);
    advance(10);
    assert.equal((await wave({}, NOW + 10)).action, 'hold', 'an older reading shows a higher ceiling');
    const same = await wave(lower, NOW + 10);
    assert.doesNotMatch(same.reason ?? '', /older/, 'a cached reading at the same ceiling is no replay');
    assert.equal((await wave({ oldestCheckedAt: iso(NOW + 10) }, NOW + 10)).action, 'pick');
  }
});

test('a caller cap or active runs leave no quota floor', async (t) => {
  const { schedule, ledger } = fixture(t);
  const runs = Array(3).fill({ host: 'worker-z', lab: 'claude' });
  const request = { workers: scouts(1), policy: { poolCeilings: { claude: 1 } } };
  const plan = await schedule(inputs(scouts(1), { request, activeRuns: activeRuns(runs) }));
  assert.equal(plan.action, 'hold');
  assert.deepEqual(ledger().quotaFloors, { claude: [0, 0, 0, 0, NOW] });
});

test('malformed evidence or an unsafe ledger is never overwritten', async (t) => {
  const { schedule, read, ledgerPath } = fixture(t);
  const malformed = quotaStatus({ claude: { state: 'fine' }, openai: { state: 'exhausted', viableAccounts: 0 } });
  assert.equal((await schedule(inputs(scouts(2, 'claude', 'openai'), { quotaStatus: malformed }))).action, 'hold');
  assert.equal(read(), null);
  await schedule(inputs(scouts(1)));
  const recorded = read();
  const damaged = ['', '{}', recorded.replace('{', '{"activeFloor":0,'), recorded.replace('"claude"', '"unknown"'),
    `${recorded}${' '.repeat(1024 * 1024)}`];
  for (const text of damaged) {
    fs.writeFileSync(ledgerPath, text);
    assert.equal((await schedule(inputs(scouts(1)))).action, 'hold');
    assert.equal(read(), text);
  }
  fs.writeFileSync(ledgerPath, recorded);
  fs.chmodSync(ledgerPath, 0o644);
  assert.equal((await schedule(inputs(scouts(1)))).action, 'hold', 'readable by others');
  fs.renameSync(ledgerPath, `${ledgerPath}.moved`);
  fs.symlinkSync(`${ledgerPath}.moved`, ledgerPath);
  assert.equal((await schedule(inputs(scouts(1)))).action, 'hold', 'symbolic link');
});

test('a ledger with a time in any other form than whole milliseconds holds and stays unchanged', async (t) => {
  const { schedule, read, ledger, ledgerPath } = fixture(t);
  assert.equal((await schedule(inputs(scouts(4)))).immediateCount, 4);
  const recorded = ledger();
  const [row] = recorded.admissions;
  const beyond = 253_402_300_800_000;
  const altered = [
    ...[iso(row.expiresAt), `${row.expiresAt}`, beyond, row.expiresAt + 0.5].map((expiresAt) => (
      { admissions: recorded.admissions.map((admission) => ({ ...admission, expiresAt })) })),
    ...['activeFloor', 'fleetFloor', 'quotaFloor'].flatMap((key) => [{ [key]: iso(NOW) }, { [key]: beyond }]),
    ...[iso(NOW), beyond].map((floor) => ({ quotaFloors: { claude: [0, 0, 0, 0, floor] } })),
  ];
  for (const fields of altered) {
    const text = JSON.stringify({ ...recorded, ...fields });
    fs.writeFileSync(ledgerPath, text);
    const plan = await schedule(inputs(scouts(4)));
    assert.deepEqual([plan.reason, read()], ['admissions file is malformed or unsafe', text], JSON.stringify(fields));
  }
});

test('a ledger that arrives in short reads is read to its end', async (t) => {
  const { schedule } = fixture(t);
  assert.equal((await schedule(inputs(scouts(3)))).immediateCount, 3);
  t.after(() => { fs.readSync = originalFs.readSync; syncBuiltinESMExports(); });
  fs.readSync = (fd, buffer, offset = 0, length = buffer.length - offset, position = null) => (
    originalFs.readSync(fd, buffer, offset, Math.min(length, 100), position));
  syncBuiltinESMExports();
  assert.equal((await schedule(inputs(scouts(3)))).immediateCount, 1);
});

test('the lock needs a private directory without links', async (t) => {
  const directory = scratch(t);
  fs.mkdirSync(join(directory, 'open'));
  fs.chmodSync(join(directory, 'open'), 0o755);
  fs.mkdirSync(join(directory, 'real'), { mode: 0o700 });
  fs.symlinkSync(join(directory, 'real'), join(directory, 'link'));
  fs.writeFileSync(join(directory, 'file'), '');
  for (const path of ['/', '', join(directory, 'open/lock'), join(directory, 'link/lock'),
    join(directory, 'link/new/lock'), join(directory, 'link'), join(directory, 'file')]) {
    await assert.rejects(acquireAdmissionLock(path, { waitMs: 0 }), /private directory/, path);
  }
  assert.deepEqual(fs.readdirSync(join(directory, 'real')), [], 'nothing is made behind a link');
  for (const options of [{ staleMs: 0 }, { waitMs: -1 }, { staleMs: 3_600_001 }, { waitMs: 1.5 }]) {
    await assert.rejects(acquireAdmissionLock(join(directory, 'lock'), options), /must be/);
  }
});

const EXPIRED_CLAIM = `${NOW}-00000000-0000-4000-8000-000000000000.claim`;
/** Makes each named directory with its exact mode, whatever the umask is. Returns a path builder. */
function directories(t, modes) {
  const root = scratch(t);
  for (const [name, mode] of Object.entries(modes)) {
    fs.mkdirSync(join(root, name));
    fs.chmodSync(join(root, name), mode);
  }
  return (...names) => join(root, ...names);
}
const refused = (path) => assert.rejects(acquireAdmissionLock(path, { waitMs: 0 }), /private directory/, path);

test('an ancestor that others can write needs the sticky bit', async (t) => {
  const at = directories(t, { shared: 0o777, group: 0o770, sticky: 0o1777 });
  for (const name of ['shared', 'group']) {
    await refused(at(name, 'new/lock'));
    assert.deepEqual(fs.readdirSync(at(name)), [], name);
  }
  releaseAdmissionLock(await acquireAdmissionLock(at('sticky/new/deep/lock'), { waitMs: 0 }));
  for (const name of ['sticky/new', 'sticky/new/deep']) assert.equal(fs.statSync(at(name)).mode & 0o777, 0o700);
});

test('an ancestor of another user is refused, even with the sticky bit', async (t) => {
  const at = directories(t, { plain: 0o755, sticky: 0o1777, root: 0o755 });
  const owners = { [at('plain')]: 65_534, [at('sticky')]: 65_534, [at('root')]: 0 };
  t.after(() => { fs.lstatSync = originalFs.lstatSync; syncBuiltinESMExports(); });
  fs.lstatSync = (path, options) => {
    const stat = originalFs.lstatSync(path, options);
    return stat && Object.assign(stat, { uid: owners[path] ?? stat.uid });
  };
  syncBuiltinESMExports();
  for (const name of ['plain', 'sticky']) {
    await refused(at(name, 'new/lock'));
    assert.deepEqual(fs.readdirSync(at(name)), [], name);
  }
  releaseAdmissionLock(await acquireAdmissionLock(at('root/new/lock'), { waitMs: 0 }));
});

test('a lock path that is a link or open to others keeps the claims inside', async (t) => {
  const at = directories(t, { victim: 0o700, open: 0o755 });
  for (const name of ['victim', 'open']) fs.writeFileSync(at(name, EXPIRED_CLAIM), '');
  fs.symlinkSync(at('victim'), at('lock'));
  for (const [path, target] of [['lock', 'victim'], ['open', 'open']]) {
    const attempt = await acquireAdmissionLock(at(path), { waitMs: 0 }).catch((error) => error);
    assert.deepEqual(fs.readdirSync(at(target)), [EXPIRED_CLAIM], path);
    assert.match(attempt.message, /private directory/, path);
  }
});

test('a lock path replaced by a link at any step keeps the claims behind the link', async (t) => {
  // The first two steps recover an expired claim. The others make the lock, claim it and read its ledger.
  const steps = [['readdirSync', 'before', true], ['readdirSync', 'after', true], ['mkdirSync', 'before'],
    ['mkdirSync', 'after'], ['openSync', 'after'], ['readdirSync', 'after'], ['openSync', 'before']];
  for (const [name, moment, stale] of steps) {
    const { lockPath, ledgerPath, schedule, time } = fixture(t);
    const [victim, reads] = [`${lockPath}-victim`, name === 'openSync' && moment === 'before'];
    for (const path of stale ? [victim, lockPath] : [victim]) {
      fs.mkdirSync(path, { mode: 0o700 });
      fs.writeFileSync(join(path, EXPIRED_CLAIM), '');
    }
    const when = (path) => (reads ? path === ledgerPath : name === 'mkdirSync' || fs.existsSync(lockPath));
    pauseAt(t, name, { when, [moment]: () => {
      if (fs.existsSync(lockPath)) fs.renameSync(lockPath, `${lockPath}-moved`);
      fs.symlinkSync(victim, lockPath);
    } });
    const run = reads ? schedule(inputs(scouts(1))) : acquireAdmissionLock(lockPath, { waitMs: 1000, ...time });
    await assert.rejects(run, /private directory/, `${name} ${moment}`);
    assert.deepEqual(fs.readdirSync(victim), [EXPIRED_CLAIM], `${name} ${moment}`);
  }
});

test('a parent directory replaced at any step cannot start a second ledger', async (t) => {
  const unusedLedger = JSON.stringify(policy.NEW_LEDGER);
  // Each step has the claims in the other directory's lock, or null for no lock. A held lock makes the first one wait.
  // The parent comes back right after the ledger is opened, so only the opened file shows that swap.
  const steps = [['mkdirSync', 'after', [EXPIRED_CLAIM]], ['mkdirSync', 'after', []], ['mkdirSync', 'before', null],
    ['openSync', 'before', []], ['openSync', 'before', [], 'no ledger'], ['writeFileSync', 'after', []]];
  for (const [name, moment, claims, noLedger] of steps) {
    for (const linked of [true, false]) {
      const at = directories(t, { home: 0o700, other: 0o700 });
      const { schedule, time } = fixture(t);
      const [lockPath, brief] = [at('home/lock'), name === 'openSync'];
      assert.equal((await schedule(inputs(scouts(3)), { lockPath })).immediateCount, 3);
      // The other directory has its own ledger and lock, which must be neither read nor changed.
      if (!noLedger) fs.writeFileSync(at('other/lock.admissions.json'), unusedLedger, { mode: 0o600 });
      if (claims) fs.mkdirSync(at('other/lock'), { mode: 0o700 });
      for (const claim of claims ?? []) fs.writeFileSync(at('other/lock', claim), '');
      if (claims?.length) await acquireAdmissionLock(lockPath, time);
      // An empty lock made just after a swap stays, because it could belong to the other directory's users.
      const expected = new Set(['lock', ...fs.readdirSync(at('other'), { recursive: true })]);
      const swap = () => {
        fs.renameSync(at('home'), at('moved'));
        (linked ? fs.symlinkSync : fs.renameSync)(at('other'), at('home'));
      };
      const restore = () => {
        fs.renameSync(at('home'), at(linked ? 'link' : 'other'));
        fs.renameSync(at('moved'), at('home'));
      };
      const paths = { mkdirSync: lockPath, openSync: `${lockPath}.admissions.json` };
      const when = (path) => path === (paths[name] ?? path);
      pauseAt(t, name, { when, [moment]: swap, ...(brief && { after: restore }) });
      const label = `${name} ${moment} ${claims} ${noLedger} ${linked ? 'link' : 'directory'}`;
      await assert.rejects(schedule(inputs(scouts(1)), { lockPath }), /private directory/, label);
      const [other, own] = brief ? ['other', 'home'] : ['home', 'moved'];
      assert.deepEqual(new Set(fs.readdirSync(at(other), { recursive: true })), expected, label);
      assert.equal(JSON.parse(fs.readFileSync(at(own, 'lock.admissions.json'))).admissions.length, 3, label);
    }
  }
});

test('losing the race for the lock directory leaves the winner its directory', async (t) => {
  const { lockPath, time } = fixture(t);
  // The winner has made the directory but not its claim yet, so the directory is still empty.
  pauseAt(t, 'mkdirSync', { when: (path) => path === lockPath,
    before: () => originalFs.mkdirSync(lockPath, { mode: 0o700 }) });
  await assert.rejects(acquireAdmissionLock(lockPath, { waitMs: 0, ...time }), { code: 'ELOCKTIMEOUT' });
  assert.deepEqual(fs.readdirSync(lockPath), []);
});

test('one holder at a time, and an expired claim is recovered by name', async (t) => {
  const { lockPath, time, advance } = fixture(t);
  const options = { staleMs: 1000, waitMs: 0, ...time };
  const first = await acquireAdmissionLock(lockPath, options);
  assert.equal(fs.readdirSync(lockPath).length, 1);
  await assert.rejects(acquireAdmissionLock(lockPath, options), { code: 'ELOCKTIMEOUT' });
  advance(1000);
  const second = await acquireAdmissionLock(lockPath, options);
  assert.equal(fs.existsSync(first.claimPath), false);
  releaseAdmissionLock(first);
  assert.deepEqual(fs.readdirSync(lockPath).map((name) => join(lockPath, name)), [second.claimPath]);
  releaseAdmissionLock(second);
  assert.equal(fs.existsSync(lockPath), false);
  // An empty directory is what a crash leaves right after mkdir. An unknown file inside is never removed.
  fs.mkdirSync(lockPath, { mode: 0o700 });
  releaseAdmissionLock(await acquireAdmissionLock(lockPath, options));
  fs.mkdirSync(lockPath, { mode: 0o700 });
  fs.writeFileSync(join(lockPath, 'notes'), '');
  await assert.rejects(acquireAdmissionLock(lockPath, options), { code: 'ELOCKTIMEOUT' });
  assert.deepEqual(fs.readdirSync(lockPath), ['notes']);
});

test('a claim with an impossible expiry is recovered, and two claims in one directory hold no lock', async (t) => {
  const { lockPath, time } = fixture(t);
  const options = { waitMs: 0, ...time };
  const claimAt = (expiresAt) => join(lockPath, `${expiresAt}-00000000-0000-4000-8000-000000000000.claim`);
  fs.mkdirSync(lockPath, { mode: 0o700 });
  fs.writeFileSync(claimAt(999_999_999_999_999), '');
  releaseAdmissionLock(await acquireAdmissionLock(lockPath, options));
  pauseAt(t, 'openSync', { before: () => fs.writeFileSync(claimAt(NOW + 1000), '') });
  await assert.rejects(acquireAdmissionLock(lockPath, options), { code: 'ELOCKTIMEOUT' });
  assert.deepEqual(fs.readdirSync(lockPath).map((name) => join(lockPath, name)), [claimAt(NOW + 1000)]);
});

test('a holder whose own claim expired records nothing, even if nobody recovered it', async (t) => {
  const { schedule, advance, read } = fixture(t);
  pauseAt(t, 'writeFileSync', { after: () => advance(15_000) });
  const plan = await schedule(inputs(scouts(1)));
  assert.deepEqual([plan.reason, read()], ['admission lock expired before recording', null]);
});

test('a holder paused past its claim cannot overwrite the ledger of its successor', async (t) => {
  for (const visible of [true, false]) {
    const { schedule, clock, lockPath, read } = fixture(t);
    let successor;
    pauseAt(t, 'renameSync', { before: () => {
      // The successor works on its own later clock. The paused process may not even notice that time has passed.
      const later = { wallNow: () => NOW + 20_000, monoNow: () => 0n };
      if (visible) clock.wall = NOW + 20_000;
      const [claim] = fs.readdirSync(lockPath);
      fs.unlinkSync(join(lockPath, claim));
      fs.rmdirSync(lockPath);
      const wave = inputs(scouts(4, 'openai'), {}, NOW + 20_000);
      successor = scheduleReadOnlySpread(wave, { lockPath, ...later });
    } });
    const paused = await schedule(inputs(scouts(1)));
    assert.deepEqual([paused.action, paused.reason], ['hold', 'admission lock expired before recording']);
    assert.equal((await successor).admitted, true);
    assert.deepEqual(JSON.parse(read()).admissions.map(({ lab }) => lab), Array(4).fill('openai'));
  }
});

/** Runs the command with evidence from the real clock, or with the fixed clock for a preview. */
function command(t, fields = {}, { at = Date.now(), directory = scratch(t) } = {}) {
  const given = inputs(scouts(4), fields, at);
  const files = { request: given.request, 'fleet-report': given.fleetReport, 'quota-file': given.quotaStatus,
    'active-file': given.activeRuns };
  const args = [CLI, '--json'];
  for (const [flag, value] of Object.entries(files)) {
    const path = join(directory, flag);
    if (value !== null) fs.writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    args.push(`--${flag}`, path);
  }
  const env = { PATH: process.env.PATH, HOME: directory };
  const run = (...extra) => spawnSync(process.execPath, [...args, ...extra], { env, encoding: 'utf8' });
  return { directory, args, env, run };
}

test('the command rejects a writer before it reads evidence or makes a lock directory', (t) => {
  for (const fields of [{ role: 'writer' }, { isolation: 'worktree' }, { remoteWriters: true }]) {
    const request = { workers: [{ role: 'scout', lab: 'claude', ...fields }] };
    const { run, directory } = command(t, { request, fleetReport: null, quotaStatus: null, activeRuns: null });
    const { status, stderr, stdout } = run('--lock-dir', join(directory, 'state/lock'));
    assert.deepEqual([status, stdout], [1, '']);
    assert.match(stderr, /read-only violation/);
    assert.deepEqual(fs.readdirSync(directory), ['request']);
  }
});

test('the command previews with a chosen time and documents its exit codes', (t) => {
  const { run, directory } = command(t, {}, { at: NOW });
  const shown = run('--dry-run', '--now', iso(NOW));
  const plan = JSON.parse(shown.stdout);
  assert.deepEqual([shown.status, plan.action, plan.admitted, plan.dryRun], [0, 'pick', false, true]);
  assert.equal(run('--dry-run', '--now', `${NOW - 1}`).status, 2);
  assert.equal(run('--dry-run', '--now', `${NOW}`, '--fleet-started-at', `${NOW + 1}`).status, 2);
  assert.equal(fs.existsSync(join(directory, '.local')), false);
  const help = run('--help');
  assert.equal(help.status, 0);
  assert.match(help.stdout, /Exit codes: 0 .*1 .*2 hold/);
});

test('the command refuses unknown, repeated, empty and misplaced flags', (t) => {
  const { run, directory } = command(t);
  const invalid = [['--unknown'], ['--json'], ['--lock-dir', ''], ['--now', iso(NOW)], ['--dry-run', '--now', 'soon'],
    ['--fleet-started-at', 'soon'], ['--admission-ttl-ms', '0'], ['--lock-stale-ms', '1.5'],
    ['--lock-wait-ms', '300001'], ['--lock-wait-ms', '1', '--lock-wait-ms', '2']];
  for (const flags of invalid) assert.equal(run(...flags).status, 1, flags.join(' '));
  assert.equal(fs.existsSync(join(directory, '.local')), false);
  for (const request of ['{', '{"workers":[],"workers":[]}', '{"workers":[],"\\u0077orkers":[]}']) {
    assert.match(command(t, { request }).run().stderr, /cannot read request/);
  }
});

test('concurrent commands never admit more than the pool allows', async (t) => {
  const { args, env, directory } = command(t);
  const once = () => new Promise((done) => {
    const child = spawn(process.execPath, args, { env });
    let text = '';
    child.stdout.on('data', (chunk) => { text += chunk; });
    child.on('close', (status) => done({ status, plan: JSON.parse(text) }));
  });
  const waves = await Promise.all(Array.from({ length: 6 }, once));
  assert.deepEqual(waves.map(({ status }) => status).sort(), [0, 2, 2, 2, 2, 2]);
  assert.equal(waves.reduce((sum, { plan }) => sum + plan.immediateCount, 0), 4);
  const state = join(directory, '.local/state/axstack/read-only-spread');
  assert.deepEqual(fs.readdirSync(state), ['lock.admissions.json']);
});

test('exported schema and default containers are frozen', () => {
  const frozen = [policy.TIMING, ...Object.values(policy.TIMING), policy.SHARED_FIELDS, policy.WORKER_FIELDS,
    policy.POOL_FIELDS, policy.NEW_LEDGER, policy.NEW_LEDGER.quotaFloors, policy.NEW_LEDGER.admissions];
  for (const container of frozen) assert.ok(Object.isFrozen(container));
});

test('isPoolReading returns false for non-object pools and invalid labs', () => {
  for (const [pool, lab] of [[null, undefined], [undefined, undefined], [null, 'claude'], [quotaPool('claude'), null],
    [quotaPool('claude'), 'unknown']]) {
    assert.equal(policy.isPoolReading(pool, lab), false);
  }
});

test('relative lock paths are rejected, and a shared absolute lock enforces cross-cwd caps', async (t) => {
  const [cwdA, cwdB, shared] = [scratch(t), scratch(t), scratch(t)];
  const prev = process.cwd();
  process.chdir(cwdA);
  try {
    const { time } = fixture(t);
    for (const rel of ['state/lock', './lock']) {
      const lockErr = await acquireAdmissionLock(rel, { waitMs: 0 })
        .then((handle) => (releaseAdmissionLock(handle), null), (error) => error);
      assert.match(lockErr?.message ?? '', /private directory/, `acquire ${rel}`);
      const schedErr = await scheduleReadOnlySpread(inputs(scouts(1)), { lockPath: rel, ...time })
        .then(() => null, (error) => error);
      assert.match(schedErr?.message ?? '', /private directory/, `schedule ${rel}`);
      const badEvErr = await scheduleReadOnlySpread(inputs(scouts(1), { fleetReport: null }),
        { lockPath: rel, ...time }).then(() => null, (error) => error);
      assert.match(badEvErr?.message ?? '', /private directory/, `schedule invalid evidence ${rel}`);
      assert.deepEqual(fs.readdirSync(cwdA), [], `no lock created for ${rel}`);
    }
  } finally { process.chdir(prev); }

  const missing = command(t, { fleetReport: null, quotaStatus: null, activeRuns: null });
  for (const rel of ['state/lock', './lock']) {
    const res = spawnSync(process.execPath, [...missing.args, '--lock-dir', rel],
      { env: missing.env, cwd: cwdA, encoding: 'utf8' });
    assert.deepEqual([res.status, res.stdout], [1, ''], `cli ${rel}`);
    assert.match(res.stderr, /private directory/, `cli stderr ${rel}`);
    assert.deepEqual(fs.readdirSync(missing.directory), ['request'], `no evidence read for ${rel}`);
    assert.deepEqual(fs.readdirSync(cwdA), [], `no cwd lock for ${rel}`);
  }

  const at = Date.now();
  const { args, env } = command(t, { quotaStatus: quotaStatus({ claude: { viableAccounts: 1 } }, { at }) }, { at });
  const runIn = (cwd, lockDir) => new Promise((done) => {
    const child = spawn(process.execPath, [...args, '--lock-dir', lockDir], { env, cwd });
    let [stdout, stderr] = ['', ''];
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('close', (status) => done({ status, stdout, stderr }));
  });
  const relRuns = await Promise.all([runIn(cwdA, 'state/lock'), runIn(cwdB, 'state/lock')]);
  assert.deepEqual(relRuns.map(({ status }) => status), [1, 1]);
  assert.deepEqual([fs.readdirSync(cwdA), fs.readdirSync(cwdB)], [[], []]);

  const absRuns = await Promise.all([runIn(cwdA, join(shared, 'lock')), runIn(cwdB, join(shared, 'lock'))]);
  assert.deepEqual(absRuns.map(({ status }) => status).sort(), [0, 2]);
  const total = absRuns.reduce((sum, { stdout }) => sum + JSON.parse(stdout).immediateCount, 0);
  assert.equal(total, 2);
  assert.deepEqual(fs.readdirSync(shared), ['lock.admissions.json']);
  assert.deepEqual([fs.readdirSync(cwdA), fs.readdirSync(cwdB)], [[], []]);
});

test('a timed-out contender neither recovers nor acquires an expired lock', async (t) => {
  const { lockPath, time, advance } = fixture(t);
  const holder = await acquireAdmissionLock(lockPath, { staleMs: 10, waitMs: 0, ...time });
  t.after(() => releaseAdmissionLock(holder));
  const [claim] = fs.readdirSync(lockPath);
  const contender = acquireAdmissionLock(lockPath, { staleMs: 1000, waitMs: 1, ...time });
  advance(20);
  await assert.rejects(contender, { code: 'ELOCKTIMEOUT' });
  assert.equal(fs.existsSync(holder.claimPath), true);
  assert.deepEqual(fs.readdirSync(lockPath), [claim]);

  const recovered = await acquireAdmissionLock(lockPath, { staleMs: 1000, waitMs: 0, ...time });
  assert.equal(fs.existsSync(holder.claimPath), false);
  releaseAdmissionLock(recovered);
  assert.equal(fs.existsSync(lockPath), false);
  const fresh = await acquireAdmissionLock(lockPath, { staleMs: 1000, waitMs: 0, ...time });
  releaseAdmissionLock(fresh);
  assert.equal(fs.existsSync(lockPath), false);
});
