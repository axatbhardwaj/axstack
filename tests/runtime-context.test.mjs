import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { recoverContext } from '../runtime/context/src/context-recover.js';
import { holdWarnings, readHolds } from '../runtime/fleet/holds.mjs';

const syncPath = fileURLToPath(new URL('../runtime/context/sync.mjs', import.meta.url));
const syncModule = new URL('../runtime/context/src/context.js', import.meta.url).href;
const state = '.local/state/axstack/context';
const stamp = `${state}/last-sync.json`;
const sourceState = `${state}/source.json`;
const holdPath = '.config/axstack/context/modules/yonkos/host-holds.md';
const revision = 'a'.repeat(40);
const nextRevision = 'b'.repeat(40);
const start = Date.parse('2026-01-01T12:00:00Z');
const minute = 60_000;

function scratchHome(t, check = () => {}) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'axstack-context-test-'));
  t.after(() => {
    try { check(home); }
    finally { rmSync(home, { recursive: true, force: true }); }
  });
  return home;
}

function runNode(home, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: home,
    encoding: 'utf8',
    env: { HOME: home, PATH: home, ...extraEnv },
    timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

test('repository binding rejects symlinked state and accepts owner-only state', async t => {
  const { stateDirHold } = await import('../runtime/context/src/repo-binding.js');
  const home = scratchHome(t);
  const state = join(home, '.local', 'state');
  const target = join(home, 'target');
  const bindingDir = join(state, 'axstack');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, bindingDir, 'dir');
  assert.match(stateDirHold(home), /axstack must not be a symlink/);

  rmSync(bindingDir);
  mkdirSync(bindingDir, { mode: 0o700 });
  assert.equal(stateDirHold(home), null);
});

test('spawn environment drops Git overrides and pins the GitHub host', t => {
  const home = scratchHome(t);
  const binding = new URL('../runtime/context/src/repo-binding.js', import.meta.url);
  const result = runNode(home, ['--input-type=module', '--eval', `
    const { spawnEnv } = await import(${JSON.stringify(binding.href)});
    console.log(JSON.stringify(spawnEnv({ GH_HOST: 'override.example.invalid' })));
  `], {
    GIT_DIR: join(home, 'other-repo'),
    GIT_SSH: 'example-ssh',
    GIT_SSH_COMMAND: 'example-command',
    GIT_SSH_VARIANT: 'example-variant',
    GH_HOST: 'environment.example.invalid',
  });
  assert.equal(result.status, 0, result.stderr);
  const env = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(env).filter(key => key.startsWith('GIT_')), []);
  assert.equal(env.GH_HOST, 'github.com');
  assert.equal(env.HOME, home);
});

test('global context budget accepts short text and reports the token ceiling', async t => {
  const { checkGlobalBudget } = await import('../runtime/context/src/context-budget.js');
  const key = 'AXSTACK_CONTEXT_TOKEN_LIMIT';
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  delete process.env[key];

  const gaps = [];
  checkGlobalBudget('example.md', 'Follow the project instructions.', gaps);
  assert.deepEqual(gaps, []);
  checkGlobalBudget('example.md', ' test'.repeat(6001), gaps);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0], /^example\.md global: \d+ \(limit 6000 tokens\)$/);

  process.env[key] = '1';
  const providerGaps = [];
  checkGlobalBudget('example.md', 'Follow the project instructions.', providerGaps);
  assert.equal(providerGaps.length, 1);
  assert.match(providerGaps[0], /^example\.md global: \d+ \(limit 1 tokens\)$/);
});

test('ordinary modules keep when and inline, but reject unknown or retired keys', async () => {
  const { indexedCore, parseModule } = await import('../runtime/context/src/context-modules.js');
  const text = '---\nwhen: Running tests\ninline: Use fixtures\n---\nBody\n';
  const entry = parseModule('testing.md', text);
  assert.equal(entry.line, '- Running tests → `~/.config/axstack/context/modules/testing.md` — Use fixtures');
  const profile = { core: 'Core instructions', modules: [entry] };
  for (const path of ['.codex/AGENTS.md', '.gemini/GEMINI.md']) {
    assert.ok(indexedCore(profile, path).includes(entry.line));
  }
  for (const key of ['unknown: value', 'index: false', 'when: repeated', 'runtimes: codex, claude']) {
    assert.throws(() => parseModule('testing.md', text.replace('inline: Use fixtures', key)),
      /unsafe context input/, key);
  }
});

