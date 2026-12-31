import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import * as citations from '../runtime/swarm/citations.mjs';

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

test('pinned citations are checked in memory whatever the checkout holds', (t) => {
  const dir = tempDirectory(t);
  const scratch = join(dir, 'scratch');
  mkdirSync(scratch);
  const b = board(dir);
  const before = [readdirSync(repo), readdirSync(join(repo, '.git')), readdirSync(dir)];
  // The caller stands in another directory and the worktree no longer has the quote.
  assert.deepEqual(b.post(finding, 0, { cwd: scratch, env: { TMPDIR: scratch } }), { ok: true, seq: 1 });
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
    { ...lead, path: cited.path }, { ...finding, path: join(repo, cited.path) }]) b.post(msg, 2);
  assert.equal(b.lines(), 0);
  assert.deepEqual(b.post({ ...clear, rev }), { ok: true, seq: 1 });
  assert.deepEqual(b.post({ ...lead, rev }), { ok: true, seq: 2 });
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

function stubSsh(dir) {
  const [bin, log, drop] = ['ssh', 'ssh.log', 'drop'].map(name => join(dir, name));
  // While the drop marker exists, the remote command completes but its response is lost.
  writeFileSync(bin, `#!/bin/sh
printf '%s\\n' "$@" >> '${log}'
for cmd; do :; done
if [ -e '${drop}' ]; then rm '${drop}'; sh -c "$cmd" >/dev/null; exit 255; fi
exec sh -c "$cmd"
`, { mode: 0o755 });
  return { sshBin: bin, log, drop };
}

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
  assert.deepEqual(logged.split('\n').slice(0, 7),
    ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', '-T', '--', 'scout@worker-1']);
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
  for (const change of [{ host: '-oProxyCommand=x' }, { host: 'a b' }, { host: 'a;b' }, { board: 'board.ndjson' },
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

test('checkout digests expose dirty files, new refs and a moved HEAD', async (t) => {
  const { captureCheckoutDigest, captureRemoteCheckoutDigest, verifyCheckoutDigest } = await loadRelay();
  const dir = tempDirectory(t);
  const checkout = join(dir, 'checkout');
  git(dir, 'init', '-q', '-b', 'main', checkout);
  writeFileSync(join(checkout, 'a.txt'), 'a\n');
  const head = commitAll(checkout, 'first');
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
  assert.deepEqual(verify().diffs, ['statusSha256', 'digest']);
  assert.equal(verifyCli(2).ok, false);
  const dirty = captureCheckoutDigest(checkout);
  assert.equal(verifyCheckoutDigest(dirty, dirty).ok, true);
  assert.equal(verifyCheckoutDigest(dirty, dirty, { requireClean: true }).ok, false);
  rmSync(join(checkout, 'untracked.txt'));
  git(checkout, 'branch', 'extra');
  assert.deepEqual(verify().diffs, ['refsSha256', 'digest']);
  git(checkout, 'branch', '-D', 'extra');
  assert.equal(verify().ok, true);
  git(checkout, 'commit', '-q', '--allow-empty', '-m', 'moved');
  assert.ok(verify().diffs.includes('head'));

  for (const bad of [null, {}, { ...before, digest: '0'.repeat(64) }, { ...before, dirty: true }]) {
    assert.equal(verifyCheckoutDigest(bad, bad).ok, false);
  }
  assert.throws(() => captureCheckoutDigest(join(dir, 'missing')));
});

test('freeze produces a verified packet from a pinned board', (t) => {
  const dir = tempDirectory(t);
  const b = board(dir);
  b.post({ ...finding, requestId: 'one' });
  b.post({ ...finding, requestId: 'two' });
  b.post({ from: 's2', kind: 'clear', text: 'Nothing found.', rev });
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
    [['finding', rev, 'one'], ['clear', rev, undefined]]);
});
