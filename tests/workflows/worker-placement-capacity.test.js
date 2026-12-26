import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from '../installer/helpers.js';
import * as reservations from '../../skills/axstack/scripts/placement-reserve.js';
import { accountLiveCapacity, checkLiveTaskClasses, liveEvidenceDigest } from '../../skills/axstack/scripts/placement-capacity.js';
import { classify, REQUIRED_FACTS, TASK_CLASSES } from '../../src/host-placement.js';
import { evaluatePlacement } from '../../tools/axnet-load/placement-evidence.js';
import { rankPlacement } from '../../tools/axnet-load/lib.js';

export const HOSTS = ['axat-vps', 'io', 'iobook', 'iobox', 'iosatellite'];
const ACTIVE = ['preparing', 'queued', 'starting', 'running', 'waiting'];
const LOCAL = 'io';
const PEER = 'iobook';
const BASE = 'b'.repeat(40);
const MODEL = 'gpt-6.3-astra';
const REPO = 'github.com/owner/axstack';
const NOW = Date.parse('2026-12-20T01:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const TEMP = makeTempRoot('placement-capacity-');

export function fixture(now = NOW, destination = PEER, originHost = LOCAL) {
  const local = {
    host: originHost, environmentId: `env-${originHost}`, projectId: `project-${originHost}`,
    checkoutPath: `/scratch/${originHost}/axstack`,
  };
  const driver = {
    environmentId: local.environmentId, threadId: 'sole-driver',
    runId: 'original-run', projectId: local.projectId, batch: 'read-only-batch',
  };
  const owner = {
    ...driver, originHost, base: BASE, grantId: 'grant-item',
    parentThreadId: 'owner-thread', parentEnvironmentId: local.environmentId,
    approvalMessageId: 'approved-message',
    maxPlacementWorkersPerHost: 1, maxPlacementWorkersFleet: 2,
    maxTotalActiveRunsPerLab: 4, maxTotalActiveRunsPerSharedPool: 4,
    remoteWriters: false,
  };
  const originThread = {
    threadId: driver.threadId, projectId: driver.projectId,
    latestRunId: driver.runId, status: 'running', archived: false,
    parentThreadId: owner.parentThreadId, relationshipToParent: 'subagent',
    creationSource: 'mcp', createdBy: 'agent', worktreePath: local.checkoutPath,
    providerInstanceId: 'codex-personal', model: MODEL,
  };
  const origin = {
    environmentId: driver.environmentId, sentAt: now - 11, receivedAt: now - 10,
    thread: { ...originThread, activeRunId: driver.runId },
    run: { runId: driver.runId, status: 'running', providerInstanceId: 'codex-personal',
      model: MODEL, requestedAt: iso(now - 302), startedAt: iso(now - 300), completedAt: null },
    project: { id: local.projectId, repo: REPO, checkoutPath: local.checkoutPath },
    grant: {
      itemId: owner.grantId, sourceThreadId: driver.threadId,
      senderThreadId: owner.parentThreadId, runId: driver.runId,
      createdBy: 'agent', creationSource: 'mcp', visibility: 'local',
      status: 'completed', type: 'user_message', textTruncated: false,
      updatedAt: iso(now - 200),
    },
  };
  const scope = {
    parentThreadId: driver.threadId, grantId: owner.grantId,
    briefDigest: 'a'.repeat(64), repo: REPO, base: BASE, requiredHead: BASE,
    ref: 'refs/heads/main', dependencies: [], paths: ['src/first.js'],
  };
  const target = {
    role: 'axstack-scout', model: MODEL, options: { reasoningEffort: 'medium' },
    runtimeMode: 'full-access',
  };
  const isLocal = destination === originHost;
  const stamp = { clock: isLocal ? 'driver' : 'peer', observedAt: now - 50, expiresAt: now + 59_950 };
  const binding = {
    ...target, environmentId: `env-${destination}`, projectId: `project-${destination}`,
    lab: 'openai', quotaPoolId: 'openai', providerInstanceId: 'codex-personal', isolation: 'shared',
  };
  const checkoutPath = `/scratch/${destination}/axstack`;
  const route = {
    host: destination, environmentId: binding.environmentId, projectId: binding.projectId, binding,
    clockBrackets: [
      { sentAt: now - 100, receivedAt: now - 100, peerAt: now - 100 },
      { sentAt: now, receivedAt: now, peerAt: now },
    ],
    fleet: {
      ...stamp, policy: { state: 'observed', accepts: [], denies: [] },
      projects: [{
        cursor: null, nextCursor: null,
        entries: [
          { id: binding.projectId, repo: REPO, checkoutPath },
          { id: 'scratch-project', repo: null, checkoutPath: '/scratch/blank' },
        ],
      }],
      access: { parentEnvironmentId: local.environmentId, tailnet: true, delegate: true, parentRead: true },
      inputs: { scope: structuredClone(scope), checkoutPath, immutable: true, clean: isLocal, basePublished: true,
        headPublished: true, stacked: false },
    },
    dispatch: { ...stamp, source: 'axstack-dispatch', binding: structuredClone(binding) },
  };
  const evidence = {
    schemaVersion: 1, local, routes: [route],
    work: { actor: 'driver', grantVerified: true, remoteAllowed: true, scope, target,
      runtime: 'standard', heavyCpu: false, unattended: false, additionalClasses: [], writerLabs: [] },
  };
  const snapshot = (host, at, threads) => ({
    request: { allProjects: true, includeSubagents: true, statuses: ACTIVE.slice(), limit: 100,
      cursor: 0, environmentId: `env-${host}` },
    sentAt: at, receivedAt: at + 1,
    result: { threads: structuredClone(threads), total: threads.length, nextCursor: null, projectId: null },
  });
  const hosts = HOSTS.map((host) => {
    const threads = host === originHost ? [originThread] : [];
    return {
      host, environmentId: `env-${host}`,
      providers: [{ providerInstanceId: 'codex-personal', lab: 'openai', quotaPoolId: 'openai' }],
      scans: [[snapshot(host, now - 40, threads)], [snapshot(host, now - 20, threads)]],
    };
  });
  const quota = {
    host: originHost, sentAt: now - 55, receivedAt: now - 45,
    status: {
      action: 'status', now: iso(now - 54), source: 'hub',
      sources: { hub: 'live', agy: 'unavailable' },
      pools: {
        openai: { lab: 'openai', driver: 'codex', knownAccounts: 2, viableAccounts: 2,
          degradedAccounts: 0, partial: false, duplicates: 0, hold: null, stale: false,
          historicalBlock: false, quotaPressure: 1.58, remaining: 94, sessionRemaining: null,
          forecast: 19.74, fable: null, state: 'ok', degraded: false, oldestCheckedAt: iso(now - 54) },
      },
      holds: {},
    },
  };
  const nonRepositories = [{
    ...stamp, host: destination, environmentId: route.environmentId,
    projectId: 'scratch-project', checkoutPath: '/scratch/blank',
    directories: ['/scratch/blank', '/scratch', '/'].map((path) =>
      ({ path, direct: true, gitMarkers: [] })),
  }];
  return activity({
    now, evidence, driver, trustedOrigin: owner, live: { origin, hosts, quota },
    nonRepositories, verifiedRuns: [driver],
  }, []);
}

function advisory(input, charges = [], credit = null) {
  const { evidence, driver, trustedOrigin: owner, live, nonRepositories, classObservations } = input;
  return { ...evidence, schemaVersion: 2,
    live: { ...live, owner, driver, nonRepositories, charges, credit,
      ...(classObservations === undefined ? {} : { classObservations }) } };
}

// Fake read-only load probes: `ssh` and `sh` shims print one idle sample from $FIXTURE.
export function fakeLoadProbes(path) {
  const write = (name, value, mode = 0o600) =>
    writeFileSync(`${path}/${name}`, value, { mode });
  write('probe', `0 0 0 1/100 1
MemTotal: 33554432 kB
MemAvailable: 31457280 kB
8
---IO---
full avg10=0 avg60=0 avg300=0 total=0
---DISK1---
100.00 50.00
8 0 sda 0 0 0 0 0 0 0
---DISK2---
101.00 50.00
8 0 sda 0 0 0 0 0 0 0
`);
  for (const command of ['ssh', 'sh']) {
    write(command, '#!/bin/bash\nexec /usr/bin/cat "$FIXTURE/probe"\n', 0o700);
  }
}

function runCli(evidence, entry = 'bin/axstack-entry.js') {
  const path = mkdtempSync(`${TEMP}/cli-`);
  const write = (name, value) => writeFileSync(`${path}/${name}`, value, { mode: 0o600 });
  write('fleet', JSON.stringify({ hosts: HOSTS.map((hostname) => ({ hostname })) }));
  write('routing', JSON.stringify({ pool: HOSTS }));
  write('placement', JSON.stringify(evidence));
  fakeLoadProbes(path);
  const args = entry.startsWith('bin/') ? ['load'] : [];
  return Bun.spawnSync([process.execPath, entry, ...args, '--local', evidence.local.host,
    '--fleet', `${path}/fleet`, '--routing', `${path}/routing`,
    '--placement-evidence', `${path}/placement`, '--json'], {
    env: { ...Bun.env, FIXTURE: path, PATH: `${path}:${Bun.env.PATH}` },
    stdout: 'pipe', stderr: 'pipe', timeout: 15_000,
  });
}

test('admits raw local T3 subagent lineage with real quota and five-host occupancy', () => {
  const input = fixture();
  expect(Object.hasOwn(input.live.origin.thread, 'delegatedFrom')).toBe(false);
  const report = reservations.derivePlacement(input);
  expect(report.hold).toBeNull();
  expect(report.grantsAuthority).toBe(false);
  const check = evaluatePlacement(report.evidence, { localHost: LOCAL, now: NOW }).get(PEER);
  expect(check.reasons).toEqual([]);
  expect(check.quotaPressure).toEqual({ poolId: 'openai', multiplier: 1.58, remainingPct: 94 });
  expect(Object.hasOwn(check, 'quotaHeadroom')).toBe(false);
  expect(check.slots).toMatchObject({ hostFree: 1, labFree: 3 });
  expect(accountLiveCapacity(advisory(input), NOW).hold).toBeNull();
});

test('live google t3-cache route passes through 390000ms and rejects 390001ms', () => {
  const googleInput = (ageMs) => {
    const input = fixture();
    const [route] = input.evidence.routes;
    input.evidence.work.target.model = 'gemini-4-neon';
    input.evidence.work.target.options = { thought_level: 'medium' };
    Object.assign(route.binding, {
      model: 'gemini-4-neon', options: { thought_level: 'medium' },
      providerInstanceId: 'antigravity-personal', lab: 'google', quotaPoolId: 'google',
    });
    route.dispatch.binding = structuredClone(route.binding);
    for (const hostEntry of input.live.hosts) {
      hostEntry.providers.push({
        providerInstanceId: 'antigravity-personal', lab: 'google', quotaPoolId: 'google',
      });
    }
    input.live.quota.status.sources.agy = 't3-cache';
    input.live.quota.status.pools.google = {
      lab: 'google', driver: 'antigravity', knownAccounts: 1, viableAccounts: 1,
      degradedAccounts: 0, partial: false, duplicates: 0, hold: null, stale: false,
      historicalBlock: false, quotaPressure: 4.63, remaining: 68.2, sessionRemaining: 84.5,
      forecast: 14.32, fable: null, state: 'ok', degraded: false,
      oldestCheckedAt: iso(NOW - ageMs),
    };
    return input;
  };
  const ok = reservations.derivePlacement(googleInput(390_000));
  expect(ok.hold).toBeNull();
  const check = evaluatePlacement(ok.evidence, { localHost: LOCAL, now: NOW }).get(PEER);
  expect(check.reasons).toEqual([]);
  expect(check.quotaPressure).toEqual({ poolId: 'google', multiplier: 4.63, remainingPct: 68.2 });
  expect(reservations.derivePlacement(googleInput(390_001)).hold).toBeTruthy();
});

function classRead(route, localHost, at, facts) {
  return { host: route.host, environmentId: route.environmentId,
    clock: route.host === localHost ? 'driver' : 'peer',
    observation: { host: route.host, observedAt: at,
      facts: Object.fromEntries(Object.entries(facts).map(([name, value]) => [name, {
        state: value === null ? 'unknown' : 'observed', value, observedAt: at,
      }])) },
  };
}

test.each(['work.unattended', 'additionalClasses'])(
  'holds hosted unattended work with an accepting card and unknown AC via %s', (field) => {
    const input = fixture(Date.now() - 10, 'axat-vps', 'axat-vps');
    input.evidence.work.unattended = field === 'work.unattended';
    input.evidence.work.additionalClasses = field === 'additionalClasses' ? ['unattended'] : [];
    const [route] = input.evidence.routes;
    route.fleet.policy.accepts = ['unattended'];
    input.classObservations = [classRead(route, 'axat-vps', input.now - 50, { ac: null })];
    const derived = reservations.derivePlacement(input);
    const result = runCli(derived.evidence ?? advisory(input));
    expect(result.exitCode, result.stderr.toString()).toBe(2);
    expect(derived.hold).toBeTruthy();
  },
);

test.each(TASK_CLASSES)('uses the installed fleet fact semantics for %s', (task) => {
  const input = fixture(NOW, LOCAL);
  const [route] = input.evidence.routes;
  const { work } = input.evidence;
  work.additionalClasses = [task];
  route.fleet.policy.accepts = [task];
  const card = { ...route.fleet.policy, host: LOCAL };
  const facts = Object.fromEntries(REQUIRED_FACTS[task].map((key) => [key, true]));
  if (task === 'heavy-cpu') Object.assign(facts, { cpus: 8, 'mem.available.kib': 1024 });
  const variants = [facts, {}, ...REQUIRED_FACTS[task].flatMap((key) =>
    [false, null, 'yes'].map((value) => ({ ...facts, [key]: value })))];
  for (const values of variants) {
    const capture = classRead(route, LOCAL, NOW - 50, values);
    const verdict = classify(JSON.stringify({ card, observation: capture.observation, task, nowMs: NOW }));
    expect(checkLiveTaskClasses(route, work, LOCAL, [capture], NOW).reasons.length === 0)
      .toBe(verdict.state === 'eligible');
  }
});

test('admits teams-read only on fresh observed Work container access', () => {
  const input = fixture(NOW, LOCAL);
  const [route] = input.evidence.routes;
  const { work } = input.evidence;
  work.additionalClasses = ['teams-read'];
  route.fleet.policy.accepts = ['teams-read'];
  const facts = { 'ardia.cli': true, display: true, 'container-access': true };
  const reasons = (values, at = NOW - 50) =>
    checkLiveTaskClasses(route, work, LOCAL, [classRead(route, LOCAL, at, values)], NOW).reasons;
  expect(reasons(facts)).toEqual([]);
  for (const value of [false, null, 'true', 1]) {
    expect(reasons({ ...facts, 'container-access': value })).not.toEqual([]);
  }
  const { 'container-access': _omitted, ...withoutAccess } = facts;
  expect(reasons(withoutAccess)).not.toEqual([]);
  expect(reasons(facts, NOW - 120_000)).not.toEqual([]);
  route.fleet.policy.denies = ['teams-read'];
  expect(reasons(facts)).not.toEqual([]);
});

test.each([
  ['absent capture', (f) => { f.classObservations = []; }],
  ['stale capture', (f) => { f.classObservations[0].observation.observedAt = NOW - 120_000; }],
  ['stale host card', (f) => { f.evidence.routes[0].fleet.observedAt = NOW - 120_000; }],
  ['future capture', (f) => { f.classObservations[0].observation.observedAt = NOW + 1; }],
  ['mismatched observed hostname', (f) => { f.classObservations[0].observation.host = PEER; }],
  ['mismatched captured environment', (f) => { f.classObservations[0].environmentId = 'other-env'; }],
  ['conflicting duplicate', (f) => { f.classObservations.push(f.classObservations[0]); }],
  ['false AC', (f) => { f.classObservations[0].observation.facts.ac.value = false; }],
  ['stale individual fact', (f) => { f.classObservations[0].observation.facts.ac.observedAt--; }],
  ['positive verdict without facts', (f) => {
    f.classObservations[0].observation = { host: LOCAL, observedAt: NOW - 50, placement: { unattended: 'eligible' } };
  }],
])('excludes unattended work with %s in prefilter, derivation and CLI logic', (_label, change) => {
  const input = fixture(NOW, LOCAL);
  const [route] = input.evidence.routes;
  input.evidence.work.unattended = true;
  route.fleet.policy.accepts = ['unattended'];
  input.classObservations = [classRead(route, LOCAL, NOW - 50, { ac: true })];
  change(input);
  expect(checkLiveTaskClasses(route, input.evidence.work, LOCAL, input.classObservations, NOW).reasons)
    .not.toEqual([]);
  expect(reservations.derivePlacement(input).evidence).toBeNull();
  expect(evaluatePlacement(advisory(input), { localHost: LOCAL, now: NOW }).get(LOCAL).reasons)
    .not.toEqual([]);
});

test('requires all task classes and observed closed lid with existing iosatellite guards', () => {
  const input = fixture(NOW, 'iosatellite');
  const [route] = input.evidence.routes;
  input.evidence.work.additionalClasses = ['unattended', 'heavy-cpu'];
  route.fleet.policy.accepts = ['unattended', 'heavy-cpu'];
  route.fleet.unattended = { ac: true, closedLid: true, ssh: true, t3: true };
  const facts = { ac: true, lid: 'closed', cpus: 4, 'mem.available.kib': 8192 };
  input.classObservations = [classRead(route, LOCAL, NOW - 50, facts)];
  expect(reservations.derivePlacement(input).hold).toBeNull();
  for (const changes of [{ lid: 'open' }, { cpus: null }, { ac: false }]) {
    input.classObservations = [classRead(route, LOCAL, NOW - 50, { ...facts, ...changes })];
    expect(reservations.derivePlacement(input).evidence).toBeNull();
  }
  input.classObservations = [classRead(route, LOCAL, NOW - 50, facts)];
  route.fleet.unattended.t3 = false;
  expect(reservations.derivePlacement(input).evidence).toBeNull();
});

test('eligible peers remain available when the control origin cannot run the class', () => {
  const now = Date.now() - 10;
  const originHost = 'axat-vps';
  const input = fixture(now, originHost, originHost);
  const peers = ['io', 'iobook'];
  for (const host of peers) {
    const candidate = fixture(now, host, originHost);
    input.evidence.routes.push(...candidate.evidence.routes);
    input.nonRepositories.push(...candidate.nonRepositories);
  }
  input.evidence.work.additionalClasses = ['unattended'];
  input.classObservations = input.evidence.routes.map((route) => {
    route.fleet.policy.accepts = ['unattended'];
    return classRead(route, originHost, now - 50, { ac: route.host === originHost ? null : true });
  });
  const derived = reservations.derivePlacement(input);
  expect(derived.evidence.routes.map(({ host }) => host)).toEqual(peers);
  const cli = runCli(advisory(input));
  expect(cli.exitCode, cli.stderr.toString()).toBe(0);
  const { placement } = JSON.parse(cli.stdout.toString());
  expect(placement.routes.map(({ host }) => host).sort()).toEqual(peers);
  expect(placement.excluded.find(({ host }) => host === originHost).reasons.join(' '))
    .toMatch(/unattended/);
});

function useRemoteParent(input) {
  const { thread } = input.live.origin;
  const parent = { environmentId: 'env-iobox', threadId: thread.parentThreadId };
  input.trustedOrigin.parentEnvironmentId = parent.environmentId;
  Object.assign(thread, { delegatedFrom: parent, parentThreadId: null, relationshipToParent: null });
  const member = input.live.hosts.find(({ host }) => host === LOCAL);
  for (const [page] of member.scans) page.result.threads[0] = structuredClone(thread);
}

test('admits a genuine cross-environment delegated origin with its original active run', () => {
  const input = fixture();
  useRemoteParent(input);
  expect(reservations.derivePlacement(input).hold).toBeNull();
});

test.each(['bin/axstack-entry.js', 'tools/axnet-load/axnet-load.js'])(
  'ranks the complete live source evidence at %s', (entry) => {
    const evidence = advisory(fixture(Date.now() - 10));
    const result = runCli(evidence, entry);
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const report = JSON.parse(result.stdout.toString());
    expect(report.recommendation.host).toBe(PEER);
    expect(report.placement.grantsAuthority).toBe(false);
    expect(report.placement.routes[0]).toMatchObject({
      evidenceSchemaVersion: 2, evidenceSha256: liveEvidenceDigest(evidence),
    });
  },
);

function demand(input, host, thread, passes = [0, 1]) {
  const carrier = input.live.hosts.find((entry) => entry.host === host);
  for (const pass of passes) {
    const { result } = carrier.scans[pass].at(-1);
    result.threads.push({
      threadId: 'other-thread', latestRunId: 'other-run', status: 'queued',
      projectId: 'unrelated-project', providerInstanceId: 'codex-personal',
      model: MODEL, ...thread,
    });
    result.total++;
  }
}

test.each([
  ['missing origin', (f) => { delete f.trustedOrigin; }],
  ['second driver', (f) => { f.driver.threadId = 'competing-driver'; }],
  ['new run after wake', (f) => { f.driver.runId = 'after-wake'; }],
  ['different project', (f) => { f.live.origin.project.id = 'other'; }],
  ['different origin environment', (f) => { f.live.origin.environmentId = 'env-iobox'; }],
  ['missing local parent', (f) => { delete f.live.origin.thread.parentThreadId; }],
  ['different local parent', (f) => { f.live.origin.thread.parentThreadId = 'different'; }],
  ['fork lineage', (f) => { f.live.origin.thread.relationshipToParent = 'fork'; }],
  ['user-created apparent subagent', (f) => { f.live.origin.thread.createdBy = 'user'; }],
  ['non-MCP apparent subagent', (f) => { f.live.origin.thread.creationSource = 'web'; }],
  ['same-environment remote lineage', (f) => {
    f.live.origin.thread.delegatedFrom = { environmentId: f.driver.environmentId, threadId: 'owner-thread' };
  }],
  ['missing remote parent', (f) => { useRemoteParent(f); delete f.live.origin.thread.delegatedFrom; }],
  ['different remote parent environment', (f) => {
    useRemoteParent(f);
    f.live.origin.thread.delegatedFrom.environmentId = 'env-axat-vps';
  }],
  ['conflicting local and remote lineage', (f) => {
    useRemoteParent(f);
    Object.assign(f.live.origin.thread, { parentThreadId: 'owner-thread', relationshipToParent: 'subagent' });
  }],
  ['conflicting inventory parent', (f) => {
    useRemoteParent(f);
    const member = f.live.hosts.find(({ host }) => host === LOCAL);
    for (const [page] of member.scans) page.result.threads[0].delegatedFrom.threadId = 'somebody-else';
  }],
  ['different active run', (f) => { f.live.origin.thread.activeRunId = 'other-run'; }],
  ['unproved original run', (f) => { f.live.origin.run.status = 'waiting'; }],
  ['different grant sender', (f) => { f.live.origin.grant.senderThreadId = 'someone-else'; }],
  ['increased limits', (f) => { f.trustedOrigin.maxTotalActiveRunsPerLab = 5; }],
  ['fixture counts added to observations', (f) => { f.evidence.slots = []; }],
  ['missing host', (f) => { f.live.hosts.pop(); }],
  ['duplicated environment', (f) => { f.live.hosts[0].environmentId = f.driver.environmentId; }],
  ['filtered pages', (f) => { f.live.hosts[0].scans[0][0].request.includeSubagents = false; }],
  ['stale page', (f) => { f.live.hosts[0].scans[0][0].sentAt = NOW - 120_000; }],
  ['future page', (f) => { f.live.hosts[0].scans[1][0].receivedAt = NOW + 1; }],
  ['incomplete page', (f) => { f.live.hosts[0].scans[0][0].result.nextCursor = 1; }],
  ['conflicting pages', (f) => demand(f, 'iobox', {}, [1])],
  ['unknown provider', (f) => demand(f, 'iobox', { providerInstanceId: 'unknown' })],
  ['unknown model lab', (f) => demand(f, 'iobox', { model: 'unknown' })],
  ['quota cache fallback', (f) => { f.live.quota.status.sources.hub = 'cache'; }],
  ['quota supplied by a fixture', (f) => { f.live.quota.status.source = 'usage-file'; }],
  ['quota stale account', (f) => { f.live.quota.status.pools.openai.stale = true; }],
  ['quota without viable accounts', (f) => { f.live.quota.status.pools.openai.viableAccounts = 0; }],
  ['quota timestamp outside capture', (f) => { f.live.quota.status.now = iso(NOW - 90_000); }],
  ['different shared pool', (f) => { f.evidence.routes[0].binding.quotaPoolId = 'invented'; }],
  ['missing null project proof', (f) => { f.nonRepositories = []; }],
  ['stale null project proof', (f) => { f.nonRepositories[0].observedAt = NOW - 120_000; }],
  ['different null project proof', (f) => { f.nonRepositories[0].projectId = 'unrelated'; }],
  ['unknown directory ancestry', (f) => { f.nonRepositories[0].directories.pop(); }],
  ['symlink or missing directory', (f) => { f.nonRepositories[0].directories[0].direct = false; }],
  ['Git marker in ancestor', (f) => { f.nonRepositories[0].directories[1].gitMarkers = ['HEAD']; }],
  ['duplicate project canonical key', (f) => {
    f.evidence.routes[0].fleet.projects[0].entries[1].repo = REPO;
  }],
])('holds live placement with %s', (_case, change) => {
  const input = fixture();
  change(input);
  const result = reservations.derivePlacement(input);
  expect(result.hold).toBeTruthy();
  expect(result.evidence).toBeNull();
});

test('counts unrelated active and pending runs across all hosts under tighter limits', () => {
  const input = fixture();
  demand(input, 'iobox', { status: 'running' });
  demand(input, 'iosatellite', { latestRunId: null });
  const result = reservations.derivePlacement(input);
  expect(result.hold).toBeNull();
  expect(result.pools.find(({ lab }) => lab === 'openai')).toMatchObject({
    occupied: 3, free: 1, labSlots: { occupied: 3, free: 1 },
  });

  for (const field of ['maxTotalActiveRunsPerLab', 'maxTotalActiveRunsPerSharedPool']) {
    const tighter = structuredClone(input);
    tighter.trustedOrigin[field] = 3;
    expect(reservations.derivePlacement(tighter).hold).toBeTruthy();
  }
  const tighter = structuredClone(input);
  tighter.trustedOrigin.totalByLab = { openai: 3 };
  expect(reservations.derivePlacement(tighter).hold).toBeTruthy();
  demand(input, 'axat-vps', {});
  expect(reservations.derivePlacement(input).hold).toBeTruthy();
});

test('one known incoming placement occupies the peer slot before the fleet cap', () => {
  const input = fixture();
  demand(input, PEER, { delegatedFrom: { environmentId: 'env-axat-vps', threadId: 'other-driver' } });
  const result = reservations.derivePlacement(input);
  expect(result.hold).toBeTruthy();
  expect(result.fleet).toMatchObject({ occupied: 1, free: 1 });
  expect(result.slots.find(({ host }) => host === PEER)).toMatchObject({ occupied: 1, free: 0 });
});

test('a peer quota capture uses source time with a bounded peer clock', () => {
  const input = fixture();
  const quota = input.live.quota;
  quota.host = PEER;
  quota.status.now = iso(NOW + 19_946);
  quota.status.pools.openai.oldestCheckedAt = quota.status.now;
  quota.clockBrackets = [
    { sentAt: NOW - 60, receivedAt: NOW - 60, peerAt: NOW + 19_940 },
    { sentAt: NOW - 40, receivedAt: NOW - 40, peerAt: NOW + 19_960 },
  ];
  expect(reservations.derivePlacement(input).hold).toBeNull();
  quota.clockBrackets[1].peerAt++;
  expect(reservations.derivePlacement(input).evidence).toBeNull();
});

test('reads subsequent pages and treats a split or duplicate quota mapping as unknown', () => {
  const input = fixture();
  demand(input, LOCAL, {});
  const local = input.live.hosts.find(({ host }) => host === LOCAL);
  for (const scan of local.scans) {
    const [page] = scan;
    const second = structuredClone(page);
    second.request.cursor = 1;
    second.sentAt += 2;
    second.receivedAt += 2;
    second.result.threads = [page.result.threads.pop()];
    page.result.nextCursor = 1;
    scan.push(second);
  }
  const cap = reservations.derivePlacement(input);
  expect(cap.hold).toBeNull();
  expect(cap.pools.find(({ lab }) => lab === 'openai').occupied).toBe(2);

  const changed = structuredClone(input);
  changed.live.hosts.find(({ host }) => host === LOCAL).scans[1][1].result.threads[0]
    = changed.live.hosts.find(({ host }) => host === LOCAL).scans[1][0].result.threads[0];
  expect(reservations.derivePlacement(changed).hold).toBeTruthy();
  local.providers.push({ providerInstanceId: 'copied', lab: 'openai', quotaPoolId: 'another-pool' });
  expect(reservations.derivePlacement(input).hold).toBeTruthy();
});

test('retains existing peer guards and excludes live writers even with free capacity', () => {
  const blocked = fixture(Date.now() - 10);
  blocked.evidence.routes[0].fleet.access.parentRead = false;
  const result = runCli(advisory(blocked));
  expect(result.exitCode, result.stderr.toString()).toBe(2);
  expect(JSON.parse(result.stdout.toString()).placement.excluded
    .find(({ host }) => host === PEER).reasons.join(' ')).toMatch(/reciprocal/);

  const writer = fixture();
  const route = writer.evidence.routes[0];
  writer.evidence.work.target.role = route.binding.role = route.dispatch.binding.role = 'axstack-author';
  route.binding.isolation = route.dispatch.binding.isolation = 'worktree';
  expect(reservations.derivePlacement(writer).hold).toBeTruthy();
  expect(evaluatePlacement(advisory(writer), { now: NOW, localHost: LOCAL })
    .get(PEER).reasons).toContain('live placement is limited to read-only work');
});

function append(items, input, kind, fields, at) {
  const position = items.length;
  const item = {
    position, itemId: crypto.randomUUID(), runId: input.driver.runId,
    sourceThreadId: input.driver.threadId, updatedAt: iso(at),
    type: 'assistant_message', visibility: 'local', createdBy: 'agent',
    creationSource: 'provider', status: 'completed', textTruncated: false,
    text: JSON.stringify({ schema: 'axstack-placement/1', kind, ...fields }),
  };
  items.push(item);
  return item;
}

export function reserve(items, input, reservationId, at, expiresAt = NOW + 1_000) {
  const { host, binding, fleet } = input.evidence.routes[0];
  const reservation = append(items, input, 'reserve', { reservationId, host, binding,
    scope: input.evidence.work.scope, projectPath: fleet.inputs.checkoutPath,
    label: 'Scoped probe', writerLabs: [] }, at);
  return append(items, input, 'recheck', { reservationId,
    reservationItemId: reservation.itemId, outcome: 'pass', expiresAt }, at + 1);
}

export function plannedAttempt(input, itemId, at) {
  const { binding, fleet } = input.evidence.routes[0];
  const { lab, quotaPoolId, ...target } = binding;
  const { environmentId, threadId, runId } = input.driver;
  const { grantId, briefDigest, base, requiredHead, paths } = input.evidence.work.scope;
  return {
    schemaVersion: target.environmentId === environmentId ? 2 : 1,
    attemptId: `attempt-${itemId}`, clientRequestId: `key-${itemId}`, marker: `marker-${itemId}`,
    parent: { environmentId, threadId, runId }, savedAt: iso(at),
    target: { ...target, role: 'research', label: 'Scoped probe', projectPath: fleet.inputs.checkoutPath },
    inputs: { grantId, briefSha256: briefDigest, repository: 'owner/axstack',
      base, head: requiredHead, paths },
    writerLabs: [],
  };
}

export function save(items, input, reservationId, recheck, at) {
  const attempt = plannedAttempt(input, JSON.parse(recheck.text).reservationItemId, at);
  append(items, input, 'save', { reservationId, recheckItemId: recheck.itemId, attempt }, at);
  return attempt;
}

export function activity(input, items, ...updates) {
  const boundary = { position: items.length - 1, itemId: items.at(-1)?.itemId ?? null,
    observedAt: input.now - 1 };
  const page = { afterPosition: -1, read: {
    thread: { threadId: input.driver.threadId, itemCount: items.length },
    nextPosition: items.at(-1)?.position ?? null, hasMore: false, items: structuredClone(items),
  } };
  return Object.assign(input, { history: { boundary, pages: [page] } }, ...updates);
}

function rankReport(report, now, sampledAt = now) {
  return { ...rankPlacement({
    evidence: report.evidence, now, localHost: LOCAL, pool: HOSTS,
    manifest: HOSTS.map((hostname) => ({ hostname })),
    samples: Object.fromEntries(HOSTS.map((host) => [host, {
      ok: true, probe: 'ssh', cpus: 8, load: [0, 0, 0], memTotalBytes: 32 * 1024 ** 3,
      memAvailableBytes: 30 * 1024 ** 3, ioPsi: [0, 0, 0], diskIops: 0, sampledAt,
    }])), maxLoad: 0.8, minMemGib: 8,
  }), localHost: LOCAL, generatedAt: iso(now) };
}

function fixtureRank({ evidence }, now) {
  const { live, ...facts } = structuredClone(evidence);
  const [route] = facts.routes;
  route.fleet.projects[0].entries.pop();
  const stamp = { clock: 'driver', observedAt: now - 1, expiresAt: now + 100 };
  facts.slots = [{ host: route.host }, { lab: route.binding.lab }].map((scope) => ({
    ...stamp, scope, limit: 5, occupied: 0, reserved: 0, source: 'placement-fixture', authority: 'fixture',
  }));
  facts.quotaPools = [{ ...stamp, id: route.binding.quotaPoolId, lab: route.binding.lab,
    source: 'axstack-quota', state: 'ok', quotaPressure: 1.4, remainingPct: 70 }];
  return rankReport({ evidence: { ...facts, schemaVersion: 1 } }, now);
}

function activePeer(attempt, at) {
  const { environmentId, projectId, providerInstanceId, model, runtimeMode, options, projectPath, label }
    = attempt.target;
  const { parent } = attempt;
  const threadId = 'original-peer';
  const runId = 'original-peer-run';
  const seen = iso(at);
  const row = {
    threadId, projectId, providerInstanceId, model,
    delegatedFrom: { environmentId: parent.environmentId, threadId: parent.threadId },
    status: 'running', latestRunId: runId,
  };
  const link = `[Scoped probe](t3-thread://v2/${environmentId}/${threadId})`;
  const source = { environmentId, threadId, runId, attemptId: attempt.attemptId, observedAt: seen };
  const peer = { environmentId, label, observedAt: seen,
    pages: [{ afterPosition: -1, read: {
      thread: { ...row, runtimeMode, link, activeRunId: runId, runCount: 1,
        itemCount: 1, worktreePath: null },
      recentRuns: [{ runId, ordinal: 1, status: 'running', providerInstanceId, model,
        requestedAt: iso(at - 10), startedAt: iso(at - 9), completedAt: null }],
      items: [{ position: 0, itemId: 'original-prompt', runId, sourceThreadId: threadId,
        type: 'user_message', visibility: 'local', status: 'completed', textTruncated: false,
        text: `Placement-Original: ${attempt.marker}` }],
      nextPosition: 0, hasMore: false,
    } }] };
  const witnesses = { inputs: { ...source, source: 'verified-inputs', options,
    assignment: { ...attempt.inputs, parent, role: attempt.target.role },
    workspace: { projectId, projectPath, isolation: 'shared', worktreePath: null } } };
  const page = { cursor: null, nextCursor: null };
  return { row, evidence: {
    parentHistory: { ...parent, observedAt: seen, pages: [{ ...page, records: [] }] },
    peerHistory: { environmentId, projectId, label, observedAt: seen,
      pages: [{ ...page, records: [{ peer, witnesses }] }] },
  } };
}

export function directRequest(attempt, reservationId) {
  const { role, isolation, runtimeMode, environmentId, projectId, providerInstanceId, model, options }
    = attempt.target;
  return { role, isolation, runtimeMode, clientRequestId: attempt.clientRequestId,
    target: { environmentId, projectId, providerInstanceId, model, options },
    task: `Placement-Original: ${attempt.marker}\nPlacement-Reservation: ${reservationId}` };
}

function requireObservedAc(input, at) {
  const [route] = input.evidence.routes;
  input.evidence.work.unattended = true;
  route.fleet.policy.accepts = ['unattended'];
  route.clockBrackets[0] = { sentAt: at - 1, receivedAt: at - 1, peerAt: at - 1 };
  input.classObservations = [classRead(route, input.evidence.local.host, at, { ac: true })];
}

function verifyDirectAdmission(scenario) {
  let current = NOW;
  const admission = reservations.createPlacementAdmission(() => current);
  const duplicate = reservations.createPlacementAdmission(() => current);
  const items = [];
  const original = fixture(NOW + 100);
  if (['expired class reading', 'removed class after prepare'].includes(scenario)) {
    requireObservedAc(original, original.now - 70);
  }
  const check = reserve(items, original, 'first', NOW + 80);
  current = original.now;
  const preSave = reservations.derivePlacement(activity(original, items, { forReservation: 'first' }));
  const planned = directRequest(plannedAttempt(original, items[0].itemId, NOW + 102), 'first');
  expect(preSave.hold).toBeNull();
  expect(admission.prepare(preSave, rankReport(preSave, current - 1), planned)).toBe(false);
  if (scenario === 'fixture ranking') {
    const ranked = fixtureRank(preSave, current);
    expect(ranked.placement.routes[0].host).toBe(PEER);
    expect(admission.prepare(preSave, ranked, planned)).toBe(false);
  }
  expect(admission.prepare(preSave, rankReport(preSave, current), planned)).toBe(true);
  if (scenario === 'duplicate guard') {
    const second = reservations.derivePlacement(structuredClone(original));
    const prepared = duplicate.prepare(second, rankReport(second, current), planned);
    expect(prepared).toBe(false);
  }
  const attempt = save(items, original, 'first', check, NOW + 102);
  const savedInput = activity(fixture(NOW + 200), items, { forReservation: 'first' });
  if (scenario.startsWith('earlier ')) {
    const request = directRequest(attempt, 'first');
    if (scenario === 'earlier key') request.task = request.task.replace(attempt.marker, 'other');
    else request.clientRequestId = 'other';
    const call = append(items, original, 'activity', {}, NOW + 150);
    Object.assign(call, { type: 'dynamic_tool', text: JSON.stringify({ toolName: 'delegate_task', input: request }) });
    const blocked = reservations.derivePlacement(activity(savedInput, items));
    expect(blocked.reservations[0]).toMatchObject({ charged: true, submissionCount: 1 });
    expect(admission.consume(blocked, null, planned)).toBe(false);
    return;
  }
  if (scenario === 'expired dispatch') savedInput.evidence.routes[0].dispatch.expiresAt = savedInput.now + 5;
  if (scenario === 'expired class reading') requireObservedAc(savedInput, savedInput.now - 119_995);
  const saved = reservations.derivePlacement(savedInput);
  expect(saved.hold).toBeNull();
  const calls = [];
  let peer;
  current = savedInput.now;
  const ranked = rankReport(saved, current);
  const request = directRequest(attempt, 'first');
  if (scenario === 'duplicate guard') {
    expect(admission.consume(saved, ranked, request)).toBe(true);
    expect(duplicate.consume(saved, ranked, request)).toBe(false);
    return;
  }
  if (['synthetic ranking', 'fixture ranking', 'different live ranking', 'report mutation'].includes(scenario)) {
    let proof = ranked;
    if (scenario === 'synthetic ranking') delete proof.placement.routes[0].evidenceSha256;
    if (scenario === 'fixture ranking') proof = fixtureRank(saved, current);
    if (scenario === 'report mutation') saved.evidence.live.quota.status.pools.openai.remaining--;
    if (scenario === 'different live ranking') {
      const other = structuredClone(saved);
      other.evidence.live.quota.status.pools.openai.remaining--;
      proof = rankReport(other, current);
    }
    expect(admission.consume(saved, proof, request)).toBe(false);
    return;
  }
  const peerStarted = scenario === 'interrupted receipt';
  if (!peerStarted && scenario !== 'gap before call') {
    if (scenario === 'different marker') request.task = request.task.replace(attempt.marker, 'other');
    else if (scenario === 'changed task') request.task += '\nChanged after prepare';
    else current += 10;
    if (admission.consume(saved, ranked, request)) calls.push(request);
    expect(calls).toEqual([]);
    expect(admission.consume(saved, ranked, planned)).toBe(false);
    return;
  }
  expect(admission.consume(saved, ranked, request)).toBe(true);
  if (peerStarted) expect(() => {
    calls.push(request);
    peer = activePeer(attempt, NOW + 230);
    throw new Error('interrupted after peer start');
  }).toThrow('interrupted after peer start');

  current = NOW + 250;
  const replay = reservations.createPlacementAdmission(() => current);
  expect(replay.prepare(preSave, rankReport(preSave, current), planned)).toBe(false);
  expect(replay.prepare(saved, rankReport(saved, current), request)).toBe(false);
  expect(replay.consume(saved, ranked, request)).toBe(false);
  expect(admission.consume(saved, ranked, request)).toBe(false);
  if (!peerStarted) {
    const wake = activity(fixture(current), items, { forReservation: 'first' });
    const fresh = reservations.derivePlacement(wake);
    expect(fresh.reservations[0]).toMatchObject({ charged: true, submissionCount: 0 });
    expect(replay.consume(fresh, rankReport(fresh, current), request)).toBe(false);
    expect(calls).toEqual([]);
    return;
  }

  const siblingHost = 'iosatellite';
  const sibling = fixture(NOW + 260, siblingHost);
  sibling.evidence.work.scope.paths = ['src/second.js'];
  sibling.evidence.routes[0].fleet.inputs.scope.paths = ['src/second.js'];
  demand(sibling, PEER, peer.row);
  activity(sibling, items);
  const unknownReceipt = reservations.derivePlacement(sibling);
  expect(unknownReceipt.reservations[0].charged).toBe(true);
  expect(unknownReceipt.hold).toBeTruthy();
  expect(unknownReceipt.fleet).toMatchObject({ occupied: 2, free: 0 });
  const competing = structuredClone(sibling);
  competing.driver.threadId = 'competing-driver';
  expect(reservations.derivePlacement(competing).evidence).toBeNull();

  sibling.reconciliations = [{ reservationId: 'first', throughItemId: items.at(-1).itemId,
    observedAt: NOW + 230, evidence: peer.evidence }];
  const recovered = reservations.derivePlacement(sibling);
  expect(recovered.reservations[0]).toMatchObject({ charged: true, receipt: { ok: true, state: 'live' } });
  expect(recovered.pools.find(({ lab }) => lab === 'openai')).toMatchObject({ occupied: 2, free: 2 });
  expect(recovered.fleet).toMatchObject({ occupied: 1, free: 1 });
  expect(rankReport(recovered, sibling.now).placement.routes.map(({ host }) => host))
    .toEqual([siblingHost]);
  expect(replay.prepare(reservations.derivePlacement({ ...sibling,
    evidence: savedInput.evidence, forReservation: 'first' }))).toBe(false);

  const wake = structuredClone(sibling);
  wake.driver.runId = 'new-driver-run';
  expect(reservations.derivePlacement(wake).evidence).toBeNull();
  expect(calls).toEqual([request]);
}

test.each(['different marker', 'changed task', 'expired dispatch', 'expired class reading',
  'removed class after prepare', 'earlier marker', 'earlier key', 'gap before call', 'interrupted receipt',
  'duplicate guard', 'synthetic ranking',
  'fixture ranking', 'different live ranking', 'report mutation'])(
  'checks the direct request and preserves charges after %s', verifyDirectAdmission,
);

test.each([
  ['standalone', ['tools/axnet-load/axnet-load.js']],
  ['multicall', ['bin/axstack-entry.js', 'load']],
])('describes both placement evidence formats through %s help', (_name, command) => {
  const result = Bun.spawnSync([process.execPath, ...command, '--help']);
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(result.stdout.toString()).toMatch(/version 1 fixture\s+evidence and version 2 derived live/i);
  // Expected to fail alone until the paired axnet-load help change lands.
  expect(result.stdout.toString()).toMatch(/advisory only/i);
  expect(result.stdout.toString()).toMatch(/read-only/i);
  expect(result.stdout.toString()).not.toMatch(/inactive for worker launch/i);
});

test('a held peer can be followed by one exact local save checked with the existing local procedure', () => {
  let current = NOW;
  const admission = reservations.createPlacementAdmission(() => current);
  const items = [];
  const first = fixture(NOW + 100);
  const peerCheck = reserve(items, first, 'peer', NOW + 80);
  save(items, first, 'peer', peerCheck, NOW + 82);
  const localInput = (now) => {
    const input = fixture(now, LOCAL);
    input.evidence.work.scope.paths = ['src/second.js'];
    input.evidence.routes[0].fleet.inputs.scope.paths = ['src/second.js'];
    return input;
  };
  const local = localInput(NOW + 200);
  const held = reservations.derivePlacement(activity(local, items));
  expect(rankReport(held, local.now).placement.routes.map(({ host }) => host)).toEqual([LOCAL]);
  const check = reserve(items, local, 'local', NOW + 150);
  current = local.now;
  const before = reservations.derivePlacement(activity(local, items, { forReservation: 'local' }));
  const planned = directRequest(plannedAttempt(local, items.at(-2).itemId, NOW + 202), 'local');
  expect(admission.prepare(before, rankReport(before, current), planned)).toBe(true);
  const attempt = save(items, local, 'local', check, NOW + 202);
  current = NOW + 300;
  const after = reservations.derivePlacement(activity(localInput(current), items, { forReservation: 'local' }));
  expect(after.hold).toBeNull();
  expect(after.reservations.map(({ id, charged }) => [id, charged])).toEqual([['peer', true], ['local', true]]);
  expect(admission.consume(after, rankReport(after, current), directRequest(attempt, 'local'))).toBe(true);

  const { target, role, isolation, runtimeMode } = directRequest(attempt, 'local');
  const { peer: child } = activePeer(attempt, current).evidence.peerHistory.pages[0].records[0];
  const { thread, recentRuns } = child.pages[0].read;
  const [run] = recentRuns;
  run.executedModel = `${target.model}-medium`;
  const { threadId: childThreadId, link, projectId } = thread;
  const taskId = 'local-task';
  const projection = {
    task: { ...run, taskId, childThreadId, link, workState: 'working', latestTerminalStatus: null,
      options: Object.entries(target.options).map(([id, value]) => ({ id, value })) },
    thread: { thread, recentRuns },
  };
  const request = { taskId, childThreadId, parentWorktreePath: null, environmentId: target.environmentId,
    projectId, runtimeMode, delegateArgs: { role, isolation,
      target: { providerInstanceId: target.providerInstanceId, model: target.model, options: target.options } } };
  const file = (name, value) => {
    const path = `${TEMP}/${name}.json`;
    writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
    return path;
  };
  const result = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/launch-check.js', 'compare',
    '--request', file('local-request', request), '--projection', file('local-projection', projection), '--json']);
  expect(result.exitCode, result.stdout.toString()).toBe(0);
});

