import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  appendFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { test } from 'node:test';

const runtime = resolve(import.meta.dirname, '../runtime');
const gitBinary = import.meta.main ? execFileSync('which', ['git'], { encoding: 'utf8' }).trim() : null;
const state = '.local/state/axstack/context';
const profile = '.config/axstack/context';
const recordPath = 'modules/yonkos/host-holds.md';
const repo = { id: 1, ownerId: 2, fullName: 'fixture/context' };
const start = Date.parse('2040-01-02T03:04:05Z');
const minute = 60_000;
const iso = (time = start) => new Date(time).toISOString();
const local = 'local-control';
const full = 'held-control';
const control = 'slow-control';
const worker = 'slow-worker';
const light = 'light-worker';
const hosts = [local, full, control, worker, light];
const core = 'Fixture core guidance\n';
const remoteNode = '"$HOME/.local/share/agent-ops/node"';
const remoteRuntime = '"$HOME/.local/share/agent-ops/current';
const syncCommand = `${remoteNode} ${remoteRuntime}/context/sync.mjs" --apply`;
const loadCommand = `${remoteNode} ${remoteRuntime}/fleet/load.mjs" --holds --json`;
const entry = (host, kind = 'full', role = 'device') => ({
  host, kind, role, reason: 'Synthetic fault', clearWhen: 'Fixture is repaired',
  setBy: 'fixture owner', setAt: iso(start - minute), reviewAt: iso(start + 24 * 60 * minute),
});
const front = '---\nwhen: Checking fleet host holds\n---\n';
const record = (holds) => `${front}${JSON.stringify({ version: 1, holds })}\n`;
const reportRows = (result) => Object.fromEntries(readReport(result).hosts.map((row) => [row.host, row]));
const readReport = (result) => {
  assert.ok(result.stdout, `Expected a hold status report. ${result.stderr}`);
  return JSON.parse(result.stdout);
};
const rowStatuses = (result, ...names) => {
  const rows = reportRows(result);
  return names.map((host) => rows[host]?.status);
};

function put(file, content, mode = 0o600) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  writeFileSync(file, typeof content === 'string' || Buffer.isBuffer(content)
    ? content : JSON.stringify(content), { mode });
}
const text = (file) => readFileSync(file, 'utf8');
const read = (file) => JSON.parse(text(file));
const settings = (root) => read(join(root, 'settings.json'));

