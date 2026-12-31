import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { hold, openHolds, syncHolds, thisHost } from './fleet-holds.test.mjs';

const loadPath = fileURLToPath(new URL('../runtime/fleet/load.mjs', import.meta.url));
const factsPath = fileURLToPath(new URL('../runtime/review/facts.mjs', import.meta.url));

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'axstack-runtime-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function fleetCli(t) {
  const home = scratch(t);
  syncHolds(home);
  const bin = join(home, 'bin');
  mkdirSync(bin);
  for (const command of ['sh', 'ssh']) {
    writeFileSync(join(bin, command), `#!/bin/sh
echo "$@" >> "$HOME/${command}.log"
printf '%s\\n' '0.50 0.50 0.50 1/100 1' \\
  'MemTotal: 16777216 kB' 'MemAvailable: 12582912 kB' '4' \\
  '---IO---' 'full avg10=0 avg60=0 avg300=0 total=0' \\
  '---DISK1---' '100.00 50.00' '8 0 sda 0 0 0 0 0 0 0' \\
  '---DISK2---' '101.00 50.00' '8 0 sda 0 0 0 0 0 0 0'
`, { mode: 0o700 });
  }
  const run = (...args) => spawnSync(process.execPath, [
    loadPath, '--json', '--local', 'fixture', ...args,
  ], { encoding: 'utf8', env: { ...process.env, HOME: home, PATH: bin } });
  return { home, run };
}

const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });

function gitRepo(t) {
  const repo = scratch(t);
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_SYSTEM: '/dev/null',
  };
  const git = (...args) => execFileSync('git', [
    '-C', repo, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgSign=false', ...args,
  ], { encoding: 'utf8', env }).trim();
  git('init', '--quiet');
  git('config', 'user.name', 'Fixture Writer');
  git('config', 'user.email', 'writer@example.invalid');
  function commit(path, contents) {
    writeFileSync(join(repo, path), contents);
    git('add', '--', path);
    git('commit', '--quiet', '-m', 'test: add fixture');
    return git('rev-parse', 'HEAD');
  }
  return { repo, git, commit };
}

test('fleet ranking applies pool eligibility, load caps, and host priority', async () => {
  const { rankHosts } = await import('../runtime/fleet/ranking.mjs');
  const gib = 1024 ** 3;
  const sample = (load) => ({
    ok: true, probe: 'fixture', cpus: 4, load: [load, load, load],
    memTotalBytes: 16 * gib, memAvailableBytes: 12 * gib,
    diskIops: 100, ioPsi: [0, 0, 0],
  });
  const ranked = rankHosts({
    manifest: ['preferred', 'quiet', 'busy', 'outside'].map(hostname => ({ hostname })),
    holds: openHolds(['preferred', 'quiet', 'busy', 'outside']),
    pool: ['quiet', 'preferred', 'busy', 'missing'],
    samples: { quiet: sample(0.5), preferred: sample(1), busy: sample(3), outside: sample(0) },
    hostPriority: ['busy', 'preferred'],
    loadCaps: { busy: 0.6 },
    maxLoad: 0.8,
    minMemGib: 2,
  });
  assert.equal(ranked.recommendation.host, 'preferred');
  assert.deepEqual(ranked.hosts.map(row => [row.host, row.rank]), [
    ['preferred', 1], ['quiet', 2], ['busy', undefined], ['outside', undefined],
  ]);
  assert.match(ranked.hosts[2].reason, /no headroom/);
  assert.match(ranked.hosts[3].reason, /not in routing pool/);
  assert.match(ranked.warnings[0], /missing.*not in the manifest/);
});

test('fleet load CLI shows help before reading config or running probes', () => {
  const result = spawnSync(process.execPath, [loadPath, '--help', '--fleet', '/dev/null'], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^Usage: node load\.mjs/);
  assert.match(result.stdout, /--fleet <path>/);
  assert.match(result.stdout, /--routing <path>/);
  assert.match(result.stdout, /--holds /);
  assert.match(result.stdout, /default manifest\s+still decides which of its hosts are confirmed/);
});

