import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { REPO, VALID_META, createSyncFixture } from './context-gh-fixture.js';

let fx;
beforeEach(() => { fx = createSyncFixture('axstack-s2-'); });
afterEach(() => { fx?.cleanup(); });

test('S2: a missing binding holds with a bind hint and zero gh calls', () => {
  fx.writeFakeGh();
  for (const args of [['sync', '--json'], ['sync', '--apply', '--json']]) {
    const res = fx.runCli(args);
    expect(res.code).toBe(2);
    expect(res.json.action).toBe('held');
    expect(res.json.gaps.join('\n')).toContain('axstack bind --context');
    expect(fx.loggedCalls()).toEqual([]);
    expect(existsSync(`${fx.home}/.config`)).toBe(false);
  }
});

test('S2: switched login, ID-only mismatch, owner mismatch, visibility or fork flip hold before fetch', () => {
  fx.writeBinding();
  const badMetas = [
    { ...VALID_META, id: 999 },
    { ...VALID_META, id: 999, owner: { id: 88 } },
    { ...VALID_META, owner: { id: 88 } },
    { ...VALID_META, private: false },
    { ...VALID_META, fork: true },
  ];
  for (const meta of badMetas) {
    fx.clearLog();
    fx.writeFakeGh({ meta });
    const res = fx.runCli(['sync', '--apply', '--json']);
    expect(res.code).toBe(2);
    expect(res.json.action).toBe('held');
    expect(fx.loggedCalls()).toEqual([['api', `repos/${REPO.fullName}`]]);
    expect(existsSync(`${fx.home}/.config`)).toBe(false);
  }
});

test('S2: binding is re-verified immediately before commit, tree and every blob read', () => {
  fx.writeBinding();
  const { tree } = fx.commitTree({
    'core.md': 'Core policy.\n',
    'modules/ops.md': '---\nwhen: Ops\n---\nOps body.\n',
  });
  const coreSha = fx.git(fx.bare, 'rev-parse', `${tree}:core.md`);
  const modSha = fx.git(fx.bare, 'rev-parse', `${tree}:modules/ops.md`);
  const verify = ['api', `repos/${REPO.fullName}`];
  const fullSeq = [
    verify, ['api', `repos/${REPO.fullName}/commits/main`],
    verify, ['api', `repos/${REPO.fullName}/git/trees/${tree}?recursive=1`],
    verify, ['api', `repos/${REPO.fullName}/git/blobs/${coreSha}`],
    verify, ['api', `repos/${REPO.fullName}/git/blobs/${modSha}`],
  ];

  const flips = [
    [1, { ...VALID_META, id: 999 }, fullSeq.slice(0, 3)],
    [2, { ...VALID_META, private: false }, fullSeq.slice(0, 5)],
    [3, { ...VALID_META, fork: true }, fullSeq.slice(0, 7)],
  ];
  for (const [failVerifyAfter, badMeta, expectedCalls] of flips) {
    fx.clearLog();
    fx.writeFakeGh({ failVerifyAfter, badMeta });
    const res = fx.runCli(['sync', '--apply', '--json']);
    expect(res.code).toBe(2);
    expect(res.json.action).toBe('held');
    expect(fx.loggedCalls()).toEqual(expectedCalls);
    expect(existsSync(`${fx.home}/.config`)).toBe(false);
  }

  fx.clearLog();
  fx.writeFakeGh();
  const ok = fx.runCli(['sync', '--apply', '--json']);
  expect(ok.code).toBe(0);
  expect(ok.json.action).toBe('applied');
  expect(fx.loggedCalls()).toEqual(fullSeq);
});
