import { describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');
const CLI = join(ROOT, 'bin', 'axstack.js');
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));

function run(cmd, args, { cwd, env } = {}) {
  const result = Bun.spawnSync([cmd, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    ...(cwd ? { cwd } : {}),
    ...(env ? { env } : {}),
    timeout: 60000,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

describe('multicall bin/axstack.js subcommands', () => {
  test('routes quota, pr, dispatch, and load subcommands through bin/axstack.js', () => {
    const quota = run(BUN_BIN, [CLI, 'quota', '--help']);
    expect(quota.exitCode).toBe(0);
    expect(quota.stdout).toContain('Usage: axstack-quota');

    const pr = run(BUN_BIN, [CLI, 'pr', '--help']);
    expect(pr.exitCode).toBe(0);
    expect(pr.stdout).toContain('pr-gate');

    const dispatch = run(BUN_BIN, [CLI, 'dispatch', '--help']);
    expect(dispatch.exitCode).toBe(0);
    expect(dispatch.stdout).toContain('axstack dispatch');

    const load = run(BUN_BIN, [CLI, 'load', '--help']);
    expect(load.exitCode).toBe(0);
    expect(load.stdout).toContain('Usage: axnet-load');
  });

  test('axstack pr facts evaluates a real git diff via pr-gate', () => {
    const repo = makeTempRoot('axstack-pr-subcmd-');
    const git = (...args) => run('git', ['-C', repo, ...args]);
    expect(git('init', '-q').exitCode).toBe(0);
    expect(git('config', 'user.email', 'test@example.test').exitCode).toBe(0);
    expect(git('config', 'user.name', 'Test').exitCode).toBe(0);
    writeFileSync(join(repo, 'app.js'), 'export const x = 1;\n');
    expect(git('add', 'app.js').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'init').exitCode).toBe(0);
    const base = git('rev-parse', 'HEAD').stdout.trim();
    writeFileSync(join(repo, 'app.js'), 'export const x = 2;\n');
    expect(git('add', 'app.js').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'update').exitCode).toBe(0);
    const head = git('rev-parse', 'HEAD').stdout.trim();

    const r = run(BUN_BIN, [CLI, 'pr', 'facts', '--repo', repo, '--base', base, '--head', head, '--json']);
    expect(r.exitCode).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.terms['stop-paths'].status).toBe('pass');
    expect(parsed.summary.fail).toBe(0);
  });

  test('package.json defines build:aot script compiling bin/axstack.js', () => {
    expect(PKG.scripts['build:aot']).toMatch(/^bun build --compile\b.*bin\/axstack\.js/);
  });

  test('compiled AOT binary supports subcommands and BusyBox argv[0] symlinks', () => {
    const dir = makeTempRoot('axstack-aot-');
    const out = join(dir, 'axstack');
    const built = run(BUN_BIN, ['build', '--compile', CLI, '--outfile', out], { cwd: ROOT });
    expect(built.exitCode, built.stderr).toBe(0);

    const version = run(out, ['--version'], { cwd: dir });
    expect(version.exitCode).toBe(0);
    expect(version.stdout).toBe(`axstack ${PKG.version}\n`);

    for (const [sub, expected] of [
      ['quota', 'Usage: axstack-quota'],
      ['pr', 'pr-gate'],
      ['dispatch', 'axstack dispatch'],
      ['load', 'Usage: axnet-load'],
    ]) {
      const r = run(out, [sub, '--help'], { cwd: dir });
      expect(r.exitCode, `${sub}: ${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(expected);
    }

    const binDir = join(dir, 'links');
    mkdirSync(binDir, { recursive: true });
    for (const [alias, expected] of [
      ['axstack-quota', 'Usage: axstack-quota'],
      ['axstack-pr', 'pr-gate'],
      ['axstack-dispatch', 'axstack dispatch'],
      ['axnet-load', 'Usage: axnet-load'],
    ]) {
      const link = join(binDir, alias);
      symlinkSync(out, link);
      const r = run(link, ['--help'], { cwd: dir });
      expect(r.exitCode, `${alias}: ${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(expected);
    }

    // Verify non-zero hold exit code propagates cleanly via BusyBox symlink.
    const held = run(join(binDir, 'axstack-dispatch'), ['--role', 'axstack-reviewer', '--json'], { cwd: dir });
    expect(held.exitCode).toBe(2);
    expect(JSON.parse(held.stdout).reason).toContain('missing --author-lab');
  }, 30000);
});
