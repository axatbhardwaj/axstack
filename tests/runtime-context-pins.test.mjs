import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const runtime = fileURLToPath(new URL('../runtime/context/', import.meta.url));
const script = fileURLToPath(new URL('../scripts/pin-context-sync-workflow.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'context-pins-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'runtime/context');
  const program = join(root, 'scripts/pin-context-sync-workflow.mjs');
  mkdirSync(join(root, 'scripts'));
  copyFileSync(script, program);
  cpSync(runtime, dir, { recursive: true });
  const run = (...args) => spawnSync(process.execPath, [program, ...args], { cwd: dir, encoding: 'utf8' });
  return { dir, run };
}

for (const args of [['--root', 'missing'], ['--check'], ['other-checkout']]) {
  test(`pin CLI rejects ${args.join(' ')} before reading the package`, t => {
    const { dir, run } = fixture(t);
    function expectUsage() {
      const result = run(...args);
      assert.equal(result.status, 2);
      assert.equal(result.stdout, '');
      assert.match(result.stderr, /^Usage: .*pin-context-sync-workflow\.mjs\n$/);
    }
    expectUsage();
    rmSync(join(dir, 'src'), { recursive: true });
    expectUsage();
  });
}

test('pins use stable package-relative paths, sorted keys and exact disk bytes', t => {
  const { dir, run } = fixture(t);
  writeFileSync(join(dir, 'src/context.js'), Buffer.from([0xff, 0, 0x80, 13, 10]));
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(run().stdout, result.stdout);
  const pins = JSON.parse(result.stdout);
  const files = readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => relative(dir, join(entry.parentPath, entry.name)));
  assert.deepEqual(Object.keys(pins), files.sort());
  for (const name of files) {
    assert.equal(pins[name], createHash('sha256').update(readFileSync(join(dir, name))).digest('hex'));
  }
});

test('pins refuse missing, extra or linked entries without printing a partial map', t => {
  const { dir, run } = fixture(t);
  assert.equal(run().status, 0);
  function rejected() {
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, '');
  }
  const extra = join(dir, 'src/extra.js');
  const expected = join(dir, 'src/context.js');
  writeFileSync(extra, 'extra');
  rejected();
  rmSync(expected);
  rejected();
  rmSync(extra);
  rejected();
  symlinkSync('manifest.js', expected);
  rejected();
});
