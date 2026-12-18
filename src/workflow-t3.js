import { readFileSync } from 'node:fs';
import { supportsWorkflowT3, WORKFLOW_T3_FLOOR } from '../skills/axstack/workflows/workflow-contract.mjs';
import { workflowRegistry } from '../skills/axstack/workflows/health-registry.mjs';
import { join } from './posixpath.js';

export { CONFORMANCE_SUITE } from '../skills/axstack/workflows/workflow-contract.mjs';
const TERMINAL = new Set(['completed', 'stopped', 'skipped', 'cancelled']);
// T3 0.1.16 refuses a start with exactly this stderr line and exit 1 until it has loaded a workflow file.
const NOT_LOADED = 'This server defines no workflows yet. Add a file to the workflows folder of its T3 home.';
const COMMAND_TIMEOUT_MS = 10_000;
const PROBE_RETRY_BUDGET_MS = 5000;
const PROBE_RETRY_PAUSE_MS = 150;
const PROBE_MAX_RETRIES = 33;
// The probe reads only this monotonic clock, because a wall clock can step backwards.
const monotonicNow = () => performance.now();

export function workflowT3Version(t3) {
  const check = Bun.spawnSync([t3, '--version'], { timeout: 10_000 });
  const version = /^t3 v(\d+\.\d+\.\d+(?:-[\w.-]+)?)$/.exec(check.stdout.toString().trim())?.[1];
  if (check.exitCode !== 0 || !supportsWorkflowT3(version)) {
    throw new Error(`workflow activation requires T3 >= ${WORKFLOW_T3_FLOOR}`);
  }
  return version;
}

export function t3Environment(base) {
  const environment = readFileSync(join(base, 'userdata/environment-id'), 'utf8').trim();
  if (!environment) throw new Error('T3 environment identity is missing');
  return environment;
}

export function requireRunningT3Version(base, version) {
  const { serverVersion } = JSON.parse(readFileSync(join(base, 'userdata/server-runtime.json'), 'utf8'));
  if (serverVersion !== version) throw new Error('running T3 server version differs from the local CLI; complete the T3 update');
}

export function workflowCommand(t3, base, verb, ...args) {
  return runWorkflow(t3, base, verb, args, COMMAND_TIMEOUT_MS);
}

// Only the complete standalone refusal counts; any other output or exit status is a real failure.
function notLoadedRefusal(result) {
  return result.exitCode === 1 && result.stdout.length === 0 &&
    result.stderr.toString().replace(/\n$/, '') === NOT_LOADED;
}

function runWorkflow(t3, base, verb, args, timeout, spawn = Bun.spawnSync, killSignal) {
  const result = spawn([t3, 'workflow', verb, '--base-dir', base, '--json', ...args], {
    timeout, stdout: 'pipe', stderr: 'pipe', ...(killSignal ? { killSignal } : {}),
  });
  if (result.exitCode !== 0) {
    throw Object.assign(new Error(`T3 workflow ${verb} failed; check server availability and workflow registration`), {
      notLoaded: notLoadedRefusal(result),
    });
  }
  try {
    return JSON.parse(result.stdout.toString());
  } catch {
    throw new Error(`T3 workflow ${verb} returned unreadable JSON`);
  }
}

export function requireDrained(t3, base, name, version) {
  for (const status of ['running', 'waiting', 'paused']) {
    const runs = workflowCommand(t3, base, 'list', '--status', status);
    if (!Array.isArray(runs)) throw new Error('T3 workflow run inventory is unreadable');
    for (const run of runs) {
      if (typeof run?.workflow !== 'string' || !Number.isSafeInteger(run.version)) {
        throw new Error('T3 workflow run inventory is unreadable');
      }
      if (run.workflow === name && run.version === version && !TERMINAL.has(run.status)) {
        throw new Error(`${name}@${version} has a ${run.status ?? 'unknown'} run (${run.runId ?? 'unknown'}); drain or cancel it in T3 first`);
      }
    }
  }
}

