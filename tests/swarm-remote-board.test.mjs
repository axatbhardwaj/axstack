import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as citations from '../runtime/swarm/citations.mjs';
import { hold, syncHolds, thisHost } from './fleet-holds.test.mjs';

// Loaded per test, so that a missing relay fails only the checks that need it.
const loadRelay = () => import('../runtime/swarm/relay.mjs');
const runtime = name => fileURLToPath(new URL(`../runtime/swarm/${name}`, import.meta.url));
const temp = () => realpathSync(mkdtempSync(join(tmpdir(), 'axstack-remote-board-')));
const sha256 = data => createHash('sha256').update(data).digest('hex');
const quote = 'The café records a verified fact.';

function tempDirectory(t) {
  const dir = temp();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function git(repo, ...args) {
  const result = spawnSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.com',
    '-c', 'core.hooksPath=/dev/null', ...args], { encoding: 'utf8',
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null' } });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

function commitAll(repo, message) {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

// One pinned commit serves every citation check. Its worktree then moves on.
const shared = temp();
after(() => rmSync(shared, { recursive: true, force: true }));
function relayHome(home) {
  syncHolds(home);
  writeFileSync(join(home, '.config/axstack/fleet.json'), JSON.stringify({
    hosts: ['worker-1', thisHost].map(hostname => ({ hostname })), tailnet: 'fixture.example',
  }), { mode: 0o600 });
  return home;
}
process.env.HOME = relayHome(join(shared, 'home'));
const repo = join(shared, 'repo');
mkdirSync(join(repo, 'src'), { recursive: true });
git(shared, 'init', '-q', '-b', 'main', repo);
writeFileSync(join(repo, 'src/evidence.txt'), `Heading\n${quote}\nLast line\n`);
writeFileSync(join(repo, 'invalid.txt'), Buffer.from([0x61, 0xff, 0x0a]));
writeFileSync(join(repo, 'large.txt'), Buffer.alloc(5 * 1024 * 1024, 'a'));
symlinkSync('src/evidence.txt', join(repo, 'link.txt'));
const firstSha = commitAll(repo, 'first');
git(repo, 'update-index', '--add', '--cacheinfo', `160000,${firstSha},module`);
git(repo, 'commit', '-q', '-m', 'pinned');
const rev = git(repo, 'rev-parse', 'HEAD');
git(repo, 'rm', '-q', '--cached', 'module');
writeFileSync(join(repo, 'src/evidence.txt'), 'Rewritten after the pinned revision.\n');
const laterSha = commitAll(repo, 'later');

const cited = { path: 'src/evidence.txt', startLine: 2, endLine: 2, quote, rev };
const finding = { from: 's1', kind: 'finding', claim: 'The fact was verified.', ...cited };
const lead = { from: 's1', kind: 'lead', text: 'Check the archive.' };
const localRoots = ['--roots', join(repo, 'src')];

function cli(script, args, { status = 0, input = '', env, cwd } = {}) {
  const result = spawnSync(process.execPath, [runtime(script), ...args],
    { encoding: 'utf8', input, cwd, env: { ...process.env, ...env } });
  assert.equal(result.status, status, result.stderr || result.stdout);
  const output = JSON.parse(result.stdout);
  if (status) assert.equal(output.ok, false);
  return output;
}

function board(dir, source = ['--repo', repo, '--rev', rev]) {
  const path = join(dir, 'board.ndjson');
  assert.deepEqual(cli('board.mjs', ['init', path, ...source, '--question', 'What changed?', '--slices', 's1,s2']),
    { ok: true });
  const run = (command, args = [], status = 0, options = {}) =>
    cli('board.mjs', [command, path, ...args], { status, ...options });
  return { path, run,
    post: (msg, status, options) => run('post', ['--json', JSON.stringify(msg)], status, options),
    lines: () => readFileSync(path, 'utf8').trimEnd().split('\n').length - 1 };
}

test('a repeated requestId returns the stored sequence for every message kind', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir);
  const messages = [finding, { from: 's2', kind: 'clear', text: 'Nothing found.', rev }, lead,
    { from: 's1', to: 's2', kind: 'question', text: 'Which release?' },
    { from: 's2', to: 's1', kind: 'reply', replyTo: 4, text: 'The latest.', gaps: ['older releases'] },
    { from: 's1', kind: 'correction', replyTo: 1, text: 'Narrower claim.', ...cited }];
  for (const [i, message] of messages.entries()) {
    const msg = { ...message, requestId: `request:${i}` };
    assert.deepEqual(b.post(msg), { ok: true, seq: i + 1 });
    const reordered = Object.fromEntries(Object.entries(msg).reverse());
    assert.deepEqual(b.post(reordered), { ok: true, seq: i + 1, deduplicated: true });
    assert.match(b.post({ ...msg, impact: 'changed' }, 2).reason, /requestId conflict with different payload/);
  }
  assert.match(b.post({ ...lead, from: 's2', requestId: 'request:2' }, 2).reason, /requestId conflict/);
  assert.equal(b.run('read').messages.length, messages.length);

  // A retry whose first response was lost must still learn that its record is in the packet.
  b.run('freeze', ['--out', join(dir, 'packet.json')]);
  assert.deepEqual(b.post({ ...lead, requestId: 'request:2' }), { ok: true, seq: 3, deduplicated: true });
  assert.match(b.post({ ...lead, requestId: 'request:new' }, 2).reason, /already frozen/);
});

test('requestId rejects malformed values and duplicates already in storage', (t) => {
  const b = board(tempDirectory(t));
  for (const requestId of ['', 'a b', 'x'.repeat(129), 7, null, 'line\n']) b.post({ ...lead, requestId }, 2);
  assert.equal(b.lines(), 0);
  const row = seq => JSON.stringify({ seq, ts: 'now', type: 'msg', ...lead, requestId: 'same' }) + '\n';
  appendFileSync(b.path, row(1) + row(2));
  assert.match(b.run('read', [], 2).reason, /duplicate requestId/);
});

test('a local-root board keeps its rules and matches retries by canonical path', (t) => {
  const dir = tempDirectory(t);
  const roots = join(dir, 'sources');
  mkdirSync(roots);
  const source = join(roots, 'evidence.txt');
  writeFileSync(source, `${quote}\n`);
  symlinkSync(source, join(roots, 'alias.txt'));
  const b = board(dir, ['--roots', roots]);
  const msg = { ...finding, startLine: 1, endLine: 1, path: join(roots, 'alias.txt'), requestId: 'local' };
  delete msg.rev;
  assert.deepEqual(b.post(msg), { ok: true, seq: 1 });
  assert.deepEqual(b.post({ ...msg, path: source }), { ok: true, seq: 1, deduplicated: true });
  assert.equal(b.run('read').messages[0].path, source);
  assert.match(b.post({ ...lead, rev }, 2).reason, /revision/);
});

test('recovery truncates only the partial trailing record', async (t) => {
  const partial = Buffer.from(JSON.stringify({ seq: 2, ts: 'now', type: 'msg', ...lead, text: 'café' }));
  const tails = { 'cut JSON': partial.subarray(0, 25),
    'cut UTF-8 character': partial.subarray(0, partial.indexOf(0xc3) + 1), 'missing newline': partial };
  for (const [name, tail] of Object.entries(tails)) {
    for (const first of ['read', 'post']) {
      await t.test(`${name} before ${first}`, (t) => {
        const b = board(tempDirectory(t), localRoots);
        b.post(lead);
        const intact = readFileSync(b.path);
        appendFileSync(b.path, tail);
        if (first === 'read') {
          assert.equal(b.run('read').messages.length, 1);
          assert.deepEqual(readFileSync(b.path), intact);
        }
        assert.deepEqual(b.post(lead), { ok: true, seq: 2 });
        assert.deepEqual(readFileSync(b.path).subarray(0, intact.length), intact);
        assert.deepEqual(b.run('read').messages.map(m => m.seq), [1, 2]);
      });
    }
  }
});

test('recovery leaves a board untouched when an earlier record is corrupt', (t) => {
  const b = board(tempDirectory(t), localRoots);
  const meta = readFileSync(b.path);
  for (const bytes of [Buffer.alloc(0), meta.subarray(0, -1),
    Buffer.concat([meta, Buffer.from('{"seq":1,\n{"seq"')]),
    Buffer.concat([meta, Buffer.from([0x22, 0xff, 0x22, 0x0a, 0x7b])])]) {
    writeFileSync(b.path, bytes);
    b.run('read', [], 2);
    b.post(lead, 2);
    assert.deepEqual(readFileSync(b.path), bytes);
  }
});

test('recovery validates every complete record before it truncates a partial one', (t) => {
  const row = (seq, extra) => JSON.stringify({ seq, ts: 'now', type: 'msg', ...lead, ...extra }) + '\n';
  const same = { requestId: 'same' };
  const cases = [[localRoots, row(7), /invalid sequence/],
    [localRoots, row(1, same) + row(2, same), /duplicate requestId/],
    [undefined, row(1, { ...same, rev: laterSha }), /revision/]];
  for (const [source, records, reason] of cases) {
    const b = board(tempDirectory(t), source);
    appendFileSync(b.path, records + '{"seq":9,"ts"');
    const bytes = readFileSync(b.path);
    assert.match(b.run('read', [], 2).reason, reason);
    assert.match(b.post({ ...lead, requestId: 'next' }, 2).reason, reason);
    assert.deepEqual(readFileSync(b.path), bytes);
  }
  const b = board(tempDirectory(t), localRoots);
  const bytes = Buffer.from(readFileSync(b.path, 'utf8').replace('"version":1', '"version":2') + '{"seq":1');
  writeFileSync(b.path, bytes);
  assert.match(b.run('read', [], 2).reason, /metadata/);
  assert.deepEqual(readFileSync(b.path), bytes);
});

test('recovery refuses a stored citation with a broken shape', (t) => {
  const { rev: _, ...local } = { ...finding, path: join(repo, cited.path) };
  for (const [source, base, missing, paths] of [
    [undefined, { ...finding, requestId: 'stored' }, 'missing.txt', ['../x', local.path, 7]],
    [localRoots, local, '/missing.txt', [cited.path, '/\ud800', 7]]]) {
    const dir = tempDirectory(t);
    const b = board(dir, source);
    const meta = readFileSync(b.path);
    const store = change => {
      const row = JSON.stringify({ seq: 1, ts: 'now', type: 'msg', ...base, ...change });
      writeFileSync(b.path, Buffer.concat([meta, Buffer.from(row + '\n{"seq":2')]));
      return readFileSync(b.path);
    };
    const out = join(dir, 'packet.json');
    for (const change of [{ quote: undefined }, { quote: ' ' }, { quote: 'x'.repeat(201) }, { startLine: 0 },
      { startLine: 3 }, { endLine: 62 }, { endLine: undefined }, { path: undefined }, ...paths.map(path => ({ path })),
      { kind: 'correction', quote: undefined }, { kind: 'lead', quote: undefined }]) {
      const bytes = store(change);
      for (const args of [['read', []], ['freeze', ['--out', out]]]) {
        assert.match(b.run(...args, 2).reason, /citation|path required/, JSON.stringify(change));
        assert.deepEqual(readFileSync(b.path), bytes);
      }
    }
    assert.equal(existsSync(out), false);
    // The check covers only the record, so a source that is gone cannot block recovery.
    store({ path: missing });
    assert.equal(b.run('read').messages[0].path, missing);
  }
});

test('revision-pinned init needs a full commit, a repository and an outside board', (t) => {
  const dir = tempDirectory(t);
  const init = (args, status) => cli('board.mjs', ['init', join(dir, 'b.ndjson'), ...args,
    '--question', 'Q', '--slices', 's1'], { status });
  init(['--repo', repo], 1);
  init(['--rev', rev], 1);
  for (const bad of [rev.slice(0, 12), 'main', 'HEAD', rev.toUpperCase(), '0'.repeat(40),
    git(repo, 'rev-parse', `${rev}^{tree}`)]) init(['--repo', repo, '--rev', bad], 2);
  init(['--repo', join(dir, 'missing'), '--rev', rev], 2);
  assert.equal(existsSync(join(dir, 'b.ndjson')), false);
  cli('board.mjs', ['init', join(repo, 'b.ndjson'), '--repo', repo, '--rev', rev,
    '--question', 'Q', '--slices', 's1'], { status: 2 });

  const b = board(dir, ['--roots', join(repo, 'src'), '--repo', repo, '--rev', rev]);
  assert.match(b.run('freeze', ['--out', join(repo, 'packet.json')], 2).reason, /outside citation roots/);
});

test('a pinned repository must be the top directory of its own worktree', (t) => {
  const dir = tempDirectory(t);
  const { checkout, head } = newCheckout(dir);
  const [sub, linked, decoy] = [join(checkout, 'sub'), join(dir, 'linked'), join(dir, 'decoy')];
  mkdirSync(sub);
  mkdirSync(decoy);
  git(checkout, 'worktree', 'add', '-q', '--detach', linked);
  const entry = { path: 'a.txt', startLine: 1, endLine: 1, quote: 'checkout', rev: head };
  const check = (path, ok) => {
    for (const pinned of [true, false]) {
      assert.equal(citations.validateRepoCitation(entry, { repo: path, rev: head, pinned }).ok, ok, path);
    }
    const file = join(dir, 'b.ndjson');
    cli('board.mjs', ['init', file, '--repo', path, '--rev', head, '--question', 'Q', '--slices', 's1'],
      { status: ok ? 0 : 2 });
    assert.equal(existsSync(file), ok);
    rmSync(file, { force: true });
  };
  check(checkout, true);
  check(linked, true);
  check(sub, false);
  git(checkout, 'config', 'core.worktree', decoy);
  check(checkout, false);
});

test('a file name that looks like a commit range is read as a file', (t) => {
  const { checkout } = newCheckout(tempDirectory(t));
  writeFileSync(join(checkout, 'x'), 'x\n');
  writeFileSync(join(checkout, 'x..main'), 'range file\n'.repeat(9));
  const head = commitAll(checkout, 'pinned');
  writeFileSync(join(checkout, 'a.txt'), 'later\n');
  commitAll(checkout, 'unrelated message');
  const check = text => citations.validateRepoCitation(
    { path: 'x..main', startLine: 1, endLine: 9, quote: text, rev: head }, { repo: checkout, rev: head });
  assert.deepEqual([check('unrelated message').reason, check('range file')],
    ['quote missing from cited lines', { ok: true, resolvedPath: 'x..main', rev: head }]);
});

test('pinned citations are checked in memory whatever the checkout holds', (t) => {
  const dir = tempDirectory(t);
  const scratch = join(dir, 'scratch');
  mkdirSync(scratch);
  const b = board(dir);
  const before = [readdirSync(repo), readdirSync(join(repo, '.git')), readdirSync(dir)];
  // The caller stands in another directory and the worktree no longer has the quote.
  assert.deepEqual(b.post({ ...finding, requestId: 'one' }, 0,
    { cwd: scratch, env: { TMPDIR: scratch } }), { ok: true, seq: 1 });
  assert.deepEqual(readdirSync(scratch), []);
  assert.deepEqual([readdirSync(repo), readdirSync(join(repo, '.git')), readdirSync(dir)], before);
  assert.equal(b.run('read').messages[0].path, 'src/evidence.txt');
});

test('pinned citations reject unsafe paths, objects, ranges and quotes', () => {
  const check = (change, options) =>
    citations.validateRepoCitation({ ...cited, ...change }, { repo, rev, pinned: true, ...options });
  assert.deepEqual(check({}), { ok: true, resolvedPath: cited.path, rev });
  for (const path of ['../src/evidence.txt', './src/evidence.txt', 'src/../src/evidence.txt', 'src//evidence.txt',
    join(repo, cited.path), 'src/evidence.txt/', 'src\\evidence.txt', 'src/evidence.txt\0', '.git/config', '',
    'src/\ud800', 'a'.repeat(1025), null, 7]) {
    assert.equal(citations.isCanonicalRelPath(path), false, String(path));
    assert.deepEqual(check({ path }), { ok: false, reason: 'canonical repo-relative path required' });
  }
  const one = { startLine: 1, endLine: 1, quote: 'a' };
  const reasons = [[{ ...one, path: 'link.txt' }, /regular file/], [{ ...one, path: 'module' }, /regular file/],
    [{ ...one, path: 'src' }, /regular file/], [{ ...one, path: 'large.txt' }, /too large/],
    [{ ...one, path: 'invalid.txt' }, /UTF-8/], [{ path: 'src/*.txt' }, /not found/],
    [{ startLine: 4, endLine: 4 }, /outside file/], [{ startLine: 0 }, /range/], [{ endLine: 62 }, /range/],
    [{ startLine: 1, endLine: 1 }, /quote missing/], [{ quote: ' ' }, /quote/], [{ quote: 'a'.repeat(201) }, /quote/],
    [{ rev: laterSha }, /revision mismatch/], [{ rev: undefined }, /revision mismatch/]];
  for (const [change, reason] of reasons) assert.match(check(change).reason, reason, JSON.stringify(change));
  assert.match(check({ rev: laterSha }, { rev: laterSha }).reason, /outside file|quote missing/);
  const alias = join(shared, 'alias');
  symlinkSync(repo, alias);
  assert.equal(check({}, { repo: alias }).ok, false);
  assert.equal(check({}, { repo: alias, pinned: false }).ok, true);
});

test('a pinned board refuses stale or missing revisions', (t) => {
  const b = board(tempDirectory(t));
  const clear = { from: 's2', kind: 'clear', text: 'Nothing found.' };
  for (const msg of [clear, { ...clear, rev: laterSha }, { ...clear, rev: rev.slice(0, 12) },
    { ...finding, rev: undefined }, { ...finding, rev: laterSha }, { ...lead, rev: laterSha },
    { ...lead, path: cited.path }, { ...finding, path: join(repo, cited.path) }]) {
    assert.match(b.post({ ...msg, requestId: 'stale' }, 2).reason, /revision|repo-relative/);
  }
  assert.equal(b.lines(), 0);
  assert.deepEqual(b.post({ ...clear, rev, requestId: 'clear' }), { ok: true, seq: 1 });
  assert.deepEqual(b.post({ ...lead, rev, requestId: 'lead' }), { ok: true, seq: 2 });
});

test('a pinned board refuses every kind of post without a requestId', (t) => {
  const b = board(tempDirectory(t));
  assert.deepEqual(b.post({ ...lead, requestId: 'first' }), { ok: true, seq: 1 });
  for (const msg of [finding, { from: 's2', kind: 'clear', text: 'Nothing found.', rev }, lead,
    { from: 's1', kind: 'question', text: 'Which release?' },
    { from: 's2', kind: 'reply', replyTo: 1, text: 'Latest.' },
    { from: 's1', kind: 'correction', replyTo: 1, ...cited }]) {
    assert.match(b.post(msg, 2).reason, /pinned board posts require a requestId/, msg.kind);
  }
  assert.equal(b.lines(), 1);
});

test('the relay serves only reads and identified posts on its pinned board', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir);
  const serve = (args, status = 0, options = {}) =>
    cli('relay.mjs', ['serve', '--board', b.path, ...args], { status, ...options });
  const input = JSON.stringify({ ...finding, requestId: 'relay-1' });
  assert.deepEqual(serve(['post', '--stdin'], 0, { input }), { ok: true, seq: 1 });
  assert.deepEqual(serve(['post', b.path], 0, { input }), { ok: true, seq: 1, deduplicated: true });
  assert.equal(serve(['read', b.path, '--since', '0', '--kind', 'finding', '--for', 's2']).messages.length, 1);

  const other = join(dir, 'other.ndjson');
  writeFileSync(other, readFileSync(b.path), { mode: 0o600 });
  const link = join(dir, 'link.ndjson');
  symlinkSync(b.path, link);
  const linkedDir = join(dir, 'linked');
  symlinkSync(dir, linkedDir);
  const before = readdirSync(dir);
  const targets = [other, link, join(linkedDir, 'board.ndjson'), `${dir}/x/../board.ndjson`, '../board.ndjson',
    'board.ndjson', `${dir}/missing.ndjson`];
  const rejected = [[], ['init', join(dir, 'new.ndjson'), '--roots', repo, '--question', 'Q', '--slices', 's1'],
    ['freeze', '--out', join(dir, 'packet.json')], ['--help'], ...targets.map(path => ['read', path]),
    ['read', '--out', 'x'], ['read', '--since', '-1'], ['read', '--since', '1', '--since', '2'],
    ['read', '--kind', 'x'], ['read', '--for', '../s1'], ['read', b.path, b.path], ['post', '--json', input],
    ['post', '--roots', repo],
    ['post', '--stdin', '--stdin']];
  for (const args of rejected) serve(args, 2, { input });
  for (const command of ['init', 'freeze', 'delete']) {
    assert.match(serve([command], 2, { input }).reason, /only read and post/);
  }
  serve(['post'], 2, { input: JSON.stringify(finding) });
  serve(['post'], 2, { input: 'x'.repeat(4097) });
  serve(['post'], 2, { input: Buffer.from([0x22, 0xff, 0x22]) });
  for (const pinned of [link, `${dir}/missing.ndjson`]) {
    cli('relay.mjs', ['serve', '--board', pinned, 'read'], { status: 2 });
  }
  chmodSync(other, 0o644);
  cli('relay.mjs', ['serve', '--board', other, 'read'], { status: 2 });
  assert.equal(b.lines(), 1);
  assert.deepEqual(readdirSync(dir), before);
});

