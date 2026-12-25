import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runContext, runContextSync } from '../../src/context.js';
import { PROFILE } from '../../src/context-files.js';
import { SOURCE_STATE } from '../../src/context-journal.js';
import { MANIFEST } from '../../src/context-state.js';
import { contextGhFixture } from './context-gh-fixture.js';
import { makeTempRoot } from './helpers.js';

let home;
beforeEach(() => {
  home = makeTempRoot();
  mkdirSync(`${home}/.config/axstack/context`, { recursive: true });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function apply(core, verb = 'install', env = {}) {
  writeFileSync(`${home}/.config/axstack/context/core.md`, core);
  const cli = `${import.meta.dir}/../../bin/axstack.js`;
  const result = Bun.spawnSync([process.execPath, cli, 'context', verb, '--apply', '--json'], {
    env: { HOME: home, ...env },
  });
  return JSON.parse(result.stdout.toString());
}

function snapshot() {
  const paths = ['.claude/CLAUDE.md', '.codex/AGENTS.md', '.config/opencode/AGENTS.md', '.gemini/GEMINI.md'];
  return paths.map((path) => readFileSync(`${home}/${path}`, 'utf8'));
}

test('global includes 16 wrapper tokens and preserves all outputs and restore point on overflow', () => {
  expect(apply('original').action).toBe('applied');
  const original = snapshot();
  const fit = ' a'.repeat(5984);
  expect(apply(fit).action).toBe('applied');
  const accepted = snapshot();
  const over = apply(`${fit} a`);
  expect(over.action).toBe('held');
  expect(over.gaps.join(' ')).toMatch(/global.*6001.*6000/);
  expect(snapshot()).toEqual(accepted);
  expect(apply(fit, 'restore').action).toBe('applied');
  expect(snapshot()).toEqual(original);
});

test('a tighter provider token limit holds installation', () => {
  const plan = apply(' a'.repeat(85), 'install', { AXSTACK_CONTEXT_TOKEN_LIMIT: '100' });
  expect(plan.gaps.join(' ')).toMatch(/global.*101.*100/);
});

test('sync holds oversized revisions before publishing sources or state', () => {
  const sources = new Map([['core.md', 'original']]);
  const remote = contextGhFixture(home, sources);
  writeFileSync(`${home}/${PROFILE}/core.md`, 'original', { mode: 0o600 });
  const sync = () => runContextSync({ home, run: remote.run, apply: true });
  expect(sync().action).toBe('applied');
  const files = () => [
    ...snapshot(),
    ...[SOURCE_STATE, MANIFEST, `${PROFILE}/core.md`].map((path) => readFileSync(`${home}/${path}`, 'utf8')),
  ];
  const before = files();
  remote.addRevision('b'.repeat(40), new Map([['core.md', ' a'.repeat(5985)]]), { main: true });
  const result = sync();
  expect(result.action).toBe('held');
  expect(result.gaps.join(' ')).toMatch(/global.*6001.*6000/);
  expect(files()).toEqual(before);
});

test('stale approved input rolls back the transaction', () => {
  expect(apply('original').action).toBe('applied');
  const before = snapshot();
  const path = `${home}/${PROFILE}/core.md`;
  writeFileSync(path, 'candidate');
  const plan = runContext(home, 'install', true, () => writeFileSync(path, 'concurrent change'));
  expect(plan.action).toBe('held');
  expect(snapshot()).toEqual(before);
});

test('unavailable offline counter blocks new content but allows restore', () => {
  expect(apply('original').action).toBe('applied');
  const original = snapshot();
  expect(apply('accepted').action).toBe('applied');
  const accepted = snapshot();
  writeFileSync(`${home}/${PROFILE}/core.md`, 'candidate');
  const preload = `${home}/preload.js`;
  writeFileSync(preload, 'Bun.zstdDecompressSync = undefined;');
  function withoutCounter(verb) {
    const cli = `${import.meta.dir}/../../bin/axstack.js`;
    const result = Bun.spawnSync([process.execPath, '--preload', preload, cli, 'context', verb, '--apply', '--json'], {
      env: { HOME: home },
    });
    return JSON.parse(result.stdout.toString());
  }
  const plan = withoutCounter('install');
  expect(plan.action).toBe('held');
  expect(plan.gaps.join(' ')).toMatch(/global.*unavailable.*6000/);
  expect(snapshot()).toEqual(accepted);
  expect(withoutCounter('restore').action).toBe('applied');
  expect(snapshot()).toEqual(original);
});
