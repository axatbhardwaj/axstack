import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { BUN_BIN, makeTempRoot } from '../installer/helpers.js';
import { evaluatePlacement, parsePlacementEvidence } from '../../tools/axnet-load/placement-evidence.js';

const NOW = 2_000_000;
const BASE = 'a'.repeat(40);
const HEAD = 'b'.repeat(40);
const PEER = 'iobox';
const FAST = 'iobook';
const LOCAL = 'io';
const HOSTS = [FAST, PEER, LOCAL];
const ROOT = `${import.meta.dir}/../..`;
const TEMP = makeTempRoot('worker-placement-evidence-');
const ASN = {
  role: 'axstack-reviewer',
  model: 'gpt-6.3-astra',
  options: { reasoningEffort: 'high' },
  runtimeMode: 'full-access',
};

afterAll(() => rmSync(TEMP, { recursive: true, force: true }));

function fixture(now = NOW, writer = false) {
  const local = {
    host: LOCAL,
    environmentId: 'environment-io',
    projectId: 'project-io',
    checkoutPath: '/private/io/axstack',
  };
  const scope = {
    parentThreadId: 'driver-thread',
    grantId: 'grant-placement',
    briefDigest: 'c'.repeat(64),
    repo: 'github.com/owner/axstack',
    base: BASE,
    requiredHead: writer ? BASE : HEAD,
    ref: 'refs/heads/main',
    dependencies: [{ id: 'check-base', state: 'verified' }],
    paths: ['src/rank.js'],
  };
  const work = {
    actor: 'driver',
    grantVerified: true,
    remoteAllowed: true,
    scope,
    target: structuredClone(writer ? { ...ASN, role: 'axstack-author' } : ASN),
    runtime: 'standard',
    heavyCpu: true,
    unattended: false,
    additionalClasses: [],
    writerLabs: writer ? [] : ['claude'],
  };
  const stamp = { clock: 'driver', observedAt: now - 100, expiresAt: now + 59_900 };
  const skew = 2_000;
  const peerClock = [
    { sentAt: now - 500, receivedAt: now - 400, peerAt: now - 500 + skew },
    { sentAt: now - 100, receivedAt: now, peerAt: now - 100 + skew },
  ];
  const capacity = (scope) => ({
    ...stamp, scope, authority: 'fixture', source: 'placement-fixture',
    limit: 2, occupied: 1, reserved: 0,
  });

  return {
    schemaVersion: 1,
    local,
    work,
    routes: HOSTS.map((host) => {
      const environmentId = `environment-${host}`;
      const projectId = `project-${host}`;
      const checkoutPath = `/private/${host}/axstack`;
      const binding = {
        ...work.target, environmentId, projectId,
        providerInstanceId: `codex-${host}`, lab: 'openai',
        quotaPoolId: 'openai-personal',
        isolation: writer ? 'worktree' : 'shared',
      };
      return {
        host, environmentId, projectId, binding,
        ...(host === LOCAL ? {} : { clockBrackets: peerClock.map((bracket) => ({ ...bracket })) }),
        fleet: {
          ...(host === LOCAL ? stamp : {
            clock: 'peer', observedAt: now - 200 + skew, expiresAt: now + 59_800 + skew,
          }),
          policy: { state: 'observed', accepts: ['heavy-cpu'], denies: [] },
          access: { parentEnvironmentId: local.environmentId, tailnet: true, delegate: true, parentRead: host !== FAST },
          projects: [
            { cursor: null, nextCursor: 'page-two', entries: [{ id: 'another-project', repo: 'github.com/owner/other', checkoutPath }] },
            { cursor: 'page-two', nextCursor: null, entries: [{ id: projectId, repo: scope.repo, checkoutPath }] },
          ],
          inputs: { scope: structuredClone(scope), checkoutPath, immutable: true, clean: true, basePublished: true,
            headPublished: true, stacked: false, defaultTip: BASE },
        },
        dispatch: { ...stamp, source: 'axstack-dispatch', binding: structuredClone(binding) },
        ...(writer && host !== LOCAL ? {
          transfer: {
            ...stamp, host, environmentId, projectId, originEnvironmentId: local.environmentId,
            originHost: local.host, originProjectId: local.projectId, exporterVersion: '9.0.1',
            quarantineVersion: '9.0.1', isolatedAccess: true, commitCount: 1,
          },
          installedTransfer: { exporterVersion: '9.0.1', quarantineVersion: '9.0.1' },
        } : {}),
      };
    }),
    slots: [...HOSTS.map((host) => capacity({ host })), capacity({ lab: 'openai' })],
    quotaPools: [{
      ...stamp, expiresAt: now + 89_900, source: 'axstack-quota', id: 'openai-personal',
      lab: 'openai', state: 'ok', quotaPressure: 1.54, remainingPct: 65,
    }],
  };
}

