// The full-suite runner fails when a test run leaves entries in its private
// TMPDIR, so that a red test:all always names a real leak.
import { expect, test } from 'bun:test';
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from './helpers.js';

const RUNNER = `${import.meta.dir}/../run-all.js`;

function runSuite(source) {
  const cwd = makeTempRoot('test-run-temp-');
  const tmp = `${cwd}/tmp`;
  mkdirSync(tmp, { mode: 0o700 });
  writeFileSync(`${cwd}/fixture.test.js`, source);
  // The runner must supply its own cache setting rather than inherit one.
  const env = { ...Bun.env, TMPDIR: tmp };
  delete env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  const result = Bun.spawnSync([process.execPath, RUNNER, './fixture.test.js'], {
    cwd, env, stdout: 'pipe', stderr: 'pipe', timeout: 60000,
  });
  return {
    code: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString(),
    outerLeft: readdirSync(tmp),
  };
}

test('every kind of leftover in the suite TMPDIR is counted and named', () => {
  // A cache-shaped bun tree must still count, so the fix never filters or deletes it.
  // No finite fixture set defeats every predicate; the child-side check below covers the cause.
  const r = runSuite(`import { test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
test('leaks', () => {
  const tmp = process.env.TMPDIR;
  writeFileSync(tmp + '/leaked-file', 'x');
  writeFileSync(tmp + '/.leaked-dot', 'x');
  mkdirSync(tmp + '/leaked-empty-dir');
  mkdirSync(tmp + '/bun/@t@', { recursive: true });
  writeFileSync(tmp + '/bun/@t@/469a80882d01b027.pile', 'x');
});`);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/^Fixture leak check: 4 leftover entries in suite TMPDIR$/m);
  const names = ['leaked-file', '.leaked-dot', 'leaked-empty-dir', 'bun'].sort();
  expect(r.err.split('\n').filter(Boolean).slice(-4)).toEqual(names);
  expect(r.outerLeft).toEqual([]);
});

test('a lone cache-shaped bun tree in the suite TMPDIR is counted and named', () => {
  // A sole leftover must count too, so the fix never special-cases a lone bun entry.
  const r = runSuite(`import { test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
test('leaks', () => {
  mkdirSync(process.env.TMPDIR + '/bun/@t@', { recursive: true });
  writeFileSync(process.env.TMPDIR + '/bun/@t@/469a80882d01b027.pile', 'x');
});`);
  expect(r.code).toBe(1);
  expect(r.out).toMatch(/^Fixture leak check: 1 leftover entries in suite TMPDIR$/m);
  expect(r.err.split('\n').filter(Boolean).at(-1)).toBe('bun');
  expect(r.outerLeft).toEqual([]);
});

test('a failing test exits non-zero even with no leftover entries', () => {
  // The runner must pass on the child status, so that a clean TMPDIR never hides a failure.
  const r = runSuite(`import { expect, test } from 'bun:test';
test('fails', () => expect(1).toBe(2));`);
  expect(r.code).not.toBe(0);
  expect(r.out).toMatch(/^Fixture leak check: 0 leftover entries in suite TMPDIR$/m);
  expect(r.outerLeft).toEqual([]);
});

test('a clean run exits 0 with no leftover entries', () => {
  const r = runSuite(`import { expect, test } from 'bun:test';
test('clean', () => expect(1).toBe(1));`);
  expect(r.out).toMatch(/^Fixture leak check: 0 leftover entries in suite TMPDIR$/m);
  expect(r.code).toBe(0);
});

test('a HOME-less Bun child leaves no transpiler cache in the suite TMPDIR', () => {
  // Bun 1.3.14 caches modules of 50 KB or more under $TMPDIR/bun when HOME is unset.
  // The fixture checks TMPDIR itself while the runner waits, so no later filter can hide it.
  const r = runSuite(`import { expect, test } from 'bun:test';
import { readdirSync, writeFileSync } from 'node:fs';
test('HOME-less child', () => {
  const big = process.cwd() + '/big.js';
  writeFileSync(big, Array.from({ length: 4000 }, (_, i) => 'export const v' + i + ' = ' + i + ';').join('\\n'));
  const env = { ...process.env };
  delete env.HOME;
  delete env.XDG_CACHE_HOME;
  expect(Bun.spawnSync([process.execPath, big], { env }).exitCode).toBe(0);
  expect(readdirSync(process.env.TMPDIR)).toEqual([]);
});`);
  expect(r.out).toMatch(/^Fixture leak check: 0 leftover entries in suite TMPDIR$/m);
  expect(r.err).not.toMatch(/^bun$/m);
  expect(r.code).toBe(0);
});
