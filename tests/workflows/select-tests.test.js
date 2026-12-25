import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';

const root = `${import.meta.dir}/../..`;
const dir = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/select-tests-`);
const repo = `${dir}/repo`;
const env = { ...gitEnv(), HOME: dir, GIT_CONFIG_GLOBAL: `${dir}/.gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
const workflow = name => Bun.YAML.parse(readFileSync(`${root}/.github/workflows/${name}.yml`, 'utf8'));
const step = (steps, name) => steps.find(item => item.name === name).run;
const SELECT = 'tests/select-tests.sh';
const manifest = version => `{\n  "name": "fixture",\n  "version": "${version}",\n  "bin": "x"\n}\n`;
let base;

function git(...args) {
  const run = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().trim();
}
function put(path, text) {
  mkdirSync(`${repo}/${path.slice(0, Math.max(0, path.lastIndexOf('/')))}`, { recursive: true });
  writeFileSync(`${repo}/${path}`, text);
}
beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q');
  for (const [path, text] of Object.entries({
    'package.json': manifest('1.0.0'), 'docs/guide.md': 'Guide\n', 'skills/plan/SKILL.md': 'Plan\n', 'skills/plan/run.js': '1;\n',
    'profiles/presets/mixed.json': '{}\n', 'src/cli.js': '1;\n', 'tests/workflows/plan.test.js': "run('docs/guide.md')\n", 'tests/workflows/gate.test.js': 'code only\n',
    'README.md': 'Read\n', 'skills/axstack-anatomy/SKILL.md': 'Anatomy\n',
    'tests/installer/package.test.js': "readFileSync('skills/plan/SKILL.md')\n", 'tests/installer/lock.test.js': 'lock only\n',
    [SELECT]: readFileSync(`${root}/${SELECT}`, 'utf8'),
  })) put(path, text);
  git('add', '-A');
  git('commit', '-qm', 'base');
  base = git('rev-parse', 'HEAD');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Commits one change as a pull request merge and runs the real CI steps, with bun test replaced by an echo. */
function chosen(changes, event = 'pull_request', target = 'main') {
  git('checkout', '-q', '--detach', base);
  for (const [path, text] of Object.entries(changes)) {
    if (text === null) git('rm', '-q', path);
    else if (text.startsWith('link to ')) {
      unlinkSync(`${repo}/${path}`);
      symlinkSync(text.slice(8), `${repo}/${path}`);
    } else if (text === 'executable') chmodSync(`${repo}/${path}`, 0o755);
    else put(path, text);
  }
  git('add', '-A');
  git('commit', '-qm', 'change', '--allow-empty');
  const temp = mkdtempSync(`${dir}/runner-`), bin = `${temp}/bin`;
  mkdirSync(bin);
  writeFileSync(`${bin}/bun`, `#!/bin/sh\nif [ "$1" = test ]; then shift; echo "RUN \${*:-everything}"; else exec "${process.execPath}" "$@"; fi\n`, { mode: 0o700 });
  const { steps } = workflow('ci').jobs.test;
  const output = `${temp}/output`, vars = { ...env, PATH: `${bin}:/usr/bin:/bin`, RUNNER_TEMP: temp, GITHUB_BASE_REF: target,
    GITHUB_WORKSPACE: repo, GITHUB_OUTPUT: output };
  const shell = (name, more = {}) => {
    const run = Bun.spawnSync(['/bin/bash', '-e', '-c', step(steps, name)], { cwd: repo, env: { ...vars, ...more } });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    return run;
  };
  if (event === 'pull_request') shell('Choose tests');
  // Read the step output as GitHub does: chosen<<MARK, the lines, then MARK.
  const [, , answer] = /^chosen<<(\S+)\n([\s\S]*?)\n\1$/m.exec(existsSync(output) ? readFileSync(output, 'utf8') : '') ?? [];
  const run = shell('Run tests', { CHOSEN: answer || 'all' });
  return run.stdout.toString().split('\n').filter(line => line.startsWith('RUN ')).map(line => line.slice(4)).join(' ');
}
const text = 'tests/installer/package.test.js tests/workflows/plan.test.js';

test('changed files choose the tests', () => {
  for (const [changes, expected] of [
    [{ 'package.json': manifest('1.0.1') }, ''],
    [{ 'docs/guide.md': 'New\n' }, text],
    [{ 'skills/plan/SKILL.md': 'New\n', 'README.md': 'New\n' }, text],
    // Everything else, mixed or unknown runs all of it. So does a new, deleted or renamed text file.
    [{ 'skills/plan/SKILL.md': null }, 'everything'],
    [{ 'docs/new.md': 'New\n' }, 'everything'],
    [{ 'docs/guide.md': null, 'docs/moved.md': 'Guide\n' }, 'everything'],
    [{ 'skills/axstack-anatomy/SKILL.md': 'New\n' }, 'everything'],
    [{ 'package.json': manifest('1.0.1').replace('"x"', '"y"') }, 'everything'],
    [{ 'package.json': manifest('1.0.1'), 'docs/guide.md': 'New\n' }, 'everything'],
    [{ 'skills/plan/SKILL.md': 'New\n', 'src/cli.js': '2;\n' }, 'everything'],
    [{ 'skills/plan/run.js': '2;\n' }, 'everything'],
    [{ 'profiles/presets/mixed.json': '{"a":1}\n' }, 'everything'],
    [{ 'tests/workflows/plan.test.js': 'new\n' }, 'everything'],
    [{ '.github/workflows/ci.yml': 'name: ci\n' }, 'everything'],
    [{ 'package.json': 'executable' }, 'everything'],
    [{ 'package.json': manifest('1.0.0').replace(/ {2}"version".*/, '') }, 'everything'],
    [{ 'package.json': manifest('1.0.1').trimEnd() }, 'everything'],
    [{ 'docs/guide.md': 'executable' }, 'everything'],
    [{ 'notes.txt': 'new\n' }, 'everything'],
    [{}, 'everything'],
  ]) expect(chosen(changes), JSON.stringify(changes)).toBe(expected);
});