test('fleet load CLI prefers Axstack config, supports legacy and explicit paths, and rejects invalid policy', (t) => {
  const { home, run } = fleetCli(t);
  const axstack = join(home, '.config', 'axstack');
  const legacy = join(home, '.config', 'haoshoku');
  mkdirSync(axstack, { recursive: true });
  mkdirSync(legacy, { mode: 0o700 });
  const axstackFleet = join(axstack, 'fleet.json');
  const legacyFleet = join(legacy, 'fleet.json');
  const legacyRouting = join(legacy, 'fleet-routing.json');
  const fleet = {
    hosts: [{ hostname: 'fixture' }],
    loadCaps: { fixture: 0.5 },
    hostCeilings: { fixture: 0.75 },
    hostPriority: ['fixture'],
    localOnlyOrigins: ['fixture'],
    closedLidHosts: [],
  };
  writeJson(legacyFleet, { hosts: fleet.hosts });
  writeJson(legacyRouting, { pool: ['fixture'] });
  function report(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.deepEqual(report().thresholds.loadCaps, {});

  writeJson(axstackFleet, fleet);
  writeJson(join(axstack, 'fleet-routing.json'), { pool: ['fixture'] });
  const configured = report();
  assert.equal(configured.recommendation.host, 'fixture');
  assert.deepEqual(configured.thresholds.loadCaps, { fixture: 0.5 });
  assert.deepEqual(configured.thresholds.hostCeilings, { fixture: 0.75 });
  assert.deepEqual(configured.thresholds.hostPriority, ['fixture']);

  const overrides = report('--ceiling', 'fixture=50', '--priority', 'none');
  assert.deepEqual(overrides.thresholds.loadCaps, {});
  assert.deepEqual(overrides.thresholds.hostCeilings, { fixture: 0.5 });
  assert.deepEqual(overrides.thresholds.hostPriority, []);

  writeJson(axstackFleet, { ...fleet, localOnlyOrigins: ['unknown'] });
  writeJson(join(axstack, 'fleet-routing.json'), { pool: [] });
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /localOnlyOrigins/);
  assert.equal(report('--fleet', legacyFleet, '--routing', legacyRouting).recommendation.host, 'fixture');
});

test('fleet load CLI accepts a linked --fleet manifest but confirms hosts by the default one', (t) => {
  const { home, run } = fleetCli(t);
  const manifest = join(home, 'manifest.json');
  const routing = join(home, 'routing.json');
  writeJson(manifest, { hosts: [{ hostname: 'fixture' }] });
  writeJson(routing, { pool: ['fixture'] });

  for (const owner of ['axstack', 'haoshoku']) {
    const config = join(home, '.config', owner);
    mkdirSync(config, { recursive: true, mode: 0o700 });
    const link = join(config, 'fleet.json');
    symlinkSync(manifest, link);
    const implicit = run('--routing', routing);
    assert.equal(implicit.status, 1, `${owner}: ${implicit.stderr}`);
    assert.match(implicit.stderr, /fleet manifest.*unsafe file.*--fleet/);
    // A linked default manifest confirms no host, even when --fleet names it.
    const unconfirmed = run('--routing', routing, '--fleet', link);
    assert.equal(unconfirmed.status, 2, unconfirmed.stderr);
    assert.equal(JSON.parse(unconfirmed.stdout).noHeadroom, 'host identity not confirmed');
    rmSync(link);
    writeJson(link, { hosts: [{ hostname: 'fixture' }] });
    const linked = join(home, `${owner}-link.json`);
    symlinkSync(manifest, linked);
    const explicit = run('--routing', routing, '--fleet', linked);
    assert.equal(explicit.status, 0, explicit.stderr);
    assert.equal(JSON.parse(explicit.stdout).recommendation.host, 'fixture');
    rmSync(link);
  }
});

