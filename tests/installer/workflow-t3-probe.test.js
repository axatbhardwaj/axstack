import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { requireProbe } from '../../src/workflow-t3.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';

const workflow = 'axstack-load-probe';
const existingStartError = 'T3 workflow start failed; check server availability and workflow registration';
// The exact standalone refusal real T3 0.1.16 prints, with exit 1 and empty stdout.
const refusal = 'This server defines no workflows yet. Add a file to the workflows folder of its T3 home.';

// A fake t3 that keeps runs by key like T3 does and logs every start attempt.
function fakeT3(control = {}) {
  const scratch = makeTempRoot('axstack-probe-');
  const base = join(scratch, 'home/.t3');
  const state = join(scratch, 'state.json');
  const t3 = join(scratch, 'bin/t3');
  mkdirSync(base, { recursive: true });
  mkdirSync(join(scratch, 'bin'));
  writeFileSync(state, JSON.stringify({ attempts: [], runs: {} }));
  writeFileSync(t3, `#!${BUN_BIN}
import { readFileSync, writeFileSync } from 'node:fs';
const control = ${JSON.stringify(control)};
const state = JSON.parse(readFileSync(${JSON.stringify(state)}, 'utf8'));
const args = Bun.argv.slice(2);
const save = () => writeFileSync(${JSON.stringify(state)}, JSON.stringify(state));
const done = (run) => console.log(JSON.stringify({ run }));
const costs = control.startCostsMs ?? [0];
const spent = (n) => Array.from({ length: n }, (_, i) => costs[Math.min(i, costs.length - 1)]).reduce((a, b) => a + b, 0);
if (args[1] === 'start') {
  const key = args[args.indexOf('--key') + 1];
  state.firstStartAt ??= Date.now();
  const slept = control.clockFile ? Number(readFileSync(control.clockFile, 'utf8')) : 0;
  state.attempts.push({ args, at: Date.now(), virtualAt: slept + spent(state.attempts.length) });
  save();
  const step = control.script?.[state.attempts.length - 1];
  if (step) {
    if (step.hangMs) await Bun.sleep(step.hangMs);
    if (step.stdout) process.stdout.write(step.stdout);
    if (step.stderr) process.stderr.write(step.stderr);
    if (step.exit !== undefined) process.exit(step.exit);
  }
  const notLoaded = state.attempts.length <= (control.notLoadedStarts ?? 0) ||
    Date.now() - state.firstStartAt < (control.loadAfterMs ?? 0);
  if (control.error) {
    console.error(control.error);
    process.exit(1);
  }
  if (notLoaded) {
    console.error('This server defines no workflows yet. Add a file to the workflows folder of its T3 home.');
    process.exit(1);
  }
  state.runs[key] ??= { workflow: 'axstack-load-probe', runId: 'run-' + (Object.keys(state.runs).length + 1),
    version: 1, status: 'completed', result: { workflow: 'axstack-load-probe@1', binding: 'pass' } };
  save();
  done(state.runs[key]);
} else if (args[1] === 'show') {
  done(Object.values(state.runs).find((run) => run.runId === args.at(-1)));
} else process.exit(2);
`, { mode: 0o700 });
  const read = () => JSON.parse(readFileSync(state, 'utf8'));
  return { t3, base, read, scratch };
}

// A virtual clock: time passes only in injected sleeps and in each start's scripted cost.
function virtualClock(control) {
  const fake = fakeT3(control);
  writeFileSync(control.clockFile, '0');
  const costs = control.startCostsMs;
  const spent = (n) => Array.from({ length: n }, (_, i) => costs[Math.min(i, costs.length - 1)]).reduce((a, b) => a + b, 0);
  let slept = 0;
  const sleeps = [];
  const now = () => slept + spent(fake.read().attempts.length);
  const sleep = async (ms) => {
    sleeps.push(ms);
    slept += ms;
    writeFileSync(control.clockFile, String(slept));
  };
  return { ...fake, now, sleep, sleeps };
}

const keyOf = (attempt) => attempt.args[attempt.args.indexOf('--key') + 1];

test('a first-try probe start runs once with the documented arguments', async () => {
  const { t3, base, read } = fakeT3();
  await requireProbe(t3, base, workflow, 1);
  const { attempts, runs } = read();
  expect(attempts).toHaveLength(1);
  expect(attempts[0].args).toEqual([
    'workflow', 'start', '--base-dir', base, '--json', workflow, '--key', keyOf(attempts[0]), '--input', 'null',
  ]);
  expect(keyOf(attempts[0])).toMatch(/^axstack-opt-in-[0-9a-f-]{36}$/);
  expect(Object.keys(runs)).toHaveLength(1);
});

test('io packed-test race: a start before T3 loads the workflow retries with one key', async () => {
  const { t3, base, read } = fakeT3({ loadAfterMs: 700 });
  await requireProbe(t3, base, workflow, 1);
  const { attempts, runs } = read();
  expect(attempts.length).toBeGreaterThan(1);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(Object.keys(runs)).toHaveLength(1);
});

