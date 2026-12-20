import { afterEach, expect, test } from 'bun:test';
import {
  chmodSync, chownSync, lstatSync, mkdirSync, rmSync, symlinkSync,
  writeFileSync,
} from 'node:fs';
import { runContext } from '../../src/context.js';
import {
  assertCrashCoverage, changedSnapshotPaths, snapshotTree,
} from './context-crash-driver.js';
import { makeTempRoot } from './helpers.js';

const fixtures = [];
function makeHome() {
  const home = makeTempRoot('axstack-crash-observation-');
  fixtures.push(home);
  return home;
}

afterEach(() => {
  for (const home of fixtures.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

function put(home, path, bytes) {
  const parent = path.split('/').slice(0, -1).join('/');
  if (parent) {
    mkdirSync(`${home}/${parent}`, { recursive: true, mode: 0o700 });
  }
  writeFileSync(`${home}/${path}`, bytes, { mode: 0o600 });
}

test('compares bytes, permissions and empty directory presence', () => {
  const home = makeHome();
  put(home, 'binary', Uint8Array.of(0xff, 0x00));
  put(home, 'mode', 'unchanged');
  mkdirSync(`${home}/metadata`, { mode: 0o700 });
  chmodSync(`${home}/metadata`, 0o700);
  const before = snapshotTree(home);
  expect(before.get('binary')).toEqual({
    kind: 'file', mode: lstatSync(`${home}/binary`).mode & 0o7777,
    gid: lstatSync(`${home}/binary`).gid, bytes: 'ff00',
  });
  expect(before.has('empty')).toBeFalse();

  put(home, 'binary', Uint8Array.of(0xfe, 0x00));
  chmodSync(`${home}/mode`, 0o640);
  chmodSync(`${home}/metadata`, 0o750);
  mkdirSync(`${home}/empty`, { mode: 0o700 });
  const after = snapshotTree(home);
  expect(after.get('empty')).toEqual({
    kind: 'directory', mode: lstatSync(`${home}/empty`).mode & 0o7777,
    gid: lstatSync(`${home}/empty`).gid,
  });
  expect(changedSnapshotPaths(before, after)).toEqual([
    'binary', 'empty', 'metadata', 'mode',
  ]);
  expect(changedSnapshotPaths(after, before)).toEqual(
    changedSnapshotPaths(before, after),
  );
  expect(changedSnapshotPaths(after, snapshotTree(home))).toEqual([]);
});

const groups = process.getgroups();
const alternateGroup = groups.find(gid => gid !== process.getegid());
test.skipIf(alternateGroup === undefined)(
  'detects group-only changes on files and directories', () => {
    const home = makeHome();
    put(home, 'directory/file', 'unchanged');
    const before = snapshotTree(home);
    for (const path of ['directory', 'directory/file']) {
      chownSync(`${home}/${path}`, process.geteuid(), alternateGroup);
    }
    const after = snapshotTree(home);
    for (const path of ['directory', 'directory/file']) {
      expect(after.get(path)).toEqual({
        ...before.get(path), gid: alternateGroup,
      });
    }
    expect(changedSnapshotPaths(before, after)).toEqual([
      'directory', 'directory/file',
    ]);
  },
);

test('reports residual writer locks and temporary files', () => {
  const home = makeHome();
  const state = '.local/state/axstack/context';
  const temp = '.claude/.axstack-fixture-stage';
  mkdirSync(`${home}/${state}`, { recursive: true });
  put(home, '.claude/CLAUDE.md', 'unchanged');
  const clean = snapshotTree(home);
  mkdirSync(`${home}/${state}/writer`);
  put(home, temp, 'partial write');
  expect(changedSnapshotPaths(clean, snapshotTree(home))).toEqual([
    temp, `${state}/writer`,
  ]);
});

test('records symlinks without following them', () => {
  const home = makeHome();
  symlinkSync('missing-target', `${home}/alias`);
  const before = snapshotTree(home);
  rmSync(`${home}/alias`);
  symlinkSync('different-target', `${home}/alias`);
  const after = snapshotTree(home);
  expect(before.get('alias').kind).toBe('link');
  expect(changedSnapshotPaths(before, after)).toEqual(['alias']);
});

test('observes mixed images during a real context install', () => {
  const first = '.claude/CLAUDE.md';
  const second = '.codex/AGENTS.md';
  function prepare(home) {
    put(home, '.config/axstack/context/core.md', 'fixture rules');
    put(home, first, 'original Claude text');
    put(home, second, 'original Codex text');
  }
  const home = makeHome();
  const reference = makeHome();
  prepare(home);
  prepare(reference);
  const before = snapshotTree(home);
  expect(runContext(reference, 'install', true).action).toBe('applied');
  const after = snapshotTree(reference);
  expect(changedSnapshotPaths(before, after)).toEqual(
    expect.arrayContaining([first, second]),
  );

  let observed;
  const result = runContext(home, 'install', true, path => {
    if (path !== first) return;
    observed = snapshotTree(home);
    throw new Error('Fixture stops after the first destination write');
  });
  expect(result.action).toBe('held');
  expect(observed.get(first)).toEqual(after.get(first));
  expect(observed.get(second)).toEqual(before.get(second));
  expect(changedSnapshotPaths(before, observed)).toContain(first);
  expect(changedSnapshotPaths(after, observed)).toContain(second);
});

const planned = [
  { id: 'apply', operations: [
    { id: 'open stage', category: 'stage' },
    { id: 'open backup stage', category: 'stage' },
    { id: 'publish stage', category: 'rename' },
  ] },
  { id: 'rollback', operations: [
    { id: 'remove stage', category: 'remove' },
  ] },
];
const categories = ['stage', 'rename', 'remove'];

test('accepts exact coverage in any completion order', () => {
  const [apply, rollback] = planned;
  const completed = [
    rollback, { ...apply, operations: apply.operations.toReversed() },
  ];
  expect(() =>
    assertCrashCoverage(planned, completed, categories),
  ).not.toThrow();
});

test('rejects missing, duplicate and unexpected shards', () => {
  const [, rollback] = planned;
  expect(() =>
    assertCrashCoverage(planned, [rollback, rollback], categories),
  ).toThrow('Duplicate completed shard rollback');
  expect(() => assertCrashCoverage(planned, [rollback], categories))
    .toThrow('Missing shard apply');
  const unexpected = {
    id: 'foreign shard', operations: rollback.operations,
  };
  expect(() => assertCrashCoverage(
    planned, [...planned, unexpected], categories,
  )).toThrow('Unexpected shard foreign shard');
});

test('rejects missing, duplicate and unexpected operations', () => {
  const [apply, rollback] = planned;
  const [open, backup, publish] = apply.operations;
  const report = operations => [{ ...apply, operations }, rollback];
  const duplicated = report([open, open, publish]);
  expect(() =>
    assertCrashCoverage(planned, duplicated, categories),
  ).toThrow('Duplicate completed operation open stage in shard apply');
  expect(() =>
    assertCrashCoverage(planned, report([open, backup]), categories),
  ).toThrow('Missing operation publish stage in shard apply');
  const unexpected = { ...publish, id: 'foreign operation' };
  expect(() => assertCrashCoverage(
    planned, report([...apply.operations, unexpected]), categories,
  )).toThrow('Unexpected operation foreign operation in shard apply');
});

test('rejects a changed category for a completed operation', () => {
  const [apply, rollback] = planned;
  const [open, backup, publish] = apply.operations;
  const miscategorized = { ...publish, category: 'stage' };
  const completed = {
    ...apply, operations: [open, backup, miscategorized],
  };
  expect(() => assertCrashCoverage(
    planned, [completed, rollback], categories,
  )).toThrow('Expected rename for operation publish stage');
});

test('requires independently named categories in the run', () => {
  const [apply] = planned;
  expect(() => assertCrashCoverage([apply], [apply], categories))
    .toThrow('Missing operation category remove');
  expect(() => assertCrashCoverage([], [], categories))
    .toThrow('Crash coverage plan has no shards');
});
