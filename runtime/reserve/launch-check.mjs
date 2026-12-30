// Adapted from Axstack 12.0.0, scripts/launch-check.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { readFileSync, statSync } from 'node:fs';
import { modelFamily } from './model-binding.mjs';
import {
  compareFinal, compareInitial, isSavedAttempt, verifyRemoteCancel,
} from './remote-reconcile.mjs';

const LAB_FAMILY = { claude: 'claude', openai: 'codex', codex: 'codex', google: 'google', grok: 'grok' };
const EFFORT_IDS = ['effort', 'reasoningEffort', 'thought_level'];
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;
const ACTIVE = ['preparing', 'queued', 'starting', 'running', 'waiting'];
const TERMINAL = ['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'];
const STOPPED = ['cancelled', 'interrupted'];
const WORK_STATES = ['working', 'waiting_for_children', 'result_available'];
const ROLES = ['implementation', 'review', 'research', 'test', 'general', 'design'];
const RUNTIME_MODES = ['approval-required', 'auto-accept-edits', 'auto', 'full-access'];
const ECHO_KEYS = ['delegateArgs', 'target'];
const REMOTE_MODES = new Map([
  ['compare-initial', compareInitial],
  ['compare-final', compareFinal],
  ['verify-remote-cancel', verifyRemoteCancel],
]);