test('fleet load CLI refuses a dangling Axstack directory link before legacy fallback', (t) => {
  const { home, run } = fleetCli(t);
  const config = join(home, '.config');
  const legacy = join(config, 'haoshoku');
  const routing = join(home, 'routing.json');
  mkdirSync(legacy, { recursive: true });
  writeJson(join(legacy, 'fleet.json'), { hosts: [{ hostname: 'fixture' }] });
  writeJson(routing, { pool: ['fixture'] });
  rmSync(join(config, 'axstack'), { recursive: true });
  symlinkSync(join(home, 'absent'), join(config, 'axstack'));

  const result = run('--routing', routing);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /fleet manifest.*axstack.*unsafe directory.*--fleet/);
});

test('fleet load CLI rejects a percentage entered as a per-CPU load cap', (t) => {
  const { home, run } = fleetCli(t);
  const manifest = join(home, 'manifest.json');
  const routing = join(home, 'routing.json');
  const fleet = { hosts: [{ hostname: 'fixture' }] };
  writeJson(join(home, '.config/axstack/fleet.json'), fleet);
  writeJson(routing, { pool: ['fixture'] });
  writeJson(manifest, { ...fleet, loadCaps: { fixture: 75 } });
  const result = run('--fleet', manifest, '--routing', routing);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /loadCaps.*max 10\)/);

  writeJson(manifest, { ...fleet, loadCaps: { fixture: 10 } });
  const valid = run('--fleet', manifest, '--routing', routing);
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout).thresholds.loadCaps, { fixture: 10 });
});

test('placement checks configured origin and closed-lid rules and holds unconfigured peers', async () => {
  const { evaluatePlacement } = await import('../runtime/fleet/placement-evidence.mjs');
  const now = 100_000;
  const localHost = 'origin';
  const target = { role: 'axstack-scout', model: 'fixture', options: {}, runtimeMode: 'full-access' };
  const input = {
    schemaVersion: 1,
    local: { host: localHost, environmentId: 'origin-env', projectId: 'origin-project', checkoutPath: '/fixture' },
    work: {
      actor: 'driver', grantVerified: true, remoteAllowed: true, target,
      runtime: 'standard', heavyCpu: false, unattended: true, additionalClasses: [], writerLabs: [],
      scope: {
        parentThreadId: 'parent', grantId: 'grant', briefDigest: 'a'.repeat(64), repo: 'github.com/example/project',
        base: 'b'.repeat(40), requiredHead: 'c'.repeat(40), ref: 'refs/heads/main',
        dependencies: [], paths: [],
      },
    },
    routes: [{
      host: 'peer', environmentId: 'peer-env', projectId: 'peer-project',
      fleet: {
        clock: 'peer', observedAt: now - 100, expiresAt: now + 100,
        policy: { state: 'observed', accepts: ['unattended'], denies: [] },
        access: { parentEnvironmentId: 'origin-env', tailnet: true, delegate: true, parentRead: true },
      },
    }],
  };
  const reasons = (placementPolicy) => evaluatePlacement(input, { localHost, now, placementPolicy }).get('peer').reasons;
  assert.ok(reasons(undefined).includes('fleet placement policy unverified'));
  const policy = { hosts: ['origin', 'peer'], localOnlyOrigins: ['origin'], closedLidHosts: ['peer'] };
  assert.ok(reasons(policy).includes('this host may originate work only locally'));
  assert.ok(reasons(policy).includes('unattended peer requires closed lid, AC, SSH and T3'));
  const otherHost = { hosts: ['origin'], localOnlyOrigins: [], closedLidHosts: [] };
  assert.ok(reasons(otherHost).includes('host is outside the configured fleet'));
  assert.ok(reasons({ ...policy, closedLidHosts: ['unknown'] }).includes('fleet placement policy unverified'));
  const allowed = reasons({ ...policy, localOnlyOrigins: [], closedLidHosts: [] });
  assert.ok(!allowed.includes('this host may originate work only locally'));
  assert.ok(!allowed.includes('unattended peer requires closed lid, AC, SSH and T3'));
});

