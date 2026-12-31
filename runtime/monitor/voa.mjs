import { parseSaved } from './lib/saved-input.mjs';
import { spawn } from 'node:child_process';
import { open } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { helperEnv, runSync } from './lib/process.mjs';
import { evaluate } from './lib/evaluate.mjs';
import { identity, isObj, term } from './lib/observations.mjs';
import { envelopeOk, sameRun, validRecord } from './lib/records.mjs';

const HELP = `VOA saved-observation preview (Node 26)
Usage: node voa.mjs [--mode status|recovery|send-check|cleanup|readback] --input <saved.json>
  --mode   Defaults to read-only status. Recovery, send-check and cleanup require explicit scope evidence.
           send-check also needs each owner's later revalidation observation.
           readback reads one owner's "## Wait" through the installed ./wait.mjs.
  --input  One saved schemaVersion:1 JSON file, at most 8 MiB.
  --help   Show flags and side effects.
Reads only the given file; writes JSON to stdout and errors to stderr.
No collection, network, sends, dispatch, scheduling, workflow selection, deletion or state.
Exception: readback input {mode, owner {host, environmentId, threadId, threadLink, latestRunId, workspacePath?},
  deadlineAt, local: true [, stateDir] | bindingPath [, plan]} spawns one derived argv with cwd / and no shell.
  local runs: node <helper> read --thread <owner.threadId> --run <owner.latestRunId> [--workspace]
  [--state-dir]. bindingPath (recovery or send-check only) runs the argv that wait.mjs ssh-argv prints
  for owner.host, the 0600 private binding, the owner thread and run; it must name owner.environmentId.
  A caller plan never runs: any field differing from the derived plan holds. Planning and the read share
  the pass budget; the read timeout is min(plan.timeoutMs, budget left after planning), and a read that
  returns at or after deadlineAt gives null; stdout is cut and the child killed past maxStdoutBytes. Only a
  complete seven-term envelope with a valid v2 record for the owner host and run is stamped
  {readAt, destinationHost, destinationEnvironmentId}; anything else gives waitRecord null with no retry.
  Collectors save that nested waitRecord field.
Input rows:
  expectedHosts  Required for all modes except readback. Supply a nonempty list of distinct host names
                 from the intended inventory. Missing or unexpected hosts make coverage unknown.
  host row    {host, environmentId, reachable, paginationComplete, evidence, threads[]}
  thread row  threadId, threadLink, title, project, branch, prs[], updatedAt, run (native last status),
              pendingRequests (integer), requestsKnown, childActivity none|active|unknown, parkedUserReply,
              humanGate none|user-merge|npm-stage|human-review|credentials|session|pairing|permission|new-thread,
              completed, historyKnown, queue {known, held, items}, wakeDeliveries[], messages[]
  detailed    latestRunId, activeRunId, blockedOnThreadWait, pendingBackgroundTasks[], snoozed, snoozedUntil,
              worktreePath or workspaceRoot, paused (false normal completed run, true native stop/pause, else null),
              latestRunStatus, latestRunStartedAt, latestRunCompletedAt (joined from recentRuns by latestRunId),
              prWatches [{url, watching, watchStartedAt}] | null,
              schedules [{scheduledTaskId, boundThreadId, enabled, nextRunAt}] | null,
              activity[] + activityComplete, allowedHelperPaths[], waitRecord (readback output) | null
  send-check  revalidation {waitRecord, activity, activityComplete, messages, historyKnown, deliveryHistory,
              rawGuards, collectedAt, at}, read after the preview and before the deadline. rawGuards repeats
              every native guard and the blocker afresh; a missing one holds. Authority is re-read at its at.
  message     {id, runId, source native|schedule, role, author, text}
  ownership   [{owner, role Coordinator|Driver|Worker, topLevel, scope, authorityEvidence, nextActionEvidence[]}]
  blocker     {kind check|review|upstream-pr|dependency, id, state unexplained|open|cleared, nonHuman: true,
              inspectedAt, evidence}
  deliveryHistory {known, entries[{key [host, threadId, conditionId], outcome accepted|queued|running|ambiguous,
              id, evidence}]}
  recovery    {scope, expectedHost (from the recovery binding), owner (existing designated recovery thread),
              trigger {source user|authorized-schedule, mode,
              scope, evidence}, existingThread: true, model, effort, expiresAt, canaryEvidence, scopeExclusive: true,
              idempotencyVerified: true, deliveryReadbackVerified: true, cleanupOwner, schedule null (explicit
              invocation) | {id, owner, scope, expiresAt, bindingVerified: true, evidence}}
  cleanup     {owner, scope, reason completed|cancelled|expired|empty|handoff, authorized: true, authorityEvidence,
              inventoryKnown: true, openRegistrationsKnown, openRegistrations[], resources[{id, owner, scope,
              kind "schedule", lifetime "run"|"shared", registrations[], evidence}], messages[{id, owner, scope,
              source "schedule", scheduleId, duplicate: true, evidence}], readback? {known, scheduleIds,
              messageIds, evidence}}
Terms are pass/fail/unknown/n/a with evidence, never an aggregate authority verdict.
Owner rows also carry non-gating signals {wakeNative pass|fail|unknown|n/a, legacyWaitBlock}.
Exit: 0 complete report (including failed criteria), 1 invalid input, 2 incomplete/unknown.
For recovery, use complete native activity and absolute installed wait.mjs paths.
A self-check command must name node or its absolute path and an allowed absolute helper path.
`;

