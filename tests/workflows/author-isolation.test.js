import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { authorIsolation, HELP } from '../../skills/axstack/scripts/author-isolation.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';

const owned = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/author-isolation-`);
const repo = `${owned}/repo`;
const env = { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` };
const p = ' old\tname\n';
const q = 'new name\nwith\ttabs';
let base, edit, revert, other, rename, oldPath, newPath, merge, clean;

function git(...args) {
  return gitWithEnv(env, ...args);
}

function gitWithEnv(env, ...args) {
  const run = Bun.spawnSync(gitArgv('-C', repo, ...args), { env });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().trim();
}

function commit(path, content) {
  if (path) writeFileSync(`${repo}/${path}`, content);
  git('add', '-A');
  git('commit', '-qm', content);
  return git('rev-parse', 'HEAD');
}

function branch(path, content) {
  git('checkout', '--detach', '-q', base);
  return commit(path, content);
}

beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'test@example.test');
  writeFileSync(`${repo}/${p}`, 'original');
  base = commit('x', 'initial');
  edit = commit('x', 'edited');
  revert = commit('x', 'initial');
  other = branch('x', 'other edit');
  oldPath = branch(p, 'change source');
  newPath = branch(q, 'add destination');
  git('checkout', '--detach', '-q', base);
  renameSync(`${repo}/${p}`, `${repo}/${q}`);
  rename = commit(null, 'rename');
  // Only the merge itself introduces x changes relative to both parents.
  merge = git('commit-tree', `${edit}^{tree}`, '-p', oldPath, '-p', newPath, '-m', 'merge');
  git('checkout', '--detach', '-q', oldPath);
  git('merge', '-q', '--no-edit', newPath);
  clean = git('rev-parse', 'HEAD');
  git('config', 'core.bare', 'true');
});

afterAll(() => rmSync(owned, { recursive: true, force: true }));

function group(...tips) {
  return { complete: true, writers: tips.map((tip, i) => ({ id: String(i), start: base, tip })) };
}

function check(...groups) {
  return authorIsolation({ repo, roster: { groups } });
}

test('reverted edits retain both commits and overlap beats an unknown group', () => {
  const result = check(null, group(revert, other));
  expect(result.status).toBe('fail');
  const [hit] = result.evidence.overlaps;
  expect(hit.group).toBe(1);
  expect(hit.path).toBe('x');
  expect(hit.writers.map(writer => writer.id)).toEqual(['0', '1']);
  expect(hit.writers[0].commits.sort()).toEqual([edit, revert].sort());
  expect(hit.writers[1].commits).toEqual([other]);
});

for (const path of [p, q]) {
  test(`rename counts ${JSON.stringify(path)} byte for byte`, () => {
    const result = check(group(rename, path === p ? oldPath : newPath));
    expect(result.status).toBe('fail');
    expect(result.evidence.overlaps.map(hit => hit.path)).toEqual([path]);
  });
}

test('disjoint writers pass even when separate groups share paths', () => {
  expect(check(group(edit, oldPath), group(other, newPath)).status).toBe('pass');
});

test('merges count only paths they change against every parent', () => {
  expect(check(group(clean, edit)).status).toBe('pass');
  expect(check(group(clean, rename)).evidence.overlaps.map(hit => hit.path).sort()).toEqual([p, q]);
  const evil = check(group(merge, edit));
  expect(evil.status).toBe('fail');
  expect(evil.evidence.overlaps.map(hit => [hit.path, hit.writers[0].commits])).toEqual([['x', [merge]]]);
});

// Trees hold x, z and y. S is the writers' start; D branches before it.
function graph(step = 1) {
  const blob = value => {
    const run = Bun.spawnSync(gitArgv('-C', repo, 'hash-object', '-w', '--stdin'), { env, stdin: Buffer.from(value) });
    return run.stdout.toString().trim();
  };
  const tree = (x, z, y) => {
    const rows = [['x', x], ['y', y], ['z', z]].map(([name, v]) => `100644 blob ${blob(v)}\t${name}\n`).join('');
    const run = Bun.spawnSync(gitArgv('-C', repo, 'mktree'), { env, stdin: Buffer.from(rows) });
    return run.stdout.toString().trim();
  };
  let timestamp = 1700000000;
  const node = (t, ...parents) => {
    timestamp += step;
    const date = `@${timestamp} +0000`;
    return gitWithEnv({ ...env, GIT_COMMITTER_DATE: date, GIT_AUTHOR_DATE: date },
      'commit-tree', t, ...parents.flatMap(p => ['-p', p]), '-m', 'graph');
  };
  const R = node(tree('0', '0', '0'));
  const S = node(tree('1', '1', '0'), R);
  const D = node(tree('0', '0', '1'), R);
  const M = node(tree('0', '1', '1'), D, S);
  const edit = file => node(tree(...['x', 'z', 'y'].map((name, i) => name === file ? '2' : ['1', '1', '0'][i])), S);
  const T = node(tree('1', '1', '1'), S, M);
  // Both M and its child T enter the walk together, so date order can visit M first.
  const U = node(tree('1', '1', '1'), T, M);
  return { R, S, D, M, T, U, ours: node(tree('0', '0', '0'), R, S),
    caseB: node(tree('0', '1', '1'), S, D), clean: node(tree('1', '1', '1'), S, D), edit };
}

