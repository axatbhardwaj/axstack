import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openHolds, syncHolds } from './fleet-holds.test.mjs';

const runtime = new URL('../runtime/', import.meta.url);
const start = '2026-01-01T00:00:00Z';
const now = '2026-01-01T00:01:00Z';
const deadline = '2026-01-01T00:02:00Z';
const owner = {
  host: 'worker-1', environmentId: 'environment-1', threadId: 'thread-1',
  threadLink: 't3-thread://local/thread-1',
};
const facts = {
  recordType: 'waiting-turn', runId: 'run-1', recordedAt: start, owner, cleanupOwner: owner,
  conditionId: 'wait-1', diagnosis: 'Waiting for a check',
  authority: { scope: 'review', evidence: 'authority-1' },
  nextAction: { action: 'Inspect the check', mode: 'read', evidence: 'action-1' },
  wake: { mechanism: 'none', id: null, scope: 'review' },
  lifetime: { scope: 'review', expiresAt: deadline },
  waitKind: 'external-dependency', pause: false,
  dependency: { kind: 'check', id: 'none', evidence: ['check-1'], pr: null },
  lastMeaningfulProgress: { at: start, evidence: 'progress-1' }, nextEligibleCheck: null,
};
const probe = [
  '2.00 1.50 1.00 1/100 10',
  'MemTotal: 8388608 kB', 'MemAvailable: 6291456 kB', '8', '---IO---',
  'some avg10=2.00 avg60=1.00 avg300=0.25 total=123',
  'full avg10=1.00 avg60=0.50 avg300=0.25 total=123',
  '---DISK1---', '100.00 900.00', '8 0 sda 10 0 0 0 20 0 0 0',
  '---DISK2---', '100.25 900.00', '8 0 sda 12 0 0 0 21 0 0 0',
].join('\n');