const help = `Usage:
  ${process.execPath} launch-check.mjs compare --request FILE --projection FILE [--writer-lab LAB ...]
      [--parent-runtime-mode MODE [--supervised]] [--json]
  ${process.execPath} launch-check.mjs verify-cancel --projection FILE --task ID [--json]

Compare the binding a parent requested for a delegated child with the binding the
child's own T3 reads show, and verify that a cancelled task stopped.

--request FILE     Parent-side JSON with exactly these keys (any other key, an omitted key or a
                   bad value exits 1): {taskId, childThreadId, parentWorktreePath|null,
                   environmentId, projectId, runtimeMode, delegateArgs: {role, isolation
                   worktree|shared, target: {providerInstanceId, model, options: {ID: string|boolean}}}}.
                   runtimeMode ${RUNTIME_MODES.join('|')}
                   role ${ROLES.join('|')}
                   delegateArgs is the dispatch output used unchanged; taskId and childThreadId come
                   from the delegate_task result.
--projection FILE  Exactly {task: <task_status(taskId) result>, thread: <t3_thread_read(childThreadId)
                   result>} saved by the parent. Each read may be raw or an MCP result: isError must be
                   absent or false, content must be a list, structuredContent wins and any text content
                   must parse to the same value; without structuredContent exactly one text item is
                   used. Reads may carry extra fields. Fields used, all required (|null where nullable):
                   task: taskId, childThreadId, link, status, workState, latestTerminalStatus|null,
                     providerInstanceId, model, executedModel|null, options [{id, value}] with unique ids.
                   thread.thread: threadId, projectId, link, status, latestRunId|null, activeRunId|null,
                     runCount, providerInstanceId, model, runtimeMode, worktreePath|null.
                   thread.recentRuns: [{runId, ordinal, status, providerInstanceId, model, executedModel|null}]
                     with unique runId and ordinal. Older runs need only runId, ordinal and status.
                   verify-cancel only: task.latestTerminalStatus. compare only: both links, every
                     providerInstanceId, model and executedModel, task.options, thread.projectId,
                     runtimeMode and worktreePath. Each mode ignores the fields it does not read.
                   A link is a bare t3-thread://v2/<environment>/<thread> or a markdown link ending in
                     (that destination); its thread must be the read's own thread (task: childThreadId).
                   A malformed or contradictory witness is unknown, never pass.
--writer-lab LAB   Repeatable writer lab (claude, openai, google, grok) or writer model ID.
                   Enables the reviewer-lab term for a review role; otherwise it is n/a.
--parent-runtime-mode MODE
                   compare only: parent's authorized runtimeMode (${RUNTIME_MODES.join('|')}).
                   For shared children, reject requested or observed approval-required
                   unless the parent uses it or --supervised is set.
--supervised       compare only, requires --parent-runtime-mode. Use only when the
                   user explicitly asks for a supervised child. The observed child mode
                   must still match the requested child mode.
--task ID          verify-cancel: the exact delegate_task taskId that was cancelled.
--json             Print the JSON report (default output is also JSON).
--help             Show this help.

Run pointers: the latest run is the unique highest ordinal; its runId must equal latestRunId and
its ordinal runCount; every older run is terminal; activeRunId is null with a terminal latest run
or equals it with an active one; thread.status equals the latest run status; task.workState is
working for an active latest run, else result_available or waiting_for_children; task.status is
active for an active latest run and terminal when workState is result_available (any status with
waiting_for_children). Otherwise every term that reads the latest run is unknown.
Active statuses: preparing queued starting running waiting. Terminal: completed failed cancelled
interrupted rolled_back.

Each term lists its witnesses. Any witness that disagrees with the request fails; otherwise any
missing or malformed witness is unknown; otherwise it passes.
compare terms, in order:
  thread        task.taskId equals the requested taskId; task.childThreadId and thread.threadId
                equal the requested childThreadId. Requested fields (delegateArgs, target) inside a
                read fail as an echo. Unless thread passes every later term is unknown.
  environment   the segment after t3-thread://v2/ in thread.link and in task.link.
  project       thread.projectId.
  provider      thread, task and latest run providerInstanceId.
  model         thread, task and latest run model, and the executedModel of the latest run and of
                the task: exact, or MODEL-EFFORT (gemini-4-neon-high is gemini-4-neon at high).
                A null executedModel is unknown.
  effort        requested option effort|reasoningEffort|thought_level (two aliases are malformed).
                Observed: the task option and every executedModel suffix. Any observed effort that
                differs fails; none observed is unknown. With no requested effort it is n/a only
                when none is observed.
  runtime-mode  thread.runtimeMode equals the request. With --parent-runtime-mode, also
                apply the shared child check above, even if only the request shows
                approval-required and the thread mode is missing.
  isolation     worktree needs a non-null worktreePath that differs from parentWorktreePath;
                shared needs the parent's own path (null equals null).
  reviewer-lab  review role with --writer-lab: each executed model family (model-binding.mjs)
                must differ from every writer family.

verify-cancel terms, in order:
  thread        task.childThreadId equals thread.threadId.
  cancelled     all of: task.taskId equals --task; task.status and task.latestTerminalStatus are
                cancelled or interrupted; task.workState is result_available; and from a matching
                thread read: thread.status cancelled or interrupted, activeRunId null, no run in
                the window active, and the latest run cancelled or interrupted.

Freshness: read both after the child's first run starts (compare) or after task_cancel
returns (verify-cancel). A read made before that is not evidence.
Effects: reads the named files only. No writes, network, T3 calls or subprocesses.
Output: {schemaVersion:1, tool, mode, terms:[{term, state, evidence}], cancel, grantsAuthority:false}.
compare sets cancel to {taskId, threadId} when any term fails; the caller cancels that task
with task_cancel and then runs verify-cancel. Output never grants authority.
Exit: 0 every applicable term passes, 1 invalid input or usage, 2 any fail or unknown.

Remote usage:
  ${process.execPath} launch-check.mjs MODE --request FILE --projection FILE [--json]
  MODE is compare-initial, compare-final or verify-remote-cancel.

Use trusted driver storage and UTF-8 JSON files up to 8 MiB each.
Remote request: {schemaVersion:1, attemptId, clientRequestId, marker,
  savedAt,
  parent:{environmentId,threadId,runId}, writerLabs:[],
  target:{environmentId,projectId,label,projectPath,role,isolation,
    providerInstanceId,model,options,runtimeMode},
  inputs:{grantId,briefSha256,repository,base,head,paths}}.
Use UTC ISO timestamps with milliseconds. "head" pins the input head.
Remote projection: {receipt, task, peer, witnesses}.
  receipt: {attemptId,parent,clientRequestId,marker,result} from the
    original call. result is delegate_task and task is task_status.
  peer: {environmentId,label,observedAt,pages:[{afterPosition,read}]}.
    Collect complete forward activity pages from position -1. Include
    the original run in recentRuns and an exact standalone
    "Placement-Original: <marker>" line in its first local prompt.
  witnesses: independent driver observations bound by attemptId,
    environmentId, threadId, runId and observedAt. Preserve verified
    provenance. Request echoes and child claims cannot supply witnesses.
    inputs: {source:"verified-inputs",
      assignment:{...inputs,parent,role},options?,
      workspace:{projectId,projectPath,worktreePath,isolation}}.
    execution: {source:"provider-turn",providerInstanceId,model,effort}.
      Compare-final needs observed effort if the executed model does not
      encode it. Compare-initial may report executionPending.
    output: {source:"verified-output",itemId,textSha256,head,paths}.
      Compare-final needs the verified original result and output scope.
    effects: {source:"verified-effects",settled}. Verify-remote-cancel
      needs evidence observed after the stop. Include taskObservedAt
      and cancellation:{completedAt,result} from task_cancel.
Peer and witness reads must be within 60 seconds of the driver's clock.
The CLI samples the local wall clock. It ignores a projection's now.
Remote exit 0 means verified evidence (including initial pending
execution). Exit 1 means invalid input or usage. Exit 2 means drift or
unresolved evidence. An initial drift may identify the original task.
The report grants no authority to retry, release or submit.
Import remote-reconcile.mjs to reconcile a lost receipt.
Remote effects: reads named files only. No writes, network, T3 calls,
subprocesses or scratch files.
`;