test('a requested board path never reveals what exists on the Commander host', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir);
  const [exposed, other, link] = ['exposed', 'other', 'link'].map(name => join(dir, name));
  writeFileSync(exposed, '', { mode: 0o644 });
  writeFileSync(other, readFileSync(b.path), { mode: 0o600 });
  symlinkSync(b.path, link);
  for (const path of [join(dir, 'missing'), join(dir, 'missing/board'), exposed, other, link, dir, '../board', 'x']) {
    for (const command of ['read', 'post']) {
      const expected = { ok: false, reason: 'only the active board is allowed' };
      assert.deepEqual(cli('relay.mjs', ['serve', '--board', b.path, command, path], { status: 2 }), expected);
      assert.deepEqual(cli('relay.mjs', ['serve', '--board', b.path, '--from-ssh-original-command'],
        { status: 2, env: { SSH_ORIGINAL_COMMAND: `${command} ${path}` } }), expected);
    }
  }
});

test('a forced SSH command is split without a shell and refuses metacharacters', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir);
  const forced = (command, status = 0, extra = []) => cli('relay.mjs',
    ['serve', '--board', b.path, '--from-ssh-original-command', ...extra], { status,
      input: JSON.stringify({ ...lead, requestId: 'forced' }), env: { SSH_ORIGINAL_COMMAND: command } });
  assert.deepEqual(forced('post --stdin'), { ok: true, seq: 1 });
  assert.equal(forced(`read ${b.path} --since 0`).messages.length, 1);
  for (const char of ';|&$`()<>\n\r\t\'"\\*é') {
    assert.match(forced(`read ${char}`, 2).reason, /unsafe SSH command/);
  }
  for (const command of ['', ' read', 'read  --since 0', 'init', `freeze --out ${dir}/packet.json`]) forced(command, 2);
  forced('read', 2, ['read']);
  assert.equal(existsSync(join(dir, 'packet.json')), false);
});