test('live unattended checks require observed closed-lid facts for configured hosts', async () => {
  const { checkLiveTaskClasses } = await import('../runtime/fleet/placement-capacity.mjs');
  const now = 100_000;
  const observedAt = now - 100;
  const work = { runtime: 'standard', unattended: true, additionalClasses: [] };
  const route = {
    host: 'fixture', environmentId: 'fixture-env',
    fleet: {
      clock: 'driver', observedAt, expiresAt: now + 100,
      policy: { state: 'observed', accepts: ['unattended'], denies: [] },
      unattended: { ac: true, closedLid: true, ssh: true, t3: true },
    },
  };
  const policy = { hosts: ['fixture'], localOnlyOrigins: [], closedLidHosts: ['fixture'] };
  function check(lid, config) {
    const observed = (value) => ({ state: 'observed', observedAt, value });
    const observations = [{
      host: route.host, environmentId: route.environmentId, clock: 'driver',
      observation: { host: route.host, observedAt, facts: { ac: observed(true), lid: observed(lid) } },
    }];
    return checkLiveTaskClasses(route, work, route.host, observations, now, config).reasons;
  }
  assert.deepEqual(check('closed', undefined), ['unattended placement requires configured fleet policy']);
  assert.deepEqual(check('open', policy), ['unattended fixture requires observed closed lid, AC, SSH and T3']);
  assert.deepEqual(check('closed', policy), []);
});

