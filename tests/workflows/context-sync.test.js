import { expect, test } from 'bun:test';
import {
  classify, holdKey, nextStep, otherActive, syncArgs, wakeBrief,
} from '../../skills/axstack/workflows/context-sync.mjs';
import { runSync } from '../../skills/axstack/workflows/context-sync-runtime.mjs';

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

// Thread the stored state through consecutive runs, as the workflow store does.
const replay = (...observations) => {
  let state = null;
  return observations.map((observation) => {
    const next = nextStep(state, observation);
    state = next.state;
    return next.action;
  });
};

test('the hold key covers revision and sorted gaps only', () => {
  const key = holdKey(classify(held(['b gap', 'a gap'])));
  expect(key).toMatch(/^[a-f0-9]{64}$/);
  expect(holdKey(classify(held(['a gap', 'b gap'])))).toBe(key);
  expect(holdKey(classify(held(['a gap', 'b gap'], 'b'.repeat(40))))).not.toBe(key);
  expect(holdKey(classify(held(['a gap', 'c gap'])))).not.toBe(key);
});

test('a hold wakes only on its second consecutive run and then stays quiet until ok clears it', () => {
  const hold = classify(held(['b gap', 'a gap']));
  const okState = classify(ok('unchanged'));
  expect(replay(hold, hold, hold, hold)).toEqual(['pending', 'wake', 'quiet', 'quiet']);
  expect(replay(okState, okState)).toEqual(['quiet', 'quiet']);
  expect(replay(hold, hold, okState, okState, hold, hold)).toEqual(['pending', 'wake', 'clear', 'quiet', 'pending', 'wake']);
  const changed = classify(held(['a gap', 'c gap']));
  expect(replay(hold, hold, changed, changed, changed)).toEqual(['pending', 'wake', 'pending', 'wake', 'quiet']);
  const timeout = classify({ exitCode: null, timedOut: true, stdout: '' });
  expect(replay(timeout, timeout)).toEqual(['pending', 'wake']);
});

test('a transient hold followed by ok never wakes', () => {
  const blip = classify(held(['Cannot verify the complete context source tree']));
  const okState = classify(ok('applied'));
  expect(replay(blip, okState, blip, okState, okState)).toEqual(['pending', 'clear', 'pending', 'clear', 'quiet']);
  expect(nextStep(nextStep(null, blip).state, okState).state).toEqual({ seen: null, reported: null });
});

test('an overlapping running or waiting run makes the tick quiet', () => {
  expect(otherActive([{ id: 'me', status: 'running' }], 'me')).toBe(false);
  expect(otherActive([{ id: 'me', status: 'running' }, { id: 'old', status: 'completed' }, { id: 'p', status: 'paused' }], 'me')).toBe(false);
  for (const status of ['running', 'waiting']) {
    expect(otherActive([{ id: 'me', status: 'running' }, { id: 'old', status }], 'me')).toBe(true);
  }
});

test('the wake brief names the gaps and the exact next commands', () => {
  const brief = wakeBrief('run-1', classify(held(['Differs from target: core.md'])));
  expect(brief).toStartWith('AXSTACK-WAKE axstack-context-sync@1 run run-1\n');
  for (const text of ['Differs from target: core.md', 'axstack context doctor --json',
    'axstack context sync --apply', 'AXSTACK-REPORTED', sha]) expect(brief).toContain(text);
  expect(brief).not.toMatch(/context (recover|restore|install)|bind|push/);
});

test('the sync spawns only the installed CLI with context sync --apply --json and an allowlisted environment', async () => {
  const calls = [];
  const exec = (program, args, options, done) => {
    calls.push({ program, args, options });
    done(Object.assign(new Error('held'), { code: 2 }), JSON.stringify({ action: 'held', revision: sha, gaps: ['g'] }));
    return { stdin: { on() {}, end() {} } };
  };
  const previous = process.env.AXSTACK_SECRET_FIXTURE;
  process.env.AXSTACK_SECRET_FIXTURE = 'leak';
  try {
    const result = await runSync({ bun: '/opt/bun', axstack: '/opt/axstack/bin/axstack-entry.js' }, exec);
    expect(result).toEqual({ exitCode: 2, timedOut: false, stdout: JSON.stringify({ action: 'held', revision: sha, gaps: ['g'] }) });
  } finally {
    if (previous === undefined) delete process.env.AXSTACK_SECRET_FIXTURE;
    else process.env.AXSTACK_SECRET_FIXTURE = previous;
  }
  expect(syncArgs).toEqual(['context', 'sync', '--apply', '--json']);
  expect(calls).toHaveLength(1);
  const [{ program, args, options }] = calls;
  expect(program).toBe('/opt/bun');
  expect(args).toEqual(['--config=/dev/null', '--no-env-file', '/opt/axstack/bin/axstack-entry.js', ...syncArgs]);
  expect(options.timeout).toBeGreaterThan(0);
  expect(options.cwd).toBe('/');
  expect(Object.keys(options.env).every((name) =>
    ['PATH', 'HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN'].includes(name))).toBe(true);
  const timeout = await runSync({ bun: '/b', axstack: '/a' }, (_program, _args, _options, done) => {
    done(Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' }), '');
    return {};
  });
  expect(timeout).toEqual({ exitCode: null, timedOut: true, stdout: '' });
});