function git(root, ...args) {
  const home = join(root, 'origin');
  const config = settings(root);
  const date = iso(config.now);
  return execFileSync(config.gitBinary, ['-C', join(root, 'repo'), ...args], {
    env: { HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}
const head = (root) => git(root, 'rev-parse', 'main').toString().trim();
const gitCommit = (root, path, value) => {
  put(join(root, 'repo', path), value);
  git(root, 'add', '--', path);
  git(root, 'commit', '-qm', 'Fixture change');
  return head(root);
};
const describeCommit = (root, revision) => {
  const [sha, tree, date] = git(root, 'show', '-s', '--format=%H%n%T%n%cI', revision)
    .toString().trim().split('\n');
  return { sha, commit: { tree: { sha: tree }, committer: { date: iso(Date.parse(date)) } } };
};

// A fake API backed by Git objects. No real API or Git remote is configured.
export function serveGitHub() {
  const root = dirname(process.env.HOME);
  const [api, endpoint, ...args] = process.argv.slice(2);
  assert.equal(api, 'api');
  const config = settings(root);
  let response;
  if (endpoint === 'graphql') {
    const { query, variables: { input } } = JSON.parse(readFileSync(0, 'utf8'));
    assert.deepEqual(args, ['-X', 'POST', '--input', '-']);
    assert.match(query, /createCommitOnBranch/);
    assert.deepEqual(input.branch, { repositoryNameWithOwner: repo.fullName, branchName: 'main' });
    appendFileSync(join(root, 'mutations'), `${input.expectedHeadOid}\n`);
    if (config.concurrent) {
      gitCommit(root, recordPath, record([entry(worker)]));
      put(join(root, 'settings.json'), { ...config, concurrent: false });
    }
    if (input.expectedHeadOid !== head(root) || config.refuseWrite) {
      console.log(JSON.stringify({ errors: [{ message: 'Fixture write conflict or refusal' }] }));
      process.exitCode = 1;
      return;
    }
    const { additions } = input.fileChanges;
    assert.deepEqual(Object.keys(input.fileChanges), ['additions']);
    assert.deepEqual(additions.map(({ path }) => path), [recordPath]);
    const sha = gitCommit(root, recordPath, Buffer.from(additions[0].contents, 'base64'));
    response = { data: { createCommitOnBranch: { commit: {
      oid: sha, committedDate: describeCommit(root, sha).commit.committer.date,
    } } } };
  } else {
    const prefix = `repos/${repo.fullName}`;
    assert.ok(endpoint === prefix || endpoint.startsWith(`${prefix}/`));
    const path = endpoint.slice(prefix.length);
    if (!path) {
      response = { id: repo.id, owner: { id: repo.ownerId }, full_name: repo.fullName,
        private: true, fork: false };
    } else if (path === '/commits') {
      const fields = Object.fromEntries(args.filter((arg) => arg.includes('=')).map((arg) => arg.split('=')));
      assert.deepEqual([args[0], fields.path, fields.per_page], ['-X', recordPath, '1']);
      assert.match(fields.sha, /^[a-f0-9]{40}$/);
      const revision = git(root, 'log', '-1', '--format=%H', fields.sha, '--', fields.path).toString().trim();
      response = [describeCommit(root, revision)];
    } else if (path.startsWith('/commits/')) {
      response = describeCommit(root, path.slice('/commits/'.length));
    } else if (path.startsWith('/git/trees/')) {
      const sha = path.slice('/git/trees/'.length);
      const tree = git(root, 'ls-tree', '-lz', sha).toString().split('\0').filter(Boolean).map((line) => {
        const [, mode, type, id, size, path] = /^(\d+) (\w+) (\w+) +([^\t]+)\t(.+)$/.exec(line);
        return { mode, type, sha: id, path, ...(type === 'blob' ? { size: Number(size) } : {}) };
      });
      response = { sha, tree, truncated: false };
    } else if (path.startsWith('/git/blobs/')) {
      const sha = path.slice('/git/blobs/'.length);
      const bytes = git(root, 'cat-file', 'blob', sha);
      response = { sha, size: bytes.length, encoding: 'base64', content: bytes.toString('base64') };
    } else {
      assert.fail('Unexpected fixture API endpoint');
    }
  }
  console.log(JSON.stringify(response));
}

// Count one arrival per process, and execute only the two expected commands in fake homes.
export function recordConnection() {
  const root = dirname(process.env.HOME);
  const station = basename(process.env.HOME);
  const args = process.argv.slice(2);
  const slash = args.indexOf('--');
  const [host, command] = args.slice(slash + 1);
  const operation = command === syncCommand ? 'sync' : 'read';
  appendFileSync(join(root, 'connections'), `${operation} ${host}\n`);
  assert.ok(hosts.includes(host) && host !== (station === 'origin' ? local : station) && slash >= 0);
  assert.ok(args.includes(`HostName=${host}.fixture.example`));
  assert.deepEqual(args.slice(slash + 1), [host, operation === 'sync' ? syncCommand : loadCommand]);
  const config = settings(root);
  if (operation === 'sync' && config.delayed.includes(host)) {
    process.exitCode = 1;
    return;
  }
  if (operation === 'read' && config.timeout === host) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30_000);
    process.exitCode = 9;
    return;
  }
  if (operation === 'read' && config.syncDuringRead?.from === host) {
    gitCommit(root, recordPath, record([entry(config.syncDuringRead.target)]));
    const result = runRuntime(root, 'origin', 'context/sync.mjs', '--apply');
    assert.equal(result.status, 0, result.stdout);
  }
  const path = operation === 'sync' ? 'context/sync.mjs' : 'fleet/load.mjs';
  const options = operation === 'sync' ? ['--apply'] : ['--holds', '--json'];
  const result = runRuntime(root, host === local ? 'origin' : host, path, ...options);
  process.stdout.write(result.stdout);
  process.exitCode = result.status ?? 1;
}

// The clock and kernel label exist only in these disposable child processes.
const preload = String.raw`import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname, join } from 'node:path';
const original = fs.readFileSync;
const root = dirname(process.env.HOME);
const config = JSON.parse(original(join(root, 'settings.json'), 'utf8'));
const NativeDate = globalThis.Date;
globalThis.Date = class extends NativeDate {
  constructor(...args) { super(...(args.length ? args : [config.now])); }
  static now() { return config.now; }
};
const station = basename(process.env.HOME);
fs.readFileSync = function (path, ...args) {
  if (path === '/proc/sys/kernel/hostname') {
    if (station === 'origin' && config.badReadback && process.argv[1]?.endsWith('/fleet/load.mjs')) return '127\n';
    return (station === 'origin' ? '${local}' : station) + '\n';
  }
  return original(path, ...args);
};
syncBuiltinESMExports();
`;

function runRuntime(root, station, script, ...args) {
  const result = spawnSync(process.execPath, [join(runtime, script), ...args], {
    cwd: root, env: { HOME: join(root, station), PATH: join(root, 'bin'),
      NODE_OPTIONS: `--import=${join(root, 'clock.mjs')}` },
    encoding: 'utf8', timeout: 45_000,
  });
  assert.ifError(result.error);
  return result;
}

function fixture(t, { initial = record([]), stations = hosts } = {}) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'axstack-hold-command-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const configFile = join(root, 'settings.json');
  put(configFile, { now: start, delayed: [], gitBinary });
  put(join(root, 'clock.mjs'), preload);
  for (const [binary, name] of [['gh', 'serveGitHub'], ['ssh', 'recordConnection']]) {
    put(join(root, 'bin', binary), `#!${process.execPath}\nimport { ${name} } from ${JSON.stringify(import.meta.url)};\n${name}();\n`, 0o700);
  }
  put(join(root, 'connections'), '');
  put(join(root, 'mutations'), '');
  for (const station of ['origin', ...stations.filter((host) => host !== local)]) {
    const home = join(root, station);
    put(join(home, '.local/state/axstack/repos.json'), { version: 1, context: repo });
    put(join(home, '.config/axstack/fleet.json'), { tailnet: 'fixture.example',
      hosts: stations.map((hostname) => ({ hostname, role: hostname.endsWith('control') ? 'control' : 'worker' })) });
    put(join(home, profile, 'core.md'), core);
  }
  mkdirSync(join(root, 'repo'), { mode: 0o700 });
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture Writer');
  git(root, 'config', 'user.email', 'writer@fixture.example');
  put(join(root, 'repo', 'core.md'), core);
  git(root, 'add', 'core.md');
  gitCommit(root, recordPath, record([]));
  const sync = (host = 'origin') => {
    const result = runRuntime(root, host, 'context/sync.mjs', '--apply');
    assert.equal(result.status, 0, result.stdout || result.stderr);
  };
  for (const station of ['origin', ...stations.filter((host) => host !== local)]) {
    // Initial adoption requires the source bytes to match the private repository.
    put(join(root, station, profile, recordPath), record([]));
    sync(station);
  }
  if (initial !== record([])) {
    gitCommit(root, recordPath, initial);
  }
  const run = (...args) => runRuntime(root, 'origin', 'fleet/hold.mjs', ...args);
  const take = (file) => {
    const path = join(root, file);
    const lines = text(path).split('\n').filter(Boolean);
    put(path, '');
    return lines;
  };
  return { root, run, sync, head: () => head(root), files: (...args) => git(root, ...args).toString().trim(),
    change: (path, value) => gitCommit(root, path, value), record: () => text(join(root, 'repo', recordPath)),
    configure: (patch) => put(configFile, { ...settings(root), ...patch }),
    connections: () => take('connections'), mutations: () => take('mutations'),
    on: (host, ...args) => runRuntime(root, host, 'fleet/hold.mjs', ...args) };
}

