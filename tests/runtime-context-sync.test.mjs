import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { runContextSync } from '../runtime/context/src/context.js';
import { FILES, PROFILE } from '../runtime/context/src/context-files.js';
import { SOURCE_STATE } from '../runtime/context/src/context-journal.js';
import { PENDING } from '../runtime/context/src/context-lock.js';
import { BACKUPS, MANIFEST } from '../runtime/context/src/context-state.js';

const record = { id: 1, ownerId: 2, fullName: 'fixture/context' };
const core = 'Core instructions\n';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

// Serve real Git tree and blob IDs for an in-memory repository.
function remote(sources) {
  const replies = new Map();
  function object(type, bytes) {
    return createHash('sha1').update(`${type} ${bytes.length}\0`).update(bytes).digest('hex');
  }
  function tree(files) {
    const entries = Object.keys(files).sort().map(path => {
      const value = files[path];
      if (typeof value !== 'string') return { path, sha: tree(value), type: 'tree', mode: '040000' };
      const bytes = Buffer.from(value);
      const sha = object('blob', bytes);
      replies.set(`/git/blobs/${sha}`, {
        sha, size: bytes.length, encoding: 'base64', content: bytes.toString('base64'),
      });
      return { path, sha, type: 'blob', mode: '100644', size: bytes.length };
    });
    const sha = object('tree', Buffer.concat(entries.flatMap(({ path, sha, mode }) =>
      [Buffer.from(`${Number(mode)} ${path}\0`), Buffer.from(sha, 'hex')])));
    replies.set(`/git/trees/${sha}`, { sha, truncated: false, tree: entries });
    return sha;
  }
  const sha = tree({ 'core.md': core, ...sources });
  replies.set('/commits/main', { sha: object('commit', Buffer.from(sha)), commit: { tree: { sha } } });
  replies.set('', {
    id: record.id, owner: { id: record.ownerId }, full_name: record.fullName, private: true, fork: false,
  });
  return ([command, action, path]) => {
    const prefix = `repos/${record.fullName}`;
    assert.ok(command === 'gh' && action === 'api' && path.startsWith(prefix));
    return { code: 0, bytes: Buffer.from(JSON.stringify(replies.get(path.slice(prefix.length)))) };
  };
}

function fixture(t) {
  const limit = process.env.AXSTACK_CONTEXT_TOKEN_LIMIT;
  if (limit !== undefined) {
    delete process.env.AXSTACK_CONTEXT_TOKEN_LIMIT;
    t.after(() => { process.env.AXSTACK_CONTEXT_TOKEN_LIMIT = limit; });
  }
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'context-sync-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  function put(path, text) {
    const file = join(home, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, text, { mode: 0o600 });
  }
  put('.local/state/axstack/repos.json', JSON.stringify({ version: 1, context: record }));
  put(`${PROFILE}/core.md`, core);
  const read = path => readFileSync(join(home, path), 'utf8');
  function sync(sources = {}, afterWrite) {
    return runContextSync({ home, hostname: 'station', apply: true, run: remote(sources), afterWrite });
  }
  function snapshot() {
    return readdirSync(home, { recursive: true }).sort().map(path => {
      const stat = lstatSync(join(home, path));
      return [path, stat.ino, stat.ctimeMs, stat.isFile() && sha256(read(path))];
    });
  }
  return { home, put, read, sync, snapshot };
}

test('sync writes and hashes new role files without changing any rendered bytes', t => {
  const { read, sync, snapshot } = fixture(t);
  assert.equal(sync().action, 'applied');
  const original = FILES.map(([path]) => read(path));
  const card = name => `---\nwhen: ${name}\n---\nDetails\n`;
  const modules = { captains: { 'first.md': card('First') }, yonkos: { 'second.md': card('Second') } };
  const result = sync({ modules });
  assert.equal(result.action, 'applied', JSON.stringify(result));
  const { files } = JSON.parse(read(SOURCE_STATE));
  for (const [dir, name] of [['captains', 'First'], ['yonkos', 'Second']]) {
    const path = `modules/${dir}/${name.toLowerCase()}.md`;
    assert.equal(read(`${PROFILE}/${path}`), card(name));
    assert.equal(files[path], sha256(card(name)));
    for (const field of ['index: false', 'runtimes: codex']) {
      const bad = card(name).replace('\n---', `\n${field}\n---`);
      const before = snapshot();
      const held = sync({ modules: { ...modules, [dir]: { 'bad.md': bad } } });
      assert.equal(held.action, 'held');
      assert.deepEqual(held.gaps, ['Cannot verify the complete context source tree']);
      assert.deepEqual(snapshot(), before);
    }
  }
  assert.deepEqual(FILES.map(([path]) => read(path)), original);
});

test('regular targets retain v1 journal, manifest and backups across unchanged ticks', t => {
  const { home, put, read, sync, snapshot } = fixture(t);
  const prefix = 'Local notes\r\n\n';
  for (const [path] of FILES) put(path, prefix);
  let journal;
  const result = sync({}, () => { journal ??= JSON.parse(read(PENDING)); });
  assert.equal(result.action, 'applied', JSON.stringify(result));
  assert.equal(journal.version, 1);
  const manifest = JSON.parse(read(MANIFEST));
  assert.equal(manifest.version, 1);
  assert.equal(manifest.entries.length, 4);
  for (const { path, before, after } of manifest.entries) {
    assert.ok(lstatSync(join(home, path)).isFile());
    assert.equal(read(`${BACKUPS}/${before.hash}`), prefix);
    assert.equal(read(`${BACKUPS}/${after.hash}`), read(path));
    assert.ok(read(path).startsWith(prefix + '\n<!-- axstack-context:begin v1 -->'));
  }
  const before = snapshot();
  assert.equal(sync().action, 'unchanged');
  assert.deepEqual(snapshot(), before);
});

test('an edited trailing routing block on the last target holds the whole sync before writes', t => {
  const { put, read, sync, snapshot } = fixture(t);
  assert.equal(sync().action, 'applied');
  const [last] = FILES.at(-1);
  put(last, read(last) + '\n<!-- axstack:begin v4 -->\nCustom\n<!-- axstack:end -->\n');
  const before = snapshot();
  const result = sync({ modules: { 'new.md': '---\nwhen: Testing\n---\nNotes\n' } });
  assert.equal(result.action, 'held');
  assert.deepEqual(result.gaps, [`Cannot safely preview ${last}`]);
  assert.deepEqual(snapshot(), before);
});