function pair(start, tip, other) {
  return check({ complete: true, writers: [{ id: '0', start, tip }, { id: '1', start, tip: other }] });
}

test('merges that keep a pre-start version still count paths changed since start', () => {
  const g = graph();
  for (const tip of [g.ours, g.caseB]) expect(pair(g.S, tip, g.edit('x')).status).toBe('fail');
  expect(pair(g.S.toUpperCase(), g.caseB, g.edit('x')).status).toBe('fail');
  const undone = pair(g.S, g.T, g.edit('x'));
  expect(undone.status).toBe('fail');
  expect(undone.evidence.overlaps[0].writers[0].commits.sort()).toEqual([g.M, g.T].sort());
  expect(pair(g.S, g.T, g.edit('z')).status).toBe('pass');
  expect(pair(g.S, g.clean, g.edit('x')).status).toBe('pass');
  expect(pair(g.S, g.clean, g.edit('y')).status).toBe('fail');
});

for (const step of [1, -1]) {
  test(`start-line merge evidence survives ${step > 0 ? 'forward' : 'backward'} clocks`, () => {
    const g = graph(step);
    const result = pair(g.S, g.U, g.edit('x'));
    expect(result.status).toBe('fail');
    expect(result.evidence.overlaps[0].writers[0].commits.sort()).toEqual([g.M, g.T, g.U].sort());
    expect(pair(g.S, g.U, g.edit('z')).status).toBe('pass');
  });
}

test('serial work passes explicitly', () => {
  expect(check()).toMatchObject({ status: 'pass', evidence: { reason: 'serial work only' } });
});

test('missing rosters hold', () => {
  for (const roster of [undefined, null, [], { groups: 1 }]) {
    expect(authorIsolation({ repo, roster })).toMatchObject({
      status: 'unknown', evidence: { reason: 'missing roster' },
    });
  }
});

test('incomplete groups and invalid writer ranges hold', () => {
  const pair = group(edit, oldPath);
  const [a, b] = pair.writers;
  const invalid = [null, { ...pair, complete: false }, group(edit), group(), {},
    ...[null, { id: ' ' }, { id: a.id }, { start: '' }, { tip: null }, { tip: 'HEAD' },
      { tip: edit.slice(0, 10) }, { tip: 'f'.repeat(40) }, { start: edit },
      { tip: git('rev-parse', 'HEAD^{tree}') }]
      .map(change => ({ ...pair, writers: [a, change && { ...b, ...change }] }))];
  for (const item of invalid) {
    expect(check(item), JSON.stringify(item)).toMatchObject({
      status: 'unknown', evidence: { reason: 'incomplete roster' },
    });
  }
});

test('known overlap within an incomplete group still fails', () => {
  expect(check({ ...group(edit, other, 'invalid'), complete: false }).status).toBe('fail');
});

test('help identifies roster fields and outcomes in eight lines or fewer', () => {
  for (const word of ['isolation', 'groups', 'complete', 'writers', 'id', 'start', 'tip', 'pass', 'fail', 'unknown']) {
    expect(HELP).toContain(word);
  }
  expect(HELP.split('\n').length).toBeLessThanOrEqual(8);
});

test('distinct non-UTF-8 paths hold without proving an overlap', () => {
  const blob = git('rev-parse', base + ':x');
  const original = Bun.spawnSync(gitArgv('-C', repo, 'ls-tree', '-z', base), { env });
  expect(original.exitCode).toBe(0);
  const tips = [0xfe, 0xff].map(byte => {
    const stdin = Buffer.concat([original.stdout, Buffer.from(`100644 blob ${blob}\t`), Buffer.from([byte, 0])]);
    const run = Bun.spawnSync(gitArgv('-C', repo, 'mktree', '-z'), { env, stdin });
    expect(run.exitCode, run.stderr.toString()).toBe(0);
    return git('commit-tree', run.stdout.toString().trim(), '-p', base, '-m', 'raw path');
  });
  expect(check(group(...tips))).toEqual({
    status: 'unknown', evidence: { reason: 'incomplete roster', incomplete: [0] },
  });
});