const FRESH_MS = 120_000;
const stamp = (fact, at) => Object.assign(fact, { observedAt: at, expiresAt: at + FRESH_MS });
// Each live placement observation except quota, which stays separately fresh.
const AGED = {
  'host card': (f, at) => stamp(f.evidence.routes[0].fleet, at),
  'dispatch binding': (f, at) => stamp(f.evidence.routes[0].dispatch, at),
  'null project proof': (f, at) => stamp(f.nonRepositories[0], at),
  'class observation': (f, at) => {
    f.classObservations = [classRead(f.evidence.routes[0], f.evidence.local.host, at, { ac: true })];
  },
  'origin capture': (f, at) => {
    const { origin } = f.live;
    Object.assign(origin, { sentAt: at, receivedAt: at + 1 });
    origin.grant.updatedAt = iso(at - 200);
    Object.assign(origin.run, { requestedAt: iso(at - 302), startedAt: iso(at - 300) });
  },
  'host demand scans': (f, at) => {
    f.live.hosts.forEach(({ scans }) => {
      scans.forEach(([page], pass) => {
        Object.assign(page, { sentAt: at + 2 * pass, receivedAt: at + 2 * pass + 1 });
      });
    });
  },
  'activity history': (f, at) => { f.history.boundary.observedAt = at; },
};

