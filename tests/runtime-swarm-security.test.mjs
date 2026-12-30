import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { validateCitation } from '../runtime/swarm/citations.mjs';

function fixture(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'axstack-citations-')));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const root = join(dir, 'allowed');
  mkdirSync(root);
  const path = join(root, 'source.txt');
  const lines = Array.from({ length: 61 }, (_, i) => `Public  evidence ${i + 1}.`);
  writeFileSync(path, lines.join('\n') + '\n');
  const entry = { path, startLine: 1, endLine: 60, quote: 'Public evidence 60.' };
  return { dir, root, entry };
}

test('citations accept a matching in-root quote over at most 60 lines', (t) => {
  const { root, entry } = fixture(t);
  assert.deepEqual(validateCitation(entry, [root]), { ok: true, resolvedPath: entry.path });
  assert.deepEqual(validateCitation({ ...entry, endLine: 61 }, [root]),
    { ok: false, reason: 'invalid citation range' });
});

test('citations reject an outside path and an in-root symlink to it', (t) => {
  const { dir, root, entry } = fixture(t);
  const outside = join(dir, 'allowed-neighbor');
  writeFileSync(outside, 'Public evidence 60.\n');
  const link = join(root, 'link.txt');
  symlinkSync(outside, link);
  for (const path of [outside, link]) {
    const result = validateCitation({ ...entry, path, endLine: 1 }, [root], { pinned: true });
    assert.deepEqual(result, { ok: false, reason: 'citation outside allowed roots' });
  }
});

test('citations reject a quote that appears only outside the selected lines', (t) => {
  const { root, entry } = fixture(t);
  assert.deepEqual(validateCitation({ ...entry, endLine: 59 }, [root]),
    { ok: false, reason: 'quote missing from cited lines' });
});