const bytes = (value) => new TextEncoder().encode(JSON.stringify(value));
const route = (evidence, host = PEER) => evidence.routes.find((entry) => entry.host === host);
const evaluate = (evidence, now = NOW) => evaluatePlacement(parsePlacementEvidence(bytes(evidence)), { localHost: LOCAL, now });
const problems = (evidence, host = PEER, now = NOW) => evaluate(evidence, now).get(host).reasons;

test('fresh reciprocal route passes while the faster peer lacks a parent-read route', () => {
  const result = evaluate(fixture());
  expect(result.get(PEER)).toMatchObject({
    reasons: [],
    binding: { environmentId: 'environment-iobox', projectId: 'project-iobox' },
    evidenceAgesMs: { fleet: 200, dispatch: 100, quota: 100, hostSlots: 100, labSlots: 100 },
    quotaPressure: { poolId: 'openai-personal', multiplier: 1.54, remainingPct: 65 },
  });
  expect(Object.hasOwn(result.get(PEER), 'quotaHeadroom')).toBe(false);
  expect(result.get(FAST).reasons.join(' ')).toMatch(/reciprocal/);
});

test('google t3-cache fixture pools pass through 390000ms while hub pools keep 90000ms and reject legacy shapes', () => {
  const googleEvidence = () => {
    const ev = fixture();
    ev.work.target.model = 'gemini-4-neon';
    ev.work.target.options = { thought_level: 'high' };
    ev.work.writerLabs = ['claude'];
    for (const entry of ev.routes) {
      Object.assign(entry.binding, {
        model: 'gemini-4-neon', options: { thought_level: 'high' },
        providerInstanceId: `antigravity-${entry.host}`, lab: 'google', quotaPoolId: 'google-native',
      });
      entry.dispatch.binding = structuredClone(entry.binding);
    }
    ev.slots.at(-1).scope.lab = 'google';
    ev.quotaPools = [{
      clock: 'driver', observedAt: NOW - 390_000, expiresAt: NOW + 1,
      source: 't3-cache', id: 'google-native', lab: 'google', state: 'ok',
      quotaPressure: 4.63, remainingPct: 68.2,
    }];
    return ev;
  };
  const atLimit = evaluate(googleEvidence()).get(PEER);
  expect(atLimit.reasons).toEqual([]);
  expect(atLimit.evidenceAgesMs.quota).toBe(390_000);
  expect(atLimit.quotaPressure).toEqual({ poolId: 'google-native', multiplier: 4.63, remainingPct: 68.2 });

  const overLimit = googleEvidence();
  overLimit.quotaPools[0].observedAt = NOW - 390_001;
  expect(problems(overLimit)).toContain('quota pool unavailable');

  const googleLegacySource = googleEvidence();
  googleLegacySource.quotaPools[0].source = 'axstack-quota';
  googleLegacySource.quotaPools[0].observedAt = NOW - 90_000;
  expect(problems(googleLegacySource)).toContain('quota pool unavailable');

  const hubClaimingT3Cache = fixture();
  hubClaimingT3Cache.quotaPools[0].source = 't3-cache';
  expect(problems(hubClaimingT3Cache)).toContain('quota pool unavailable');

  for (const badPool of [
    { windowElapsedPct: 60, usedPct: 35 },
    { headroom: 25, remainingPct: 65 },
    { quotaPressure: 1.54, remainingPct: 65, windowElapsedPct: 60 },
    { quotaPressure: -0.1, remainingPct: 65 },
    { quotaPressure: 10.1, remainingPct: 65 },
  ]) {
    const legacy = fixture();
    legacy.quotaPools[0] = {
      clock: 'driver', observedAt: NOW - 100, expiresAt: NOW + 89_900,
      source: 'axstack-quota', id: 'openai-personal', lab: 'openai', state: 'ok',
      ...badPool,
    };
    expect(() => parsePlacementEvidence(bytes(legacy))).toThrow(/placement evidence/);
  }
});