// ---- Decoding: raw JSON becomes typed values or Unknown; nothing invalid is filtered or defaulted.
class Unknown {
  constructor(path, reason) { this.path = path; this.reason = reason; }
}
const isUnknown = (value) => value instanceof Unknown;
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.length > 0;
const textOrNull = (value) => value === null || text(value);
const oneOf = (values) => (value) => values.includes(value);
const count = (value) => Number.isSafeInteger(value) && value >= 0;
const canonical = (value) => JSON.stringify(value, (_, x) => record(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x);

// One required field: its value when valid, else Unknown naming the path.
function field(source, key, path, valid) {
  if (isUnknown(source)) return source;
  if (!Object.hasOwn(source, key)) return new Unknown(`${path}.${key}`, 'missing');
  return valid(source[key]) ? source[key] : new Unknown(`${path}.${key}`, 'malformed');
}

function exactKeys(value, keys, path) {
  if (!record(value) || Object.keys(value).length !== keys.length || !keys.every((key) => Object.hasOwn(value, key))) {
    throw Error(`invalid request: ${path} must have exactly ${keys.join(', ')}`);
  }
}

// The effort among decoded options: null for none, Unknown for two aliases or a non-string value.
function effortOf(options, path) {
  if (isUnknown(options)) return options;
  const aliases = options.filter((option) => EFFORT_IDS.includes(option.id));
  if (aliases.length > 1) return new Unknown(path, 'two effort aliases');
  if (!aliases.length) return null;
  return text(aliases[0].value) ? aliases[0].value : new Unknown(path, 'effort value is not a string');
}

function decodeRequest(raw) {
  exactKeys(raw, ['taskId', 'childThreadId', 'parentWorktreePath', 'environmentId', 'projectId', 'runtimeMode', 'delegateArgs'], 'request');
  exactKeys(raw.delegateArgs, ['role', 'isolation', 'target'], 'request.delegateArgs');
  const target = raw.delegateArgs.target;
  exactKeys(target, ['providerInstanceId', 'model', 'options'], 'request.delegateArgs.target');
  const valid = [text(raw.taskId), text(raw.childThreadId), textOrNull(raw.parentWorktreePath), text(raw.environmentId),
    text(raw.projectId), RUNTIME_MODES.includes(raw.runtimeMode), ROLES.includes(raw.delegateArgs.role),
    ['worktree', 'shared'].includes(raw.delegateArgs.isolation), text(target.providerInstanceId), text(target.model),
    record(target.options) && Object.values(target.options).every((value) => text(value) || typeof value === 'boolean')];
  if (!valid.every(Boolean)) throw Error('invalid request: see --help for the schema');
  const options = Object.entries(target.options).map(([id, value]) => ({ id, value }));
  return {
    taskId: raw.taskId, childThreadId: raw.childThreadId, parentWorktreePath: raw.parentWorktreePath,
    environmentId: raw.environmentId, projectId: raw.projectId, runtimeMode: raw.runtimeMode,
    role: raw.delegateArgs.role, isolation: raw.delegateArgs.isolation,
    providerInstanceId: target.providerInstanceId, model: target.model,
    effort: effortOf(options, 'request.delegateArgs.target.options'),
  };
}

// An MCP result or a raw read; contradictory or error wrappers are Unknown.
function unwrap(raw, path) {
  if (!record(raw)) return new Unknown(path, 'not an object');
  if (!['structuredContent', 'content', 'isError'].some((key) => Object.hasOwn(raw, key))) return raw;
  if (Object.hasOwn(raw, 'isError') && raw.isError !== false) return new Unknown(`${path}.isError`, 'tool error');
  if (!Array.isArray(raw.content)) return new Unknown(`${path}.content`, 'missing or not a list');
  const texts = [];
  for (const item of raw.content) {
    if (!record(item) || !text(item.type)) return new Unknown(`${path}.content`, 'malformed item');
    if (item.type !== 'text') continue;
    if (typeof item.text !== 'string') return new Unknown(`${path}.content`, 'malformed text item');
    try { texts.push(JSON.parse(item.text)); } catch { return new Unknown(`${path}.content`, 'text item is not JSON'); }
  }
  if (Object.hasOwn(raw, 'structuredContent')) {
    if (!record(raw.structuredContent)) return new Unknown(`${path}.structuredContent`, 'not an object');
    const value = canonical(raw.structuredContent);
    return texts.every((item) => canonical(item) === value) ? raw.structuredContent
      : new Unknown(`${path}.content`, 'text content disagrees with structuredContent');
  }
  return texts.length === 1 && record(texts[0]) ? texts[0] : new Unknown(`${path}.content`, 'expected one JSON text item');
}

const LINK = /^t3-thread:\/\/v2\/([^/\s()]+)\/([^/\s()]+)$/;
// The environment named by a link destination that points at this read's own thread; titles never count.
function environmentOf(link, ownThread) {
  if (isUnknown(link)) return link;
  if (isUnknown(ownThread)) return ownThread;
  const destination = /\]\(([^()\s]*)\)$/.exec(link)?.[1] ?? link;
  const parts = LINK.exec(destination);
  if (!parts) return new Unknown('link', 'no t3-thread://v2/<environment>/<thread> destination');
  return parts[2] === ownThread ? parts[1] : new Unknown('link', 'link destination names another thread');
}
const echoed = (value) => record(value) && ECHO_KEYS.some((key) => Object.hasOwn(value, key));

