import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { authorIsolation } from '../runtime/review/author-isolation.mjs';
import { gitEnv } from '../runtime/review/git-argv.mjs';
import { validateSliceMap } from '../runtime/slices/check.mjs';

const cli = fileURLToPath(new URL('../runtime/slices/check.mjs', import.meta.url));
const sha = 'a'.repeat(40);
const slice = (id, paths, dependsOn = []) => ({ id, paths, dependsOn });
const map = (slices, base = sha) => ({ version: 'axstack-slices/1', base, writingLab: 'openai', slices });

function scratch(t) {
  const dir = mkdtempSync(join(tmpdir(), 'axstack-slice-check-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function check(t, input, ...args) {
  const path = join(scratch(t), 'slices.json');
  writeFileSync(path, typeof input === 'string' || Buffer.isBuffer(input) ? input : JSON.stringify(input));
  const run = spawnSync(process.execPath, [cli, '--map', path, '--json', ...args], { encoding: 'utf8' });
  assert.ifError(run.error);
  return { code: run.status, result: JSON.parse(run.stdout) };
}

function fixture(t) {
  const repo = scratch(t);
  const git = (...args) => execFileSync('git', [
    '-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', ...args,
  ], { encoding: 'utf8', env: { ...gitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '--quiet', '--template=');
  return { repo, git, verify: (input, ...args) => check(t, input, '--repo', repo, '--check-diff', ...args) };
}

test('validation preserves declaration order within topological waves', () => {
  const { waves } = validateSliceMap(map([
    slice('storage', ['storage/**'], ['interface']),
    slice('cli', ['src/cli-*.mjs']),
    slice('interface', ['api/']),
    slice('docs', ['src/*.md']),
    slice('verify', ['tests/**'], ['storage', 'cli']),
  ]));
  assert.deepEqual(waves, [['cli', 'interface', 'docs'], ['storage'], ['verify']]);
});

test('a file claim conflicts with a nested file or directory claim', (t) => {
  for (const nested of ['src/a.js', 'src/']) {
    const { code, result } = check(t, map([slice('file', ['src']), slice('nested', [nested])]));
    assert.equal(code, 2, nested);
    assert.deepEqual(result.conflicts, [{ slices: ['file', 'nested'], patterns: ['src', nested] }]);
  }
});

test('sibling prefixes and filenames with embedded dots are valid claims', (t) => {
  const paths = ['src', 'src2', 'src.js', 'app/[...slug]/page.tsx', 'foo..bar.js'];
  assert.deepEqual(validateSliceMap(map(paths.map((path, i) => slice(`part-${i}`, [path])))).waves,
    [['part-0', 'part-1', 'part-2', 'part-3', 'part-4']]);
  const { repo, git, verify } = fixture(t);
  git('commit', '--allow-empty', '-qm', 'base');
  const start = git('rev-parse', 'HEAD');
  const route = 'app/[...slug]/page.tsx';
  mkdirSync(join(repo, 'app/[...slug]'), { recursive: true });
  writeFileSync(join(repo, route), 'route\n');
  git('add', '--', route);
  git('commit', '-qm', 'add route');
  const tip = git('rev-parse', 'HEAD');
  assert.equal(verify(map([{ ...slice('route', [route]), start, tip }], start)).code, 0);
});

test('overlap fails closed with both slice IDs and patterns', (t) => {
  const pairs = [
    ['same', 'same'],
    ['a/', 'a/b.js'],
    ['src/**', 'src/foo.js'],
    ['src/**/foo.js', 'src/foo.js'],
    ['src/*.js', 'src/a.*'],
    ['s?c/*.js', 'src/a.*'],
    ['src/{one,two}.mjs', 'src/two.mjs'],
    ['@(src|tests)/*.mjs', 'tests/a.mjs'],
    ['!src/*.js', 'docs/intro.md'],
  ];
  for (const [left, right] of pairs) {
    const { code, result } = check(t, map([slice('left', [left]), slice('right', [right])]));
    assert.equal(code, 2, JSON.stringify([left, right]));
    assert.equal(result.status, 'fail');
    assert.deepEqual(result.conflicts, [{ slices: ['left', 'right'], patterns: [left, right] }]);
  }
});

test('invalid maps, identifiers, paths and dependencies fail closed', (t) => {
  const first = slice('first', ['one']);
  const second = slice('second', ['two']);
  for (const input of [
    '{',
    Buffer.from([0xff]),
    { ...map([first]), version: 'axstack-slices/2' },
    { ...map([first]), writingLab: 'codex' },
    map([first], sha + '\n'),
    map([]),
    map(Array.from({ length: 13 }, (_, i) => slice(`part-${i}`, [`p${i}`]))),
    map([first, { ...second, id: first.id }]),
    map([slice('bad\nid', ['one'])]),
    map([slice('bad', [])]),
    ...['', '/file', '../file', 'a/../b', './file', 'a//file', 'a\\b', 'C:/file', 'bad\0path']
      .map(path => map([slice('first', [path])])),
    map([{ ...first, dependsOn: null }]),
    map([{ ...first, start: null }]),
    map([{ ...first, tip: 'short' }]),
    map([slice('first', ['one'], ['missing'])]),
    map([slice('first', ['one'], ['first'])]),
    map([slice('first', ['one'], ['second', 'second']), second]),
  ]) {
    assert.equal(check(t, input).code, 2, JSON.stringify(input));
  }
  const { code, result } = check(t, map([
    slice('first', ['one'], ['second']), slice('second', ['two'], ['first']),
  ]));
  assert.equal(code, 2);
  assert.match(result.reason, /cycle/);
});

test('Git checks catch both rename ends and export exact serial evidence', (t) => {
  const { repo, git } = fixture(t);
  // A newline would break path-list parsing if Git were not asked for NUL separators.
  const oldPath = 'old\nname.js';
  writeFileSync(join(repo, oldPath), 'rename me\n');
  git('add', '--', oldPath);
  git('commit', '-qm', 'base');
  const start = git('rev-parse', 'HEAD');
  const blob = git('rev-parse', `HEAD:${oldPath}`);
  git('mv', '--', oldPath, 'new.js');
  git('commit', '-qm', 'rename path');
  const tip = git('rev-parse', 'HEAD');
  const writer = { ...slice('rename', ['new.js']), start, tip };
  const args = ['--repo', repo, '--check-diff'];
  const rename = check(t, map([writer], start), ...args);
  assert.equal(rename.code, 2);
  assert.deepEqual(rename.result.outOfSlice, [{ id: 'rename', paths: [oldPath] }]);
  const sourceOnly = check(t, map([{ ...writer, paths: ['old*'] }], start), ...args);
  assert.equal(sourceOnly.code, 2);
  assert.deepEqual(sourceOnly.result.outOfSlice, [{ id: 'rename', paths: ['new.js'] }]);
  const ok = check(t, map([{ ...writer, paths: ['*.js'] }], start), ...args, '--export-isolation');
  assert.equal(ok.code, 0);
  assert.deepEqual(ok.result.isolation, { groups: [] });
  assert.equal(authorIsolation({ repo, roster: ok.result.isolation }).status, 'pass');
  const serial = check(t, map([
    { ...writer, paths: ['*.js'] },
    { ...slice('docs', ['docs/'], ['rename']), start: tip, tip },
  ], start), ...args, '--export-isolation');
  assert.equal(serial.code, 0);
  assert.deepEqual(serial.result.isolation, { groups: [] });

  for (const invalidWriter of [
    { ...writer, start: tip, tip: start }, { ...writer, tip: blob },
    { ...writer, tip: undefined }, { ...writer, tip: sha },
  ]) {
    assert.equal(check(t, map([invalidWriter], start), ...args).code, 2);
    assert.equal(check(t, map([invalidWriter], start), '--repo', repo, '--export-isolation').code, 2);
  }
});

test('a gitlink change is checked even when the submodule is configured to be ignored', (t) => {
  const { repo, git, verify } = fixture(t);
  git('commit', '--allow-empty', '-qm', 'first submodule commit');
  const first = git('rev-parse', 'HEAD');
  git('commit', '--allow-empty', '-qm', 'second submodule commit');
  const second = git('rev-parse', 'HEAD');
  writeFileSync(join(repo, '.gitmodules'), '[submodule "nested"]\n\tpath = nested\n\turl = ./nested\n\tignore = all\n');
  git('add', '.gitmodules');
  git('config', 'submodule.nested.ignore', 'all');
  git('update-index', '--add', '--cacheinfo', `160000,${first},nested`);
  git('commit', '-qm', 'add submodule');
  const start = git('rev-parse', 'HEAD');
  git('update-index', '--cacheinfo', `160000,${second},nested`);
  git('commit', '-qm', 'bump submodule');
  const rejected = verify(map([{ ...slice('other', ['allowed.txt']), start, tip: git('rev-parse', 'HEAD') }], start));
  assert.equal(rejected.code, 2);
  assert.deepEqual(rejected.result.outOfSlice, [{ id: 'other', paths: ['nested'] }]);
});

test('multi-dependency history rejects a non-mechanical intermediate merge', (t) => {
  const { repo, git, verify } = fixture(t);
  git('commit', '--allow-empty', '-qm', 'base');
  const base = git('rev-parse', 'HEAD');
  const roots = ['left', 'middle', 'right'].map(id => {
    git('checkout', '--quiet', '--detach', base);
    writeFileSync(join(repo, `${id}.txt`), `${id}\n`);
    git('add', '--', `${id}.txt`);
    git('commit', '-qm', `add ${id}`);
    return { ...slice(id, [`${id}.txt`]), start: base, tip: git('rev-parse', 'HEAD') };
  });
  const [left, middle, right] = roots;
  git('checkout', '--quiet', '--detach', left.tip);
  git('merge', '--quiet', '--no-edit', middle.tip);
  git('merge', '--quiet', '--no-edit', right.tip);
  const tree = git('rev-parse', 'HEAD^{tree}');

  git('checkout', '--quiet', '--detach', left.tip);
  git('merge', '--quiet', '--no-edit', '-s', 'ours', middle.tip);
  const edited = git('rev-parse', 'HEAD');
  git('merge', '--quiet', '--no-commit', right.tip);
  git('checkout', middle.tip, '--', 'middle.txt');
  git('commit', '-qm', 'restore missing dependency file');
  const start = git('rev-parse', 'HEAD');
  assert.equal(git('rev-parse', 'HEAD^{tree}'), tree);
  const work = { ...slice('work', ['work.txt'], roots.map(root => root.id)), start, tip: start };
  const rejected = verify(map([...roots, work], base));
  assert.equal(rejected.code, 2, JSON.stringify(rejected.result));
  assert.equal(rejected.result.status, 'fail');
  assert.match(rejected.result.reason, /start.*non-mechanical/);
  assert.ok(rejected.result.reason.includes(edited));
});

for (const kind of ['shallow', 'grafts', 'replace']) {
  test(`diff proof rejects ${kind} history`, (t) => {
    const { repo, git, verify } = fixture(t);
    git('commit', '--allow-empty', '-qm', 'base');
    const start = git('rev-parse', 'HEAD');
    git('commit', '--allow-empty', '-qm', 'tip');
    const tip = git('rev-parse', 'HEAD');
    if (kind === 'shallow') writeFileSync(join(repo, '.git', 'shallow'), start + '\n');
    if (kind === 'grafts') {
      mkdirSync(join(repo, '.git', 'info'), { recursive: true });
      writeFileSync(join(repo, '.git', 'info', 'grafts'), start + '\n');
    }
    if (kind === 'replace') git('replace', start, tip);
    const rejected = verify(map([{ ...slice('work', ['file']), start, tip }], start));
    assert.equal(rejected.code, 2);
    assert.match(rejected.result.reason, /shallow|graft|replace/);
  });
}

test('CLI help is available without a map and unknown options fail', () => {
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
  assert.equal(run('--help').status, 0);
  assert.match(run('--help').stdout, /--export-isolation/);
  assert.equal(run('--unknown').status, 2);
});