test('remote writer requires versioned transfer and isolated access on this exact route', () => {
  const evidence = fixture(NOW, true);
  expect(problems(evidence)).toEqual([]);
  route(evidence).installedTransfer.exporterVersion = '9.0.2';
  expect(problems(evidence).join(' ')).toMatch(/transfer/);
});

test('route facts last 120 seconds while writer transfer keeps 60', () => {
  const evidence = fixture(NOW, true);
  for (const fact of [...evidence.routes.flatMap((r) => [r.fleet, r.dispatch, r.transfer]),
    ...evidence.slots]) {
    if (fact) fact.expiresAt = fact.observedAt + 120_000;
  }
  const ages = evaluate(evidence, NOW + 59_850).get(PEER);
  expect(ages.reasons).toEqual([]);
  expect(ages.evidenceAgesMs).toMatchObject({ fleet: 60_050, hostSlots: 59_950 });
  expect(problems(evidence, PEER, NOW + 60_000))
    .toEqual(['exact-route versioned writer transfer proof unavailable']);
  expect(problems(evidence, PEER, NOW + 119_799)).toContain('quota pool unavailable');
  Object.assign(evidence.quotaPools[0], { observedAt: NOW + 119_000, expiresAt: NOW + 209_000 });
  expect(problems(evidence, PEER, NOW + 119_799))
    .toEqual(['exact-route versioned writer transfer proof unavailable']);
  for (const late of [NOW + 119_800, NOW + 180_000]) {
    expect(problems(evidence, PEER, late).join(' ')).toMatch(/fleet observation stale/);
  }
});

test.each([
  ['different route', (r) => { r.transfer.projectId = 'other'; }, /transfer/],
  ['different origin', (r) => { r.transfer.originHost = FAST; }, /transfer/],
  ['no access isolation', (r) => { r.transfer.isolatedAccess = false; }, /transfer/],
  ['more than one commit', (r) => { r.transfer.commitCount = 2; }, /transfer/],
  ['wrong default tip', (r) => { r.fleet.inputs.defaultTip = HEAD; }, /default tip/],
])('excludes remote writers with %s', (_label, change, reason) => {
  const evidence = fixture(NOW, true);
  change(route(evidence));
  expect(problems(evidence).join(' ')).toMatch(reason);
});

