import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { sshArgs } from '../runtime/fleet/holds.mjs';
import { hold, syncHolds, thisHost } from './fleet-holds.test.mjs';

const monitor = name => join(import.meta.dirname, '../runtime/monitor', name);
const tailnet = 'fixture.example';
const [worker, other] = ['worker-a', 'worker-b'];
const source = 'device owner (device)';
const reason = 'Battery fault';

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'axstack-named-holds-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const log = join(home, 'calls');
  const env = { HOME: home, PATH: bin };
  const manifest = join(home, '.config/axstack/fleet.json');
  syncHolds(home);
  writeFileSync(manifest, JSON.stringify({
    hosts: [worker, other, thisHost].map(hostname => ({ hostname })), tailnet,
  }), { mode: 0o600 });
  mkdirSync(bin);
  writeFileSync(log, '');
  writeFileSync(join(bin, 'ssh'), `#!${process.execPath}
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(args) + '\\n');
if (process.env.FIXTURE_NEXT) {
  fs.cpSync(process.env.FIXTURE_NEXT + '/.local', process.env.HOME + '/.local', { recursive: true });
  fs.cpSync(process.env.FIXTURE_NEXT + '/.config', process.env.HOME + '/.config', { recursive: true });
}
if (!process.env.FIXTURE_REMOTE_HOME) { console.log('{"observed":true}'); process.exit(0); }
const r = spawnSync('/bin/sh', ['-c', args.at(-1)], {
  env: { HOME: process.env.FIXTURE_REMOTE_HOME, PATH: process.env.PATH }, stdio: 'inherit',
});
process.exit(r.status ?? 1);
`, { mode: 0o700 });
  const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const run = ([exe, ...args], options = {}) => {
    const out = spawnSync(exe, args, { cwd: home, encoding: 'utf8', env, timeout: 5000, ...options });
    assert.ifError(out.error);
    return out;
  };
  const runMonitor = (name, args, options) => run([process.execPath, monitor(name), ...args], options);
  const binding = join(home, 'binding.json');
  const bind = (sshTarget, host = worker) => writeFileSync(binding, JSON.stringify({ waitReadback: {
    [host]: { sshTarget, environmentId: 'environment-1', nodePath: '/fixture/node',
      installedMonitorDir: '/fixture/monitor', installedMonitorDirs: ['/fixture/monitor'], stateDir: '/fixture/state' },
  } }), { mode: 0o600 });
  const plan = (host = worker) => runMonitor('wait.mjs', ['ssh-argv', '--host', host, '--binding', binding,
    '--thread', 'thread-1', '--run', 'run-1']);
  const sweep = (host, target) => runMonitor('sweep-read.mjs', ['--host', host, '--target', target,
    '--node-path', process.execPath, '--monitor-dir', dirname(monitor('observe.mjs')), '--base-dir', home]);
  return { home, env, bind, plan, run, runMonitor, sweep, calls, set: (holds = []) => syncHolds(home, holds) };
}

function output(run, status = 0) {
  assert.equal(run.status, status, run.stderr || run.stdout);
  return JSON.parse(run.stdout);
}

for (const target of [worker, `reader@${worker}`, `${worker}.${tailnet}`, '192.0.2.9', 'fixture-alias']) {
  test(`wait refuses a full hold or unconfirmed SSH destination (${target})`, t => {
    const f = fixture(t);
    f.set([hold(worker)]);
    f.bind(target.includes('@') ? target : `reader@${target}`);
    const out = f.plan();
    // Exercise any emitted plan through the stub too, including on the unfixed base.
    const parsed = JSON.parse(out.stdout);
    if (parsed.argv) f.run(parsed.argv);
    assert.deepEqual([out.status, parsed.argv, f.calls().length], [2, undefined, 0], target);
    assert.match(JSON.stringify(parsed.terms), target.startsWith(worker) || target.includes('@')
      ? /held \(full\).*Battery fault.*device owner/ : /identity not confirmed/);
  });
}

test('wait refuses a confirmed target that differs from the named host', t => {
  const f = fixture(t);
  f.bind(`reader@${other}`);
  const result = output(f.plan(), 2);
  assert.equal(result.argv, undefined);
  assert.match(JSON.stringify(result.terms), /same confirmed host/);
  assert.deepEqual(f.calls(), []);
});

test('a light hold permits running-job checks and the deferred invocation rechecks holds', t => {
  const f = fixture(t);
  f.bind(`reader@${worker}.${tailnet}`);
  f.set([hold(worker, 'light')]);
  const { argv } = output(f.plan());
  assert.deepEqual(output(f.run(argv)), { observed: true });
  f.set([hold(worker)]);
  const refused = output(f.run(argv), 2);
  assert.match(JSON.stringify(refused.terms), /held \(full\).*Battery fault.*device owner/);
  assert.equal(f.calls().length, 1);
  const [call] = f.calls();
  assert.ok(call.includes(`HostName=${worker}.${tailnet}`));
  assert.ok(call.includes('StrictHostKeyChecking=yes'));
  assert.ok(call.includes('ProxyCommand=none'));
  assert.throws(() => sshArgs(worker, 'read-other-data', { home: f.home }), /purpose is not allowed/);
});

test('a deferred wait refuses changes to its binding or resolved destination', t => {
  const f = fixture(t);
  f.bind(`reader@${worker}`);
  const { argv } = output(f.plan());
  f.bind(`other-reader@${worker}`);
  assert.equal(f.run(argv).status, 2);
  assert.deepEqual(f.calls(), []);
});