function decodeTask(raw) {
  const task = unwrap(raw, 'projection.task');
  const at = (key, valid) => field(task, key, 'task', valid);
  const options = at('options', (v) => Array.isArray(v) && v.every((o) => record(o) && text(o.id) && (text(o.value) || typeof o.value === 'boolean')) &&
    new Set(v.map((o) => o.id)).size === v.length);
  const childThreadId = at('childThreadId', text);
  return {
    echo: echoed(task),
    taskId: at('taskId', text), childThreadId, environment: environmentOf(at('link', text), childThreadId),
    status: at('status', oneOf([...ACTIVE, ...TERMINAL])), workState: at('workState', oneOf(WORK_STATES)),
    latestTerminalStatus: at('latestTerminalStatus', (v) => v === null || TERMINAL.includes(v)),
    providerInstanceId: at('providerInstanceId', text), model: at('model', text), executedModel: at('executedModel', textOrNull),
    effort: effortOf(isUnknown(options) ? options : options.map((o) => ({ id: o.id, value: o.value })), 'task.options'),
  };
}

function decodeRun(raw, index) {
  const path = `thread.recentRuns[${index}]`;
  if (!record(raw)) return new Unknown(path, 'not an object');
  const at = (key, valid) => field(raw, key, path, valid);
  const run = { runId: at('runId', text), ordinal: at('ordinal', (v) => Number.isSafeInteger(v) && v >= 1),
    status: at('status', oneOf([...ACTIVE, ...TERMINAL])) };
  const bad = Object.values(run).find(isUnknown);
  return bad ?? { ...run, providerInstanceId: at('providerInstanceId', text), model: at('model', text),
    executedModel: at('executedModel', textOrNull) };
}