test.each([
  ['policy unknown', (_e, r) => { r.fleet.policy.state = 'unknown'; }, /policy/],
  ['derived heavy-cpu', (_e, r) => { r.fleet.policy.accepts = []; }, /heavy-cpu/],
  ['unknown task class', (e) => { e.work.additionalClasses = ['future-class']; }, /future-class/],
  ['explicit deny', (_e, r) => { r.fleet.policy.denies = ['heavy-cpu']; }, /heavy-cpu/],
  ['missing tailnet', (_e, r) => { r.fleet.access.tailnet = false; }, /tailnet/],
  ['wrong reciprocal origin', (_e, r) => { r.fleet.access.parentEnvironmentId = 'other'; }, /reciprocal/],
  ['missing delegation', (_e, r) => { r.fleet.access.delegate = false; }, /reciprocal/],
  ['project absent', (_e, r) => { r.fleet.projects[1].entries = []; }, /project/],
  ['incomplete pagination', (_e, r) => { r.fleet.projects.pop(); }, /project/],
  ['unknown peer project key', (_e, r) => {
    r.fleet.projects[0].entries[0].repo = null;
  }, /project/],
  ['duplicate project key across pages', (e, r) => {
    r.fleet.projects[0].entries[0].repo = e.work.scope.repo;
  }, /project/],
  ['wrong checkout', (_e, r) => { r.fleet.inputs.checkoutPath = '/other/checkout'; }, /checkout/],
  ['worker forward', (e) => { e.work.actor = 'worker'; }, /driver/],
  ['unauthenticated grant', (e) => { e.work.grantVerified = false; }, /grant/],
  ['remote grant absent', (e) => { e.work.remoteAllowed = false; }, /grant/],
  ['wrong parent', (_e, r) => { r.fleet.inputs.scope.parentThreadId = 'other'; }, /scope/],
  ['wrong grant', (_e, r) => { r.fleet.inputs.scope.grantId = 'other'; }, /scope/],
  ['wrong brief', (_e, r) => { r.fleet.inputs.scope.briefDigest = 'd'.repeat(64); }, /scope/],
  ['wrong repo', (_e, r) => { r.fleet.inputs.scope.repo = 'github.com/owner/other'; }, /scope/],
  ['wrong base', (_e, r) => { r.fleet.inputs.scope.base = HEAD; }, /scope/],
  ['wrong review head', (_e, r) => { r.fleet.inputs.scope.requiredHead = BASE; }, /scope/],
  ['wrong paths', (_e, r) => { r.fleet.inputs.scope.paths = ['src/other.js']; }, /scope/],
  ['unready dependency', (e) => { e.work.scope.dependencies[0].state = 'pending'; }, /dependency/],
  ['unpublished code', (_e, r) => { r.fleet.inputs.headPublished = false; }, /published/],
  ['stacked code', (_e, r) => { r.fleet.inputs.stacked = true; }, /stacked/],
  ['mutable code', (_e, r) => { r.fleet.inputs.immutable = false; }, /immutable/],
  ['dispatch missing', (_e, r) => { delete r.dispatch; }, /dispatch/],
  ['dispatch environment', (_e, r) => { r.dispatch.binding.environmentId = 'other'; }, /dispatch/],
  ['dispatch project', (_e, r) => { r.dispatch.binding.projectId = 'other'; }, /dispatch/],
  ['dispatch provider', (_e, r) => { r.dispatch.binding.providerInstanceId = 'other'; }, /dispatch/],
  ['dispatch model', (_e, r) => { r.dispatch.binding.model = 'gpt-6.2-sol'; }, /dispatch/],
  ['dispatch options', (_e, r) => { r.dispatch.binding.options.fastMode = true; }, /dispatch/],
  ['dispatch runtime', (_e, r) => { r.dispatch.binding.runtimeMode = 'auto'; }, /dispatch/],
  ['dispatch role', (_e, r) => { r.dispatch.binding.role = 'axstack-scout'; }, /dispatch/],
  ['dispatch quota pool', (_e, r) => { r.dispatch.binding.quotaPoolId = 'other'; }, /dispatch/],
  ['reviewer from a writing lab', (e) => { e.work.writerLabs = ['openai']; }, /review/],
  ['missing host slot', (e) => { e.slots = e.slots.filter(({ scope }) => scope.host !== PEER); }, /host slot/],
  ['untrusted lab slot', (e) => { e.slots.at(-1).authority = 'unverified'; }, /lab slot/],
  ['mis-scoped lab slot', (e) => { e.slots.at(-1).scope.lab = 'claude'; }, /lab slot/],
  ['missing lab limit', (e) => { delete e.slots.at(-1).limit; }, /lab slot/],
  ['expired lab slot', (e) => { e.slots.at(-1).expiresAt = NOW; }, /lab slot/],
  ['host slots reserved with spare quota', (e) => { e.slots[1].reserved = 1; }, /host slot/],
  ['lab slots occupied with spare quota', (e) => { e.slots.at(-1).occupied = 2; }, /lab slot/],
  ['exhausted quota with free slots', (e) => { e.quotaPools[0].remainingPct = 0; }, /quota/],
  ['unknown quota', (e) => { e.quotaPools[0].state = 'unknown'; }, /quota/],
  ['stale observation despite later expiry', (e) => { e.quotaPools[0].observedAt = NOW - 90_001; }, /quota/],
])('excludes incomplete or contradictory evidence for %s', (_label, change, reason) => {
  const evidence = fixture();
  change(evidence, route(evidence));
  expect(problems(evidence).join(' ')).toMatch(reason);
});