function workspace(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-monitor-forge-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function jsonFile(path, value) {
  writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  return path;
}

function run(script, args, options) {
  const result = spawnSync(process.execPath, [fileURLToPath(new URL(script, runtime)), ...args], {
    encoding: 'utf8', timeout: 5000, ...options,
  });
  assert.ifError(result.error);
  return result;
}

const state = (receipt, name) => receipt.terms.find(({ term }) => term === name)?.state;

test('forge parses real probe fields and uses explicit per-host ranking policy', async () => {
  const {
    parseProbe, rankHosts, DEFAULT_HOST_PRIORITY, DEFAULT_LOAD_CAPS, DEFAULT_HOST_CEILINGS,
  } = await import(new URL('forge/fleet.mjs', runtime));
  const parsed = parseProbe(probe);
  assert.deepEqual(parsed, {
    cpus: 8, load: [2, 1.5, 1], memTotalBytes: 8 * 1024 ** 3,
    memAvailableBytes: 6 * 1024 ** 3, diskIops: 12, ioPsi: [1, 0.5, 0.25],
  });
  assert.throws(() => parseProbe(probe.replace('8\n---IO---', '---IO---')), /CPU count/);
  assert.deepEqual([DEFAULT_HOST_PRIORITY, DEFAULT_LOAD_CAPS, DEFAULT_HOST_CEILINGS], [[], {}, {}]);

  const pool = ['worker-1', 'worker-2', 'worker-3'];
  const input = {
    manifest: pool.map(hostname => ({ hostname })), pool, holds: openHolds(pool),
    samples: Object.fromEntries(pool.map(host => [host, { ok: true, probe: 'ssh', ...parsed }])),
    maxLoad: 0.8, minMemGib: 2,
  };
  assert.equal(rankHosts(input).recommendation.host, 'worker-1');
  const ranked = rankHosts({
    ...input, hostPriority: ['worker-3', 'worker-1', 'worker-2'],
    loadCaps: { 'worker-3': 0.1 }, hostCeilings: { 'worker-1': 0.2 },
  });
  assert.equal(ranked.recommendation.host, 'worker-2');
  assert.deepEqual(ranked.thresholds.loadCaps, { 'worker-3': 0.1 });
  assert.deepEqual(ranked.thresholds.hostCeilings, { 'worker-1': 0.2 });
});

test('forge fleet CLI loads and validates the local manifest policy before probing', (t) => {
  const dir = workspace(t);
  syncHolds(dir);
  const config = join(dir, '.config', 'axstack');
  const pool = ['worker-1', 'worker-2', 'worker-3'];
  jsonFile(join(config, 'fleet-routing.json'), { pool });
  const manifest = {
    hosts: pool.map(hostname => ({ hostname })),
    hostPriority: ['worker-3', 'worker-2', 'worker-1'],
    loadCaps: { 'worker-3': 0.1 },
    hostCeilings: { 'worker-2': 0.9 },
  };
  const path = jsonFile(join(config, 'fleet.json'), manifest);
  const marker = join(dir, 'probed');
  writeFileSync(join(dir, 'ssh'), [
    `#!${process.execPath}`,
    'const { writeFileSync } = require("node:fs");',
    `writeFileSync(${JSON.stringify(marker)}, "yes");`,
    `console.log(${JSON.stringify(probe)});`,
    '',
  ].join('\n'), { mode: 0o700 });
  const invoke = () => run('forge/fleet.mjs', ['--json', '--timeout', '4'], {
    env: { HOME: dir, PATH: dir },
  });

  const valid = invoke();
  assert.equal(valid.status, 0, valid.stderr);
  const report = JSON.parse(valid.stdout);
  assert.equal(report.recommendation.host, 'worker-2');
  assert.deepEqual(report.thresholds.hostPriority, manifest.hostPriority);
  assert.deepEqual(report.thresholds.loadCaps, manifest.loadCaps);
  assert.deepEqual(report.thresholds.hostCeilings, manifest.hostCeilings);
  rmSync(marker);

  function rejects(label) {
    const invalid = invoke();
    assert.equal(invalid.status, 1, label);
    assert.equal(invalid.stdout, '');
    assert.throws(() => rmSync(marker), { code: 'ENOENT' });
  }
  jsonFile(path, { ...manifest, hostPriority: ['unlisted-worker'] });
  rejects('unlisted host in hostPriority');
  for (const [field, values] of Object.entries({ loadCaps: [0, -1, 10.1], hostCeilings: [0, -1, 1.1] })) {
    for (const value of values) {
      jsonFile(path, { ...manifest, [field]: { 'worker-1': value } });
      rejects(`${field}: ${value}`);
    }
  }

  const target = jsonFile(join(dir, 'valid-fleet.json'), manifest);
  rmSync(path);
  symlinkSync(target, path);
  rejects('implicit fleet manifest is a symlink');
});

test('forge collection rejects invalid and duplicate repositories and holds on missing identity', (t) => {
  const dir = workspace(t);
  writeFileSync(join(dir, 'gh'), [
    '#!/bin/sh',
    'if [ "$*" = "api --hostname github.com user --jq .login" ]; then',
    '  exit 1',
    'fi',
    'exit 99',
    '',
  ].join('\n'), { mode: 0o700 });
  const invoke = (...repos) => run('forge/collect.mjs', repos, { env: { HOME: dir, PATH: dir } });
  for (const repos of [['--foreign-option'], ['team/project', 'TEAM/PROJECT']]) {
    const invalid = invoke(...repos);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /unique list of GitHub OWNER\/REPO/);
    assert.equal(invalid.stdout, '');
  }

  const partial = invoke('team/project');
  assert.equal(partial.status, 2, partial.stderr);
  assert.deepEqual(JSON.parse(partial.stdout), {
    login: 'UNKNOWN',
    repositories: [{
      repo: 'team/project', coverage: { status: 'unknown', reason: 'forge identity unavailable' }, prs: [],
    }],
  });
});

function textFrame(message) {
  const body = Buffer.from(JSON.stringify(message));
  assert.ok(body.length < 126);
  return Buffer.concat([Buffer.from([0x81, body.length]), body]);
}