function decodeThread(raw) {
  const read = unwrap(raw, 'projection.thread');
  const thread = field(read, 'thread', 'thread', record);
  const at = (key, valid) => field(thread, key, 'thread.thread', valid);
  const list = field(read, 'recentRuns', 'thread', Array.isArray);
  let runs = isUnknown(list) ? list : list.map(decodeRun);
  if (!isUnknown(runs)) {
    runs = runs.find(isUnknown) ?? runs;
    if (!isUnknown(runs) && (new Set(runs.map((r) => r.runId)).size !== runs.length || new Set(runs.map((r) => r.ordinal)).size !== runs.length)) {
      runs = new Unknown('thread.recentRuns', 'duplicate runId or ordinal');
    }
  }
  if (!isUnknown(runs)) runs = [...runs].sort((a, b) => b.ordinal - a.ordinal);
  const threadId = at('threadId', text);
  return {
    echo: echoed(read) || echoed(thread),
    threadId, projectId: at('projectId', text), environment: environmentOf(at('link', text), threadId),
    status: at('status', oneOf(['idle', ...ACTIVE, ...TERMINAL])), latestRunId: at('latestRunId', textOrNull),
    activeRunId: at('activeRunId', textOrNull), runCount: at('runCount', count),
    providerInstanceId: at('providerInstanceId', text), model: at('model', text), runtimeMode: at('runtimeMode', text),
    worktreePath: at('worktreePath', textOrNull), runs,
  };
}

function decodeProjection(path) {
  let raw;
  try { raw = JSON.parse(readFileSync(path, 'utf8')); } catch { raw = undefined; }
  if (!record(raw) || Object.keys(raw).length !== 2 || !Object.hasOwn(raw, 'task') || !Object.hasOwn(raw, 'thread')) {
    const missing = new Unknown('projection', 'expected exactly {task, thread}');
    return { task: decodeTask(missing), thread: decodeThread(missing) };
  }
  return { task: decodeTask(raw.task), thread: decodeThread(raw.thread) };
}

// ---- Reconciling: the latest run only when every run pointer agrees.
function latestRun(task, thread) {
  const { runs } = thread;
  if (isUnknown(runs)) return runs;
  const bad = [thread.latestRunId, thread.activeRunId, thread.runCount, thread.status, task.workState, task.status].find(isUnknown);
  if (bad) return bad;
  if (!runs.length) return new Unknown('thread.recentRuns', 'no runs');
  const [latest, ...older] = runs;
  const active = ACTIVE.includes(latest.status);
  const checks = [
    [latest.runId === thread.latestRunId, 'latestRunId is not the highest-ordinal run'],
    [latest.ordinal === thread.runCount, 'runCount is not the latest ordinal'],
    [older.every((run) => TERMINAL.includes(run.status)), 'an older run is not terminal'],
    [active ? thread.activeRunId === latest.runId : thread.activeRunId === null, 'activeRunId disagrees with the latest run'],
    [thread.status === latest.status, 'thread status disagrees with the latest run'],
    [active ? task.workState === 'working' : task.workState !== 'working', 'task workState disagrees with the latest run'],
    [!active || ACTIVE.includes(task.status), 'task status is terminal beside an active latest run'],
    [task.workState !== 'result_available' || TERMINAL.includes(task.status), 'task status is active beside an available result'],
  ];
  const failed = checks.find(([ok]) => !ok);
  return failed ? new Unknown('thread.recentRuns', failed[1]) : latest;
}