test.each([999, 1000, 1001])('peer clock interval %i ms', (width) => {
  const evidence = fixture();
  const peer = route(evidence);
  peer.clockBrackets = [
    { sentAt: NOW - 4_000, receivedAt: NOW - 4_000 + width, peerAt: NOW - 2_000 },
    { sentAt: NOW - 2_000, receivedAt: NOW - 2_000 + width, peerAt: NOW },
  ];
  peer.fleet.observedAt = NOW - 1_000;
  if (width <= 1000) {
    expect(problems(evidence)).toEqual([]);
    expect(evaluate(evidence).get(PEER).evidenceAgesMs.fleet).toBe(3000);
  } else {
    expect(problems(evidence).join(' ')).toMatch(/clock/);
  }
});

test('clock jumps, future samples, and relayed stale observations hold only that route', () => {
  const evidence = fixture();
  const peer = route(evidence);
  peer.clockBrackets[1].peerAt += 200;
  expect(problems(evidence).join(' ')).toMatch(/clock/);
  peer.clockBrackets = route(fixture()).clockBrackets;
  peer.fleet.observedAt = NOW + 2_001;
  expect(problems(evidence).join(' ')).toMatch(/clock|future/);
  peer.fleet.observedAt = NOW - 200 + 2_000;
  delete peer.clockBrackets;
  expect(problems(evidence).join(' ')).toMatch(/clock/);
  expect(problems(fixture(NOW - 59_799))).toEqual([]);
  expect(problems(fixture(NOW - 59_800)).join(' ')).toMatch(/stale|expired/);
  expect(problems(fixture())).toEqual([]);
});

test.each(['axstack-council', 'axstack-scout', 'axstack-sweeper'])(
  'applies the same route checks to %s', (role) => {
    const evidence = fixture();
    const peer = route(evidence);
    for (const binding of [evidence.work.target, peer.binding, peer.dispatch.binding]) {
      binding.role = role;
    }
    expect(problems(evidence)).toEqual([]);
    peer.fleet.access.parentRead = false;
    expect(problems(evidence).join(' ')).toMatch(/reciprocal/);
  },
);

test.each([
  ['browser', 'browser-test', 'medium'],
  ['device', 'android-emulator', 'medium'],
  ['video', 'browser-test', 'high'],
  ['video', 'android-emulator', 'high'],
])('preserves the Astra binding for %s verification on %s', (runtime, taskClass, effort) => {
  const evidence = fixture();
  const peer = route(evidence);
  evidence.work.runtime = runtime;
  for (const binding of [evidence.work.target, peer.binding, peer.dispatch.binding]) {
    binding.role = 'axstack-verifier';
    binding.options.reasoningEffort = effort;
  }
  if (runtime === 'video') {
    const otherClass = taskClass === 'browser-test' ? 'android-emulator' : 'browser-test';
    const captureRequired = /video capture requires an explicit.*class/;
    peer.fleet.policy.denies.push(taskClass, otherClass);
    expect(problems(evidence).join(' ')).toMatch(captureRequired);
    peer.fleet.policy.denies.length = 0;
    peer.fleet.policy.accepts.push(otherClass);
    expect(problems(evidence).join(' ')).toMatch(captureRequired);
    evidence.work.additionalClasses.push(taskClass);
  }
  expect(problems(evidence)).toContain(`host class unavailable: ${taskClass}`);
  peer.fleet.policy.accepts.push(taskClass);
  peer.fleet.policy.denies.push(taskClass);
  expect(problems(evidence)).toContain(`host class unavailable: ${taskClass}`);
  peer.fleet.policy.denies.pop();
  expect(problems(evidence)).toEqual([]);
  for (const binding of [evidence.work.target, peer.binding, peer.dispatch.binding]) {
    binding.options.reasoningEffort = effort === 'high' ? 'medium' : 'high';
  }
  expect(problems(evidence).join(' ')).toMatch(/Astra/);
});