// The trusted wait.mjs installed beside this preview derives every plan; no caller argv runs.
const HELPER = fileURLToPath(new URL('./wait.mjs', import.meta.url));
const id = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$/.test(value) && !value.includes('..');
const absolute = (value) => typeof value === 'string' && /^\/[A-Za-z0-9._/@+-]+$/.test(value) && !value.split('/').includes('..');
const strings = (value) => Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string');
const workspace = (owner) => (owner.workspacePath == null ? [] : ['--workspace', owner.workspacePath]);

// Exact local read argv for the named owner thread and run.
function localPlan(input, owner) {
  if (!(input.stateDir === undefined || absolute(input.stateDir))) return null;
  return { argv: [process.execPath, HELPER, 'read', '--thread', owner.threadId, '--run', owner.latestRunId,
    ...workspace(owner), ...(input.stateDir === undefined ? [] : ['--state-dir', input.stateDir])],
  timeoutMs: 10000, maxStdoutBytes: 65536 };
}
function contactRefusal(receipt, host) {
  const refusal = receipt?.schemaVersion === 1 && receipt.host === host && Array.isArray(receipt.terms)
    && receipt.terms.find(entry => entry?.term === 'contact' && entry.state === 'fail'
      && typeof entry.evidence === 'string' && entry.evidence.length <= 2048);
  return refusal ? refusal.evidence : null;
}

// The installed helper either issues a deferred plan or reports why contact was refused.
function remotePlan(input, owner, remaining, spawn) {
  if (!absolute(input.bindingPath) || !(remaining > 0)) return {};
  const flags = ['--host', owner.host, '--binding', input.bindingPath, '--thread', owner.threadId,
    '--run', owner.latestRunId, ...workspace(owner)];
  try {
    const out = spawn([process.execPath, HELPER, 'ssh-argv', ...flags],
      { cwd: '/', stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: Math.min(10000, remaining) });
    const plan = JSON.parse(out.stdout.toString());
    if (out.exitCode === 2) return { refused: contactRefusal(plan, owner.host) };
    if (out.exitCode !== 0 || !isObj(plan) || plan.host !== owner.host || plan.environmentId !== owner.environmentId
        || !strings(plan.argv) || !Number.isInteger(plan.timeoutMs) || !Number.isInteger(plan.maxStdoutBytes)) return {};
    const [node, helper, command, expect, fingerprint, ...args] = plan.argv;
    if (node === process.execPath && helper === HELPER && command === 'ssh-read' && expect === '--expect'
        && /^[a-f0-9]{64}$/.test(fingerprint ?? '') && args.length === flags.length
        && args.every((value, i) => value === flags[i])) return { plan };
  } catch { /* The planner did not return a usable receipt. */ }
  return {};
}
// A caller's saved plan only ever confirms the derived one; any differing field holds.
const confirms = (saved, plan) => saved === undefined || (isObj(saved)
  && ['argv', 'host', 'environmentId', 'allowedHelperPaths'].every((key) => JSON.stringify(saved[key]) === JSON.stringify(plan[key])));

// Runs argv with cwd / and no shell, killing it past maxBytes of stdout or timeoutMs.
export async function boundedRun(argv, { timeoutMs, maxBytes }) {
  let child;
  try { child = spawn(argv[0], argv.slice(1), { cwd: '/', env: helperEnv(), stdio: ['ignore', 'pipe', 'ignore'] }); } catch {
    return { exitCode: null, stdout: null };
  }
  const exited = new Promise((resolve) => {
    child.once('error', () => resolve(null));
    child.once('exit', resolve);
  });
  const timer = setTimeout(() => {
    complete = false;
    child.kill('SIGKILL');
    child.stdout.destroy();
  }, timeoutMs);
  const chunks = [];
  let size = 0;
  let complete = true;
  try {
    for await (const chunk of child.stdout) {
      size += chunk.length;
      if (size > maxBytes) { complete = false; child.kill('SIGKILL'); break; }
      chunks.push(chunk);
    }
  } catch { complete = false; }
  const exitCode = await exited;
  clearTimeout(timer);
  if (!complete || exitCode === null || child.signalCode) return { exitCode: null, stdout: null };
  return { exitCode, stdout: Buffer.concat(chunks) };
}