// The stub stands in for sshd. It runs the client's command, or its own forced command for one board.
function stubSsh(dir, { forcedBoard, setup = '', home = process.env.HOME } = {}) {
  const [bin, log, drop] = ['ssh', 'ssh.log', 'drop'].map(name => join(dir, name));
  const run = forcedBoard ? `SSH_ORIGINAL_COMMAND="$cmd" '${process.execPath}' '${runtime('relay.mjs')}' \\
  serve --board '${forcedBoard}' --from-ssh-original-command` : 'sh -c "$cmd"';
  // While the drop marker exists, the remote command completes but its response is lost.
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$@" >> '${log}'
for cmd; do :; done
export HOME='${home}'
${setup}
run() { ${run}; }
if [ -e '${drop}' ]; then rm '${drop}'; run >/dev/null; exit 255; fi
run
`, { mode: 0o755 });
  return { sshBin: bin, log, drop };
}

const sshOptions = ['-T', ...['HostName=worker-1.fixture.example', 'ProxyJump=none', 'ProxyCommand=none',
  'ControlMaster=no', 'ControlPath=none', 'CanonicalizeHostname=no', 'ConnectionAttempts=1']
  .flatMap(option => ['-o', option]), '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-o', 'ClearAllForwardings=yes',
  '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', '--'];

test('an SSH retry after a lost response stores one record that readers see', async (t) => {
  const { deterministicRequestId, remotePost, remoteRead } = await loadRelay();
  const dir = tempDirectory(t);
  const b = board(dir);
  const { sshBin, log, drop } = stubSsh(dir);
  const remote = { host: 'scout@worker-1', board: b.path, remoteRelay: runtime('relay.mjs'),
    remoteNode: process.execPath, sshBin, connectTimeout: 3 };
  writeFileSync(drop, '');
  assert.deepEqual(await remotePost({ ...remote, message: finding }), { ok: true, seq: 1, deduplicated: true });
  const logged = readFileSync(log, 'utf8');
  assert.deepEqual(logged.split('\n').slice(0, sshOptions.length + 1), [...sshOptions, 'scout@worker-1']);
  assert.equal(logged.match(/BatchMode/g).length, 2);
  assert.equal(logged.includes(finding.claim), false);

  const { messages } = await remoteRead({ ...remote, since: 0, kind: 'finding', forSlice: 's2' });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].requestId, deterministicRequestId({ from: 's1', kind: 'finding', rev, payload: finding }));
  const reordered = Object.fromEntries(Object.entries(finding).reverse());
  assert.equal(deterministicRequestId({ from: 's1', kind: 'finding', rev, payload: reordered }), messages[0].requestId);
  assert.notEqual(deterministicRequestId({ from: 's1', kind: 'finding', rev, payload: { ...finding, claim: 'x' } }),
    messages[0].requestId);

  writeFileSync(drop, '');
  await assert.rejects(remotePost({ ...remote, message: lead, retries: 0 }), { retryable: true });
  await assert.rejects(remotePost({ ...remote, message: { ...finding, rev: laterSha } }), /revision/);
  const calls = readFileSync(log, 'utf8');
  for (const change of [{ host: '-oProxyCommand=x' }, { host: '-user@worker-1' },
    { host: '.user@worker-1' }, { host: 'a b' }, { host: 'a;b' }, { board: 'board.ndjson' },
    { board: '/a/../b' }, { remoteRelay: '/a\nb' }, { remoteNode: '/a\0b' }, { connectTimeout: '1 -v' }]) {
    await assert.rejects(remoteRead({ ...remote, ...change }));
    await assert.rejects(remotePost({ ...remote, ...change, message: lead }));
  }
  await assert.rejects(remoteRead({ ...remote, kind: 'x; id' }));
  assert.equal(readFileSync(log, 'utf8'), calls, 'rejected input must never reach ssh');

  const send = ['send', '--host', 'worker-1', '--board', b.path, '--remote-relay', runtime('relay.mjs'),
    '--remote-node', process.execPath];
  const env = { PATH: `${dir}:${process.env.PATH}` };
  assert.equal(cli('relay.mjs', [...send, 'post', '--stdin'], { env, input: JSON.stringify(finding) }).seq, 1);
  assert.equal(cli('relay.mjs', [...send, 'read', '--kind', 'lead'], { env }).messages.length, 1);
  cli('relay.mjs', [...send, 'freeze'], { env, status: 2 });
});

test('the client works through a server that forces its own relay command', async (t) => {
  const { remotePost, remoteRead } = await loadRelay();
  const dir = tempDirectory(t);
  const b = board(dir);
  const { sshBin, log, drop } = stubSsh(dir, { forcedBoard: b.path });
  const remote = { host: 'scout@worker-1', forcedCommand: true, sshBin, connectTimeout: 3 };
  const commands = () => (existsSync(log) ? readFileSync(log, 'utf8') : '').split([...sshOptions, ''].join('\n'))
    .slice(1).map(call => call.trimEnd().split('\n').slice(1).join('\n'));
  writeFileSync(drop, '');
  assert.deepEqual(await remotePost({ ...remote, message: finding }), { ok: true, seq: 1, deduplicated: true });
  assert.deepEqual(await remotePost({ ...remote, board: b.path, message: lead }), { ok: true, seq: 2 });
  assert.equal((await remoteRead(remote)).messages.length, 2);
  const filtered = await remoteRead({ ...remote, board: b.path, since: 1, kind: 'lead', forSlice: 's2' });
  assert.equal(filtered.messages.length, 1);
  assert.deepEqual(commands(), ['post --stdin', 'post --stdin', `post ${b.path} --stdin`, 'read',
    `read ${b.path} --since 1 --kind lead --for s2`]);

  const send = ['send', '--host', 'worker-1', '--forced-command'];
  const env = { PATH: `${dir}:${process.env.PATH}` };
  assert.equal(cli('relay.mjs', [...send, 'post', '--stdin'], { env, input: JSON.stringify(finding) }).seq, 1);
  assert.equal(cli('relay.mjs', [...send, '--board', b.path, 'read', '--kind', 'lead'], { env }).messages.length, 1);
  assert.match(cli('relay.mjs', [...send, '--board', join(dir, 'other'), 'read'], { env, status: 2 }).reason,
    /only the active board/);
  const calls = readFileSync(log, 'utf8');
  for (const conflict of [{ remoteRelay: runtime('relay.mjs') }, { remoteNode: process.execPath }]) {
    await assert.rejects(remoteRead({ ...remote, ...conflict }), /forced command/);
    await assert.rejects(remotePost({ ...remote, ...conflict, message: lead }), /forced command/);
  }
  for (const flag of ['--remote-relay', '--remote-node']) {
    assert.match(cli('relay.mjs', [...send, flag, '/bin/x', 'read'], { env, status: 2 }).reason, /forced command/);
  }
  for (const path of ['', 'board', '/a b', "/a'b", '/a/../b']) {
    await assert.rejects(remoteRead({ ...remote, board: path }), /safe absolute path/);
  }
  await assert.rejects(remoteRead({ ...remote, forcedCommand: false }), /safe absolute path/);
  cli('relay.mjs', [...send, 'freeze'], { env, status: 2 });
  assert.equal(readFileSync(log, 'utf8'), calls, 'rejected input must never reach ssh');
  assert.equal(b.lines(), 2);
});

test('the relay refuses a board without a pinned revision in both SSH modes', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir, localRoots);
  appendFileSync(b.path, '{"seq":1');
  const bytes = readFileSync(b.path);
  const input = JSON.stringify({ ...lead, requestId: 'legacy' });
  const expected = { ok: false, reason: 'relay requires a revision-pinned board' };
  const direct = ['--board', b.path, '--remote-relay', runtime('relay.mjs'), '--remote-node', process.execPath];
  for (const forcedBoard of [undefined, b.path]) {
    stubSsh(dir, { forcedBoard });
    for (const words of [['read'], ['post', '--stdin']]) {
      const env = { PATH: `${dir}:${process.env.PATH}`, SSH_ORIGINAL_COMMAND: words.join(' ') };
      const served = forcedBoard ? ['--from-ssh-original-command'] : words;
      const target = forcedBoard ? ['--forced-command'] : direct;
      for (const args of [['serve', '--board', b.path, ...served],
        ['send', '--host', 'worker-1', ...target, ...words]]) {
        assert.deepEqual(cli('relay.mjs', args, { status: 2, input, env }), expected);
        assert.deepEqual(readFileSync(b.path), bytes);
      }
    }
  }
  assert.deepEqual(b.post(lead), { ok: true, seq: 1 });
});

test('a held sender refuses relay reads, posts and remote checkout digest before SSH', async t => {
  const { remoteRead, remotePost } = await loadRelay();
  const dir = tempDirectory(t);
  const b = board(dir);
  const { sshBin, log } = stubSsh(dir);
  const home = relayHome(join(dir, 'sender'));
  syncHolds(home, [hold(thisHost, 'light')]);
  const original = process.env.HOME;
  process.env.HOME = home;
  try {
    const remote = { host: 'worker-1', board: b.path, remoteRelay: runtime('relay.mjs'),
      remoteNode: process.execPath, sshBin };
    const refusal = /held.*Battery fault.*device owner.*save.*findings locally.*finish or stop cleanly/i;
    await assert.rejects(remoteRead(remote), refusal);
    await assert.rejects(remotePost({ ...remote, message: lead }), refusal);
    const digest = cli('relay.mjs', ['digest', '--repo', repo, '--host', 'worker-1'],
      { status: 2, env: { PATH: `${dir}:${process.env.PATH}` } });
    assert.match(digest.reason, refusal);
    assert.equal(existsSync(log), false);
    assert.equal(b.lines(), 0);
  } finally { process.env.HOME = original; }
});

for (const forcedCommand of [false, true]) {
  test(`a held receiver refuses read and post without retry (forced: ${forcedCommand})`, async t => {
    const { remotePost, remoteRead } = await loadRelay();
    const dir = tempDirectory(t);
    const b = board(dir);
    const home = relayHome(join(dir, 'receiver'));
    syncHolds(home, [hold(thisHost, 'light')]);
    const { sshBin, log } = stubSsh(dir, { forcedBoard: forcedCommand ? b.path : undefined, home });
    const remote = { host: 'worker-1', board: b.path, sshBin, ...(forcedCommand ? { forcedCommand }
      : { remoteRelay: runtime('relay.mjs'), remoteNode: process.execPath }) };
    const refusal = /held.*Battery fault.*device owner.*save.*findings locally.*finish or stop cleanly/i;
    await assert.rejects(remoteRead(remote), refusal);
    await assert.rejects(remotePost({ ...remote, message: lead }), refusal);
    assert.equal(readFileSync(log, 'utf8').match(/BatchMode/g).length, 2);
    assert.equal(b.lines(), 0);
    if (!forcedCommand) {
      const digest = cli('relay.mjs', ['digest', '--repo', repo, '--host', 'worker-1'],
        { status: 2, env: { PATH: `${dir}:${process.env.PATH}` } });
      assert.match(digest.reason, refusal);
    }
  });
}

test('relay rechecks holds before retrying a failed connection', async t => {
  const { remotePost } = await loadRelay();
  const dir = tempDirectory(t);
  const b = board(dir);
  const home = relayHome(join(dir, 'sender'));
  const next = join(dir, 'next');
  syncHolds(next, [hold('worker-1', 'light')]);
  const { sshBin, log } = stubSsh(dir, { home, setup: `
cp -R '${next}/.local' '${home}/'
cp -R '${next}/.config' '${home}/'
exit 255` });
  const original = process.env.HOME;
  process.env.HOME = home;
  try {
    await assert.rejects(remotePost({ host: 'worker-1', board: b.path, remoteRelay: runtime('relay.mjs'),
      remoteNode: process.execPath, sshBin, message: lead, retries: 1 }), /held.*Battery fault.*device owner/);
    assert.equal(readFileSync(log, 'utf8').match(/BatchMode/g).length, 1);
    assert.equal(b.lines(), 0);
  } finally { process.env.HOME = original; }
});

test('concurrent posts with one requestId append one record', async (t) => {
  const b = board(tempDirectory(t));
  const results = await Promise.all(Array.from({ length: 4 }, () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runtime('relay.mjs'), 'serve', '--board', b.path, 'post']);
    let out = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', reject).on('close', () => { try { resolve(JSON.parse(out)); } catch (e) { reject(e); } });
    child.stdin.end(JSON.stringify({ ...lead, requestId: 'race' }));
  })));
  assert.deepEqual(results.map(r => r.seq), [1, 1, 1, 1]);
  assert.equal(results.filter(r => r.deduplicated).length, 3);
  assert.equal(b.lines(), 1);
});

function newCheckout(dir, name = 'checkout') {
  const checkout = join(dir, name);
  git(dir, 'init', '-q', '-b', 'main', checkout);
  writeFileSync(join(checkout, 'a.txt'), `${name}\n`);
  return { checkout, head: commitAll(checkout, 'first') };
}

test('checkout digests expose dirty files, new refs and a moved HEAD', async (t) => {
  const { captureCheckoutDigest, captureRemoteCheckoutDigest, verifyCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const { checkout, head } = newCheckout(dir);
  const before = captureCheckoutDigest(checkout);
  assert.equal(before.head, head);
  assert.equal(before.dirty, false);
  const verify = options => verifyCheckoutDigest(before, captureCheckoutDigest(checkout), options);
  assert.deepEqual(verify({ expectedHead: head, requireClean: true }), { ok: true, head, digest: before.digest });
  assert.equal(verify({ expectedHead: rev }).ok, false);
  assert.deepEqual(await captureRemoteCheckoutDigest({ host: 'worker-1', repo: checkout,
    sshBin: stubSsh(dir).sshBin }), before);

  const files = ['before', 'after'].map(name => join(dir, `${name}.json`));
  writeFileSync(files[0], JSON.stringify(cli('relay.mjs', ['digest', '--repo', checkout])));
  const verifyCli = status => {
    writeFileSync(files[1], JSON.stringify(cli('relay.mjs', ['digest', '--repo', checkout])));
    return cli('relay.mjs', ['verify-digest', '--before', files[0], '--after', files[1],
      '--expected-head', head, '--require-clean'], { status });
  };
  assert.equal(verifyCli(0).ok, true);

  writeFileSync(join(checkout, 'untracked.txt'), 'x\n');
  assert.deepEqual(verify().diffs, ['statusSha256', 'worktreeSha256', 'digest']);
  assert.equal(verifyCli(2).ok, false);
  rmSync(join(checkout, 'untracked.txt'));
  git(checkout, 'branch', 'extra');
  assert.deepEqual(verify().diffs, ['refsSha256', 'digest']);
  git(checkout, 'branch', '-D', 'extra');
  assert.equal(verify().ok, true);
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'moved');
  assert.ok(verify().diffs.includes('head'));

  for (const bad of [null, {}, { ...before, digest: '0'.repeat(64) }, { ...before, dirty: true },
    { ...before, headRef: undefined }, { ...before, headRef: 'main' }, { ...before, headRef: 'refs/heads/a\n' },
    { ...before, worktreeSha256: undefined }, { ...before, worktreeSha256: 'x' }]) {
    assert.equal(verifyCheckoutDigest(bad, bad).ok, false);
  }
  assert.throws(() => captureCheckoutDigest(join(dir, 'missing')));
});

test('a digest check needs a clean checkout unless the caller allows a dirty one', async (t) => {
  const { captureCheckoutDigest, verifyCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const { checkout } = newCheckout(dir);
  writeFileSync(join(checkout, 'untracked.txt'), 'x\n');
  const dirty = captureCheckoutDigest(checkout);
  assert.match(verifyCheckoutDigest(dirty, dirty).reason, /not clean/);
  assert.match(verifyCheckoutDigest(dirty, dirty, { expectedHead: dirty.head }).reason, /not clean/);
  assert.equal(verifyCheckoutDigest(dirty, dirty, { requireClean: false }).ok, true);
  const file = join(dir, 'digest.json');
  writeFileSync(file, JSON.stringify(dirty));
  const verify = (flags, status) =>
    cli('relay.mjs', ['verify-digest', '--before', file, '--after', file, ...flags], { status });
  assert.match(verify([], 2).reason, /not clean/);
  assert.match(verify(['--require-clean'], 2).reason, /not clean/);
  assert.equal(verify(['--allow-dirty'], 0).ok, true);
  assert.match(verify(['--allow-dirty', '--require-clean'], 2).reason, /either/);
});

test('checkout digests expose a branch switch or detached HEAD at the same commit', async (t) => {
  const { captureCheckoutDigest, verifyCheckoutDigest } = await loadRelay();
  const { checkout } = newCheckout(tempDirectory(t));
  git(checkout, 'branch', 'other');
  git(checkout, 'branch', 'main\u00a0');
  const before = captureCheckoutDigest(checkout);
  assert.equal(before.headRef, 'refs/heads/main');
  for (const [args, headRef] of [[['checkout', '-q', 'other'], 'refs/heads/other'],
    [['checkout', '-q', 'main\u00a0'], 'refs/heads/main\u00a0'], [['checkout', '-q', '--detach'], null]]) {
    git(checkout, ...args);
    const moved = captureCheckoutDigest(checkout);
    assert.equal(moved.headRef, headRef);
    assert.deepEqual(verifyCheckoutDigest(before, moved).diffs, ['headRef', 'digest']);
    assert.equal(verifyCheckoutDigest(moved, moved).ok, true);
  }
});

test('local and remote digests expose edits to files that were already dirty', async (t) => {
  const { captureCheckoutDigest, captureRemoteCheckoutDigest, verifyCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const { checkout } = newCheckout(dir);
  const { sshBin, log } = stubSsh(dir);
  const at = name => Buffer.concat([Buffer.from(checkout + '/'), Buffer.from(name)]);
  const capture = async () => {
    const local = captureCheckoutDigest(checkout);
    assert.deepEqual(await captureRemoteCheckoutDigest({ host: 'worker-1', repo: checkout, sshBin }), local);
    return local;
  };
  const outside = join(dir, 'outside.txt');
  writeFileSync(outside, 'secret\n');
  symlinkSync(outside, at('link'));
  symlinkSync(join(dir, 'missing'), at('dangling'));
  const names = ['-n', 'new\nline', `quote'"$(id)`, 'café', Buffer.from([0x66, 0xff]), 'y', 'z'];
  for (const name of names) writeFileSync(at(name), Buffer.from([0, 0xff, 0x0a, 0x0a]));
  writeFileSync(at('a.txt'), Buffer.from([0x61, 0, 0xff]));
  let last = await capture();
  assert.equal(last.dirty, true);
  const changes = [() => writeFileSync(at('a.txt'), Buffer.from([0x61, 0, 0xfe])),
    () => { rmSync(at('link')); symlinkSync(join(dir, 'missing'), at('link')); },
    // Move bytes between two files, so that joining names and contents would hide the edit.
    ...['z\0', 'file\0z\0'].flatMap(name => [['1', `2${name}3`], [`1${name}2`, '3']])
      .map(([y, z]) => () => { writeFileSync(at('y'), y); writeFileSync(at('z'), z); }),
    ...names.map(name => () => writeFileSync(at(name), 'edited\n'))];
  for (const [i, change] of changes.entries()) {
    change();
    const next = await capture();
    assert.deepEqual(verifyCheckoutDigest(last, next).diffs, ['worktreeSha256', 'digest'], String(i));
    last = next;
  }
  // A link counts as its target name, so that nothing outside the checkout is read.
  rmSync(at('link'));
  symlinkSync(outside, at('link'));
  last = await capture();
  writeFileSync(outside, 'changed\n');
  assert.deepEqual(await capture(), last);
  const calls = readFileSync(log, 'utf8').match(/BatchMode/g).length;
  await capture();
  assert.equal(readFileSync(log, 'utf8').match(/BatchMode/g).length, calls + 1);

  // Git reports a nested repository only by name, so its contents cannot be compared.
  newCheckout(checkout, 'nested');
  assert.throws(() => captureCheckoutDigest(checkout), /unavailable/);
  await assert.rejects(captureRemoteCheckoutDigest({ host: 'worker-1', repo: checkout, sshBin }), /unavailable/);
});