function livePlacementFixture(now) {
  const active = ['preparing', 'queued', 'starting', 'running', 'waiting'];
  const hosts = ['fixture', 'compute'];
  const policy = { hosts, localOnlyOrigins: [], closedLidHosts: [] };
  const iso = (offset) => new Date(now + offset).toISOString();
  const identity = (host) => ({
    host, environmentId: `${host}-env`, projectId: `${host}-project`,
  });
  const local = { ...identity('fixture'), checkoutPath: '/scratch/fixture' };
  const peer = identity('compute');
  const provider = { providerInstanceId: 'fixture-codex', lab: 'openai', quotaPoolId: 'openai' };
  const target = { role: 'axstack-scout', model: 'gpt-6.3-astra', options: {}, runtimeMode: 'full-access' };
  const driver = {
    environmentId: local.environmentId, projectId: local.projectId,
    threadId: 'driver', runId: 'driver-run', batch: 'fixture-batch',
  };
  const scope = {
    parentThreadId: driver.threadId, grantId: 'fixture-grant', briefDigest: 'a'.repeat(64),
    repo: 'github.com/example/project', base: 'b'.repeat(40), requiredHead: 'b'.repeat(40),
    ref: 'refs/heads/main', dependencies: [], paths: [],
  };
  const owner = {
    ...driver, originHost: local.host, base: scope.base, grantId: scope.grantId,
    parentEnvironmentId: local.environmentId, parentThreadId: 'owner',
    approvalMessageId: 'fixture-approval', remoteWriters: false,
    maxPlacementWorkersPerHost: 1, maxPlacementWorkersFleet: 2,
    maxTotalActiveRunsPerLab: 4, maxTotalActiveRunsPerSharedPool: 4,
  };
  const thread = {
    threadId: driver.threadId, projectId: driver.projectId, latestRunId: driver.runId,
    status: 'running', model: target.model, providerInstanceId: provider.providerInstanceId,
  };
  const project = ({ projectId, checkoutPath }) => ({ id: projectId, repo: scope.repo, checkoutPath });
  const origin = {
    environmentId: local.environmentId, sentAt: now - 60, receivedAt: now - 59,
    thread: {
      ...thread, activeRunId: driver.runId, archived: false, parentThreadId: owner.parentThreadId,
      relationshipToParent: 'subagent', createdBy: 'agent', creationSource: 'mcp',
    },
    run: {
      runId: driver.runId, model: target.model, providerInstanceId: provider.providerInstanceId,
      status: 'running', requestedAt: iso(-300), startedAt: iso(-250), completedAt: null,
    },
    project: project(local),
    grant: {
      itemId: scope.grantId, runId: driver.runId, sourceThreadId: driver.threadId,
      senderThreadId: owner.parentThreadId, createdBy: 'agent', creationSource: 'mcp',
      visibility: 'local', type: 'user_message', status: 'completed',
      textTruncated: false, updatedAt: iso(-200),
    },
  };
  const inventory = hosts.map((host) => {
    const { environmentId } = identity(host);
    const threads = host === local.host ? [thread] : [];
    const snapshot = (sentAt) => ({
      request: { allProjects: true, includeSubagents: true, statuses: active,
        limit: 100, cursor: 0, environmentId },
      result: { threads, total: threads.length, nextCursor: null, projectId: null },
      sentAt, receivedAt: sentAt + 1,
    });
    return { host, environmentId, providers: [provider], scans: [
      [snapshot(now - 50)], [snapshot(now - 40)],
    ] };
  });
  const quota = {
    host: local.host, sentAt: now - 30, receivedAt: now - 20,
    status: {
      action: 'status', now: iso(-25), source: 'hub', sources: { hub: 'live' }, holds: {},
      pools: { openai: {
        lab: 'openai', driver: 'codex', knownAccounts: 1, viableAccounts: 1,
        degradedAccounts: 0, partial: false, hold: null, stale: false,
        quotaPressure: 0.5, remaining: 90, state: 'ok', oldestCheckedAt: iso(-25),
      } },
    },
  };
  const binding = { ...target, ...provider, environmentId: peer.environmentId,
    projectId: peer.projectId, isolation: 'shared' };
  const stamp = { clock: 'peer', observedAt: now - 100, expiresAt: now + 60_000 };
  const checkoutPath = '/scratch/compute';
  const route = {
    ...peer, binding,
    clockBrackets: [now - 150, now - 10].map(at => ({ sentAt: at, receivedAt: at, peerAt: at })),
    fleet: {
      ...stamp, policy: { state: 'observed', accepts: [], denies: [] },
      projects: [{ cursor: null, nextCursor: null, entries: [project({ ...peer, checkoutPath })] }],
      access: { parentEnvironmentId: local.environmentId, tailnet: true, delegate: true, parentRead: true },
      inputs: { scope, checkoutPath, immutable: true, basePublished: true, headPublished: true, stacked: false },
    },
    dispatch: { ...stamp, source: 'axstack-dispatch', binding },
  };
  const evidence = {
    schemaVersion: 2, local, routes: [route],
    work: { actor: 'driver', grantVerified: true, remoteAllowed: true, scope, target,
      runtime: 'standard', heavyCpu: false, unattended: false, additionalClasses: [], writerLabs: [] },
    live: { owner, driver, origin, hosts: inventory, quota, nonRepositories: [], charges: [], credit: null },
  };
  return { evidence, policy };
}

test('live capacity requires a valid policy and complete custom-fleet inventory', async () => {
  const { accountLiveCapacity } = await import('../runtime/fleet/placement-capacity.mjs');
  const now = 100_000;
  const { evidence, policy } = livePlacementFixture(now);
  const held = (hold) => ({ hold, slots: [], pools: [], fleet: null });
  for (const invalid of [undefined, { ...policy, closedLidHosts: ['unknown'] }]) {
    assert.deepEqual(accountLiveCapacity(evidence, now, invalid), held('fleet placement policy unverified'));
  }
  const incomplete = { ...evidence, live: { ...evidence.live, hosts: evidence.live.hosts.slice(0, 1) } };
  assert.deepEqual(accountLiveCapacity(incomplete, now, policy),
    held('complete, stable configured fleet T3 demand unverified'));

  const result = accountLiveCapacity(evidence, now, policy);
  assert.equal(result.hold, null);
  assert.deepEqual(result.slots.map(({ host, free }) => [host, free]), [['fixture', 1], ['compute', 1]]);
  assert.equal(result.routeBindings.get('compute'), true);
});