function ageLive(input, age) {
  const [route] = input.evidence.routes;
  const early = input.now - 200_000;
  route.clockBrackets[0] = { sentAt: early, receivedAt: early, peerAt: early };
  input.evidence.work.unattended = true;
  route.fleet.policy.accepts = ['unattended'];
  for (const change of Object.values(AGED)) change(input, input.now - age);
  return input;
}

function eligible(input) {
  const report = reservations.derivePlacement(input);
  return report.hold === null && evaluatePlacement(report.evidence,
    { localHost: LOCAL, now: input.now }).get(PEER).reasons.length === 0;
}

test.each([60_000, 119_999])('keeps live placement evidence usable at %i ms with fresh quota', (age) => {
  const input = ageLive(fixture(), age);
  const report = reservations.derivePlacement(input);
  expect(report.hold).toBeNull();
  const check = evaluatePlacement(report.evidence, { localHost: LOCAL, now: NOW }).get(PEER);
  expect(check.reasons).toEqual([]);
  expect(check.evidenceAgesMs).toMatchObject({ fleet: age, dispatch: age });
  expect(checkLiveTaskClasses(input.evidence.routes[0], input.evidence.work, LOCAL,
    input.classObservations, NOW)).toEqual({ reasons: [], expiresAt: NOW - age + FRESH_MS });
  expect(accountLiveCapacity(advisory(input), NOW))
    .toMatchObject({ hold: null, expiresAt: NOW - age + FRESH_MS });
  expect(rankReport(report, NOW).placement.routes.map(({ host }) => host)).toEqual([PEER]);
});