test('unattended iosatellite requires closed lid, AC, SSH and T3, and cannot originate peers', () => {
  const satellite = 'iosatellite';
  const evidence = JSON.parse(JSON.stringify(fixture()).replaceAll(PEER, satellite));
  const peer = route(evidence, satellite);
  evidence.work.unattended = true;
  expect(problems(evidence, satellite).join(' ')).toMatch(/unattended/);
  peer.fleet.policy.accepts.push('unattended');
  for (const key of ['ac', 'closedLid', 'ssh', 't3']) {
    peer.fleet.unattended = { ac: true, closedLid: true, ssh: true, t3: true, [key]: false };
    expect(problems(evidence, satellite).join(' ')).toMatch(/iosatellite/);
  }
  peer.fleet.unattended = { ac: true, closedLid: true, ssh: true, t3: true };
  expect(problems(evidence, satellite)).toEqual([]);
  for (const host of ['iosatellite', 'iobox']) {
    const restricted = JSON.parse(JSON.stringify(fixture()).replaceAll('environment-io"', `environment-${host}-home"`));
    restricted.local.host = host;
    const results = evaluatePlacement(parsePlacementEvidence(bytes(restricted)), { localHost: host, now: NOW });
    expect(results.get(FAST).reasons.join(' ')).toMatch(/originate.*local/);
  }
});

test.each([
  ['duplicate keys', new TextEncoder().encode('{"schemaVersion":2,"schemaVersion":1}')],
  ['invalid UTF-8', Uint8Array.of(0xff)],
  ['oversized evidence', new Uint8Array(1024 * 1024 + 1)],
])('refuses %s as invalid input', (_label, input) => {
  expect(() => parsePlacementEvidence(input)).toThrow(/placement evidence/);
});

test.each([
  ['parent ID', (e) => { e.work.scope.parentThreadId = 'driver\n'; }],
  ['project ID', (e) => { route(e).projectId = '--project'; }],
  ['Git ref', (e) => { e.work.scope.ref = 'refs/heads/../main'; }],
  ['relative path', (e) => { e.work.scope.paths = ['src/../other.js']; }],
  ['Git internals', (e) => { e.work.scope.paths = ['.git/config']; }],
  ['absolute path', (e) => { e.local.checkoutPath = '/private//axstack'; }],
])('rejects unsafe %s before evaluation', (_label, change) => {
  const evidence = fixture();
  change(evidence);
  expect(() => parsePlacementEvidence(bytes(evidence))).toThrow(/placement evidence/);
});

function probe(load = 0, gib = 32, ioPsi = 0, diskIops = 0) {
  return `${load} ${load} ${load} 2/345 6789
MemTotal:       33554432 kB
MemAvailable:   ${gib * 1024 * 1024} kB
10
---IO---
full avg10=${ioPsi} avg60=${ioPsi} avg300=${ioPsi} total=0
---DISK1---
100.00 50.00
8 0 sda 0 0 0 0 0 0 0
---DISK2---
101.00 50.00
8 0 sda ${diskIops} 0 0 0 0 0 0
`;
}

