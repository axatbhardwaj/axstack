#!/usr/bin/env bun
import { evaluate } from './evaluate.js';
import { HOSTS, identity, isObj, pointer, term } from './observations.js';
import { helperPath } from './records.js';

const HELP = `VOA saved-observation preview (Bun >=1.3.14)
Usage: bun voa.js [--mode status|recovery|send-check|cleanup|readback] --input <saved.json>
  --mode   Defaults to read-only status. Recovery, send-check and cleanup require explicit scope evidence.
           send-check also needs each owner's later revalidation observation.
           readback runs one wait-record.js read plan from the input {mode, plan, owner, deadlineAt}.
  --input  One saved schemaVersion:1 JSON file, at most 8 MiB.
  --help   Show flags and side effects.
Reads only the given file; writes JSON to stdout and errors to stderr.
No collection, network, sends, dispatch, scheduling, workflow selection, deletion or state.
Exception: readback spawns its plan argv once with cwd / and no shell: a local wait-record.js read,
or the ssh-argv plan only when the input mode is recovery or send-check, the plan environment matches
the owner and pass budget remains. Its timeout is min(plan.timeoutMs, remaining budget); stdout over
plan.maxStdoutBytes, any error or a mismatch gives waitRecord null with no retry.
Input rows (see ../references/observations.md for the rules):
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
  send-check  revalidation {waitRecord, activity, activityComplete, messages, historyKnown, rawGuards,
              collectedAt, at}, read after the preview and before the deadline
  message     {id, runId, source native|schedule, role, author, text}
  recovery    {scope, owner (existing designated recovery thread), trigger {source user|authorized-schedule, mode,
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
See ../references/observations.md and ../references/recovery.md.
`;

const SSH_PREFIX = ['ssh', '-T', ...['BatchMode=yes', 'StrictHostKeyChecking=yes', 'IdentitiesOnly=yes', 'ConnectTimeout=5',
  'ConnectionAttempts=1', 'ServerAliveInterval=2', 'ServerAliveCountMax=2', 'ControlMaster=no', 'ControlPath=none',
  'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'RemoteCommand=none', 'SendEnv=-*'].flatMap((option) => ['-o', option]), '--'];
const strings = (value) => Array.isArray(value) && value.length > 0 && value.every((entry) => typeof entry === 'string');

// 'ssh' for the exact wait-record.js ssh-argv plan, 'local' for a direct helper read, else null.
function planKind(plan) {
  if (!isObj(plan) || !HOSTS.includes(plan.host) || !pointer(plan.environmentId) || !strings(plan.argv)
    || !strings(plan.allowedHelperPaths) || !plan.allowedHelperPaths.every(helperPath)
    || !Number.isInteger(plan.timeoutMs) || plan.timeoutMs <= 0 || plan.timeoutMs > 10000
    || !Number.isInteger(plan.maxStdoutBytes) || plan.maxStdoutBytes <= 0 || plan.maxStdoutBytes > 65536) return null;
  const argv = plan.argv;
  const remote = argv.at(-1);
  if (argv.length === SSH_PREFIX.length + 2 && SSH_PREFIX.every((value, index) => argv[index] === value)
    && /^[a-z0-9_-]+@[a-z0-9.-]+$/.test(argv.at(-2)) && remote.startsWith("cd / && /usr/bin/env -i PATH=/usr/bin:/bin '")
    && !/[;|&<>$`\\\n]/.test(remote.slice('cd / && '.length))
    && plan.allowedHelperPaths.some((path) => remote.includes(` --no-env-file '${path}' read `))) return 'ssh';
  return (argv[0] === 'bun' || /^\/[A-Za-z0-9._/-]*\/bun$/.test(argv[0])) && argv[1] === '--no-env-file'
    && plan.allowedHelperPaths.includes(argv[2]) && argv[3] === 'read' ? 'local' : null;
}

// One bounded wait-record.js read for one owner, stamped with the collector's clock and destination.
export function readback(input, { spawn = Bun.spawnSync, now = Date.now } = {}) {
  const { plan, owner } = isObj(input) ? input : {};
  const kind = planKind(plan);
  const remaining = Date.parse(input?.deadlineAt) - now();
  const terms = [
    term('plan', kind ? 'pass' : 'fail', 'exact local read or wait-record.js ssh-argv plan'),
    term('environment', identity(owner) && plan.host === owner.host && plan.environmentId === owner.environmentId ? 'pass' : 'fail',
      `plan ${plan?.environmentId}; owner ${owner?.environmentId}`),
    term('ssh-mode', kind !== 'ssh' || ['recovery', 'send-check'].includes(input.mode) ? 'pass' : 'fail',
      'cross-host SSH runs only in recovery or send-check'),
    term('pass-budget', remaining > 0 ? 'pass' : 'fail', `${Number.isFinite(remaining) ? remaining : 'unknown'} ms left`),
  ];
  if (terms.some((entry) => entry.state !== 'pass')) return { schemaVersion: 1, waitRecord: null, terms };
  const result = spawn(plan.argv, { cwd: '/', timeout: Math.min(plan.timeoutMs, remaining),
    stdin: 'ignore', stdout: 'pipe', stderr: 'ignore' });
  const out = result.stdout ?? Buffer.alloc(0);
  let envelope = null;
  if (out.length <= plan.maxStdoutBytes) try { envelope = JSON.parse(out.toString()); } catch { envelope = null; }
  const ok = result.exitCode === 0 && envelope?.schemaVersion === 1 && envelope.host === owner.host;
  terms.push(term('readback', ok ? 'pass' : 'unknown', `exit ${result.exitCode ?? 'timeout'}; ${out.length} stdout bytes`));
  return { schemaVersion: 1, terms, waitRecord: ok ? { ...envelope, readAt: new Date(now()).toISOString(),
    destinationHost: owner.host, destinationEnvironmentId: owner.environmentId } : null };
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
  const file = Bun.file(path);
  if (file.size > 8 * 1024 * 1024) throw Error('input exceeds 8 MiB');
  if (mode === 'readback') {
    const read = readback(await file.json());
    process.stdout.write(`${JSON.stringify(read, null, 2)}\n`);
    return read.waitRecord ? 0 : 2;
  }
  const result = evaluate(await file.json(), mode);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  const terms = [...result.coverage, ...result.owners.flatMap((owner) => owner.terms), ...(result.cleanup?.terms ?? [])];
  return terms.some((entry) => entry.state === 'unknown') ? 2 : 0;
}

if (import.meta.main) {
  try { process.exitCode = await main(Bun.argv.slice(2)); }
  catch (error) { process.stderr.write(`voa: ${error.message}\n`); process.exitCode = 1; }
}