async function registryFixture(t, token) {
  const server = createServer();
  const sockets = new Set();
  const requests = [];
  let upgrades = 0;
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    return new Promise((resolve) => server.close(resolve));
  });
  server.on('upgrade', (request, socket, head) => {
    upgrades++;
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    if (request.headers.authorization !== `Bearer ${token}`) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    assert.equal(request.url, '/ws?orchestrationProtocol=2');
    const accept = createHash('sha1')
      .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);

    // Both fixture RPCs fit in a single short, masked text frame.
    let frame = head;
    function receive(chunk) {
      frame = Buffer.concat([frame, chunk]);
      if (frame.length < 2) return;
      const length = frame[1] & 0x7f;
      assert.equal(frame[0], 0x81);
      assert.ok((frame[1] & 0x80) && length < 126);
      if (frame.length < length + 6) return;
      socket.off('data', receive);
      const body = frame.subarray(6, 6 + length).map((byte, index) => byte ^ frame[2 + index % 4]);
      const rpc = JSON.parse(body);
      requests.push(rpc);
      socket.write(textFrame({ _tag: 'Chunk', requestId: 'other', values: ['wrong request'] }));
      const requestId = rpc.id;
      const result = rpc.tag === 'workflows.subscribe'
        ? { _tag: 'Chunk', requestId, values: [{ workflows: ['example'] }] }
        : { _tag: 'Exit', requestId, exit: { _tag: 'Success', value: { enabled: true } } };
      socket.write(textFrame(result));
    }
    socket.on('data', receive);
    receive(Buffer.alloc(0));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address();
  return { origin: `http://127.0.0.1:${port}`, port, requests, get upgrades() { return upgrades; } };
}

test('forge and monitor registry workers read loopback RPCs and reject unsafe requests', async (t) => {
  const forge = await import(new URL('forge/read.mjs', runtime));
  const monitor = await import(new URL('monitor/lib/t3-workflow-read.mjs', runtime));
  const dir = workspace(t);
  const privateFile = join(dir, 'registry-access');
  const token = 'fixture-token';
  writeFileSync(privateFile, token, { mode: 0o600 });
  const registry = await registryFixture(t, token);
  const link = join(dir, 'registry-link');
  symlinkSync(privateFile, link);

  for (const [client, method, data, disallowed] of [
    [forge, 'server.getConfig', { enabled: true }, 'workflows.update'],
    [monitor, 'workflows.subscribe', { workflows: ['example'] }, 'server.getConfig'],
  ]) {
    const { readWorkflowRpc } = client;
    const valid = await readWorkflowRpc(registry.origin, privateFile, method, { scope: 'test' });
    assert.deepEqual(valid, data);
    assert.deepEqual(registry.requests.at(-1), {
      _tag: 'Request', id: '1', tag: method, payload: { scope: 'test' }, headers: [],
    });

    const before = registry.upgrades;
    assert.equal(await readWorkflowRpc(registry.origin, privateFile, disallowed, {}), null, 'disallowed method');
    assert.equal(await readWorkflowRpc(`http://0.0.0.0:${registry.port}`, privateFile, method, {}), null, 'non-loopback origin');
    assert.equal(await readWorkflowRpc(registry.origin.replace('http:', 'ws:'), privateFile, method, {}), null, 'unsupported origin scheme');
    assert.equal(await readWorkflowRpc(registry.origin, link, method, {}), null, 'symlink token');
    chmodSync(privateFile, 0o644);
    assert.equal(await readWorkflowRpc(registry.origin, privateFile, method, {}), null, 'world-readable token');
    chmodSync(privateFile, 0o600);
    writeFileSync(privateFile, '');
    assert.equal(await readWorkflowRpc(registry.origin, privateFile, method, {}), null, 'empty token');
    assert.equal(registry.upgrades, before, 'unsafe local requests must never connect');

    writeFileSync(privateFile, 'wrong-token');
    assert.equal(await readWorkflowRpc(registry.origin, privateFile, method, {}), null, 'wrong token');
    assert.ok(registry.upgrades > before, 'server received and rejected the wrong token');
    writeFileSync(privateFile, token);
  }
});