function cliFixture() {
  const dir = mkdtempSync(`${TEMP}/cli-`);
  writeFileSync(`${dir}/fleet.json`, JSON.stringify({ hosts: HOSTS.map((hostname) => ({ hostname })) }));
  writeFileSync(`${dir}/routing.json`, JSON.stringify({ pool: HOSTS }));
  for (const host of HOSTS) {
    writeFileSync(`${dir}/${host}.probe`, probe(host === PEER ? 2 : host === LOCAL ? 0.1 : 0));
  }
  writeFileSync(`${dir}/ssh`, `#!/bin/bash
for arg; do host=$previous; previous=$arg; done
case "$host" in iobox|iobook) exec /usr/bin/cat "$FIXTURE/$host.probe";; esac
exit 9
`, { mode: 0o700 });
  writeFileSync(`${dir}/sh`, '#!/bin/bash\nexec /usr/bin/cat "$FIXTURE/io.probe"\n', { mode: 0o700 });
  for (const command of ['t3', 'git', 'gh', 'axstack']) {
    symlinkSync(`${dir}/blocked-command`, `${dir}/${command}`);
  }
  writeFileSync(`${dir}/blocked-command`,
    '#!/bin/bash\ntouch "$FIXTURE/unexpected-command"\nexit 9\n', { mode: 0o700 });
  return dir;
}

const programs = [
  [BUN_BIN, `${ROOT}/tools/axnet-load/axnet-load.js`],
  [BUN_BIN, `${ROOT}/bin/axstack-entry.js`, 'load'],
];

function invoke(dir, program, ...args) {
  const child = Bun.spawnSync([...program, '--fleet', `${dir}/fleet.json`, '--routing', `${dir}/routing.json`,
    '--local', LOCAL, '--priority', 'none', ...args], {
    env: { ...Bun.env, FIXTURE: dir, PATH: `${dir}:${Bun.env.PATH}`, HOME: dir },
    stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
  });
  return { code: child.exitCode, out: child.stdout.toString(), err: child.stderr.toString() };
}

function placement(dir, program, evidence) {
  const file = `${dir}/evidence.json`;
  writeFileSync(file, JSON.stringify(evidence), { mode: 0o600 });
  const result = invoke(dir, program, '--json', '--placement-evidence', file);
  return { ...result, report: result.out ? JSON.parse(result.out) : null };
}

test.each([
  ['axnet-load', programs[0]],
  ['axstack load', programs[1]],
])('worker placement validates eligibility before ranking at %s', (_name, program) => {
  const dir = cliFixture();
  const evidence = fixture(Date.now() - 1_000);
  const legacy = invoke(dir, program, '--json');
  expect(legacy.code, legacy.err).toBe(0);
  expect(JSON.parse(legacy.out).recommendation.host).toBe(FAST);
  const selected = placement(dir, program, evidence);
  expect(selected.code, selected.err).toBe(0);
  expect(selected.report.recommendation.host).toBe(PEER);
  expect(selected.report.placement.grantsAuthority).toBe(false);
  expect(selected.report.placement.routes.map(({ host }) => host)).toEqual([PEER]);
  expect(selected.report.placement.excluded).toContainEqual(
    expect.objectContaining({ host: FAST, reasons: expect.arrayContaining([expect.stringMatching(/reciprocal/)]) }),
  );
  const peer = selected.report.placement.routes[0];
  expect(peer.hostHeadroom).toMatchObject({ cpuPressure: 0.2, diskIops: 0, ioStallPct: 0 });
  expect(peer.quotaPressure).toEqual({ poolId: 'openai-personal', multiplier: 1.54, remainingPct: 65 });
  expect(Object.hasOwn(peer, 'quotaHeadroom')).toBe(false);

  route(evidence, FAST).fleet.access.parentRead = true;
  expect(placement(dir, program, evidence).report.placement.routes
    .map(({ host }) => host)).toEqual([FAST, PEER]);
  writeFileSync(`${dir}/routing.json`, JSON.stringify({ pool: [PEER, LOCAL] }));
  const outsidePool = placement(dir, program, evidence).report.placement;
  expect(outsidePool.routes.map(({ host }) => host)).toEqual([PEER]);
  expect(outsidePool.excluded.find(({ host }) => host === FAST).reasons)
    .toContain('host is outside the routing pool');

  const local = route(evidence, LOCAL);
  local.fleet.projects[0].entries[0].repo = evidence.work.scope.repo;
  delete route(evidence).fleet.access;
  const fallback = placement(dir, program, evidence);
  expect(fallback.code, fallback.err).toBe(0);
  expect(fallback.report.placement.routes.map(({ host }) => host)).toEqual([LOCAL]);
  local.fleet.inputs.checkoutPath = '/wrong/local/checkout';
  const held = placement(dir, program, evidence);
  expect(held.code, held.err).toBe(2);
  expect(held.report.placement.routes).toEqual([]);
  expect(held.report.recommendation).toBeNull();

  const writer = fixture(Date.now() - 1_000, true);
  expect(placement(dir, program, writer).report.recommendation.host).toBe(PEER);
  delete route(writer).transfer;
  expect(placement(dir, program, writer).report.recommendation.host).toBe(LOCAL);

  const input = `${dir}/evidence.json`;
  const before = readFileSync(input);
  const filenames = readdirSync(dir).sort();
  const table = invoke(dir, program, '--placement-evidence', input);
  expect(table.code).toBe(0);
  expect(table.out).toMatch(/placement.*advisory/i);
  expect(readFileSync(input)).toEqual(before);
  expect(readdirSync(dir).sort()).toEqual(filenames);
  expect(filenames).not.toContain('unexpected-command');

  writeFileSync(input, '{"schemaVersion":2}');
  const invalid = invoke(dir, program, '--json', '--placement-evidence', input);
  expect(invalid.code).toBe(1);
  expect(invalid.out).toBe('');
  expect(invalid.err).toMatch(/placement evidence/);
  expect(invoke(dir, program, '--routing', input).code).toBe(1);
  const legacyHold = invoke(dir, program, '--json', '--min-mem-gib', '1000');
  expect(legacyHold.code).toBe(2);
  expect(JSON.parse(legacyHold.out)).not.toHaveProperty('placement');
  expect(legacyHold.out).toMatch(/no eligible host has headroom/);
  const help = invoke(dir, program, '--help');
  expect(help.code).toBe(0);
  expect(help.out).toContain('--placement-evidence <file>');
  expect(help.out).toMatch(/advisory only/i);
  expect(help.out).toMatch(/eligible read-only workers/i);
  expect(help.out).not.toMatch(/inactive for worker launch/i);
  expect(help.out).toMatch(/No files or scratch are written/);
  expect(help.out).toMatch(/service changes/);
});