test('VOA readback carries a hold refusal at planning and immediately before SSH', async t => {
  const f = fixture(t);
  f.bind(`reader@${worker}`);
  const { readback } = await import('../runtime/monitor/voa.mjs');
  const input = {
    mode: 'recovery', bindingPath: join(f.home, 'binding.json'),
    deadlineAt: new Date(Date.now() + 60_000).toISOString(),
    owner: { host: worker, environmentId: 'environment-1', threadId: 'thread-1',
      threadLink: 't3-thread://local/thread-1', latestRunId: 'run-1' },
  };
  for (const late of [false, true]) {
    f.set(late ? [] : [hold(worker)]);
    const receipt = await readback(input, {
      planSpawn: argv => {
        const out = f.run(argv);
        return { exitCode: out.status, stdout: out.stdout };
      },
      run: argv => {
        assert.equal(late, true, 'the planning refusal must prevent execution');
        f.set([hold(worker)]);
        const out = f.run(argv);
        return { exitCode: out.status, stdout: out.stdout };
      },
    });
    assert.equal(receipt.waitRecord, null);
    assert.match(JSON.stringify(receipt.terms), /held \(full\).*Battery fault.*device owner/);
    assert.deepEqual(f.calls(), []);
  }
});

test('the sweep issues one fixed read on open or light hosts and keeps other rows visible', t => {
  const f = fixture(t);
  const remote = fixture(t);
  f.env.FIXTURE_REMOTE_HOME = remote.home;
  for (const kind of [null, 'light']) {
    f.set(kind ? [hold(worker, kind)] : []);
    const row = output(f.sweep(worker, `reader@${worker}.${tailnet}`));
    assert.deepEqual([row.host, row.reachable, row.hold.state], [worker, true, kind ? 'held' : 'open']);
    assert.equal(f.calls().length, kind ? 2 : 1);
    assert.match(f.calls().at(-1).at(-1), /\/monitor\/observe\.mjs' .*--base-dir/);
  }
  f.set([hold(worker)]);
  const row = output(f.sweep(worker, worker), 2);
  assert.deepEqual([row.host, row.reachable, row.hold], [worker, false, { state: 'held', kind: 'full', reason, source }]);
  assert.match(output(f.sweep(other, worker), 2).evidence, /same confirmed host|held/);
  f.set();
  assert.match(output(f.sweep(other, worker), 2).evidence, /same confirmed host/);
  rmSync(join(f.home, '.local/state/axstack/context/last-sync.json'));
  assert.equal(output(f.sweep(worker, worker), 2).hold.state, 'unknown');
  assert.equal(f.calls().length, 2);
});

test('a hold arriving during the sweep read still blocks fallback', t => {
  const f = fixture(t);
  const remote = fixture(t);
  const next = fixture(t);
  next.set([hold(worker, 'light')]);
  Object.assign(f.env, { FIXTURE_REMOTE_HOME: remote.home, FIXTURE_NEXT: next.home });
  const result = output(f.sweep(worker, worker));
  assert.deepEqual(result.hold, { state: 'held', kind: 'light', reason, source });
  assert.equal(f.calls().length, 1);
});

function health(f, hosts, previous) {
  const expectedHosts = hosts.map(row => row.host);
  const input = JSON.stringify({ at: new Date().toISOString(), hosts, expectedHosts, previous });
  const result = output(f.runMonitor('health.mjs', ['--input', '-'], { input }), 2);
  return result;
}

test('health keeps held rows and groups changes to unknown hold state without writing', t => {
  const f = fixture(t);
  const unknown = { state: 'unknown', reason: 'hold state unknown: test cause', source: 'context sync' };
  const held = { state: 'held', kind: 'full', reason, source };
  const initial = [{ host: worker, hold: unknown }, { host: other, hold: unknown }, { host: 'worker-c', hold: held }];
  const before = readdirSync(f.home, { recursive: true });
  const started = health(f, initial);
  assert.deepEqual(started.hosts[2].hold, held);
  assert.match(JSON.stringify(started.hosts[2].checks), /held.*Battery fault.*device owner/);
  const entry = { hosts: [worker, other], reason: unknown.reason, source: unknown.source };
  assert.deepEqual(started.holdAlerts, [{ state: 'started', ...entry }]);
  assert.deepEqual(health(f, initial, started).holdAlerts, []);
  const withoutHoldEvidence = health(f, initial.map(({ host }) => ({ host })), started);
  assert.deepEqual(withoutHoldEvidence.holdAlerts, []);
  assert.deepEqual(withoutHoldEvidence.hosts[0].hold, unknown);
  const cleared = initial.map(row => row.hold === unknown ? { ...row, hold: { state: 'open' } } : row);
  assert.deepEqual(health(f, cleared, withoutHoldEvidence).holdAlerts, [{ state: 'cleared', ...entry }]);
  assert.deepEqual(readdirSync(f.home, { recursive: true }), before);
});

test('a worker reports its own unknown state without a second sweep connection', t => {
  const f = fixture(t);
  const remote = fixture(t);
  const observe = () => output(remote.runMonitor('observe.mjs', ['--base-dir', remote.home]));
  assert.equal(observe().hold?.state, 'open');
  f.env.FIXTURE_REMOTE_HOME = remote.home;
  let previous;
  for (const [index, transition] of [[], ['started'], [], ['cleared']].entries()) {
    if (index === 1) rmSync(join(remote.home, '.local/state/axstack/context/last-sync.json'));
    if (index === 3) remote.set();
    const row = output(f.sweep(worker, worker));
    assert.equal(row.hold.state, index === 1 || index === 2 ? 'unknown' : 'open');
    previous = health(f, [row], previous);
    assert.deepEqual(previous.holdAlerts.map(alert => alert.state), transition);
    assert.equal(f.calls().length, index + 1);
  }
});
