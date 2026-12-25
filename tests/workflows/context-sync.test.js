import { expect, test } from 'bun:test';
import {
  activeQueries, busyRuns, classify, nextStep, pauseDetail, pauseMessage, summarize,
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

test('the durable summary keeps only status, revision and a gap count', () => {
  const summary = summarize(classify(held(['Differs from target: secret/path.md', 'a gap'])));
  expect(summary).toEqual({ status: 'hold', revision: sha, gapCount: 2 });
  expect(summarize(classify(ok('applied')))).toEqual({ status: 'ok', revision: sha, gapCount: 0 });
});

test('a rate limit refusal stays named in the durable summary and the pause detail', () => {
  for (const cause of [
    'GitHub API rate limit reached; resets at 2026-12-25T17:00:00.000Z',
    'GitHub API rate limit reached; reset time unknown',
  ]) {
    const summary = summarize(classify(held([cause], null)));
    expect(summary).toEqual({ status: 'hold', revision: null, gapCount: 1, cause });
    expect(pauseDetail(summary)).toBe(`${pauseMessage}. Last cause: ${cause}`);
  }
  // Only the exact fixed text passes, because any other gap can hold private paths or secrets.
  for (const gap of [
    'GitHub API rate limit reached; resets at ghp_secret',
    'GitHub API rate limit reached; reset time unknown ghp_secret',
    'x GitHub API rate limit reached; reset time unknown',
    'GitHub API rate limit reached; reset time unknown\n',
  ]) {
    const summary = summarize(classify(held([gap])));
    expect(summary).toEqual({ status: 'hold', revision: sha, gapCount: 1 });
    expect(pauseDetail(summary)).toBe(pauseMessage);
  }
});

// Thread the stored flag through consecutive runs as the workflow store does.
const replay = (...results) => {
  let heldOnce = false;
  return results.map((result) => {
    const next = nextStep(heldOnce, summarize(classify(result)));
    heldOnce = next.heldOnce;
    return next.action;
  });
};
const hold = held(['Local sources differ from the last sync and target']);
const timeout = { exitCode: null, timedOut: true, stdout: '' };
const ghFailure = held(['Cannot resolve the bound context repository and revision'], null);

test('a one-off failure followed by ok never pauses', () => {
  expect(replay(hold, ok('applied'), hold, ok('unchanged'), ok('applied'))).toEqual(['seen', 'clear', 'seen', 'clear', 'quiet']);
});

test('any two consecutive failures pause whatever their gaps and a cancel without a fix pauses again', () => {
  expect(replay(timeout, hold, timeout)).toEqual(['seen', 'pause', 'pause']);
  expect(replay(hold, held(['other gap']))).toEqual(['seen', 'pause']);
  expect(replay(held(['g']), held(['g'], 'b'.repeat(40)))).toEqual(['seen', 'pause']);
  expect(replay(timeout, ghFailure)).toEqual(['seen', 'pause']);
});

test('a resumed run that now passes clears the stored flag', () => {
  expect(replay(hold, hold, ok('applied'), hold)).toEqual(['seen', 'pause', 'clear', 'seen']);
  expect(nextStep(true, summarize(classify(ok('applied'))))).toEqual({ action: 'clear', heldOnce: false });
});

// T3 applies filters before capping a run list at its newest 500 rows.
function fakeRuns(rows) {
  return ({ workflow, status, limit = 500 }) => rows
    .filter((row) => row.workflow === workflow && (!status || row.status === status))
    .slice(0, Math.min(limit, 500));
}

test('an old active run hidden behind 500 newer rows still makes the tick busy', () => {
  const workflow = 'axstack-context-sync';
  const self = { id: 'self', workflow, status: 'running' };
  const newer = Array.from({ length: 501 }, (_, index) => ({ id: 'done-' + index, workflow, status: 'completed' }));
  for (const status of ['running', 'waiting', 'paused']) {
    const runs = fakeRuns([self, ...newer, { id: 'old', workflow, status }]);
    expect(runs({ workflow }).some((row) => row.id === 'old')).toBe(false);
    expect(busyRuns(activeQueries(workflow).map(runs), 'self')).toBe(true);
  }
  expect(activeQueries(workflow)).toEqual(['running', 'waiting', 'paused'].map((status) => ({ workflow, status, limit: 2 })));
  const quiet = fakeRuns([self, ...newer]);
  expect(busyRuns(activeQueries(workflow).map(quiet), 'self')).toBe(false);
});

test('the pause message is fixed and names only the local commands', () => {
  expect(pauseMessage).toContain('two consecutive runs');
  expect(pauseMessage).not.toContain('same gaps');
  expect(pauseMessage).toContain('axstack context doctor --json');
  expect(pauseMessage).toContain('axstack context sync --json');
  expect(pauseMessage).toMatch(/resume or cancel/);
  expect(pauseMessage).not.toMatch(/\/|recover|restore|install|bind|push/);
});
