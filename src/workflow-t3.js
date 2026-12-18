import { readFileSync } from 'node:fs';
import { supportsWorkflowT3, WORKFLOW_T3_FLOOR } from '../skills/axstack/workflows/workflow-contract.mjs';
import { workflowRegistry } from '../skills/axstack/workflows/health-registry.mjs';
import { join } from './posixpath.js';

export { CONFORMANCE_SUITE } from '../skills/axstack/workflows/workflow-contract.mjs';
const TERMINAL = new Set(['completed', 'stopped', 'skipped', 'cancelled']);
// T3 refuses starts with this text until its server has loaded a workflow file.
const NOT_LOADED = 'This server defines no workflows yet.';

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
  const result = Bun.spawnSync([t3, 'workflow', verb, '--base-dir', base, '--json', ...args], {
    timeout: 10_000, stderr: 'pipe',
  });
  if (result.exitCode !== 0) {
    throw Object.assign(new Error(`T3 workflow ${verb} failed; check server availability and workflow registration`), {
      notLoaded: result.stderr.toString().includes(NOT_LOADED),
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

// Retries only T3's not-loaded refusal for 5 s; the one key makes a late-landing start the same run.
async function startProbe(t3, base, name) {
  const key = 'axstack-opt-in-' + crypto.randomUUID();
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      return workflowCommand(t3, base, 'start', name, '--key', key, '--input', 'null');
    } catch (error) {
      if (!error.notLoaded || Date.now() >= deadline) throw error;
    }
    await Bun.sleep(150);
  }
}

export async function requireProbe(t3, base, name, version) {
  const identity = name + '@' + version;
  const { run } = await startProbe(t3, base, name);
  if (run?.workflow !== name || run.version !== version || typeof run.runId !== 'string') {
    throw new Error(`T3 registration differs from expected ${identity}`);
  }
  const deadline = Date.now() + 15_000;
  let observed = run;
  while (observed?.status === 'running' && Date.now() < deadline) {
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
