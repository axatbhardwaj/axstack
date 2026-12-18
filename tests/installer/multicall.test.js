import { describe, expect, test } from 'bun:test';
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot, writeFixtureBundle } from './helpers.js';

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
  test('routes quota, pr, dispatch, fleet, and load subcommands through bin/axstack.js', () => {
    const quota = run(BUN_BIN, [CLI, 'quota', '--help']);
    expect(quota.exitCode).toBe(0);
    expect(quota.stdout).toContain('Usage: axstack quota');

    const pr = run(BUN_BIN, [CLI, 'pr', '--help']);
    expect(pr.exitCode).toBe(0);
    expect(pr.stdout).toContain('pr-gate');

    const dispatch = run(BUN_BIN, [CLI, 'dispatch', '--help']);
    expect(dispatch.exitCode).toBe(0);
    expect(dispatch.stdout).toContain('axstack dispatch');

    const fleet = run(BUN_BIN, [CLI, 'fleet', '--help']);
    expect(fleet.exitCode).toBe(0);
    expect(fleet.stdout).toContain('axstack fleet facts');
    expect(run(BUN_BIN, [CLI, '--help']).stdout).toContain('fleet --help');

    const load = run(BUN_BIN, [CLI, 'load', '--help']);
    expect(load.exitCode).toBe(0);
    expect(load.stdout).toContain('Usage: axstack load');
  });

  test('axstack pr facts delegates to canonical pr-gate with commit hygiene, --allow-large, excludeStops, and error parity', () => {
    const repo = makeTempRoot('axstack-pr-subcmd-');
    const git = (...args) => run('git', ['-C', repo, ...args]);
    expect(git('init', '-q').exitCode).toBe(0);
    expect(git('config', 'user.email', 'test@example.test').exitCode).toBe(0);
    expect(git('config', 'user.name', 'Test').exitCode).toBe(0);
    writeFileSync(join(repo, 'app.js'), 'export const x = 1;\n');
    expect(git('add', 'app.js').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'chore: init').exitCode).toBe(0);
    const base = git('rev-parse', 'HEAD').stdout.trim();
    writeFileSync(join(repo, 'app.js'), 'export const x = 2;\n');
    expect(git('add', 'app.js').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'feat: update app').exitCode).toBe(0);
    const head = git('rev-parse', 'HEAD').stdout.trim();

    const r = run(BUN_BIN, [CLI, 'pr', 'facts', '--repo', repo, '--base', base, '--head', head, '--json']);
    expect(r.exitCode, r.stderr).toBe(0);
    const parsed = JSON.parse(r.stdout);
    expect(parsed.terms['stop-paths'].status).toBe('pass');
    expect(parsed.terms['commit-hygiene'].status).toBe('pass');
    expect(parsed.summary.fail).toBe(0);
    expect(parsed.summary.unknown).toBe(0);

    // Non-conventional commit message must fail commit-hygiene (exit 2).
    writeFileSync(join(repo, 'app.js'), 'export const x = 3;\n');
    expect(git('add', 'app.js').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'bad subject').exitCode).toBe(0);
    const badHead = git('rev-parse', 'HEAD').stdout.trim();
    const bad = run(BUN_BIN, [CLI, 'pr', 'facts', '--repo', repo, '--base', base, '--head', badHead, '--json']);
    expect(bad.exitCode).toBe(2);
    expect(JSON.parse(bad.stdout).terms['commit-hygiene'].status).toBe('fail');

    // --allow-large waives the >1500 non-lockfile line limit via canonical pr-gate.
    expect(git('checkout', '-q', base).exitCode).toBe(0);
    writeFileSync(join(repo, 'big.txt'), 'line\n'.repeat(1505));
    expect(git('add', 'big.txt').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'feat: add large fixture').exitCode).toBe(0);
    const largeHead = git('rev-parse', 'HEAD').stdout.trim();
    const heldLarge = run(BUN_BIN, [CLI, 'pr', 'facts', '--repo', repo, '--base', base, '--head', largeHead, '--json']);
    expect(heldLarge.exitCode).toBe(2);
    expect(JSON.parse(heldLarge.stdout).terms['commit-hygiene'].status).toBe('fail');
    const waivedLarge = run(BUN_BIN, [
      CLI, 'pr', 'facts', '--repo', repo, '--base', base, '--head', largeHead, '--allow-large', '--json',
    ]);
    expect(waivedLarge.exitCode, waivedLarge.stderr).toBe(0);
    expect(JSON.parse(waivedLarge.stdout).terms['commit-hygiene']).toMatchObject({
      status: 'pass',
      evidence: { allowLarge: true },
    });

    // excludeStops via --stops honors built-in exemptions identically to pr-gate.js.
    expect(git('checkout', '-q', base).exitCode).toBe(0);
    writeFileSync(join(repo, 'author.js'), 'export const a = 1;\n');
    expect(git('add', 'author.js').exitCode).toBe(0);
    expect(git('commit', '-q', '-m', 'feat: add author helper').exitCode).toBe(0);
    const authHead = git('rev-parse', 'HEAD').stdout.trim();
    const stopsFile = join(repo, 'stops.json');
    writeFileSync(stopsFile, JSON.stringify({ stops: [], excludeStops: ['author.js'] }));
    const exempted = run(BUN_BIN, [
      CLI, 'pr', 'facts', '--repo', repo, '--base', base, '--head', authHead, '--stops', stopsFile, '--json',
    ]);
    expect(exempted.exitCode, exempted.stderr).toBe(0);
    expect(JSON.parse(exempted.stdout).terms['stop-paths'].status).toBe('pass');

    // Error/exit parity with direct pr-gate.js CLI.
    const invalidSub = run(BUN_BIN, [CLI, 'pr', 'facts', '--wat']);
    const invalidDirect = run(BUN_BIN, [join(ROOT, 'skills/axstack/scripts/pr-gate.js'), 'facts', '--wat']);
    expect(invalidSub.exitCode).toBe(1);
    expect(invalidSub.exitCode).toBe(invalidDirect.exitCode);
    expect(invalidSub.stderr).toBe(invalidDirect.stderr);

    const emptySub = run(BUN_BIN, [CLI, 'pr']);
    const emptyDirect = run(BUN_BIN, [join(ROOT, 'skills/axstack/scripts/pr-gate.js')]);
    expect(emptySub.exitCode).toBe(1);
    expect(emptySub.exitCode).toBe(emptyDirect.exitCode);
    expect(emptySub.stderr).toBe(emptyDirect.stderr);
  });

  test('package.json defines build:aot script compiling the AOT entry', () => {
    expect(PKG.scripts['build:aot']).toMatch(/^bun build --compile\b.*bin\/axstack-aot\.js/);
  });

  test('compiled AOT binary supports subcommands and BusyBox argv[0] symlinks', () => {
    const dir = makeTempRoot('axstack-aot-');
    const out = join(dir, 'axstack');
    const built = run(BUN_BIN, ['build', '--compile', join(ROOT, 'bin/axstack-aot.js'), '--outfile', out], { cwd: ROOT });
    expect(built.exitCode, built.stderr).toBe(0);

    const version = run(out, ['--version'], { cwd: dir });
    expect(version.exitCode).toBe(0);
    expect(version.stdout).toBe(`axstack ${PKG.version}\n`);

    for (const [sub, expected] of [
      ['quota', 'Usage: axstack quota'],
      ['pr', 'pr-gate'],
      ['dispatch', 'axstack dispatch'],
      ['fleet', 'axstack fleet facts'],
      ['load', 'Usage: axstack load'],
    ]) {
      const r = run(out, [sub, '--help'], { cwd: dir });
      expect(r.exitCode, `${sub}: ${r.stderr}`).toBe(0);
      expect(r.stdout).toContain(expected);
    }

    const binDir = join(dir, 'links');
    mkdirSync(binDir, { recursive: true });
    for (const [alias, expected] of [
      ['axstack-quota', 'Usage: axstack quota'],
      ['axstack-pr', 'pr-gate'],
      ['axstack-dispatch', 'axstack dispatch'],
      ['axnet-load', 'Usage: axstack load'],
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

    // Verify compiled axstack-pr BusyBox symlink enforces canonical pr-gate flags and errors.
    const prErr = run(join(binDir, 'axstack-pr'), ['facts', '--wat'], { cwd: dir });
    expect(prErr.exitCode).toBe(1);
    expect(prErr.stderr).toContain('pr-gate: unexpected argument: --wat');

    // Verify compiled workflow --help succeeds from an unrelated cwd.
    const wfHelp = run(out, ['workflow', '--help'], { cwd: dir });
    expect(wfHelp.exitCode, wfHelp.stderr).toBe(0);
    expect(wfHelp.stdout).toContain('axstack workflow opt-in');

    // Verify compiled install without --bundle succeeds from an unrelated cwd in a temp home.
    const unrelatedCwd = join(dir, 'unrelated-cwd');
    const tempHome = join(dir, 'temp-home');
    const skillsDir = join(tempHome, 'installed-skills');
    mkdirSync(unrelatedCwd, { recursive: true });
    mkdirSync(tempHome, { recursive: true });
    const installed = run(
      out,
      ['install', '--preset', 'mixed', '--skills-dir', skillsDir, '--no-claude-settings', '--yes'],
      { cwd: unrelatedCwd, env: { ...Bun.env, HOME: tempHome } },
    );
    expect(installed.exitCode, `${installed.stdout}\n${installed.stderr}`).toBe(0);
    expect(installed.stdout).toContain('preset mixed: ready');
    expect(readFileSync(join(skillsDir, 'axstack-implement', 'SKILL.md'), 'utf8')).toContain('Implement');
    expect(JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8')).version).toBe(1);

    // Verify colocated package path next to a copied compiled binary takes precedence over build root.
    const colocatedRoot = writeFixtureBundle(dir, {
      name: 'colocated-pkg',
      skillName: 'axstack-colocated',
      skillBody: '# Colocated Fixture Skill\n',
    });
    const colocatedDist = join(colocatedRoot, 'dist');
    mkdirSync(colocatedDist, { recursive: true });
    const colocatedBin = join(colocatedDist, 'axstack');
    copyFileSync(out, colocatedBin);
    const colocatedSkills = join(tempHome, 'colocated-skills');
    const colocatedInstall = run(
      colocatedBin,
      ['install', '--preset', 'mixed', '--skills-dir', colocatedSkills, '--no-claude-settings', '--yes'],
      { cwd: unrelatedCwd, env: { ...Bun.env, HOME: tempHome } },
    );
    expect(colocatedInstall.exitCode, `${colocatedInstall.stdout}\n${colocatedInstall.stderr}`).toBe(0);
    expect(readFileSync(join(colocatedSkills, 'axstack-colocated', 'SKILL.md'), 'utf8')).toContain('Colocated Fixture Skill');

    // Verify explicit --bundle override still takes precedence in compiled binary.
    const explicitSkillsDir = join(tempHome, 'explicit-skills');
    const explicit = run(
      colocatedBin,
      ['install', '--preset', 'mixed', '--bundle', ROOT, '--skills-dir', explicitSkillsDir, '--no-claude-settings', '--yes'],
      { cwd: unrelatedCwd, env: { ...Bun.env, HOME: tempHome } },
    );
    expect(explicit.exitCode, `${explicit.stdout}\n${explicit.stderr}`).toBe(0);
    expect(explicit.stdout).toContain('preset mixed: ready');
    expect(readFileSync(join(explicitSkillsDir, 'axstack-implement', 'SKILL.md'), 'utf8')).toContain('Implement');
  }, 45000);
});