// One bounded wait.mjs read for one named owner, stamped with the collector's clock and destination.
export async function readback(input, { run = boundedRun, now = Date.now, planSpawn = runSync } = {}) {
  const request = isObj(input) ? input : {};
  const owner = isObj(request.owner) ? request.owner : null;
  const remote = request.bindingPath !== undefined;
  const deadline = Date.parse(request.deadlineAt);
  const remaining = deadline - now();
  const terms = [
    term('owner', owner && identity(owner) && id(owner.threadId) && id(owner.latestRunId)
      && (owner.workspacePath == null || absolute(owner.workspacePath)) ? 'pass' : 'fail', 'exact owner thread and latest run'),
    term('ssh-mode', !remote || ['recovery', 'send-check'].includes(request.mode) ? 'pass' : 'fail',
      'cross-host SSH runs only in recovery or send-check'),
    term('route', remote !== (request.local === true) ? 'pass' : 'fail', 'exactly one of bindingPath or local'),
    term('pass-budget', remaining > 0 ? 'pass' : 'fail', `${Number.isFinite(remaining) ? remaining : 'unknown'} ms left`),
  ];
  const result = (waitRecord = null) => ({ schemaVersion: 1, terms, waitRecord });
  if (terms.some((entry) => entry.state !== 'pass')) return result();
  const { plan, refused } = remote ? remotePlan(request, owner, remaining, planSpawn) : { plan: localPlan(request, owner) };
  terms.push(term('plan', plan && confirms(request.plan, plan) ? 'pass' : 'fail',
    refused ?? (remote ? 'derived by wait.mjs ssh-argv from the private binding' : 'derived local wait.mjs read')));
  if (terms.at(-1).state !== 'pass') return result();
  const left = deadline - now(); // planning may have used the budget
  terms.push(term('transport-budget', left > 0 ? 'pass' : 'fail', `${left} ms left before the read`));
  if (left <= 0) return result();
  let out;
  try {
    out = await run(plan.argv, { timeoutMs: Math.min(plan.timeoutMs, 10000, left), maxBytes: Math.min(plan.maxStdoutBytes, 65536) });
  } catch { out = { exitCode: null, stdout: null }; }
  const readAt = now();
  let envelope = null;
  try { envelope = out?.stdout ? JSON.parse(out.stdout.toString()) : null; } catch { envelope = null; }
  const denied = remote && out?.exitCode === 2 && contactRefusal(envelope, owner.host);
  const ok = readAt < deadline && out?.exitCode === 0 && envelopeOk(envelope) && validRecord(envelope.record) && envelope.host === owner.host
    && sameRun(envelope, envelope.record) && envelope.record.runId === owner.latestRunId;
  terms.push(term('readback', ok ? 'pass' : 'unknown',
    denied || `exit ${out?.exitCode ?? 'none'}; complete helper envelope before the deadline ${ok}`));
  return result(ok ? { ...envelope, readAt: new Date(readAt).toISOString(),
    destinationHost: owner.host, destinationEnvironmentId: owner.environmentId } : null);
}

async function savedObservation(path) {
  const file = await open(path, 'r');
  try {
    const limit = 8 * 1024 * 1024;
    if ((await file.stat()).size > limit) throw Error('input exceeds 8 MiB');
    const chunks = [];
    let total = 0;
    for await (const chunk of file.createReadStream({ autoClose: false, end: limit })) {
      total += chunk.length;
      if (total > limit) throw Error('input exceeds 8 MiB');
      chunks.push(chunk);
    }
    return parseSaved(Buffer.concat(chunks));
  } finally {
    await file.close();
  }
}

export async function main(args) {
  if (args.length === 1 && args[0] === '--help') { process.stdout.write(HELP); return 0; }
  let mode = 'status';
  let path;
  const seen = new Set();
  for (let index = 0; index < args.length; index += 2) {
    const flag = args[index];
    const value = args[index + 1];
    if (!['--mode', '--input'].includes(flag) || !value || value.startsWith('--') || seen.has(flag)) {
      throw Error('use --help; unknown, repeated or missing flag value');
    }
    seen.add(flag);
    if (flag === '--mode') mode = value;
    else path = value;
  }
  if (!path) throw Error('--input is required');
  const input = await savedObservation(path);
  if (mode === 'readback') {
    const read = await readback(input);
    process.stdout.write(`${JSON.stringify(read, null, 2)}\n`);
    return read.waitRecord ? 0 : 2;
  }
  const result = evaluate(input, mode);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  const terms = [...result.coverage, ...result.owners.flatMap((owner) => owner.terms), ...(result.cleanup?.terms ?? [])];
  return terms.some((entry) => entry.state === 'unknown') ? 2 : 0;
}

if (import.meta.main) {
  try { process.exitCode = await main(process.argv.slice(2)); }
  catch (error) { process.stderr.write(`voa: ${error.message}\n`); process.exitCode = 1; }
}