export async function requireRegistration(base, name, version, tokenPath) {
  if (typeof tokenPath !== 'string' || !tokenPath.startsWith('/')) {
    throw new Error('workflow binding requires an absolute registryTokenFile path');
  }
  const { origin } = JSON.parse(readFileSync(join(base, 'userdata/server-runtime.json'), 'utf8'));
  const deadline = Date.now() + 5000;
  do {
    const registry = await workflowRegistry(origin, tokenPath);
    if (!registry) break;
    if (registry.workflows.some((entry) => entry?.name === name && entry.version === version)) return;
    await Bun.sleep(150);
  } while (Date.now() < deadline);
  throw new Error(`T3 registry did not confirm ${name}@${version} with the read-scoped token`);
}

// The first start keeps the usual command timeout. After the exact not-loaded refusal it retries
// only that refusal, at most 33 times, within 5 s measured on the monotonic clock from that refusal.
// No retry is scheduled after the deadline and no requested timeout extends past it, given a working
// monotonic clock and Bun enforcing timeouts. The worst case is the 10 s first start plus 5 s.
// A non-finite or backward reading fails closed at once. The one key makes a late start the same run.
async function startProbe(t3, base, name, { now, sleep, spawn }) {
  const key = 'axstack-opt-in-' + crypto.randomUUID();
  const start = (timeout, killSignal) =>
    runWorkflow(t3, base, 'start', [name, '--key', key, '--input', 'null'], timeout, spawn, killSignal);
  let refusal;
  try {
    return start(COMMAND_TIMEOUT_MS);
  } catch (error) {
    if (!error.notLoaded) throw error;
    refusal = error;
  }
  let last = -Infinity;
  const read = () => {
    const reading = now();
    if (!Number.isFinite(reading) || reading < last) throw refusal;
    last = reading;
    return reading;
  };
  const first = read();
  for (let retry = 1; retry <= PROBE_MAX_RETRIES; retry += 1) {
    // Pause only when a retry can follow it, so the loop never ends on a dead sleep.
    if (Math.floor(PROBE_RETRY_BUDGET_MS - (read() - first)) > PROBE_RETRY_PAUSE_MS) await sleep(PROBE_RETRY_PAUSE_MS);
    // Bun rejects a fractional timeout and treats 0 as unbounded, so only a positive integer is spawned.
    const timeout = Math.floor(Math.min(PROBE_RETRY_BUDGET_MS - (read() - first),
      PROBE_RETRY_BUDGET_MS - PROBE_RETRY_PAUSE_MS * retry));
    if (timeout < 1) break;
    try {
      return start(timeout, 'SIGKILL');
    } catch (error) {
      if (!error.notLoaded) throw error;
      refusal = error;
    }
  }
  throw refusal;
}

// `clock` lets tests drive the start retry with a virtual now, sleep and process spawn.
export async function requireProbe(t3, base, name, version,
  clock = { now: monotonicNow, sleep: Bun.sleep, spawn: Bun.spawnSync }) {
  const identity = name + '@' + version;
  const { run } = await startProbe(t3, base, name, clock);
  if (run?.workflow !== name || run.version !== version || typeof run.runId !== 'string') {
    throw new Error(`T3 registration differs from expected ${identity}`);
  }
  const deadline = monotonicNow() + 15_000;
  let observed = run;
  while (observed?.status === 'running' && monotonicNow() < deadline) {
    await Bun.sleep(150);
    observed = workflowCommand(t3, base, 'show', run.runId).run;
  }
  if (observed?.runId !== run.runId || observed.workflow !== name || observed.version !== version ||
      observed.status !== 'completed' || observed.result?.workflow !== identity || observed.result.binding !== 'pass') {
    if (observed?.runId === run.runId && !TERMINAL.has(observed.status)) {
      workflowCommand(t3, base, 'cancel', run.runId);
    }
    throw new Error(`T3 registration/load probe did not complete with a valid binding for ${identity}`);
  }
}