test('placement evidence rejects public files, symlinks, FIFOs and excess bytes', () => {
  const dir = cliFixture();
  const program = programs[0];
  const input = `${dir}/evidence.json`;
  writeFileSync(input, JSON.stringify(fixture(Date.now() - 1_000)));
  chmodSync(input, 0o644);
  expect(invoke(dir, program, '--placement-evidence', input).err)
    .toMatch(/private.*regular file/);
  chmodSync(input, 0o600);
  const link = `${dir}/evidence-link.json`;
  symlinkSync(input, link);
  expect(invoke(dir, program, '--placement-evidence', link).code).toBe(1);
  const fifo = `${dir}/fifo`;
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
  expect(invoke(dir, program, '--placement-evidence', fifo).code).toBe(1);
  writeFileSync(input, new Uint8Array(1024 * 1024 + 1));
  expect(invoke(dir, program, '--placement-evidence', input).err)
    .toMatch(/exceeds 1 MiB/);
});

test.each([
  ['load', probe(9.1), /load/],
  ['memory', probe(0, 1), /memory/],
  ['disk', probe(0, 32, 5, 2001), /disk/],
  ['stall', probe(0, 32, 26), /stall/],
  ['unobservable disk and stall', probe(0).split('---IO---')[0], /IOPS|stall/],
  ['implausible memory', probe(0, 33), /probe/],
])('uses rankHosts headroom without substituting quota for %s', (_label, output, reason) => {
  const dir = cliFixture();
  writeFileSync(`${dir}/${PEER}.probe`, output);
  const selected = placement(dir, programs[0], fixture(Date.now() - 1_000));
  expect(selected.code, selected.err).toBe(0);
  expect(selected.report.recommendation.host).toBe(LOCAL);
  const excluded = selected.report.placement.excluded.find(({ host }) => host === PEER);
  expect(excluded.reasons.join(' ')).toMatch(reason);
});