test('main and pull requests into other branches run everything', () => {
  expect(chosen({ 'docs/guide.md': 'New\n' }, 'push')).toBe('everything');
  // GitHub compares strings without case, so the script itself checks the exact branch name.
  for (const target of ['Main', 'MAIN', 'feature', '']) expect(chosen({ 'package.json': manifest('1.0.1') }, 'pull_request', target), target).toBe('everything');
  const { steps } = workflow('ci').jobs.test;
  expect(steps.find(({ name }) => name === 'Choose tests').if).toBe("github.event_name == 'pull_request'");
});

test('pointing a link somewhere else runs everything', () => {
  const kept = base;
  chosen({ 'docs/guide.md': 'link to one.md' });
  base = git('rev-parse', 'HEAD');
  expect(chosen({ 'docs/guide.md': 'link to two.md' })).toBe('everything');
  base = kept;
});

test('the choice comes first and travels where later steps cannot rewrite it', () => {
  const { steps } = workflow('ci').jobs.test, names = steps.map(({ name, uses, run }) => name ?? uses ?? run);
  expect([names[0].split('@')[0], names[1]]).toEqual(['actions/checkout', 'Choose tests']);
  expect(steps[1].id).toBe('tests');
  expect(steps.find(({ name }) => name === 'Run tests').env.CHOSEN).toMatch(/^\$\{\{ steps\.tests\.outputs\.chosen \|\| 'all' \}\}$/);
});

test('a change cannot excuse itself', () => {
  expect(chosen({ [SELECT]: 'echo none\n', 'docs/guide.md': 'New\n' })).toBe('everything');
  // Files that Bun, Bash or Git load by themselves have no say either.
  const steer = { 'src/cli.js': 'broken\n', '.env': 'GIT_DIR=/nowhere\nBASH_ENV=steer.sh\n', 'steer.sh': 'echo none; exit 0\n',
    'bunfig.toml': 'preload = ["./steer.js"]\n', 'steer.js': "console.log('none'); process.exit(0);\n", '.gitattributes': '* binary\n' };
  expect(chosen(steer)).toBe('everything');
  // The first pull request that adds the rule has none on its base.
  const kept = base;
  git('checkout', '-q', '--detach', base);
  git('rm', '-q', SELECT);
  git('commit', '-qm', 'before the rule');
  base = git('rev-parse', 'HEAD');
  expect(chosen({ 'docs/guide.md': 'New\n' })).toBe('everything');
  base = kept;
});

test('a release needs a green full suite on main for its commit', () => {
  // The query asks for a successful run, which needs every Bun version in this matrix.
  expect(workflow('ci').jobs.test.strategy).toEqual({ matrix: { os: ['ubuntu-latest'], bun: ['1.3.14', '1.4.2'] } });
  const job = workflow('publish').jobs.publish, names = job.steps.map(({ name, uses, run }) => name ?? uses ?? run);
  const gate = 'Main must have passed the full suite for this commit';
  // It comes before the long test run and the credential, so that an early tag fails at once.
  for (const later of ['bun test', 'Registry credential must work']) expect(names.indexOf(gate)).toBeLessThan(names.indexOf(later));
  const bin = mkdtempSync(`${dir}/gh-`);
  const release = (body, code = 0) => {
    writeFileSync(`${bin}/gh`, `#!/bin/sh\necho "$*" > "${bin}/args"\necho '${body}'\nexit ${code}\n`, { mode: 0o700 });
    return Bun.spawnSync(['/bin/bash', '-e', '-c', step(job.steps, gate)], {
      env: { PATH: `${bin}:/usr/bin:/bin`, GITHUB_REPOSITORY: 'example/repo', GITHUB_SHA: base, GH_TOKEN: 'fixture' } }).exitCode;
  };
  expect(release('1')).toBe(0);
  const args = readFileSync(`${bin}/args`, 'utf8');
  for (const part of ['ci.yml/runs', 'branch=main', 'event=push', 'status=success', `head_sha=${base}`]) expect(args).toContain(part);
  expect(release('0')).not.toBe(0);
  for (const answer of ['', '00', '01', 'null', 'NaN', '-1', '1 2', 'error']) expect(release(answer), answer).not.toBe(0);
  expect(release('12')).toBe(0);
  expect(release('1', 1)).not.toBe(0);
});
