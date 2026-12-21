import { expect, test } from 'bun:test';
import {
  activity, classify, holdKey, nextStep, pauseMessage, summarize,
} from '../../skills/axstack/workflows/context-sync.mjs';

const sha = 'a'.repeat(40);
const ok = (action) => ({ exitCode: 0, timedOut: false, stdout: JSON.stringify({ action, revision: sha, gaps: [] }) });
const held = (gaps, revision = sha) => ({
  exitCode: 2, timedOut: false, stdout: JSON.stringify({ action: 'held', revision, gaps }),
});

test('applied and unchanged syncs are ok and every other result holds', () => {
  for (const action of ['applied', 'unchanged']) expect(classify(ok(action))).toEqual({ status: 'ok', revision: sha, gaps: [] });
  const holds = [
    held(['Local sources differ from the last sync and target']),
    { exitCode: 0, timedOut: false, stdout: 'not json' },
    { exitCode: 1, timedOut: false, stdout: JSON.stringify({ action: 'applied', revision: sha, gaps: [] }) },
    { exitCode: null, timedOut: true, stdout: '' },
    { exitCode: null, timedOut: false, stdout: '' },
    ok('preview'),
    { exitCode: 0, timedOut: false, stdout: JSON.stringify({ action: 'applied', revision: sha, gaps: ['late gap'] }) },
    { exitCode: 0, timedOut: false, stdout: JSON.stringify({ action: 'applied', revision: 'main', gaps: [] }) },
    { exitCode: 2, timedOut: false, stdout: JSON.stringify({ action: 'held', revision: null, gaps: 'x' }) },
  ];
  for (const result of holds) {
    const observation = classify(result);
    expect(observation.status).toBe('hold');
    expect(observation.gaps.length).toBeGreaterThan(0);
  }
});

test('the durable summary keeps only status, revision, key and a gap count', () => {
  const summary = summarize(classify(held(['Differs from target: secret/path.md', 'a gap'])));
  expect(summary).toEqual({ status: 'hold', revision: sha, key: holdKey(classify(held(['a gap', 'Differs from target: secret/path.md']))), gapCount: 2 });
  expect(JSON.stringify(summary)).not.toContain('secret/path.md');
  expect(summarize(classify(ok('applied')))).toEqual({ status: 'ok', revision: sha, key: null, gapCount: 0 });
});

test('the hold key covers revision and sorted gaps only', () => {
  const key = holdKey(classify(held(['b gap', 'a gap'])));
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(holdKey(classify(held(['a gap', 'b gap'], 'b'.repeat(40))))).not.toBe(key);
  expect(holdKey(classify(held(['a gap', 'c gap'])))).not.toBe(key);
});

// Thread the stored key through consecutive runs as the workflow store does.
const replay = (...results) => {
  let seen = null;
  return results.map((result) => {
    const next = nextStep(seen, summarize(classify(result)));
    seen = next.seen;
    return next.action;
  });
};
const hold = held(['Local sources differ from the last sync and target']);

test('a one-off hold followed by ok never pauses', () => {
  expect(replay(hold, ok('applied'), hold, ok('unchanged'), ok('applied'))).toEqual(['seen', 'clear', 'seen', 'clear', 'quiet']);
  expect(replay(hold, held(['other gap']), hold)).toEqual(['seen', 'seen', 'seen']);
});

test('the same hold key on two runs pauses and keeps pausing until sync passes', () => {
  // A cancelled pause leaves the key stored, so the next tick with the same key pauses again.
  expect(replay(hold, hold, hold)).toEqual(['seen', 'pause', 'pause']);
  const timeout = { exitCode: null, timedOut: true, stdout: '' };
  expect(replay(timeout, timeout)).toEqual(['seen', 'pause']);
});

test('a resumed run that now passes clears the stored key', () => {
  expect(replay(hold, hold, ok('applied'), hold)).toEqual(['seen', 'pause', 'clear', 'seen']);
  expect(nextStep(summarize(classify(hold)).key, summarize(classify(ok('applied'))))).toEqual({ action: 'clear', seen: null });
});

test('any running, waiting or paused earlier run makes the tick skip', () => {
  const me = { id: 'me', status: 'running' };
  expect(activity([me], 'me')).toBe(false);
  expect(activity([me, { id: 'old', status: 'completed' }, { id: 'gone', status: 'cancelled' }], 'me')).toBe(false);
  for (const status of ['running', 'waiting', 'paused']) expect(activity([me, { id: 'old', status }], 'me')).toBe(true);
});

test('the pause message is fixed and names only the local commands', () => {
  expect(pauseMessage).toContain('axstack context doctor --json');
  expect(pauseMessage).toContain('axstack context sync --json');
  expect(pauseMessage).toMatch(/resume or cancel/);
  expect(pauseMessage).not.toMatch(/\/|recover|restore|install|bind|push/);
});