const set = (host, kind = 'full', role = 'fleet', ...args) => [
  'set', host, '--kind', kind, '--role', role, '--owner', 'request owner',
  '--reason', 'Battery fault', '--clear-when', 'Battery replaced', ...args, '--json',
];
const clear = (host, kind, role, ...args) => ['clear', host, '--kind', kind, '--role', role, ...args, '--json'];
function refused(result, reason) {
  assert.equal(result.status, 1, result.stderr || result.stdout);
  assert.match(result.stderr, reason);
}

if (import.meta.main) {
  test('1. changes only the hold file and refuses an intervening hold commit', (t) => {
    const f = fixture(t, { stations: [local, full, worker] });
    const base = f.head();
    const result = f.run(...set(full));
    assert.equal(result.status, 2, result.stderr);
    assert.deepEqual(f.mutations(), [base]);
    assert.equal(f.files('diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), recordPath);
    assert.deepEqual(f.connections(), [`read ${worker}`]);
    const previous = f.head();
    f.configure({ concurrent: true });
    refused(f.run(...set(full, 'light')), /conflict|changed/i);
    assert.deepEqual(f.mutations(), [previous]);
    assert.deepEqual(f.connections(), []);
    assert.equal(f.record(), record([entry(worker)]));
  });

  test('2. refuses unsafe candidate bytes and existing records that either parser rejects', (t) => {
    const f = fixture(t, { stations: [local, worker] });
    const base = f.head();
    refused(f.run('set', worker, '--kind', 'light', '--role', 'fleet', '--owner', 'request owner',
      '--reason', 'x'.repeat(65_536), '--clear-when', 'Fixed'), /candidate.*hold reader/i);
    refused(f.run('set', worker, '--kind', 'light', '--role', 'fleet', '--owner', 'request owner',
      '--reason', '<!-- axstack-context:begin v1 -->', '--clear-when', 'Fixed'), /candidate.*context.*parser/i);
    assert.deepEqual([f.head(), f.mutations(), f.connections()], [base, [], []]);
    const corrupt = [
      [record([entry(worker), entry(worker)]), /existing hold record.*duplicate|existing hold record.*twice/i],
      [record([{ ...entry(worker), reviewAt: 'impossible' }]), /existing hold record.*invalid/i],
      [record([entry(worker)]).replace('"version":1', '"version":1,"version":1'), /existing hold record.*hold reader/i],
      [record([]).replace('when:', 'when: X\tY\ninline:'), /context.*parser|context.*profile/i],
      [Buffer.concat([Buffer.from(record([])), Buffer.from([0xff])]), /context.*parser|context.*profile/i],
    ];
    for (const [bytes, reason] of corrupt) {
      const bad = f.change(recordPath, bytes);
      refused(f.run(...set(worker)), reason);
      assert.deepEqual([f.head(), f.mutations(), f.connections()], [bad, [], []]);
    }
  });

  test('3. set preserves other roles and clear removes only the named hold within owner scope', (t) => {
    const f = fixture(t, { stations: [local, worker, full], initial: record([
      entry(worker, 'full', 'human'), entry(worker, 'light', 'fleet'), entry(full, 'light', 'device'),
    ]) });
    const base = f.head();
    refused(f.run(...set(worker, 'full', 'device', '--device', full)), /own device/i);
    refused(f.run(...clear(worker, 'full', 'human', '--actor-role', 'fleet')), /owner role/i);
    refused(f.run(...clear(worker, 'light', 'fleet', '--actor-role', 'device', '--device', worker)), /owner role/i);
    refused(f.run(...set(worker, 'light', 'fleet')), /already exists/i);
    assert.deepEqual([f.head(), f.mutations(), f.connections()], [base, [], []]);
    assert.equal(f.run(...set(worker, 'full', 'fleet')).status, 0);
    assert.equal(f.run(...clear(worker, 'light', 'fleet')).status, 0);
    assert.deepEqual(JSON.parse(f.record().split('\n').slice(3).join('\n')).holds,
      [entry(worker, 'full', 'human'), entry(full, 'light', 'device'),
        { host: worker, kind: 'full', role: 'fleet', reason: 'Battery fault',
          clearWhen: 'Battery replaced', setBy: 'request owner', setAt: iso(), reviewAt: iso(start + 24 * 60 * minute) }]);
  });

  test('4. help explains writer authority and list has no write requirement', (t) => {
    const f = fixture(t, { stations: [local, worker] });
    const help = f.run('--help');
    assert.equal(help.status, 0, help.stderr);
    assert.match(help.stdout, /only writers allowed by the private context/i);
    assert.match(help.stdout, /pass .*request.*allowed writer/i);
    assert.match(help.stdout, /keep.*original owner/i);
    assert.match(help.stdout, /anyone can list/i);
    f.configure({ refuseWrite: true });
    assert.deepEqual(rowStatuses(f.run('list', '--json'), local, worker), ['enforced', 'enforced']);
    assert.deepEqual(f.mutations(), []);
  });

  test('5. checks local sync and readback before any contact and skips a fully held control', (t) => {
    const f = fixture(t, { stations: [local, full, control] });
    assert.equal(f.run(...set(full)).status, 0);
    assert.deepEqual(f.connections(), [`sync ${control}`, `read ${control}`]);
    put(join(f.root, 'origin', profile, 'core.md'), 'unsynced local edit');
    const failed = f.run(...set(control, 'light'));
    assert.equal(failed.status, 2, failed.stderr);
    assert.match(readReport(failed).warning, /local context sync failed/i);
    assert.deepEqual(f.connections(), []);
    put(join(f.root, 'origin', profile, 'core.md'), core);
    f.configure({ badReadback: true });
    const unread = f.run(...clear(control, 'light', 'fleet'));
    assert.equal(unread.status, 2, unread.stderr);
    assert.match(readReport(unread).warning, /local.*readback/i);
    assert.deepEqual(f.connections(), []);
    assert.ok(read(join(f.root, 'origin', state, 'last-sync.json')).commit === f.head());
  });

  test('6. uses record-change age through clear, and confirms one read per permitted host', (t) => {
    const f = fixture(t, { initial: record([entry(full), entry(light, 'light'), entry(worker, 'light')]) });
    f.configure({ delayed: [control] });
    const changed = f.run(...clear(worker, 'light', 'device', '--device', worker));
    assert.equal(changed.status, 2, changed.stderr);
    assert.deepEqual(rowStatuses(changed, local, full, control, worker, light),
      ['enforced', 'pending', 'pending', 'pending', 'pending']);
    assert.deepEqual(f.connections(), [`sync ${control}`, `read ${control}`, `read ${worker}`, `read ${light}`]);
    const holdCommit = f.head();
    f.configure({ now: start + 9 * minute });
    const unrelated = f.change('core.md', 'New unrelated context guidance\n');
    assert.notEqual(unrelated, holdCommit);
    const pending = f.run('list', '--json');
    assert.deepEqual(rowStatuses(pending, full, control, worker, light), Array(4).fill('pending'));
    assert.deepEqual(f.connections(), [`read ${control}`, `read ${worker}`, `read ${light}`]);
    f.configure({ now: start + 10 * minute, timeout: worker });
    const overdue = f.run('list', '--json');
    assert.deepEqual(rowStatuses(overdue, control, worker, light), Array(3).fill('overdue'));
    const rows = reportRows(overdue);
    assert.match(rows[full].status, /unconfirmed.*full hold/i);
    assert.equal(rows[light].holds[0].reviewAt, entry(light, 'light').reviewAt);
    assert.equal(readReport(overdue).recordCommit, holdCommit);
    assert.deepEqual(f.connections(), [`read ${control}`, `read ${worker}`, `read ${light}`]);
    f.configure({ timeout: null });
    for (const host of [worker, control, light, full]) f.sync(host);
    const settled = f.run('list', '--json');
    assert.deepEqual(rowStatuses(settled, worker, control, light), Array(3).fill('enforced'));
    assert.match(reportRows(settled)[full].status, /unconfirmed.*full hold/i);
    assert.deepEqual(f.connections(), [`read ${control}`, `read ${worker}`, `read ${light}`]);
    assert.deepEqual(rowStatuses(f.on(full, 'list', '--json'), full), ['enforced']);
    assert.ok(f.connections().every((call) => !call.endsWith(` ${full}`)));
  });

  test('6. rechecks the local record before subsequent connections', (t) => {
    const f = fixture(t, { stations: [local, control, worker, light] });
    f.configure({ syncDuringRead: { from: control, target: worker } });
    const listed = f.run('list', '--json');
    assert.deepEqual(f.connections(), [`read ${control}`]);
    assert.notEqual(reportRows(listed)[worker].status, 'enforced');
    assert.match(reportRows(listed)[control].status, /record changed/i);
  });

  test('6. list preserves a reader-recovered full hold and keeps other rows visible', (t) => {
    const retired = 'retired-worker';
    const f = fixture(t, { stations: [local, full, light], initial: record([
      { ...entry(full), kind: 'invalid' }, entry(light, 'light'), entry(retired, 'light'),
    ]) });
    f.sync();
    f.sync(light);
    f.configure({ now: start + 10 * minute });
    const listed = f.run('list', '--json');
    assert.equal(listed.status, 0, listed.stderr);
    const rows = reportRows(listed);
    assert.match(rows[full].status, /unconfirmed.*full hold/i);
    assert.equal(rows[full].holds[0].kind, 'full');
    assert.equal(rows[light].status, 'enforced');
    assert.equal(rows[light].holds[0].reviewAt, entry(light, 'light').reviewAt);
    assert.match(rows[retired].status, /outside the fleet manifest/i);
    assert.deepEqual(f.connections(), [`read ${light}`]);
    const onHeld = f.on(full, 'list', '--json');
    assert.match(reportRows(onHeld)[full].status, /unconfirmed.*local/i);
    assert.deepEqual(f.connections(), []);
  });

  test('7. mutations exit 0 when enforced, 2 after an unconfirmed commit and 1 on refusal', (t) => {
    const f = fixture(t, { stations: [local, full, worker] });
    const base = f.head();
    const setResult = f.run(...set(full));
    assert.equal(setResult.status, 2, setResult.stderr);
    const changed = f.head();
    assert.notEqual(changed, base);
    f.sync(worker);
    f.configure({ refuseWrite: true });
    const denied = f.run(...clear(full, 'full', 'fleet'));
    refused(denied, /not committed|refused|conflict/i);
    assert.equal(f.head(), changed);
    f.configure({ refuseWrite: false });
    // The full host is a control and may sync once its hold is cleared. The worker
    // needs its own next tick, so a separate all-control fixture proves exit 0.
    assert.equal(f.run(...clear(full, 'full', 'fleet')).status, 2);
    const controls = fixture(t, { stations: [local, full] });
    assert.equal(controls.run(...set(full)).status, 0);
    assert.equal(controls.run(...clear(full, 'full', 'fleet')).status, 0);
    assert.deepEqual(controls.connections(), [`sync ${full}`, `read ${full}`]);
  });
}