test('forge registry rejects token files larger than 8 KiB before connecting', async (t) => {
  const { readWorkflowRpc } = await import(new URL('forge/read.mjs', runtime));
  const path = join(workspace(t), 'registry-access');
  const token = 'fixture-token';
  const registry = await registryFixture(t, token);
  const atLimit = token.padEnd(8 * 1024);
  writeFileSync(path, atLimit, { mode: 0o600 });
  const read = () => readWorkflowRpc(registry.origin, path, 'server.getConfig', {});
  assert.deepEqual(await read(), { enabled: true });
  const before = registry.upgrades;

  writeFileSync(path, `${atLimit} `);
  assert.equal(await read(), null);
  assert.equal(registry.upgrades, before, 'oversized token must never connect');
});

test('forge YAML helper parses mappings and rejects duplicate keys', () => {
  const valid = run('forge/yaml.cjs', [], { input: 'workflow:\n  name: example\n  enabled: true\n' });
  assert.equal(valid.status, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), { workflow: { name: 'example', enabled: true } });
  const duplicate = run('forge/yaml.cjs', [], { input: 'workflow:\n  name: one\n  name: two\n' });
  assert.equal(duplicate.status, 1, duplicate.stderr);
  assert.equal(duplicate.stdout, '');
});

test('monitor builds and reads a wait record for a configured host label', (t) => {
  const dir = workspace(t);
  const runDir = join(dir, 'runs', 'owner-1');
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  const path = jsonFile(join(dir, 'facts.json'), facts);
  const args = ['build', '--input', path, '--json'];
  const built = run('monitor/wait.mjs', args);
  assert.equal(built.status, 0, built.stderr || built.stdout);
  const receipt = JSON.parse(built.stdout);
  assert.equal(receipt.grantsAuthority, false);
  assert.deepEqual(receipt.record, { schemaVersion: 2, ...facts });

  writeFileSync(join(runDir, 'progress.md'), `Driver: ${owner.threadId}\n\n${receipt.section}`, { mode: 0o600 });
  const readArgs = ['read', '--thread', owner.threadId, '--run', facts.runId, '--state-dir', dir, '--host-for-test'];
  const read = run('monitor/wait.mjs', [...readArgs, owner.host]);
  assert.equal(read.status, 0, read.stderr || read.stdout);
  assert.deepEqual(JSON.parse(read.stdout).record, receipt.record);

  const unsafe = run('monitor/wait.mjs', [...readArgs, '--foreign-option']);
  assert.equal(unsafe.status, 2);
  assert.equal(state(JSON.parse(unsafe.stdout), 'inputs'), 'fail');

  jsonFile(path, { ...facts, owner: { ...owner, host: 'host/segment' } });
  const invalid = run('monitor/wait.mjs', args);
  assert.equal(invalid.status, 2);
  assert.equal(JSON.parse(invalid.stdout).record, null);
});

test('monitor ssh-argv requires a private non-symlink binding for the requested host', (t) => {
  const dir = workspace(t);
  syncHolds(dir);
  jsonFile(join(dir, '.config/axstack/fleet.json'), { hosts: [{ hostname: owner.host }] });
  const path = jsonFile(join(dir, 'settings.json'), {
    waitReadback: {
      [owner.host]: {
        sshTarget: 'operator@worker-1', environmentId: owner.environmentId, nodePath: '/opt/runtime/node',
        installedMonitorDir: '/opt/runtime/monitor', installedMonitorDirs: ['/opt/runtime/monitor'],
        stateDir: '/var/lib/runtime',
      },
    },
  });
  const invoke = (host, binding = path) => run('monitor/wait.mjs', [
    'ssh-argv', '--host', host, '--binding', binding, '--thread', owner.threadId, '--run', 'run-1',
  ], { env: { HOME: dir, PATH: dir } });
  const valid = invoke(owner.host);
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);
  const plan = JSON.parse(valid.stdout);
  assert.equal(plan.environmentId, owner.environmentId);
  assert.equal(plan.argv[0], process.execPath);
  assert.ok(plan.argv.includes('ssh-read'));
  assert.ok(plan.argv.includes(path));
  assert.ok(!plan.argv.includes('operator@worker-1'));

  const symlink = join(dir, 'settings-link.json');
  symlinkSync(path, symlink);
  function hold(result, term) {
    assert.equal(result.status, 2, result.stderr);
    const receipt = JSON.parse(result.stdout);
    assert.equal(state(receipt, term), 'fail');
    assert.equal(receipt.argv, undefined);
  }
  hold(invoke('unknown-worker'), 'entry');
  hold(invoke('invalid/worker'), 'inputs');
  hold(invoke(owner.host, symlink), 'binding');
  chmodSync(path, 0o644);
  hold(invoke(owner.host), 'binding');
});