test('digests expose staged edits that the working tree hides', async (t) => {
  const { captureCheckoutDigest, captureRemoteCheckoutDigest, verifyCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const { checkout } = newCheckout(dir);
  const { sshBin } = stubSsh(dir);
  for (const [name, status] of [['a.txt', 'MM a.txt'], ['new.txt', 'AM new.txt']]) {
    const capture = async (staged) => {
      writeFileSync(join(checkout, name), staged);
      git(checkout, 'add', name);
      writeFileSync(join(checkout, name), 'working\n');
      assert.ok(git(checkout, 'status', '--porcelain').includes(status));
      return [captureCheckoutDigest(checkout),
        await captureRemoteCheckoutDigest({ host: 'worker-1', repo: checkout, sshBin })];
    };
    const before = await capture('one\n');
    const later = await capture('two\n');
    assert.deepEqual([before[0], later[0]], [before[1], later[1]]);
    assert.deepEqual(verifyCheckoutDigest(before[0], later[0], { requireClean: false }).diffs,
      ['worktreeSha256', 'digest'], name);
  }
});

test('a remote digest ignores the Git environment of the remote account', async (t) => {
  const { captureCheckoutDigest, captureRemoteCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const { checkout } = newCheckout(dir);
  const { checkout: decoy } = newCheckout(dir, 'decoy');
  writeFileSync(join(checkout, 'a.txt'), 'edited\n');
  const expected = captureCheckoutDigest(checkout);
  const hijacks = { GIT_DIR: join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: join(decoy, '.git/index'),
    GIT_COMMON_DIR: join(decoy, '.git'), GIT_OBJECT_DIRECTORY: join(decoy, '.git/objects'),
    GIT_NAMESPACE: 'decoy', GIT_CONFIG_PARAMETERS: `'core.worktree'='${decoy}'`,
    GIT_EXTERNAL_DIFF: '/bin/true', GIT_TRACE: '1' };
  const config = { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.worktree', GIT_CONFIG_VALUE_0: decoy };
  for (const ambient of [...Object.entries(hijacks).map(entry => Object.fromEntries([entry])), hijacks, config]) {
    const setup = Object.entries(ambient).map(([k, v]) => `export ${k}="${v}"`).join('\n');
    const { sshBin } = stubSsh(dir, { setup });
    assert.deepEqual(await captureRemoteCheckoutDigest({ host: 'worker-1', repo: checkout, sshBin }), expected, setup);
  }
});

test('digests accept only the canonical top directory of a checkout', async (t) => {
  const { captureCheckoutDigest, captureRemoteCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const { checkout } = newCheckout(dir);
  mkdirSync(join(checkout, 'sub'));
  const alias = join(dir, 'alias');
  symlinkSync(checkout, alias);
  const linkedDir = join(dir, 'linked');
  symlinkSync(dir, linkedDir);
  const { sshBin } = stubSsh(dir);
  const refuse = async (path) => {
    await assert.rejects(captureRemoteCheckoutDigest({ host: 'worker-1', repo: path, sshBin }), path);
    assert.throws(() => captureCheckoutDigest(path), path);
  };
  for (const path of [alias, join(linkedDir, 'checkout'), join(checkout, 'sub'), join(checkout, 'a.txt'),
    join(dir, 'missing'), dir, `${checkout}/`, 'checkout', `${dir}/$(id)`]) await refuse(path);
  // Repository settings must not point the digest at another, clean directory.
  const decoy = join(dir, 'decoy');
  mkdirSync(decoy);
  writeFileSync(join(decoy, 'a.txt'), 'checkout\n');
  git(checkout, 'config', 'core.worktree', decoy);
  await refuse(checkout);
  git(checkout, 'config', '--unset', 'core.worktree');
  assert.equal(captureCheckoutDigest(checkout).dirty, false);
  renameSync(checkout, join(dir, 'moved'));
  await refuse(checkout);
});

test('freeze produces a verified packet from a pinned board', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir);
  b.post({ ...finding, requestId: 'one' });
  b.post({ ...finding, requestId: 'two' });
  b.post({ from: 's2', kind: 'clear', text: 'Nothing found.', rev, requestId: 'three' });
  const out = join(dir, 'packet.json');
  const receipt = b.run('freeze', ['--out', out]);
  const data = readFileSync(out);
  assert.equal(receipt.sha256, sha256(data));
  assert.equal(statSync(out).mode & 0o777, 0o600);
  assert.equal(receipt.duplicateCount, 1);
  const packet = JSON.parse(data);
  assert.deepEqual(packet.coverage.findingSlices, ['s1']);
  assert.deepEqual(packet.coverage.clearSlices, ['s2']);
  assert.deepEqual(packet.messages.map(m => [m.kind, m.rev, m.requestId]),
    [['finding', rev, 'one'], ['clear', rev, 'three']]);
});
