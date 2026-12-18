import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { requireProbe } from '../../src/workflow-t3.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';

const workflow = 'axstack-load-probe';
const existingStartError = 'T3 workflow start failed; check server availability and workflow registration';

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
if (args[1] === 'start') {
  const key = args[args.indexOf('--key') + 1];
  state.firstStartAt ??= Date.now();
  state.attempts.push({ args, at: Date.now() });
  save();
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
  return { t3, base, read };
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
