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
if (args[1] === 'start') {
  const key = args[args.indexOf('--key') + 1];
  state.firstStartAt ??= Date.now();
  state.attempts.push({ args, at: Date.now() });
  save();
  const step = control.script?.[state.attempts.length - 1];
  if (step) {
    if (step.ignoreTerm) process.on('SIGTERM', () => {});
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
    version: 1, status: control.startRunning ? 'running' : 'completed',
    result: { workflow: 'axstack-load-probe@1', binding: 'pass' } };
  save();
  done(state.runs[key]);
} else if (args[1] === 'show') {
  const run = Object.values(state.runs).find((entry) => entry.runId === args.at(-1));
  if (run) run.status = 'completed';
  save();
  done(run);
} else process.exit(2);
`, { mode: 0o700 });
  const read = () => JSON.parse(readFileSync(state, 'utf8'));
  return { t3, base, read, scratch };
}

// A virtual clock: time passes only in injected sleeps and in each start's scripted answer time.
// A start that has not answered by its process timeout is killed at that timeout, as Bun.spawnSync does.
function virtualClock(control, answerMs) {
  const fake = fakeT3(control);
  let time = 0;
  const starts = [];
  const sleeps = [];
  const spawn = (command, options) => {
    const answer = answerMs[Math.min(starts.length, answerMs.length - 1)];
    starts.push({ at: time, timeout: options.timeout, ...(options.killSignal ? { killSignal: options.killSignal } : {}) });
    if (answer >= options.timeout) {
      time += options.timeout;
      return killed(options.killSignal);
    }
    const result = Bun.spawnSync(command, { ...options, timeout: 10_000 });
    time += answer;
    return result;
  };
  const sleep = async (ms) => {
    sleeps.push({ at: time, ms });
    time += ms;
  };
  return { ...fake, starts, sleeps, clock: { now: () => time, sleep, spawn } };
}

const keyOf = (attempt) => attempt.args[attempt.args.indexOf('--key') + 1];
const empty = Buffer.alloc(0);
const refused = () => ({ exitCode: 1, signalCode: null, stdout: empty, stderr: Buffer.from(refusal + '\n') });
const failed = () => ({ exitCode: 1, signalCode: null, stdout: empty, stderr: Buffer.from('error: unrelated\n') });
const killed = (signal = 'SIGTERM') => ({ exitCode: null, signalCode: signal, stdout: empty, stderr: empty });
const succeeded = () => ({ exitCode: 0, signalCode: null, stderr: empty, stdout: Buffer.from(JSON.stringify({ run: {
  workflow, runId: 'memory', version: 1, status: 'completed', result: { workflow: workflow + '@1', binding: 'pass' },
} })) });

// An in-memory clock and spawn: `now` returns the scripted readings in order and repeats the last one.
// Each start answers with `answer(startNumber)`; a sentinel stops a runaway retry loop after 40 starts.
function scriptedClock(readings, answer = (number) => (number === 1 ? refused() : failed())) {
  let reads = 0;
  const starts = [];
  const sleeps = [];
  const clock = {
    now: () => readings[Math.min(reads++, readings.length - 1)],
    sleep: async (ms) => { sleeps.push(ms); },
    spawn: (_command, options) => {
      starts.push({ timeout: options.timeout, ...(options.killSignal ? { killSignal: options.killSignal } : {}) });
      return starts.length > 40 ? failed() : answer(starts.length);
    },
  };
  return { clock, starts, sleeps };
}

// The spawn seam contract: every timeout that reaches Bun is a positive integer.
const expectTimeoutContract = (starts) => {
  for (const { timeout } of starts) expect(Number.isSafeInteger(timeout) && timeout >= 1).toBe(true);
};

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
}, 10_000);

test('io packed-test race: a start before T3 loads the workflow retries with one key', async () => {
  const { t3, base, read } = fakeT3({ loadAfterMs: 700 });
  await requireProbe(t3, base, workflow, 1);
  const { attempts, runs } = read();
  expect(attempts.length).toBeGreaterThan(1);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(Object.keys(runs)).toHaveLength(1);
}, 10_000);

test('two not-loaded answers then a start succeed with exactly one run and one key', async () => {
  const { t3, base, read } = fakeT3({ notLoadedStarts: 2 });
  await requireProbe(t3, base, workflow, 1);
  const { attempts, runs } = read();
  expect(attempts).toHaveLength(3);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(Object.keys(runs)).toHaveLength(1);
}, 10_000);

test('any other start error fails at once without a retry', async () => {
  const { t3, base, read } = fakeT3({ error: 'workflow axstack-load-probe@1 is not registered' });
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  expect(read().attempts).toHaveLength(1);
}, 10_000);

// Retries stop at the 5 s budget or after 33 retries. Without a trailing pause the last
// retry can end once under 150 ms is left, so the floor is 5000 - 150 ms.
test('a server that never loads fails after the bounded deadline with the existing text', async () => {
  const { t3, base, read } = fakeT3({ notLoadedStarts: 1e9 });
  const started = performance.now();
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  const elapsed = performance.now() - started;
  const { attempts, runs } = read();
  expect(elapsed).toBeGreaterThanOrEqual(4850);
  expect(elapsed).toBeLessThan(5750);
  expect(attempts.length).toBeGreaterThan(1);
  expect(attempts.length).toBeLessThanOrEqual(1 + 33);
  expect(new Set(attempts.map(keyOf)).size).toBe(1);
  expect(runs).toEqual({});
}, 15_000);

test('first start: an answer at 7 s succeeds with the existing 10 s timeout', async () => {
  const { t3, base, read, starts, clock } = virtualClock({}, [7000]);
  await requireProbe(t3, base, workflow, 1, clock);
  expect(starts).toEqual([{ at: 0, timeout: 10_000 }]);
  expect(Object.keys(read().runs)).toHaveLength(1);
}, 10_000);

test('first start: a hang times out at 10 s without a retry', async () => {
  const { t3, base, read, starts, clock } = virtualClock({}, [Infinity]);
  await expect(requireProbe(t3, base, workflow, 1, clock)).rejects.toThrow(existingStartError);
  expect(starts).toEqual([{ at: 0, timeout: 10_000 }]);
  expect(clock.now()).toBe(10_000);
  expect(read().attempts).toHaveLength(0);
});

// The first start refuses at 100 ms, so the retry budget ends at 5100 ms.
const budgetEnd = 100 + 5000;

test('retries: steady refusals stop before 5 s after the first refusal', async () => {
  const { t3, base, read, starts, sleeps, clock } = virtualClock({ notLoadedStarts: 1e9 }, [100]);
  await expect(requireProbe(t3, base, workflow, 1, clock)).rejects.toThrow(existingStartError);
  const [first, ...retries] = starts;
  expect(first).toEqual({ at: 0, timeout: 10_000 });
  expect(retries.length).toBeGreaterThan(10);
  expect(retries.every((start) => start.at < budgetEnd && start.at + start.timeout <= budgetEnd)).toBe(true);
  expect(sleeps.every((pause) => pause.ms <= 150 && pause.at + pause.ms <= budgetEnd)).toBe(true);
  expect(clock.now()).toBeLessThanOrEqual(budgetEnd);
  expect(new Set(read().attempts.map(keyOf)).size).toBe(1);
  expect(read().runs).toEqual({});
}, 10_000);

test('retries: a refusal 4.95 s after the first refusal gets only the 50 ms left, without a pause', async () => {
  const { t3, base, read, starts, sleeps, clock } = virtualClock({ notLoadedStarts: 1e9 }, [100, 4800]);
  await expect(requireProbe(t3, base, workflow, 1, clock)).rejects.toThrow(existingStartError);
  expect(starts).toEqual([
    { at: 0, timeout: 10_000 },
    { at: 250, timeout: 4850, killSignal: 'SIGKILL' },
    { at: 5050, timeout: 50, killSignal: 'SIGKILL' },
  ]);
  expect(sleeps).toEqual([{ at: 100, ms: 150 }]);
  expect(clock.now()).toBeLessThanOrEqual(budgetEnd);
  expect(read().runs).toEqual({});
}, 10_000);

const margin = 750;

test('deadline: a start that hangs after a refusal is stopped by the 5 s budget', async () => {
  const { t3, base, read } = fakeT3({ script: [{ stderr: refusal + '\n', exit: 1 }, { hangMs: 20_000 }] });
  const started = Date.now();
  await expect(requireProbe(t3, base, workflow, 1)).rejects.toThrow(existingStartError);
  expect(Date.now() - started).toBeLessThan(5000 + margin);
  expect(read().attempts).toHaveLength(2);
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
}, 10_000);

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
}, 10_000);

// Runs requireProbe in its own Bun process with a throwing Date.now, so the module may read no wall clock.
function poisonedWallClock(control) {
  const { t3, base, read, scratch } = fakeT3(control);
  const fixture = join(scratch, 'poisoned.mjs');
  writeFileSync(fixture, `Date.now = () => { throw new Error('wall clock read'); };
