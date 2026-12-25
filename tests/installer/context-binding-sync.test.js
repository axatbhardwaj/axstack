import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { runContextSync } from '../../src/context.js';
import { PROFILE } from '../../src/context-files.js';
import {
  contextGhFixture, contextRecord, coreText,
  writeContextBinding,
} from './context-gh-fixture.js';
import { makeTempRoot } from './helpers.js';

const next = 'a'.repeat(40);
const repo = `repos/${contextRecord.fullName}`;
const core = new Map([['core.md', coreText]]);
let root;

function setup(name, sources = core) {
  const home = `${root}/${name}`;
  mkdirSync(`${home}/${PROFILE}`, { recursive: true, mode: 0o700 });
  const remote = contextGhFixture(home, sources);
  for (const [path, text] of sources) {
    const target = `${home}/${PROFILE}/${path}`;
    mkdirSync(target.slice(0, target.lastIndexOf('/')), {
      recursive: true, mode: 0o700,
    });
    writeFileSync(target, text, { mode: 0o600 });
  }
  return { home, remote };
}

beforeEach(() => { root = makeTempRoot(); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('recorded source identity includes repository and owner IDs', () => {
  const { home, remote } = setup('fixture');
  const { run } = remote;
  const sync = () => runContextSync({ home, run, apply: true });
  expect(sync().action).toBe('applied');
  const moved = { ...contextRecord, ownerId: contextRecord.ownerId + 1 };
  writeContextBinding(home, moved);
  remote.replies.get(repo).owner.id = moved.ownerId;
  expect(sync()).toMatchObject({
    action: 'held', gaps: ['The bound repository differs from the recorded source'],
  });
});

test('binding identity drift holds before reading a revision', () => {
  const { home, remote } = setup('fixture');
  for (const change of [{ id: 400 }, { private: false }, { fork: true }]) {
    const good = remote.replies.get(repo);
    remote.replies.set(repo, { ...good, ...change });
    remote.requests.length = 0;
    expect(runContextSync({ home, run: remote.run, apply: true }).action).toBe('held');
    expect(remote.requests.map(args => args[2])).toEqual([repo]);
    remote.replies.set(repo, good);
  }
});

test('sync holds a wrong revision response or a missing tree, without leaking the response', () => {
  const { home, remote } = setup('fixture');
  const { run } = remote;
  const endpoint = `${repo}/commits/${next}`;
  remote.replies.set(endpoint, remote.commit);
  expect(runContextSync({ home, run, revision: next }).action).toBe('held');
  const tree = `${repo}/git/trees/${remote.commit.commit.tree.sha}`;
  // Sync asks only for a tree that the local files do not already prove.
  writeFileSync(`${home}/${PROFILE}/core.md`, 'Other rules.\n');
  for (const replacement of [
    { ...remote.replies.get(tree), truncated: true },
    { ...remote.replies.get(tree), tree: [] },
    { ...remote.replies.get(tree), tree: [{ path: 'fixture-secret-payload' }] },
  ]) {
    remote.replies.set(tree, replacement);
    const result = runContextSync({ home, run, apply: true });
    expect(result).toMatchObject({
      action: 'held', destinations: [], gaps: ['Cannot verify the complete context source tree'],
    });
    expect(JSON.stringify(result)).not.toContain('fixture-secret-payload');
  }
});