test('both role directories stay validated but add zero bytes to the global index', async () => {
  const { indexedCore, parseModule } = await import('../runtime/context/src/context-modules.js');
  const text = '---\nwhen: Handling a role\n---\nBody\n';
  const modules = ['captains', 'yonkos'].map(dir => {
    const name = `${dir}/role.md`;
    assert.throws(() => parseModule(name, text.replace('when:', 'inline:')), /unsafe context input/);
    const entry = parseModule(name, text);
    assert.equal(entry.hash, createHash('sha256').update(text).digest('hex'));
    return entry;
  });
  assert.equal(indexedCore({ core: 'Core', modules }, '.codex/AGENTS.md'), 'Core');
});

test('host pointers replace all declared details and keep live placement guidance', async () => {
  const { parseHostCard, withHosts } = await import('../runtime/context/src/context-hosts.js');
  const text = '---\nhost: station\nrole: worker\nsummary: Sample\naccepts: gpu\n---\nLocal notes\n';
  const local = parseHostCard('station.md', text);
  const remote = parseHostCard('other.md', text.replace('station', 'other'));
  assert.throws(() => parseHostCard('other.md', text), /unsafe context input/);
  assert.throws(() => parseHostCard('station.md', text.replace('gpu', 'gpu\ndenies: gpu')));
  const rendered = withHosts('Core', { hosts: [local, remote], hostname: 'station' });
  assert.ok(rendered.includes('~/.config/axstack/context/hosts/station.md'));
  assert.ok(rendered.includes('~/.config/axstack/context/modules/fleet.md'));
  assert.match(rendered, /verify live placement/i);
  assert.doesNotMatch(rendered, /other|Sample|Local notes|gpu|worker|Fleet hosts/);
});

test('missing and unsafe hostnames warn without inventing a host pointer', async () => {
  const { parseHostname, withHosts } = await import('../runtime/context/src/context-hosts.js');
  assert.equal(parseHostname('station\n'), 'station');
  assert.equal(parseHostname('station \n'), null);
  assert.equal(withHosts('Core', { hosts: null }), 'Core');
  const hosts = [{ host: 'station', body: 'Notes', accepts: [], denies: [] }];
  assert.match(withHosts('Core', { hosts, hostname: 'unknown' }), /no hosts\/unknown\.md/);
  for (const hostname of [null, '../station', 'station\n', 'x'.repeat(64)]) {
    const rendered = withHosts('Core', { hosts, hostname });
    assert.match(rendered, /hostname is not a valid card name/);
    if (hostname) assert.ok(!rendered.includes(hostname));
  }
});

test('sync CLI rejects an unknown argument without touching HOME', t => {
  const home = scratchHome(t);
  const result = runNode(home, [syncPath, '--invalid']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '');
  assert.deepEqual(readdirSync(home), []);
});

test('sync CLI holds its default preview on an empty HOME without writes', t => {
  const home = scratchHome(t);
  const result = runNode(home, [syncPath]);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    action: 'held',
    revision: null,
    destinations: [],
    gaps: ['Cannot resolve the bound context repository and revision'],
  });
  assert.deepEqual(readdirSync(home), []);
});