test('two not-loaded answers then a start succeed with exactly one run and one key', async () => {
  const { t3, base, read } = fakeT3({ notLoadedStarts: 2 });
  await requireProbe(t3, base, workflow, 1);
  const { attempts, runs } = read();
  expect(attempts).toHaveLength(3);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(Object.keys(runs)).toHaveLength(1);
});

test('any other start error fails at once without a retry', async () => {
  const { t3, base, read } = fakeT3({ error: 'workflow axstack-load-probe@1 is not registered' });
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  expect(read().attempts).toHaveLength(1);
});

test('a server that never loads fails after the bounded deadline with the existing text', async () => {
  const { t3, base, read } = fakeT3({ notLoadedStarts: 1e9 });
  const started = Date.now();
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  const elapsed = Date.now() - started;
  const { attempts, runs } = read();
  expect(elapsed).toBeGreaterThanOrEqual(5000);
  expect(elapsed).toBeLessThan(8000);
  expect(attempts.length).toBeGreaterThan(1);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(runs).toEqual({});
}, 15_000);

const clockControl = (startCostsMs) => ({
  notLoadedStarts: 1e9, startCostsMs, clockFile: join(makeTempRoot('axstack-probe-clock-'), 'slept'),
});

test('deadline: a refusal at 4950 ms starts no retry at or after the 5 s deadline', async () => {
  const clock = virtualClock(clockControl([4950]));
  await expect(requireProbe(clock.t3, clock.base, workflow, 1, { now: clock.now, sleep: clock.sleep }))
    .rejects.toThrow(existingStartError);
  const { attempts, runs } = clock.read();
  expect(attempts.map((attempt) => attempt.virtualAt)).toEqual([0]);
  expect(clock.sleeps.every((ms) => ms <= 150)).toBe(true);
  expect(clock.now()).toBeLessThanOrEqual(5000);
  expect(runs).toEqual({});
}, 15_000);

test('deadline: steady refusals stop before the 5 s deadline with one key', async () => {
  const clock = virtualClock(clockControl([100]));
  await expect(requireProbe(clock.t3, clock.base, workflow, 1, { now: clock.now, sleep: clock.sleep }))
    .rejects.toThrow(existingStartError);
  const { attempts } = clock.read();
  expect(attempts).toHaveLength(20);
  expect(attempts.every((attempt) => attempt.virtualAt < 5000)).toBe(true);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(clock.now()).toBeLessThanOrEqual(5000);
}, 15_000);

const margin = 750;

test('deadline: a start that hangs after a refusal is stopped by the 5 s budget', async () => {
  const { t3, base, read } = fakeT3({ script: [{ stderr: refusal + '\n', exit: 1 }, { hangMs: 20_000 }] });
  const started = Date.now();
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  expect(Date.now() - started).toBeLessThan(5000 + margin);
  expect(read().attempts).toHaveLength(2);
}, 25_000);

test('deadline: a first start that hangs times out within the budget without a retry', async () => {
  const { t3, base, read } = fakeT3({ script: [{ hangMs: 20_000 }] });
  const started = Date.now();
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  expect(Date.now() - started).toBeLessThan(5000 + margin);
  expect(read().attempts).toHaveLength(1);
}, 25_000);

test.each([
  ['the refusal with a trailing newline', refusal + '\n'],
  ['the refusal without a trailing newline', refusal],
])('match: %s is retried with one key', async (_, stderr) => {
  const { t3, base, read } = fakeT3({ script: [{ stderr, exit: 1 }] });
  await requireProbe(t3, base, workflow, 1);
  const { attempts, runs } = read();
  expect(attempts).toHaveLength(2);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(Object.keys(runs)).toHaveLength(1);
});

test.each([
  ['a mixed diagnostic that quotes the refusal', { stderr: 'error: bundle failed to load\n' + refusal + '\n', exit: 1 }],
  ['extra text after the refusal', { stderr: refusal + '\nretry later\n', exit: 1 }],
  ['extra text on the same line', { stderr: refusal + ' (fixture)\n', exit: 1 }],
  ['two trailing newlines', { stderr: refusal + '\n\n', exit: 1 }],
  ['only the first sentence', { stderr: 'This server defines no workflows yet.\n', exit: 1 }],
  ['the refusal with output on stdout', { stdout: '{}\n', stderr: refusal + '\n', exit: 1 }],
  ['the refusal on stdout instead of stderr', { stdout: refusal + '\n', exit: 1 }],
  ['the refusal with a different exit code', { stderr: refusal + '\n', exit: 2 }],
])('no match: %s fails at once even when a later start would succeed', async (_, step) => {
  const { t3, base, read } = fakeT3({ script: [step] });
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  expect(read().attempts).toHaveLength(1);
  expect(read().runs).toEqual({});
});
