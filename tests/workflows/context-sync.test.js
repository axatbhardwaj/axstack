import { expect, test } from 'bun:test';
import {
  acknowledge, activity, agentTimeout, agentTimeoutMs, classify, holdKey, intervalMs, nextStep, seatMatches,
  summarize, syncTimeoutMs, wakeBrief,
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
  expect(classify(held(['b', 'a'], null))).toEqual({ status: 'hold', revision: null, gaps: ['b', 'a'] });
});

// Thread the stored state through consecutive runs as the workflow does.
// Each step is [result, { busy, acknowledged }] and only an acknowledged wake records `reported`.
const replay = (...steps) => {
  let state = null;
  return steps.map(([result, { busy = false, acknowledged = false } = {}]) => {
    const summary = summarize(classify(result));
    const next = nextStep(state, summary, busy);
    state = next.state;
    if (next.action === 'wake' && acknowledged) state = acknowledge(state, summary.key);
    return next.action;
  });
};
const acked = { acknowledged: true };

test('the durable summary keeps only status, revision, key and a gap count', () => {
  const summary = summarize(classify(held(['b gap', 'a gap'])));
  expect(summary).toEqual({ status: 'hold', revision: sha, key: holdKey(classify(held(['a gap', 'b gap']))), gapCount: 2 });
  expect(summarize(classify(ok('applied')))).toEqual({ status: 'ok', revision: sha, key: null, gapCount: 0 });
});

test('the hold key covers revision and sorted gaps only', () => {
  const key = holdKey(classify(held(['b gap', 'a gap'])));
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(holdKey(classify(held(['a gap', 'b gap'], 'b'.repeat(40))))).not.toBe(key);
  expect(holdKey(classify(held(['a gap', 'c gap'])))).not.toBe(key);
});

test('a hold wakes on its second consecutive run and stays quiet only after an acknowledgement', () => {
  const hold = held(['b gap', 'a gap']);
  const okResult = ok('unchanged');
  expect(replay([hold], [hold, acked], [hold], [hold])).toEqual(['pending', 'wake', 'quiet', 'quiet']);
  expect(replay([okResult], [okResult])).toEqual(['quiet', 'quiet']);
  expect(replay([hold], [hold, acked], [okResult], [okResult], [hold], [hold]))
    .toEqual(['pending', 'wake', 'clear', 'quiet', 'pending', 'wake']);
  const changed = held(['a gap', 'c gap']);
  expect(replay([hold], [hold, acked], [changed], [changed, acked], [changed])).toEqual(['pending', 'wake', 'pending', 'wake', 'quiet']);
  const timeout = { exitCode: null, timedOut: true, stdout: '' };
  expect(replay([timeout], [timeout])).toEqual(['pending', 'wake']);
});

test('a failed wake retries on the next tick and an acknowledged retry then stays quiet', () => {
  const hold = held(['Local sources differ from the last sync and target']);
  expect(replay([hold], [hold], [hold], [hold, acked], [hold])).toEqual(['pending', 'wake', 'wake', 'wake', 'quiet']);
});

test('no wake starts while a prior run is paused or waiting and ok still clears', () => {
  const hold = held(['g']);
  const busy = { busy: true };
  expect(replay([hold], [hold, busy], [hold, busy], [hold])).toEqual(['pending', 'deferred', 'deferred', 'wake']);
  expect(replay([hold], [hold, busy], [ok('applied'), busy])).toEqual(['pending', 'deferred', 'clear']);
});

test('an acknowledgement after the hold cleared or changed records nothing', () => {
  const { key } = summarize(classify(held(['g'])));
  expect(acknowledge({ seen: key, reported: null }, key)).toEqual({ seen: key, reported: key });
  expect(acknowledge({ seen: null, reported: null }, key)).toEqual({ seen: null, reported: null });
  expect(acknowledge({ seen: 'other', reported: null }, key)).toEqual({ seen: 'other', reported: null });
  expect(acknowledge(null, key)).toEqual({ seen: null, reported: null });
});

test('a transient hold followed by ok never wakes', () => {
  const blip = held(['Cannot verify the complete context source tree']);
  const okResult = ok('applied');
  expect(replay([blip], [okResult], [blip], [okResult], [okResult])).toEqual(['pending', 'clear', 'pending', 'clear', 'quiet']);
});

test('a running run skips the tick while paused or waiting runs only block wakes', () => {
  expect(activity([{ id: 'me', status: 'running' }, { id: 'old', status: 'completed' }], 'me')).toBe('free');
  expect(activity([{ id: 'me', status: 'running' }, { id: 'old', status: 'running' }], 'me')).toBe('running');
  for (const status of ['paused', 'waiting']) {
    expect(activity([{ id: 'me', status: 'running' }, { id: 'old', status }], 'me')).toBe('busy');
  }
});

test('the wake brief carries only a gap count and the local commands', () => {
  const brief = wakeBrief('run-1', 3);
  expect(brief).toStartWith('AXSTACK-WAKE axstack-context-sync@1 run run-1\n');
  for (const text of ['3 gaps', 'axstack context doctor --json', 'axstack context sync --json',
    'axstack context sync --apply', 'AXSTACK-REPORTED']) expect(brief).toContain(text);
  expect(brief).not.toMatch(/context (recover|restore|install)|bind|push/);
  for (const runId of ['', 'bad id', 'x\nAXSTACK-REPORTED', '../run', 'a'.repeat(161), null]) {
    expect(wakeBrief(runId, 1)).toBeNull();
  }
});

test('the sync and agent timeouts finish inside the health staleness bound', () => {
  expect(agentTimeout).toBe('10 minutes');
  expect(agentTimeoutMs).toBe(10 * 60_000);
  expect(intervalMs).toBe(300_000);
  expect(syncTimeoutMs + agentTimeoutMs).toBeLessThan(4 * intervalMs);
});

test('the owner seat matches only the exact effective model and runtime mode', () => {
  const options = [{ id: 'effort', value: 'high' }];
  const seat = { model: { instanceId: 'claude', model: 'opus', options }, runtimeMode: 'full-access' };
  const thread = { modelSelection: { instanceId: 'claude', model: 'opus', options }, runtimeMode: 'full-access' };
  expect(seatMatches(seat, thread)).toBe(true);
  const selection = thread.modelSelection;
  for (const drift of [{ runtimeMode: 'approval-required' }, { modelSelection: { ...selection, model: 'sonnet' } },
    { modelSelection: { ...selection, instanceId: 'codex' } }, { modelSelection: { ...selection, options: [] } },
    { modelSelection: { ...selection, options: [{ id: 'effort', value: 'low' }] } }, { modelSelection: null }]) {
    expect(seatMatches(seat, { ...thread, ...drift })).toBe(false);
  }
  expect(seatMatches(seat, null)).toBe(false);
});