// ---- Evaluating: unanimous witnesses over decoded values only.
const shown = (value) => isUnknown(value) ? { unknown: value.path, reason: value.reason } : value;
/** @returns {[string, any]} */
function unanimous(expected, witnesses) {
  const values = Object.values(witnesses);
  const state = values.some((v) => !isUnknown(v) && v !== expected) ? 'fail' : values.some(isUnknown) ? 'unknown' : 'pass';
  return [state, { expected, witnesses: Object.fromEntries(Object.entries(witnesses).map(([k, v]) => [k, shown(v)])) }];
}
const fromRun = (latest, key) => isUnknown(latest) ? latest : latest[key];
// An executed model split into the model and its effort suffix.
function executed(value, requested) {
  if (isUnknown(value)) return { model: value, effort: value };
  if (value === null) {
    const pending = new Unknown('executedModel', 'not executed yet');
    return { model: pending, effort: pending };
  }
  const suffix = value === requested ? null : EFFORT_SUFFIX.exec(value);
  return { model: suffix ? suffix[1] : value, effort: suffix ? suffix[2] : null };
}
const writerFamily = (lab) => Object.hasOwn(LAB_FAMILY, lab) ? LAB_FAMILY[lab] : modelFamily(lab);

/** @returns {[string, any]} */
function effortTerm(wanted, observed) {
  const evidence = { expected: shown(wanted), witnesses: Object.fromEntries(Object.entries(observed).map(([k, v]) => [k, shown(v)])) };
  const values = Object.values(observed);
  const known = values.filter((v) => !isUnknown(v) && v !== null);
  if (isUnknown(wanted)) return ['unknown', evidence];
  if (wanted === null) return [known.length || values.some(isUnknown) ? 'unknown' : 'n/a', evidence];
  if (known.some((v) => v !== wanted)) return ['fail', evidence];
  return [values.some(isUnknown) || !known.length ? 'unknown' : 'pass', evidence];
}

