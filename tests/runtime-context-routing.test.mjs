import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { projectFile, splitContext } from '../runtime/context/src/context-block.js';

const routing = '<!-- axstack:begin v4 -->\nFixture\n<!-- axstack:end -->';
const block = '<!-- axstack-context:begin v1 -->\nCore\n<!-- axstack-context:end -->\n';
const owner = { separator: '', block };
const install = (project, text, current = owner, legacy = null) =>
  project({ text }, current, 'install', 'Core', legacy);

// Substitute only the audited digest in a disposable package. The real text stays private.
async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'context-routing-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  cpSync(new URL('../runtime/context/', import.meta.url), dir, { recursive: true });
  const digest = createHash('sha256').update(routing).digest('hex');
  for (const name of ['instructions.js', 'context-block.js']) {
    const file = join(dir, 'src', name);
    writeFileSync(file, readFileSync(file, 'utf8').replace(
      '5f39182bbf5bf4e7317ee9443ea087666600e7fe4a8eb966b3b97674770b15cb', digest));
  }
  return import(pathToFileURL(join(dir, 'src/context-block.js')));
}

test('the production digest rejects a synthetic v4 block', () => {
  assert.throws(() => install(projectFile, block + '\n' + routing));
});

test('strip only the audited suffix and its one blank line, with or without a terminal LF', async t => {
  const project = (await fixture(t)).projectFile;
  const before = 'Notes\r\n\n' + block + 'Tail\n\n';
  for (const ending of ['', '\n']) {
    const result = install(project, before + '\n' + routing + ending);
    assert.equal(result.text, before);
    assert.equal(install(project, result.text).text, before);
  }
  assert.equal(install(project, block + '\n' + routing).text, block);
});

test('first adoption computes the separator after stripping and treats legacy as a distinct prefix', async t => {
  const { projectContext, projectFile: project } = await fixture(t);
  assert.equal(projectContext('Local\n\n' + routing, 'Core', null), 'Local\n\n' + block);
  const result = install(project, 'Local\n\n' + routing, null);
  assert.equal(result.separator, '\n');
  assert.equal(result.text, 'Local\n\n' + block);
  assert.equal(install(project, 'Previous\nNotes\n\n' + routing, null, 'Previous\n').text,
    block + 'Notes\n');
  assert.throws(() => install(project, 'Local\n\n' + routing, null, 'Previous\n'));
});

test('absent routing is a no-op and historical v1 backups stay readable', () => {
  const ordinary = 'Notes\n' + block + 'User suffix';
  assert.equal(install(projectFile, ordinary).text, ordinary);
  const old = routing.replace('v4', 'v2') + '\n\n';
  assert.deepEqual(splitContext(old + block, '\n'), { prefix: old, block, suffix: '' });
  assert.equal(splitContext(old, null), null);
});

test('edited, misplaced, duplicate and malformed routing holds even with an audited digest', async t => {
  const project = (await fixture(t)).projectFile;
  const valid = block + '\n' + routing;
  for (const text of [
    valid.replace('Fixture', 'Edit'), valid + 'after', valid + '\n\n', valid + '\r\n',
    valid + '\nMore', routing + '\n\n' + block, valid + '\n\n' + routing,
    valid + '\n<!-- axstack:end -->', valid.replace('begin', 'broken'),
    valid.replace('axstack:begin', 'axstack:broken'), valid.replace('axstack:end', 'axstack:other'),
    valid.replace('axstack:end -->', 'axstack:end  -->'), valid.replace('v4', 'v4 '),
    block + routing, block + ' \n' + routing, block + '\r\n' + routing,
    block + 'inline ' + routing, block + '\n<!-- axstack:begin v4 -->\n' + routing,
    ...['v1', 'v2', 'v3', 'v5', 'v40', 'vX'].map(v => valid.replace('v4', v)),
  ]) assert.throws(() => install(project, text), text);
  for (const prefix of ['', 'Notes', 'Notes\n', 'Notes\n \n']) {
    assert.throws(() => install(project, prefix + routing, null));
  }
});