function workflowHealth(hosts, expectedHosts) {
  return run('monitor/health.mjs', ['--input', '-'], {
    input: JSON.stringify({ at: now, expectedHosts, hosts }),
  });
}

test('monitor health needs ownership evidence from an explicitly selected manifest', (t) => {
  const dir = workspace(t);
  const manifest = { version: 1, workflows: {} };
  const path = jsonFile(join(dir, 'workflows.json'), manifest);
  syncHolds(dir);
  const invoke = (...args) => run('monitor/observe.mjs', ['--base-dir', dir, ...args], { env: { HOME: dir, PATH: dir } });
  const configured = invoke('--manifest-file', path);
  assert.equal(configured.status, 0, configured.stderr);
  assert.deepEqual(JSON.parse(configured.stdout).manifest, manifest);
  const unconfigured = invoke();
  assert.equal(unconfigured.status, 0, unconfigured.stderr);
  assert.equal(JSON.parse(unconfigured.stdout).manifest, null);
  assert.equal(invoke('--manifest-file', 'workflows.json').status, 1);

  const health = (observation) => workflowHealth([{
    ...JSON.parse(observation.stdout), host: owner.host, runs: [],
    registry: { workflows: [], definition: { problem: null } },
  }], [owner.host]);
  const complete = health(configured);
  assert.equal(complete.status, 0, complete.stderr);
  assert.deepEqual(JSON.parse(complete.stdout).hosts[0].checks.ownership, {
    status: 'pass', evidence: { owned: 0 },
  });
  for (const observation of [unconfigured, invoke('--manifest-file', join(dir, 'missing.json'))]) {
    const incomplete = health(observation);
    assert.equal(incomplete.status, 2, incomplete.stderr);
    assert.equal(JSON.parse(incomplete.stdout).hosts[0].checks.ownership.status, 'unknown');
  }
});

test('monitor health verifies expected host coverage', async (t) => {
  const expectedHosts = [owner.host, 'worker-2'];
  const hosts = expectedHosts.map((host) => ({
    host, reachable: true, runs: [], manifest: { version: 1, workflows: {} },
    registry: { workflows: [], definition: { problem: null } },
  }));

  for (const count of [0, 1, hosts.length]) {
    await t.test(`${count} observed of ${hosts.length} expected hosts`, () => {
      const result = workflowHealth(hosts.slice(0, count), expectedHosts);
      assert.equal(result.status, count === hosts.length ? 0 : 2, result.stderr || result.stdout);
      const report = JSON.parse(result.stdout);
      assert.deepEqual(report.hosts.map(({ host }) => host), expectedHosts);
      assert.deepEqual(report.hosts.map(({ checks }) => checks.ownership.status),
        expectedHosts.map((_, index) => index < count ? 'pass' : 'unknown'));
    });
  }

  for (const [label, invalid] of [
    ['missing', undefined], ['empty', []], ['non-array', owner.host],
    ['invalid DNS label', [owner.host, 'worker..invalid']],
    ['duplicate hosts', [owner.host, owner.host]],
  ]) {
    await t.test(`${label} expected host list`, () => {
      const result = workflowHealth(hosts, invalid);
      assert.equal(result.status, 2, result.stderr || result.stdout);
      assert.equal(JSON.parse(result.stdout).coverage.status, 'unknown');
    });
  }

  await t.test('unexpected host', () => {
    const result = workflowHealth(hosts, [owner.host]);
    assert.equal(result.status, 2, result.stderr || result.stdout);
    assert.equal(JSON.parse(result.stdout).coverage.status, 'unknown');
  });
});