test.each(Object.keys(AGED).flatMap((name) => [120_000, 180_000, -1].map((age) => [name, age])))(
  'rejects a %s aged %i ms', (name, age) => {
    const input = ageLive(fixture(), 60_000);
    AGED[name](input, NOW - age);
    expect(eligible(input)).toBe(false);
  },
);

test.each(['host card', 'dispatch binding', 'null project proof'])('keeps a tighter %s expiry', (name) => {
  const input = ageLive(fixture(), 60_000);
  const [route] = input.evidence.routes;
  const fact = { 'host card': route.fleet, 'dispatch binding': route.dispatch,
    'null project proof': input.nonRepositories[0] }[name];
  fact.expiresAt = NOW;
  expect(eligible(input)).toBe(false);
});

test.each([[89_999, true], [90_000, false]])('keeps 90-second quota with %i ms old capture', (age, ok) => {
  const input = ageLive(fixture(), 60_000);
  Object.assign(input.live.quota, { sentAt: NOW - age, receivedAt: NOW - age + 10 });
  input.live.quota.status.now = iso(NOW - age);
  input.live.quota.status.pools.openai.oldestCheckedAt = iso(NOW - age);
  expect(eligible(input)).toBe(ok);
});

test.each([[1_000, true], [1_001, false]])('keeps the one-second peer clock at %i ms', (width, ok) => {
  const input = ageLive(fixture(), 60_000);
  input.evidence.routes[0].clockBrackets[1] = { sentAt: NOW - width, receivedAt: NOW, peerAt: NOW - width };
  expect(eligible(input)).toBe(ok);
});