function boundProfile(t) {
  const home = scratchHome(t, dir => {
    assert.throws(() => lstatSync(join(dir, 'ssh.log')), { code: 'ENOENT' });
  });
  const record = { id: 1, ownerId: 2, fullName: 'fixture/context' };
  const corePath = '.config/axstack/context/core.md';
  const bindingPath = '.local/state/axstack/repos.json';
  const core = 'Follow the project instructions.\n';
  const binding = JSON.stringify({ version: 1, context: record });
  const holds = '---\nwhen: Checking host holds\n---\n{"version":1,"holds":[]}\n';
  function put(path, text, mode = 0o600) {
    mkdirSync(dirname(join(home, path)), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, path), text, { mode });
  }
  put(corePath, core);
  put(bindingPath, binding);
  put(holdPath, holds);
  put('.config/axstack/fleet.json', JSON.stringify({ hosts: [{ hostname: 'worker-a' }] }));
  put('ssh', `#!${process.execPath}
require('node:fs').appendFileSync('ssh.log', JSON.stringify(process.argv.slice(2)) + '\\n');
process.exit(1);
`, 0o700);

  const gitId = (type, bytes) => createHash('sha1')
    .update(`${type} ${bytes.length}\0`).update(bytes).digest();
  const tree = (...entries) => gitId('tree', Buffer.concat(entries.flatMap(([label, id]) =>
    [Buffer.from(`${label}\0`), id])));
  const yonkos = tree(['100644 host-holds.md', gitId('blob', Buffer.from(holds))]);
  const modules = tree(['40000 yonkos', yonkos]);
  const root = tree(['100644 core.md', gitId('blob', Buffer.from(core))], ['40000 modules', modules]);
  function remote(commit) {
    put('replies.json', JSON.stringify({
      [`repos/${record.fullName}`]: {
        id: record.id, owner: { id: record.ownerId }, full_name: record.fullName,
        private: true, fork: false,
      },
      [`repos/${record.fullName}/commits/main`]: commit && {
        sha: commit, commit: { tree: { sha: root.toString('hex') } },
      },
    }));
  }
  remote(revision);
  put('gh', `#!${process.execPath}
const replies = JSON.parse(require('node:fs').readFileSync('replies.json'));
const reply = replies[process.argv[3]];
if (process.argv[2] !== 'api' || !reply) process.exit(1);
console.log(JSON.stringify(reply));
`, 0o700);

  function run(now, args) {
    const clock = `globalThis.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : [${now}])); }
      static now() { return ${now}; }
    };`;
    return runNode(home, ['--import', `data:text/javascript,${encodeURIComponent(clock)}`, ...args]);
  }
  function sync(now, ...args) {
    const result = run(now, [syncPath, ...args]);
    assert.equal(result.stderr, '');
    return { status: result.status, ...JSON.parse(result.stdout) };
  }
  function snapshot(path) {
    const file = join(home, path);
    const { dev, ino, ctimeNs, mode } = lstatSync(file, { bigint: true });
    return { dev, ino, ctimeNs, mode, bytes: readFileSync(file, 'utf8') };
  }
  function keepOldStamp() {
    put(stamp, JSON.stringify(stampData(start, revision)));
    return snapshot(stamp);
  }
  return { home, put, remote, run, sync, snapshot, keepOldStamp, corePath, core, bindingPath, binding };
}

function stampData(now, commit) {
  return { version: 1, syncedAt: new Date(now).toISOString(), commit };
}

function checkStamp(fixture, now, commit) {
  const file = fixture.snapshot(stamp);
  assert.equal(file.mode & 0o7777n, 0o600n);
  assert.deepEqual(JSON.parse(file.bytes), stampData(now, commit));
  return file;
}

test('sync CLI previews a matching bound profile without writing state', t => {
  const fixture = boundProfile(t);
  const { home, sync, snapshot, corePath, core, bindingPath, binding } = fixture;

  const pathsBefore = readdirSync(home, { recursive: true }).sort();
  const preview = sync(start);
  assert.equal(preview.status, 0, JSON.stringify(preview));
  assert.equal(preview.action, 'preview');
  assert.equal(preview.revision, revision);
  assert.deepEqual(preview.sources, []);
  assert.deepEqual(preview.gaps, []);
  assert.ok(preview.destinations.some(({ path, bytes }) => path === '.codex/AGENTS.md' && bytes > 0));
  assert.deepEqual(readdirSync(home, { recursive: true }).sort(), pathsBefore);
  assert.equal(snapshot(corePath).bytes, core);
  assert.equal(snapshot(bindingPath).bytes, binding);
});

test('applied and unchanged CLI syncs write a private stamp by replacement', t => {
  const fixture = boundProfile(t);
  const { sync, snapshot } = fixture;
  assert.equal(sync(start, '--apply').action, 'applied');
  const first = checkStamp(fixture, start, revision);
  const source = snapshot(sourceState);

  assert.equal(sync(start + minute, '--apply').action, 'unchanged');
  assert.notEqual(checkStamp(fixture, start + minute, revision).ino, first.ino);
  assert.deepEqual(snapshot(sourceState), source);
});

test('preview and failed resolution preserve an existing stamp', t => {
  const fixture = boundProfile(t);
  const { remote, sync, snapshot, keepOldStamp } = fixture;
  assert.equal(sync(start, '--apply').action, 'applied');
  const old = keepOldStamp();
  assert.equal(sync(start + minute).action, 'preview');
  assert.deepEqual(snapshot(stamp), old);

  remote(null);
  const failed = sync(start + 2 * minute, '--apply');
  assert.equal(failed.status, 2);
  assert.deepEqual(failed.gaps, ['Cannot resolve the bound context repository and revision']);
  assert.deepEqual(snapshot(stamp), old);

  remote(revision);
  assert.equal(sync(start + 3 * minute, '--apply').action, 'unchanged');
  checkStamp(fixture, start + 3 * minute, revision);
});