test('VOA rejects a legacy wait plan that contains SSH arguments', async t => {
  const { readback } = await import(new URL('monitor/voa.mjs', runtime));
  const result = await readback({ mode: 'send-check', bindingPath: join(workspace(t), 'binding'),
    deadlineAt: deadline, owner: { ...owner, latestRunId: 'run-1' } }, {
    now: () => Date.parse(now),
    planSpawn: () => ({ exitCode: 0, stdout: JSON.stringify({
      host: owner.host, environmentId: owner.environmentId, allowedHelperPaths: ['/fixture/wait.mjs'],
      argv: ['ssh', 'reader@worker-1'], timeoutMs: 10000, maxStdoutBytes: 65536,
    }) }),
    run: () => assert.fail('VOA must not run a raw SSH plan'),
  });
  assert.equal(state(result, 'plan'), 'fail');
  assert.equal(result.waitRecord, null);
});

const idleThread = {
  ...owner, activeRunId: null, latestRunStatus: 'completed', blockedOnThreadWait: false,
  pendingBackgroundTasks: [], snoozed: false, paused: false, run: 'completed',
  pendingRequests: 0, requestsKnown: true, parkedUserReply: false, childActivity: 'none',
};
const input = {
  schemaVersion: 1, at: now, collectedAt: start,
  expectedHosts: [owner.host],
  budget: { maxOwners: 10, maxMessages: 10, deadlineAt: deadline },
  hosts: [{
    host: owner.host, environmentId: owner.environmentId, evidence: 'thread-inventory',
    reachable: true, paginationComplete: true, threads: [idleThread],
  }],
};

test('VOA holds on missing inventory and completes only with every expected host', async (t) => {
  const dir = workspace(t);
  const expectedHosts = [owner.host, 'worker-2', 'worker-3'];
  const hosts = [input.hosts[0], ...expectedHosts.slice(1).map((host) => ({
    ...input.hosts[0], host, threads: [],
  }))];
  const invoke = (overrides) => run('monitor/voa.mjs', ['--input', jsonFile(join(dir, 'voa.json'), {
    ...input, expectedHosts, hosts, ...overrides,
  })]);
  function coverage(result, code) {
    assert.equal(result.status, code, result.stderr || result.stdout);
    return new Map(JSON.parse(result.stdout).coverage.map(({ term, state }) => [term, state]));
  }

  for (const count of [0, 1, 3]) {
    await t.test(`${count} observed of 3 expected hosts`, () => {
      const result = coverage(invoke({ hosts: hosts.slice(0, count) }), count === 3 ? 0 : 2);
      assert.deepEqual(expectedHosts.map((host) => result.get(host)),
        expectedHosts.map((_, index) => index < count ? 'pass' : 'unknown'));
    });
  }
  for (const [label, invalid] of [
    ['missing', undefined], ['empty', []], ['non-array', 'worker-1'],
    ['invalid label', ['worker-1', 'bad/worker']], ['empty DNS label', ['worker-1', 'worker..invalid']],
    ['duplicate hosts', ['worker-1', 'worker-1']],
  ]) {
    await t.test(`${label} expected host list`, () => {
      assert.equal(coverage(invoke({ expectedHosts: invalid }), 2).get('expected-hosts'), 'unknown');
    });
  }
  await t.test('unexpected host', () => {
    const extra = coverage(invoke({ hosts: [...hosts, { ...hosts[1], host: 'worker-4' }] }), 2);
    assert.equal(extra.get('unexpected-hosts'), 'unknown');
  });
});

test('monitor observes valid hosts and preserves unknown, active, and paused native states', async () => {
  const { identity, validKey, normalize, nativeState, nativeIdle, nativePause } =
    await import(new URL('monitor/lib/observations.mjs', runtime));
  assert.ok(identity({ ...owner, host: 'Worker.Example' }));
  for (const host of ['', '-worker', 'host/segment', 'host\n', 'w'.repeat(64), 1]) {
    assert.equal(identity({ ...owner, host }), false);
    assert.equal(validKey([host, owner.threadId, 'condition-1']), false);
  }
  assert.equal(normalize(input).coverage[0].state, 'pass');
  assert.throws(() => normalize({ ...input, hosts: [{ host: 'bad/worker' }] }), /host/i);
  const duplicate = normalize({ ...input, hosts: [...input.hosts, ...input.hosts] });
  assert.equal(duplicate.coverage[0].state, 'unknown');
  assert.deepEqual(duplicate.threads, []);
  assert.equal(nativeIdle(nativeState(idleThread)), 'pass');
  assert.equal(nativeIdle(nativeState({ ...idleThread, pendingBackgroundTasks: null })), 'unknown');
  assert.equal(nativeIdle(nativeState({ ...idleThread, blockedOnThreadWait: true })), 'active');
  assert.equal(nativePause(nativeState(idleThread), Date.parse(now)), 'clear');
  assert.equal(nativePause(nativeState({ ...idleThread, paused: null }), Date.parse(now)), 'unknown');
  assert.equal(nativePause(nativeState({ ...idleThread, snoozedUntil: deadline }), Date.parse(now)), 'pause');
});