function compareTerms(req, { task, thread }, writerLabs, parentRuntimeMode, supervised = false) {
  const echo = task.echo || thread.echo;
  const [idState, idEvidence] = unanimous(req.childThreadId, { 'task.childThreadId': task.childThreadId, 'thread.threadId': thread.threadId });
  const [taskState, taskEvidence] = unanimous(req.taskId, { 'task.taskId': task.taskId });
  const threadState = echo || [idState, taskState].includes('fail') ? 'fail' : [idState, taskState].includes('unknown') ? 'unknown' : 'pass';
  const latest = latestRun(task, thread);
  const runExec = executed(fromRun(latest, 'executedModel'), req.model);
  const taskExec = executed(task.executedModel, req.model);
  /** @returns {[string, any]} */
  const reviewerLab = () => {
    if (req.role !== 'review' || writerLabs.length === 0) return ['n/a', { role: req.role }];
    const models = { 'latestRun.executedModel': runExec.model, 'task.executedModel': taskExec.model };
    const families = Object.values(models).map((m) => isUnknown(m) ? m : modelFamily(m));
    const writers = writerLabs.map(writerFamily);
    const state = families.some((f) => !isUnknown(f) && f !== null && writers.includes(f)) ? 'fail'
      : families.some((f) => isUnknown(f) || f === null) ? 'unknown' : 'pass';
    return [state, { writerFamilies: writers, reviewerFamilies: families.map((f) => shown(f)) }];
  };
  /** @returns {[string, any]} */
  const runtimeMode = () => {
    const [state, evidence] = unanimous(req.runtimeMode, { 'thread.runtimeMode': thread.runtimeMode });
    if (parentRuntimeMode === undefined) return [state, evidence];
    const context = { ...evidence, parentRuntimeMode, supervised };
    if (threadState === 'pass' && req.isolation === 'shared' && parentRuntimeMode !== 'approval-required' &&
        !supervised && (req.runtimeMode === 'approval-required' || thread.runtimeMode === 'approval-required')) {
      return ['fail', { ...context, readOnlySubstitutionBlocked: true }];
    }
    return [state, context];
  };
  /** @returns {[string, any]} */
  const isolation = () => {
    const path = thread.worktreePath;
    const evidence = { requested: req.isolation, worktreePath: shown(path), parentWorktreePath: req.parentWorktreePath };
    if (isUnknown(path)) return ['unknown', evidence];
    const ok = req.isolation === 'shared' ? path === req.parentWorktreePath : path !== null && path !== req.parentWorktreePath;
    return [ok ? 'pass' : 'fail', evidence];
  };
  /** @type {Array<[string, [string, any]]>} */
  const rows = [
    ['environment', unanimous(req.environmentId, { 'thread.link': thread.environment, 'task.link': task.environment })],
    ['project', unanimous(req.projectId, { 'thread.projectId': thread.projectId })],
    ['provider', unanimous(req.providerInstanceId, { 'thread.providerInstanceId': thread.providerInstanceId,
      'task.providerInstanceId': task.providerInstanceId, 'latestRun.providerInstanceId': fromRun(latest, 'providerInstanceId') })],
    ['model', unanimous(req.model, { 'thread.model': thread.model, 'task.model': task.model, 'latestRun.model': fromRun(latest, 'model'),
      'latestRun.executedModel': runExec.model, 'task.executedModel': taskExec.model })],
    ['effort', effortTerm(req.effort, { 'task.options': task.effort, 'latestRun.executedModel': runExec.effort, 'task.executedModel': taskExec.effort })],
    ['runtime-mode', runtimeMode()],
    ['isolation', isolation()],
    ['reviewer-lab', reviewerLab()],
  ];
  /** @type {Array<{term: string, state: string, evidence: any}>} */
  const terms = [{ term: 'thread', state: threadState, evidence: { echo, taskId: taskEvidence, childThreadId: idEvidence } }];
  // Facts from a wrong or unproven thread describe nothing; only the role-based n/a survives.
  for (const [term, [state, evidence]] of rows) {
    const trusted = threadState === 'pass' || (term === 'reviewer-lab' && state === 'n/a');
    terms.push({ term, state: trusted ? state : 'unknown', evidence });
  }
  return terms;
}

function cancelTerms(taskId, { task, thread }) {
  const ids = [task.childThreadId, thread.threadId];
  const threadState = ids.some(isUnknown) ? 'unknown' : ids[0] === ids[1] ? 'pass' : 'fail';
  const is = (value, valid) => isUnknown(value) ? value : valid(value);
  const stoppedStatus = (value) => STOPPED.includes(value);
  const latest = latestRun(task, thread);
  const fromThread = threadState === 'pass' ? {
    'thread.status': is(thread.status, stoppedStatus),
    'thread.activeRunId': is(thread.activeRunId, (v) => v === null),
    'thread.recentRuns': is(thread.runs, (runs) => runs.every((run) => !ACTIVE.includes(run.status))),
    'latestRun.status': is(fromRun(latest, 'status'), stoppedStatus),
  } : { 'thread read': new Unknown('thread', 'thread read does not match the task') };
  const witnesses = {
    'task.taskId': is(task.taskId, (v) => v === taskId),
    'task.status': is(task.status, stoppedStatus),
    'task.latestTerminalStatus': is(task.latestTerminalStatus, stoppedStatus),
    'task.workState': is(task.workState, (v) => v === 'result_available'),
    ...fromThread,
  };
  const values = Object.values(witnesses);
  const cancelled = values.includes(false) ? 'fail' : values.some(isUnknown) ? 'unknown' : 'pass';
  return [
    { term: 'thread', state: threadState, evidence: { 'task.childThreadId': shown(ids[0]), 'thread.threadId': shown(ids[1]) } },
    { term: 'cancelled', state: cancelled, evidence: { taskId, stopped: Object.fromEntries(Object.entries(witnesses).map(([k, v]) => [k, shown(v)])) } },
  ];
}