test.each([60_000, 119_999, 120_000, -1])('ranks a load probe %i ms old only within 120 seconds', (age) => {
  const report = reservations.derivePlacement(fixture());
  expect(rankReport(report, NOW, NOW - age).placement.routes.map(({ host }) => host))
    .toEqual(age >= 0 && age < FRESH_MS ? [PEER] : []);
});

test.each(['bin/axstack-entry.js', 'tools/axnet-load/axnet-load.js'].flatMap((entry) =>
  [[60_000, 0], [115_000, 0], [120_000, 2]].map(([age, code]) => [entry, age, code])))(
  'ranks live evidence through %s at %i ms with exit %i', (entry, age, code) => {
    const result = runCli(advisory(ageLive(fixture(Date.now() - 10), age)), entry);
    expect(result.exitCode, result.stderr.toString()).toBe(code);
    const { placement } = JSON.parse(result.stdout.toString());
    if (code === 0) expect(placement.routes.map(({ host }) => host)).toEqual([PEER]);
    else expect(placement.excluded.find(({ host }) => host === PEER).reasons).not.toEqual([]);
  },
);

test.each([[60_000, true], [119_999, true], [120_000, false]])(
  'prepares and consumes a live recheck %i ms after it was written', (age, admitted) => {
    let current = NOW;
    const admission = reservations.createPlacementAdmission(() => current);
    const items = [];
    const original = fixture(NOW + 100);
    const check = reserve(items, original, 'first', NOW + 80, NOW + 81 + FRESH_MS);
    current = original.now;
    const preSave = reservations.derivePlacement(activity(original, items, { forReservation: 'first' }));
    expect(preSave.hold).toBeNull();
    const planned = directRequest(plannedAttempt(original, items[0].itemId, NOW + 102), 'first');
    expect(admission.prepare(preSave, rankReport(preSave, current), planned)).toBe(true);
    const attempt = save(items, original, 'first', check, NOW + 102);
    current = NOW + 81 + age;
    const saved = reservations.derivePlacement(activity(fixture(current), items, { forReservation: 'first' }));
    if (admitted) expect(saved.hold).toBeNull();
    expect(admission.consume(saved, rankReport(saved, current), directRequest(attempt, 'first')))
      .toBe(admitted);
  },
);

test('rejects a live recheck window longer than 120 seconds', () => {
  const items = [];
  const input = fixture(NOW + 100);
  reserve(items, input, 'first', NOW + 80, NOW + 81 + FRESH_MS + 1);
  const report = reservations.derivePlacement(activity(input, items, { forReservation: 'first' }));
  expect(report.reservations[0].conflict).toBe(true);
  expect(report.hold).toBeTruthy();
});
