import { describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli as runBunCli } from './helpers.js';

const CLI = join(import.meta.dir, '../../bin/axstack.js');

function writeFakeTool(dir, name, stdout) {
  const file = join(dir, name);
  writeFileSync(file, `#!/bin/sh\necho '${stdout}'\n`);
  chmodSync(file, 0o755);
  return file;
}

function makeHealthyTools(root) {
  const tools = join(root, 'tools');
  mkdirSync(tools, { recursive: true });
  writeFakeTool(tools, 'git', 'git version 2.45.0');
  writeFakeTool(tools, 'gh', 'gh version 2.50.0');
  writeFakeTool(tools, 't3', 't3 v0.1.0');
  return tools;
}

describe('axstack check PATH shim drift detection', () => {
  test('passes cleanly with a single axstack binary on PATH', () => {
    const root = makeTempRoot('axstack-shim-single-');
    const tools = makeHealthyTools(root);
    const binA = join(root, 'bin-a');
    mkdirSync(binA, { recursive: true });
    writeFakeTool(binA, 'axstack', 'axstack 0.103.0');

    const r = runBunCli(CLI, ['check'], {
      env: { HOME: root, PATH: `${binA}:${tools}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    });
    expect(r.ok).toBe(true);
    expect(r.out).toContain('No gaps detected.');
  });

  test('does not false-positive when multiple PATH entries symlink to the same binary', () => {
    const root = makeTempRoot('axstack-shim-symlink-');
    const tools = makeHealthyTools(root);
    const realDir = join(root, 'real');
    const binA = join(root, 'bin-a');
    const binB = join(root, 'bin-b');
    mkdirSync(realDir, { recursive: true });
    mkdirSync(binA, { recursive: true });
    mkdirSync(binB, { recursive: true });
    const target = writeFakeTool(realDir, 'axstack', 'axstack 0.103.0');
    symlinkSync(target, join(binA, 'axstack'));
    symlinkSync(target, join(binB, 'axstack'));

    const r = runBunCli(CLI, ['check'], {
      env: { HOME: root, PATH: `${binA}:${binB}:${binA}:${tools}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    });
    expect(r.ok).toBe(true);
    expect(r.out).toContain('No gaps detected.');
  });

  test('fails and reports every conflicting path when a stale shadow binary precedes another axstack', () => {
    const root = makeTempRoot('axstack-shim-shadow-');
    const tools = makeHealthyTools(root);
    const localBin = join(root, 'local-bin');
    const bunBin = join(root, 'bun-bin');
    mkdirSync(localBin, { recursive: true });
    mkdirSync(bunBin, { recursive: true });
    const stale = writeFakeTool(localBin, 'axstack', 'axstack 0.99.0');
    const current = writeFakeTool(bunBin, 'axstack', 'axstack 0.103.0');

    const r = runBunCli(CLI, ['check'], {
      expectFail: true,
      env: { HOME: root, PATH: `${localBin}:${bunBin}:${tools}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    });
    expect(r.ok).toBe(false);
    expect(r.out).toContain(stale);
    expect(r.out).toContain(current);
    expect(r.out).toContain('0.99.0');
    expect(r.out).toContain('0.103.0');
    expect(r.out.toLowerCase()).toMatch(/shadow|drift/);
    expect(r.out).not.toContain('No gaps detected.');
  });

  test('fails when two distinct axstack binaries exist on PATH even with identical version output', () => {
    const root = makeTempRoot('axstack-shim-dup-');
    const tools = makeHealthyTools(root);
    const binA = join(root, 'bin-a');
    const binB = join(root, 'bin-b');
    mkdirSync(binA, { recursive: true });
    mkdirSync(binB, { recursive: true });
    const first = writeFakeTool(binA, 'axstack', 'axstack 0.103.0');
    const second = writeFakeTool(binB, 'axstack', 'axstack 0.103.0');

    const r = runBunCli(CLI, ['check'], {
      expectFail: true,
      env: { HOME: root, PATH: `${binA}:${binB}:${tools}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    });
    expect(r.ok).toBe(false);
    expect(r.out).toContain(first);
    expect(r.out).toContain(second);
    expect(r.out.toLowerCase()).toMatch(/shadow|drift/);
  });

  test('detects empty PATH components (leading, trailing, and middle) as cwd', () => {
    const root = makeTempRoot('axstack-shim-empty-path-');
    const tools = makeHealthyTools(root);
    const healthy = join(root, 'healthy');
    const work = join(root, 'work');
    mkdirSync(healthy, { recursive: true });
    mkdirSync(work, { recursive: true });
    writeFakeTool(healthy, 'axstack', 'axstack 0.103.0');
    writeFakeTool(work, 'axstack', 'axstack 0.99.0');

    for (const pathEnv of [`:${healthy}:${tools}`, `${healthy}:${tools}:`, `${healthy}::${tools}`]) {
      const r = runBunCli(CLI, ['check'], {
        cwd: work,
        expectFail: true,
        env: { HOME: root, PATH: pathEnv, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
      });
      expect(r.ok, `PATH=${pathEnv}`).toBe(false);
      expect(r.out, `PATH=${pathEnv}`).toContain('0.99.0');
      expect(r.out, `PATH=${pathEnv}`).toContain('0.103.0');
      expect(r.out.toLowerCase(), `PATH=${pathEnv}`).toMatch(/shadow|drift/);
    }
  });
});