test('monitor recovery requires an explicit expected host matching the designated owner', async () => {
  const { evaluate } = await import(new URL('monitor/lib/evaluate.mjs', runtime));
  const { TERM_IDS } = await import(new URL('monitor/wait.mjs', runtime));
  const helper = '/opt/runtime/monitor/wait.mjs';
  const envelope = {
    schemaVersion: 1, record: { schemaVersion: 2, ...facts }, host: owner.host,
    runId: facts.runId, conditionId: facts.conditionId, recordType: facts.recordType,
    path: '/var/lib/runtime/progress.md', sha256: 'a'.repeat(64), hostReadAt: start,
    terms: TERM_IDS.map(term => ({ term, state: 'pass' })),
  };
  const observed = {
    ...idleThread, latestRunId: facts.runId, latestRunStartedAt: start, latestRunCompletedAt: now,
    completed: false, humanGate: 'none', historyKnown: true,
    queue: { known: true, held: false, items: [] }, wakeDeliveries: [],
    messages: [{ role: 'assistant', source: 'native', author: owner, runId: facts.runId, id: 'message-1' }],
    blocker: { kind: 'check', id: 'none', state: 'cleared', nonHuman: true, inspectedAt: now, evidence: 'check-1' },
    waitRecord: { ...envelope, readAt: now, destinationHost: owner.host, destinationEnvironmentId: owner.environmentId },
    allowedHelperPaths: [helper], activityComplete: true,
    activity: [{
      type: 'command_execution', runId: facts.runId, status: 'completed', sourceThreadId: owner.threadId, position: 1,
      text: `$ node ${helper} read --thread ${owner.threadId} --run ${facts.runId}\n${JSON.stringify(envelope)}`,
    }],
  };
  const snapshot = {
    ...input, hosts: [{ ...input.hosts[0], threads: [observed] }],
    deliveryHistory: { known: true, entries: [] },
    ownership: [{
      owner, topLevel: true, role: 'Driver', scope: facts.authority.scope,
      authorityEvidence: facts.authority.evidence, nextActionEvidence: [facts.nextAction.evidence],
    }],
  };
  const recovery = {
    owner, cleanupOwner: owner, existingThread: true, scope: 'review', schedule: null,
    trigger: { source: 'user', mode: 'recovery', scope: 'review', evidence: 'trigger-1' },
    expiresAt: deadline, model: 'test-model', effort: 'high', canaryEvidence: 'canary-1',
    scopeExclusive: true, idempotencyVerified: true, deliveryReadbackVerified: true,
  };
  for (const mode of ['recovery', 'send-check']) {
    const valid = evaluate({ ...snapshot, recovery: { ...recovery, expectedHost: owner.host } }, mode);
    assert.equal(state(valid.owners[0], 'recovery-binding'), 'pass');
    if (mode === 'recovery') {
      assert.deepEqual(valid.continuations.map(({ key, reason }) => ({ key, reason })), [
        { key: [owner.host, owner.threadId, facts.conditionId], reason: 'dependency-cleared' },
      ]);
    }
    for (const expectedHost of [undefined, 'different-worker', 'bad/worker']) {
      const result = evaluate({ ...snapshot, recovery: { ...recovery, expectedHost } }, mode);
      assert.equal(state(result.owners[0], 'recovery-binding'), 'unknown');
      assert.deepEqual(result.continuations, []);
    }
  }
});