// ---- CLI
function parse(argv) {
  const [mode, ...rest] = argv;
  const remote = REMOTE_MODES.has(mode);
  if (!remote && !['compare', 'verify-cancel'].includes(mode)) {
    throw Error('expected compare or cancel mode, see --help');
  }
  const flags = mode === 'verify-cancel' ? ['--projection', '--task']
    : ['--request', '--projection'];
  if (mode === 'compare') flags.push('--writer-lab', '--parent-runtime-mode');
  const args = { '--writer-lab': [] };
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--json') continue;
    if (mode === 'compare' && key === '--supervised') {
      if (args[key]) throw Error(`duplicate argument: ${key}`);
      args[key] = true;
      continue;
    }
    const value = rest[++i];
    if (!flags.includes(key) || !text(value) || value.startsWith('--')) throw Error(`invalid argument: ${key}`);
    if (key === '--writer-lab') args[key].push(value);
    else if (args[key]) throw Error(`duplicate argument: ${key}`);
    else args[key] = value;
  }
  if (args['--supervised'] && !args['--parent-runtime-mode']) throw Error('--supervised requires --parent-runtime-mode');
  if (args['--parent-runtime-mode'] && !RUNTIME_MODES.includes(args['--parent-runtime-mode'])) {
    throw Error('invalid --parent-runtime-mode');
  }
  const required = mode === 'verify-cancel' ? ['--projection', '--task']
    : ['--request', '--projection'];
  for (const key of required) if (!args[key]) throw Error(`missing ${key}`);
  for (const lab of args['--writer-lab']) if (!writerFamily(lab)) throw Error(`unknown writer lab: ${lab}`);
  return { mode, args };
}

function remoteJson(path) {
  const limit = 8 * 1024 * 1024;
  const error = 'remote evidence exceeds 8 MiB';
  if (statSync(path).size > limit) throw Error(error);
  const bytes = readFileSync(path);
  if (bytes.length > limit) throw Error(error);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  return JSON.parse(decoder.decode(bytes));
}

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') { console.log(help); return 0; }
  let mode, args, req;
  try {
    ({ mode, args } = parse(argv));
    if (REMOTE_MODES.has(mode)) {
      req = remoteJson(args['--request']);
      if (!isSavedAttempt(req)) throw Error('invalid saved attempt');
      const projection = remoteJson(args['--projection']);
      if (!record(projection)) throw Error('invalid remote projection');
      const now = new Date().toISOString();
      const report = REMOTE_MODES.get(mode)(req, projection, now);
      console.log(JSON.stringify(report, null, 2));
      return report.ok ? 0 : 2;
    }
    if (mode === 'compare') req = decodeRequest(JSON.parse(readFileSync(args['--request'], 'utf8')));
  } catch (error) {
    console.error(`launch-check: ${error.message}`);
    return 1;
  }
  const projection = decodeProjection(args['--projection']);
  const terms = mode === 'compare'
    ? compareTerms(req, projection, args['--writer-lab'], args['--parent-runtime-mode'], args['--supervised'])
    : cancelTerms(args['--task'], projection);
  const failed = terms.some((row) => row.state === 'fail');
  const cancel = mode === 'compare' && failed ? { taskId: req.taskId, threadId: req.childThreadId } : null;
  console.log(JSON.stringify({ schemaVersion: 1, tool: 'launch-check', mode, terms, cancel, grantsAuthority: false }, null, 2));
  return terms.every((row) => ['pass', 'n/a'].includes(row.state)) ? 0 : 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
