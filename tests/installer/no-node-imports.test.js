// Migration lock: shipped runtime must be Bun with only the node:fs
// exception. Fails until every non-fs node: import is gone from src/bin,
// tests run on bun:test, and packaging names Bun.
import { describe, expect, test } from 'bun:test';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

const ROOT = join(import.meta.dir, '../..');
const SCAN_DIRS = ['src', 'bin', 'tests'];

function sourceFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...sourceFiles(full));
    else if (full.endsWith('.js')) out.push(full);
  }
  return out;
}

describe('bun-native import surface', () => {
  test('no non-fs node: imports in src, bin, or tests', () => {
    const offenders = [];
    for (const dir of SCAN_DIRS) {
      for (const file of sourceFiles(join(ROOT, dir))) {
        const text = readFileSync(file, 'utf8');
        for (const match of text.matchAll(/from\s+['"](node:[^'"]+)['"]/g)) {
          const spec = match[1];
          if (spec !== 'node:fs' && spec !== 'node:fs/promises') {
            offenders.push(`${file}: ${spec}`);
          }
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  test('no node:test runner or child_process spawning remains', () => {
    const offenders = [];
    for (const dir of SCAN_DIRS) {
      for (const file of sourceFiles(join(ROOT, dir))) {
        if (file.endsWith('no-node-imports.test.js')) continue; // this lock's own patterns
        const text = readFileSync(file, 'utf8');
        if (/\bexecFileSync\b/.test(text)) offenders.push(`${file}: execFileSync`);
        if (/from\s+['"]node:test['"]/.test(text)) offenders.push(`${file}: node:test`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test('package declares the Bun floor and Bun test scripts', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.engines?.bun).toBeDefined();
    expect(pkg.engines).not.toHaveProperty('node');
    // repository-test-runner.test.js checks the actual test runtime for both scripts.
    for (const name of ['test', 'test:all']) {
      expect(pkg.scripts[name]).toMatch(/^bun\s+/);
      expect(pkg.scripts[name]).not.toMatch(/node --test/);
    }
  });

  test('CLI entry uses the Bun shebang', () => {
    const first = readFileSync(join(ROOT, 'bin', 'axstack.js'), 'utf8').split('\n')[0];
    expect(first.trim()).toBe('#!/usr/bin/env bun');
  });

  test('every bin/ entry is an executable Bun script that runs --help', () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    expect(pkg.bin['axstack-quota']).toBe('bin/axstack-quota.js');
    const expectedShebangs = {
      axstack: '#!/usr/bin/env -S bun --config=/dev/null --no-env-file',
      'axstack-quota': '#!/usr/bin/env -S bun --no-env-file',
    };
    for (const [name, rel] of Object.entries(pkg.bin)) {
      if (!rel.startsWith('bin/')) continue;
      const file = join(ROOT, rel);
      expect(readFileSync(file, 'utf8').split('\n')[0], name).toBe(expectedShebangs[name]);
      expect(statSync(file).mode & 0o111, name).not.toBe(0);
    }
    const help = Bun.spawnSync([process.execPath, join(ROOT, 'bin', 'axstack-quota.js'), '--help'], { stdout: 'pipe' });
    expect(help.exitCode).toBe(0);
    expect(help.stdout.toString()).toContain('Usage: axstack quota');
  });
});
