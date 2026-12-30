import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const loadPath = fileURLToPath(new URL('../runtime/fleet/load.mjs', import.meta.url));
const factsPath = fileURLToPath(new URL('../runtime/review/facts.mjs', import.meta.url));

function scratch(t) {
  const directory = mkdtempSync(join(tmpdir(), 'axstack-runtime-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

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
});

test('fleet load CLI prefers Axstack config, supports legacy and explicit paths, and rejects invalid policy', (t) => {
  const directory = scratch(t);
  const axstack = join(directory, '.config', 'axstack');
  const legacy = join(directory, '.config', 'haoshoku');
  mkdirSync(axstack, { recursive: true });
  mkdirSync(legacy);
  const bin = join(directory, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'sh'), [
    '#!/bin/sh',
    "printf '%s\\n' '0.50 0.50 0.50 1/100 1' 'MemTotal: 16777216 kB' 'MemAvailable: 12582912 kB' '4'",
    '',
  ].join('\n'), { mode: 0o700 });
  const json = (file, value) => writeFileSync(file, JSON.stringify(value));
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
  json(legacyFleet, { hosts: fleet.hosts });
  json(legacyRouting, { pool: ['fixture'] });
  function run(...args) {
    return spawnSync(process.execPath, [loadPath, '--json', '--local', 'fixture', ...args], {
      encoding: 'utf8', env: { ...process.env, HOME: directory, PATH: bin },
    });
  }
  function report(...args) {
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  assert.deepEqual(report().thresholds.loadCaps, {});

  json(axstackFleet, fleet);
  json(join(axstack, 'fleet-routing.json'), { pool: ['fixture'] });
  const configured = report();
  assert.equal(configured.recommendation.host, 'fixture');
  assert.deepEqual(configured.thresholds.loadCaps, { fixture: 0.5 });
  assert.deepEqual(configured.thresholds.hostCeilings, { fixture: 0.75 });
  assert.deepEqual(configured.thresholds.hostPriority, ['fixture']);

  const overrides = report('--ceiling', 'fixture=50', '--priority', 'none');
  assert.deepEqual(overrides.thresholds.loadCaps, {});
  assert.deepEqual(overrides.thresholds.hostCeilings, { fixture: 0.5 });
  assert.deepEqual(overrides.thresholds.hostPriority, []);

  json(axstackFleet, { ...fleet, localOnlyOrigins: ['unknown'] });
  json(join(axstack, 'fleet-routing.json'), { pool: [] });
  const invalid = run();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /localOnlyOrigins/);
  assert.equal(report('--fleet', legacyFleet, '--routing', legacyRouting).recommendation.host, 'fixture');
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