test('placement evidence CLI holds missing and partial policies and enforces a valid policy', (t) => {
  const { home, run } = fleetCli(t);
  const { evidence, policy } = livePlacementFixture(Date.now());
  const manifest = join(home, 'manifest.json');
  const routing = join(home, 'routing.json');
  const evidencePath = join(home, 'evidence.json');
  const fleet = { hosts: policy.hosts.map(hostname => ({ hostname })) };
  writeJson(join(home, '.config/axstack/fleet.json'), fleet);
  writeJson(routing, { pool: policy.hosts });
  writeJson(evidencePath, evidence);

  function report(config, status) {
    writeJson(manifest, { ...fleet, ...config });
    const result = run('--fleet', manifest, '--routing', routing, '--placement-evidence', evidencePath);
    assert.equal(result.status, status, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  }
  function assertHeld(config, reason) {
    const result = report(config, 2);
    assert.equal(result.recommendation, null);
    const peer = result.placement.excluded.find(({ host }) => host === 'compute');
    assert.ok(peer?.reasons.includes(reason), JSON.stringify(peer));
  }

  assertHeld({}, 'fleet placement policy unverified');
  assertHeld({ localOnlyOrigins: [] }, 'fleet placement policy unverified');
  assertHeld({ localOnlyOrigins: ['fixture'], closedLidHosts: [] }, 'this host may originate work only locally');
  const allowed = report({ localOnlyOrigins: [], closedLidHosts: [] }, 0);
  assert.equal(allowed.recommendation.host, 'compute');
  assert.deepEqual(allowed.placement.routes[0].reasons, []);
});

test('placement never offers a held host, including as the local fallback', async (t) => {
  const { rankPlacement } = await import('../runtime/fleet/ranking.mjs');
  const { home, run } = fleetCli(t);
  const { evidence, policy } = livePlacementFixture(Date.now());
  const [peer] = evidence.routes;
  const { checkoutPath, ...identity } = evidence.local;
  const binding = { ...peer.binding, environmentId: identity.environmentId, projectId: identity.projectId };
  const [{ entries: [project], ...page }] = peer.fleet.projects;
  const projects = [{ ...page, entries: [{ ...project, id: identity.projectId, checkoutPath }] }];
  evidence.routes.push({ ...peer, ...identity, binding, dispatch: { ...peer.dispatch, clock: 'driver', binding },
    fleet: { ...peer.fleet, clock: 'driver', projects, inputs: { ...peer.fleet.inputs, checkoutPath, clean: true } } });
  const [routing, evidencePath] = [join(home, 'routing.json'), join(home, 'evidence.json')];
  writeJson(join(home, '.config/axstack/fleet.json'), { ...policy, hosts: policy.hosts.map(hostname => ({ hostname })) });
  writeJson(routing, { pool: policy.hosts });
  writeJson(evidencePath, evidence);
  function place(holds, status) {
    if (holds) syncHolds(home, holds);
    else rmSync(join(home, '.config/axstack/context/modules/yonkos/host-holds.md'));
    writeFileSync(join(home, 'ssh.log'), '');
    const result = run('--routing', routing, '--placement-evidence', evidencePath);
    assert.equal(result.status, status, result.stderr || result.stdout);
    const { placement, noHeadroom } = JSON.parse(result.stdout);
    return { noHeadroom, routes: placement.routes.map(({ host }) => host), contacted: readFileSync(join(home, 'ssh.log'), 'utf8').includes(' compute '),
      excluded: Object.fromEntries(placement.excluded.map(({ host, reasons }) => [host, reasons])) };
  }
  const [full, light] = ['held (full)', 'held, light work by hand only'].map((said) => `${said}: Battery fault; source: device owner (device)`);
  assert.deepEqual(place([], 0).routes, ['compute']);
  assert.deepEqual(place([hold('compute', 'full')], 0), { noHeadroom: null, routes: ['fixture'], contacted: false, excluded: { compute: [full] } });
  assert.deepEqual(place([hold('compute', 'full'), hold(thisHost, 'light')], 2),
    { noHeadroom: 'all eligible hosts are held', routes: [], contacted: false, excluded: { compute: [full], fixture: [light] } });
  const { noHeadroom, routes, excluded } = place([hold(thisHost)], 2);
  assert.deepEqual([noHeadroom, routes, excluded.compute], ['this machine is fully held', [], ['this machine is fully held']]);
  const unknown = place(null, 2);
  assert.equal(unknown.noHeadroom, 'hold state unknown');
  assert.ok(Object.values(unknown.excluded).every(([reason]) => reason === 'hold state unknown'));
  assert.throws(() => rankPlacement({ evidence, localHost: 'fixture', now: Date.now(), placementPolicy: policy,
    manifest: [], pool: [], samples: {}, maxLoad: 1, minMemGib: 1 }), /hold decision/);
});

test('PR gate reads CODEOWNERS at the base of a real Git comparison', async (t) => {
  const { evaluatePrGate } = await import('../runtime/review/facts.mjs');
  const { repo, git, commit } = gitRepo(t);
  const base = commit('CODEOWNERS', '/feature.txt @base-owner\n');
  commit('CODEOWNERS', '/feature.txt @head-owner\n');
  const head = commit('feature.txt', 'feature\n');
  const paths = git('diff', '--name-only', base, head).split('\n');
  const evaluate = (owner) => evaluatePrGate({
    repo, paths, base, head,
    pr: { headRefOid: head, requestedReviewers: [owner, 'individual-reviewer'] },
  });
  const approved = evaluate('base-owner');
  assert.equal(approved.terms['head-match'].status, 'pass');
  assert.equal(approved.terms.reviewers.status, 'pass');
  assert.deepEqual(approved.terms.reviewers.evidence.matchedCodeowners, ['base-owner']);
  assert.equal(evaluate('head-owner').terms.reviewers.status, 'fail');

  const standalone = spawnSync(process.execPath, [
    factsPath, '--repo', repo, '--base', base, '--head', head, '--json',
  ], { cwd: dirname(factsPath), encoding: 'utf8' });
  assert.equal(standalone.status, 0, standalone.stderr);
  const result = JSON.parse(standalone.stdout);
  assert.equal(result.head, head);
  assert.equal(result.terms['commit-hygiene'].status, 'pass');
});

test('author isolation uses writer commit history to find overlaps', async (t) => {
  const { authorIsolation } = await import('../runtime/review/author-isolation.mjs');
  const { repo, git, commit } = gitRepo(t);
  const start = commit('baseline.txt', 'base\n');
  const first = commit('shared.txt', 'first writer\n');
  git('checkout', '--quiet', '--detach', start);
  const independent = commit('separate.txt', 'parallel writer\n');
  const overlapping = commit('shared.txt', 'parallel writer\n');
  const inspect = (tip) => authorIsolation({
    repo,
    roster: { groups: [{ complete: true, writers: [
      { id: 'first', start, tip: first }, { id: 'parallel', start, tip },
    ] }] },
  });
  assert.equal(inspect(independent).status, 'pass');
  const result = inspect(overlapping);
  assert.equal(result.status, 'fail');
  assert.deepEqual(result.evidence.overlaps, [{
    group: 0, path: 'shared.txt', writers: [
      { id: 'first', commits: [first] }, { id: 'parallel', commits: [overlapping] },
    ],
  }]);
});