const { requireProbe } = await import(${JSON.stringify(join(import.meta.dir, '../../src/workflow-t3.js'))});
try {
  await requireProbe(${JSON.stringify(t3)}, ${JSON.stringify(base)}, ${JSON.stringify(workflow)}, 1);
  console.log(JSON.stringify({ ok: true }));
} catch (error) {
  console.log(JSON.stringify({ error: error.message }));
}
`);
  const result = Bun.spawnSync([BUN_BIN, fixture], { cwd: scratch, timeout: 20_000, stderr: 'pipe' });
  return { outcome: JSON.parse(result.stdout.toString()), attempts: read().attempts };
}

test('clock: a poisoned wall clock still retries the refusal and fails with the existing text', () => {
  const { outcome, attempts } = poisonedWallClock({ script: [{ stderr: refusal + '\n', exit: 1 }, { stderr: 'error: unrelated\n', exit: 1 }] });
  expect(outcome).toEqual({ error: existingStartError });
  expect(attempts).toHaveLength(2);
}, 25_000);

test('clock: a poisoned wall clock does not break the run status poll', () => {
  const { outcome, attempts } = poisonedWallClock({ startRunning: true });
  expect(outcome).toEqual({ ok: true });
  expect(attempts).toHaveLength(1);
}, 25_000);

test('clock: startProbe and requireProbe read no wall clock', () => {
  const source = readFileSync(join(import.meta.dir, '../../src/workflow-t3.js'), 'utf8');
  const from = source.indexOf('async function startProbe(');
  expect(from).toBeGreaterThan(-1);
  expect(source.indexOf('export async function requireProbe(')).toBeGreaterThan(from);
  expect(source.slice(from)).not.toContain('Date.now');
});

test.each([
  ['NaN after a pause', [0, 10, NaN], [150]],
  ['-Infinity after a pause', [0, 10, -Infinity], [150]],
  ['Infinity after a pause', [0, 10, Infinity], [150]],
  ['NaN at the first refusal', [NaN], []],
  ['a 60 s regression after a pause', [0, 10, -60_000], [150]],
])('clock: %s fails closed at once with the existing text', async (_, readings, pauses) => {
  const { clock, starts, sleeps } = scriptedClock(readings);
  await expect(requireProbe('t3', '/base', workflow, 1, clock)).rejects.toThrow(existingStartError);
  expect(starts).toEqual([{ timeout: 10_000 }]);
  expect(sleeps).toEqual(pauses);
});

test('cap: a frozen clock stops after 33 retries with timeouts shrinking by 150 ms', async () => {
  const { clock, starts, sleeps } = scriptedClock([1000], (number) => refused(number));
  await expect(requireProbe('t3', '/base', workflow, 1, clock)).rejects.toThrow(existingStartError);
  const retries = starts.slice(1);
  expect(retries).toEqual(Array.from({ length: 33 }, (_, i) => ({ timeout: 5000 - 150 * (i + 1), killSignal: 'SIGKILL' })));
  expect(sleeps).toEqual(Array(33).fill(150));
  expectTimeoutContract(starts);
});

test('timeout: fractional readings give an integer retry timeout', async () => {
  const { clock, starts } = scriptedClock([100.37, 250.81], (number) => (number === 1 ? refused() : succeeded()));
  await requireProbe('t3', '/base', workflow, 1, clock);
  expect(starts).toEqual([{ timeout: 10_000 }, { timeout: 4849, killSignal: 'SIGKILL' }]);
  expectTimeoutContract(starts);
});

test.each([
  ['0.4 ms left starts nothing and does not pause', 4999.6, [], []],
  ['exactly 0 ms left starts nothing', 5000, [], []],
  ['1 ms left starts a 1 ms retry without a pause', 4999, [], [1]],
  ['150.5 ms left starts a 150 ms retry without a pause', 4849.5, [], [150]],
  ['151 ms left pauses 150 ms before a retry', 4849, [150], [1]],
])('boundary: %s', async (_, reading, pauses, timeouts) => {
  // After a 150 ms pause the clock moves on by 150 ms, as a working clock would.
  const readings = pauses.length ? [0, reading, reading + 150] : [0, reading];
  const { clock, starts, sleeps } = scriptedClock(readings);
  await expect(requireProbe('t3', '/base', workflow, 1, clock)).rejects.toThrow(existingStartError);
  expect(sleeps).toEqual(pauses);
  expect(starts.slice(1).map((start) => start.timeout)).toEqual(timeouts);
  expectTimeoutContract(starts);
});

test('kill: a retry that ignores SIGTERM is killed at its timeout', async () => {
  const { t3, base, read } = fakeT3({ script: [{ stderr: refusal + '\n', exit: 1 }, { ignoreTerm: true, hangMs: 1500 }] });
  const durations = [];
  const spawn = (command, options) => {
    const started = performance.now();
    const result = Bun.spawnSync(command, options);
    durations.push(performance.now() - started);
    return result;
  };
  let reads = 0;
  const clock = { now: () => (reads++ === 0 ? 0 : 4900), sleep: async () => {}, spawn };
  await expect(requireProbe(t3, base, workflow, 1, clock)).rejects.toThrow(existingStartError);
  expect(read().attempts).toHaveLength(2);
  expect(durations[1]).toBeLessThan(1000);
}, 10_000);

// A small seeded generator, so every trace replays the same way.
function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = ['monotonic', 'frozen', 'regress', 'nonfinite'];

// One trace: true simulated time runs independently of the readings the code sees.
// Monotonic readings are true time plus a fractional offset and forward jumps. Frozen readings
// sometimes repeat. Regress and nonfinite traces emit one bad reading at a random point.
async function runTrace(seed) {
  const random = seeded(seed);
  const kind = KINDS[seed % KINDS.length];
  const badAt = 1 + Math.floor(random() * 12);
  let time = 0;
  let jump = 0;
  let reads = 0;
  let previous;
  let badEmitted = false;
  const offset = random() * 1e6;
  const events = [];
  const now = () => {
    reads += 1;
    if (random() < 0.1) jump += random() * 300;
    let reading = offset + time + jump;
    if (kind === 'frozen' && previous !== undefined && random() < 0.4) reading = previous;
    if (kind === 'regress' && reads === badAt && previous !== undefined) reading = previous - 0.001 - random() * 60_000;
    if (kind === 'nonfinite' && reads === badAt) reading = [NaN, Infinity, -Infinity][Math.floor(random() * 3)];
    if (reads === badAt && (kind === 'nonfinite' || (kind === 'regress' && previous !== undefined))) badEmitted = true;
    events.push({ type: 'read', time, reading, bad: reads === badAt && badEmitted });
    if (Number.isFinite(reading)) previous = Math.max(previous ?? -Infinity, reading);
    return reading;
  };
  const sleep = async (ms) => {
    events.push({ type: 'sleep', time, ms });
    const roll = random();
    time += roll < 0.3 ? ms * (1 + random() * 0.2) : roll < 0.5 ? ms * (0.9 + random() * 0.1) : ms;
  };
  const spawn = (_command, options) => {
    const number = events.filter((event) => event.type === 'start').length + 1;
    events.push({ type: 'start', time, timeout: options.timeout, killSignal: options.killSignal });
    if (number > 40) return failed();
    const size = random();
    const latency = size < 0.6 ? random() * 50 : size < 0.9 ? 50 + random() * 450 : 500 + random() * 5500;
    if (number > 1 && latency >= options.timeout) {
      time += options.timeout;
      return killed(options.killSignal);
    }
    time += latency;
    if (number === 1) return refused();
    const outcome = random();
    return outcome < 0.9 ? refused() : outcome < 0.95 ? succeeded() : failed();
  };
  let error;
  try {
    await requireProbe('t3', '/base', workflow, 1, { now, sleep, spawn });
  } catch (caught) {
    error = caught;
  }
  return { kind, events, error, badEmitted };
}

test('property: 200 seeded traces keep every retry inside the budget, the cap and the timeout contract', async () => {
  const violations = [];
  for (let seed = 1; seed <= 200; seed += 1) {
    const { kind, events, error, badEmitted } = await runTrace(seed);
    const fail = (rule) => violations.push(`seed ${seed} (${kind}): ${rule}`);
    if (error && error.message !== existingStartError) fail(`unexpected error ${error.message}`);
    const starts = events.filter((event) => event.type === 'start');
    const [first, ...retries] = starts;
    if (first?.timeout !== 10_000 || first.killSignal !== undefined) fail('first start lost its 10 s timeout');
    if (retries.length > 33) fail(`${retries.length} retries`);
    // The first reading after the first start anchors the budget in both clocks.
    const anchor = events.find((event) => event.type === 'read');
    let lastRead = anchor;
    let retryNumber = 0;
    let badSeen = false;
    for (const event of events.slice(events.indexOf(anchor) + 1)) {
      if (event.type === 'read') {
        if (badSeen) fail('read after a bad reading');
        if (event.bad) badSeen = true;
        lastRead = event;
        continue;
      }
      if (badSeen) fail(`${event.type} after a bad reading`);
      const remaining = 5000 - (lastRead.reading - anchor.reading);
      if (event.type === 'sleep') {
        if (event.ms > 150 || Math.floor(remaining) <= 150) fail(`dead sleep of ${event.ms} ms with ${remaining} ms left`);
        continue;
      }
      retryNumber += 1;
      const { timeout } = event;
      if (!Number.isSafeInteger(timeout) || timeout < 1 || timeout > 5000) fail(`timeout ${timeout} breaks the contract`);
      if (event.killSignal !== 'SIGKILL') fail('retry without SIGKILL');
      if (timeout > remaining || timeout > 5000 - 150 * retryNumber) fail(`timeout ${timeout} exceeds its window`);
      if (kind === 'monotonic') {
        const elapsed = event.time - anchor.time;
        if (elapsed >= 5000 || elapsed + timeout > 5000) fail(`retry at ${elapsed} ms for ${timeout} ms passes the deadline`);
      }
    }
    if (badEmitted && !error) fail('a bad reading did not fail closed');
  }
  expect(violations).toEqual([]);
});