test('interrupted sync, held apply and recovery preserve the previous stamp and record', t => {
  const fixture = boundProfile(t);
  const { home, remote, run, sync, snapshot, keepOldStamp } = fixture;
  assert.equal(sync(start, '--apply').action, 'applied');
  const old = keepOldStamp();
  const record = snapshot(holdPath);
  const source = snapshot(sourceState);
  remote(nextRevision);
  const interrupted = run(start + minute, ['--input-type=module', '--eval', `
    import { runContextSync } from ${JSON.stringify(syncModule)};
    runContextSync({ home: process.env.HOME, apply: true, afterWrite() {
      process.kill(process.pid, 'SIGKILL');
    } });
  `]);
  assert.equal(interrupted.signal, 'SIGKILL', interrupted.stderr || interrupted.stdout);
  const held = sync(start + 121 * minute, '--apply');
  assert.equal(held.status, 2);
  assert.equal(held.action, 'held');
  assert.deepEqual(held.gaps, ['Cannot open context state or another writer is active']);
  assert.deepEqual(snapshot(stamp), old);
  assert.deepEqual(snapshot(holdPath), record);

  const stale = readHolds({ home, now: start + 121 * minute, localHost: 'worker-a' });
  assert.equal(stale.state, 'unknown');
  assert.match(holdWarnings(stale).join('\n'), /last context sync is over 2 hours old/);
  assert.deepEqual(recoverContext(home, true), { action: 'rolled-back', recovery: 'rollback', gaps: [] });
  assert.deepEqual(snapshot(stamp), old);
  assert.deepEqual(snapshot(sourceState), source);
  assert.deepEqual(snapshot(holdPath), record);
  assert.equal(sync(start + 122 * minute, '--apply').action, 'applied');
  checkStamp(fixture, start + 122 * minute, nextRevision);
});

test('an unsafe stamp cannot turn an apply into a reported success', t => {
  const fixture = boundProfile(t);
  const { home, sync, snapshot, keepOldStamp } = fixture;
  assert.equal(sync(start, '--apply').action, 'applied');
  keepOldStamp();
  linkSync(join(home, stamp), join(home, 'stamp-alias'));
  const old = snapshot(stamp);

  const failed = sync(start + minute, '--apply');
  assert.equal(failed.status, 2);
  assert.equal(failed.action, 'held');
  assert.match(failed.gaps.join('\n'), /context sync time/i);
  assert.deepEqual(snapshot(stamp), old);
  assert.deepEqual(snapshot('stamp-alias'), old);

  rmSync(join(home, 'stamp-alias'));
  assert.equal(sync(start + 2 * minute, '--apply').action, 'unchanged');
  checkStamp(fixture, start + 2 * minute, revision);
});

test('the hold reader warns, fails closed, then recovers on the next successful CLI sync', t => {
  const { home, sync } = boundProfile(t);
  const read = now => readHolds({ home, now, localHost: 'worker-a' });
  assert.equal(sync(start, '--apply').action, 'applied');
  const fresh = read(start);
  assert.equal(fresh.state, 'valid', holdWarnings(fresh).join('\n'));
  assert.deepEqual(holdWarnings(fresh), []);

  const stale = read(start + 31 * minute);
  assert.equal(stale.state, 'valid');
  assert.deepEqual(holdWarnings(stale), ['the last context sync was 31 minutes ago']);
  const expired = read(start + 121 * minute);
  assert.equal(expired.state, 'unknown');
  assert.deepEqual(expired.offerable, []);
  assert.match(holdWarnings(expired).join('\n'), /last context sync is over 2 hours old/);

  const now = start + 122 * minute;
  assert.equal(sync(now, '--apply').action, 'unchanged');
  const recovered = read(now);
  assert.equal(recovered.state, 'valid');
  assert.equal(recovered.syncedAt, new Date(now).toISOString());
  assert.deepEqual(recovered.offerable, ['worker-a']);
  assert.deepEqual(holdWarnings(recovered), []);
});
