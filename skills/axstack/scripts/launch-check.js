#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { modelFamily } from './model-binding.js';

const help = `Usage:
  bun launch-check.js compare --request FILE --projection FILE [--writer-lab LAB ...] [--json]
  bun launch-check.js verify-cancel --projection FILE --task ID [--json]

Compare the binding a parent requested for a delegated child with the binding the
child's own T3 reads show, and verify that a cancelled task stopped.

--request FILE     Parent-side JSON: {taskId, childThreadId, parentWorktreePath|null,
                   environmentId, projectId, runtimeMode, delegateArgs: {role, isolation
                   worktree|shared, target: {providerInstanceId, model, options: {ID: value}}}}.
                   delegateArgs is the dispatch output used unchanged. taskId and childThreadId
                   come from the delegate_task result. An unreadable or malformed request exits 1.
--projection FILE  The child's own reads saved by the parent after launch:
                   {task: <task_status(taskId) result>, thread: <t3_thread_read(childThreadId) result>}.
                   task: {taskId, childThreadId, link, status, latestTerminalStatus,
                   options: [{id, value}]}. thread: {thread: {threadId, projectId, link, runtimeMode,
                   worktreePath|null}, recentRuns: [{ordinal, status, providerInstanceId, executedModel}]}.
                   MCP structuredContent or text content wrappers are accepted for each read.
                   An unreadable projection makes every term unknown.
--writer-lab LAB   Repeatable writer lab (claude, openai, google, grok) or writer model ID.
                   Enables the reviewer-lab term for a review role; otherwise it is n/a.
--task ID          verify-cancel: the exact delegate_task taskId that was cancelled.
--json             Print the JSON report (default output is also JSON).
--help             Show this help.

The latest run is the recentRuns entry with the highest ordinal. When any run lacks an
integer ordinal or two runs share one, the latest run is ambiguous and its terms are unknown.
compare terms, in order:
  thread        task.taskId equals the requested taskId, and task.childThreadId and
                thread.threadId both equal the requested childThreadId. Requested fields
                (delegateArgs, target) inside the projection fail as an echo. A different id
                fails; a missing one is unknown. Unless thread passes every later term is unknown.
  environment   the segment after t3-thread://v2/ in thread.link; task.link must agree.
  project       thread.projectId equals the requested projectId.
  provider      the latest run's providerInstanceId equals the target.
  model         the latest run's own executedModel: exact, or MODEL-EFFORT (gemini-4-neon-high
                matches gemini-4-neon). A null or omitted executedModel is unknown.
  effort        task.options (effort, reasoningEffort, thought_level), never the request side,
                equals the requested option; an executedModel effort suffix must agree.
  runtime-mode  thread.runtimeMode equals the requested runtimeMode.
  isolation     worktreePath and parentWorktreePath are nullable; an omitted one is unknown.
                worktree needs a non-null worktreePath that differs from the parent's;
                shared needs the parent's own path (null equals null).
  reviewer-lab  review role with --writer-lab: the executed model family (model-binding.js)
                must differ from every writer family.

verify-cancel terms, in order:
  thread        task.childThreadId equals thread.threadId; a different id fails, a missing one is unknown.
  cancelled     task.taskId equals --task, and task.status, task.latestTerminalStatus or the
                latest run status (when thread passes) is cancelled or interrupted. Another
                taskId or only other states fail; no task read is unknown.

Freshness: read both after the child's first run starts (compare) or after task_cancel
returns (verify-cancel). A read made before that is not evidence.
Missing or malformed fields are unknown, never pass.
Effects: reads the named files only. No writes, network, T3 calls or subprocesses.
Output: {schemaVersion:1, tool, mode, terms:[{term, state, evidence}], cancel, grantsAuthority:false}.
compare sets cancel to {taskId, threadId} when any term fails; the caller cancels that task
with task_cancel and then runs verify-cancel. Output never grants authority.
Exit: 0 every applicable term passes, 1 invalid input or usage, 2 any fail or unknown.
`;

const LAB_FAMILY = { claude: 'claude', openai: 'codex', codex: 'codex', google: 'google', grok: 'grok' };
const EFFORT_IDS = ['effort', 'reasoningEffort', 'thought_level'];
const EFFORT_SUFFIX = /^(.+)-(low|medium|high|xhigh|max)$/;
const CANCELLED = ['cancelled', 'interrupted'];
const ECHO_KEYS = ['delegateArgs', 'target'];
const present = (value) => typeof value === 'string' && value.length > 0;
const record = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function parse(argv) {
  const [mode, ...rest] = argv;
  const flags = mode === 'compare' ? ['--request', '--projection', '--writer-lab'] : ['--projection', '--task'];
  if (!['compare', 'verify-cancel'].includes(mode)) throw Error('expected mode compare or verify-cancel');
  const args = { '--writer-lab': [] };
  for (let i = 0; i < rest.length; i++) {
    const key = rest[i];
    if (key === '--json') continue;
    const value = rest[++i];
    if (!flags.includes(key) || !present(value) || value.startsWith('--')) throw Error(`invalid argument: ${key}`);
    if (key === '--writer-lab') args[key].push(value);
    else if (args[key]) throw Error(`duplicate argument: ${key}`);
    else args[key] = value;
  }
  const required = mode === 'compare' ? ['--request', '--projection'] : ['--projection', '--task'];
  for (const key of required) if (!args[key]) throw Error(`missing ${key}`);
  for (const lab of args['--writer-lab']) if (!writerFamily(lab)) throw Error(`unknown writer lab: ${lab}`);
  return { mode, args };
}

const writerFamily = (lab) => LAB_FAMILY[lab] ?? modelFamily(lab);

function readRequest(path) {
  const req = JSON.parse(readFileSync(path, 'utf8'));
  const target = req?.delegateArgs?.target;
  const fields = ['taskId', 'childThreadId', 'environmentId', 'projectId', 'runtimeMode'];
  if (!record(req) || !fields.every((key) => present(req[key])) || !record(target) ||
      !present(target.providerInstanceId) || !present(target.model) || !present(req.delegateArgs.role) ||
      !['worktree', 'shared'].includes(req.delegateArgs.isolation) ||
      !(req.parentWorktreePath === undefined || req.parentWorktreePath === null || present(req.parentWorktreePath))) {
    throw Error('invalid request: see --help for the schema');
  }
  return req;
}

// Unwrap MCP packaging of one saved read; anything else is missing evidence.
function unwrap(value) {
  try {
    if (record(value?.structuredContent)) return value.structuredContent;
    if (Array.isArray(value?.content)) return JSON.parse(value.content.find((item) => item?.type === 'text')?.text);
  } catch { return null; }
  return record(value) ? value : null;
}

function readProjection(path) {
  let value = null;
  try { value = JSON.parse(readFileSync(path, 'utf8')); } catch { /* unreadable projection is unknown */ }
  const task = unwrap(value?.task);
  const read = unwrap(value?.thread);
  const thread = record(read?.thread) ? read.thread : null;
  const run = latestRun(read?.recentRuns);
  const echoed = [value, task, read, thread].some((part) => record(part) && ECHO_KEYS.some((key) => Object.hasOwn(part, key)));
  return { task, thread, run, echoed };
}

// The latest run only when every run has a unique integer ordinal; otherwise it is ambiguous.
function latestRun(runs) {
  if (!Array.isArray(runs) || !runs.length || !runs.every((run) => record(run) && Number.isSafeInteger(run.ordinal))) return null;
  if (new Set(runs.map((run) => run.ordinal)).size !== runs.length) return null;
  return runs.reduce((best, item) => item.ordinal > best.ordinal ? item : best);
}

const environment = (link) => present(link) ? /t3-thread:\/\/v2\/([^/)\s]+)\//.exec(link)?.[1] ?? null : null;
const optionValue = (options, ids) => {
  if (Array.isArray(options)) return options.find((option) => ids.includes(option?.id))?.value ?? null;
  return record(options) ? ids.map((id) => options[id]).find(present) ?? null : null;
};
// pass when equal, fail when both sides are known and differ, unknown when the actual side is missing.
const same = (expected, actual) => !present(actual) ? 'unknown' : expected === actual ? 'pass' : 'fail';
// Each pair is [expected, actual]: any known difference fails, any missing actual is unknown.
const allSame = (pairs) => {
  const states = pairs.map(([expected, actual]) => same(expected, actual));
  return states.includes('fail') ? 'fail' : states.includes('unknown') ? 'unknown' : 'pass';
};

function compareTerms(req, { task, thread, run, echoed }, writerLabs) {
  const ids = { taskId: task?.taskId ?? null, taskChildThreadId: task?.childThreadId ?? null, threadId: thread?.threadId ?? null };
  const threadState = echoed ? 'fail' : allSame([[req.taskId, ids.taskId], [req.childThreadId, ids.taskChildThreadId],
    [req.childThreadId, ids.threadId]]);
  /** @type {Array<{term: string, state: string, evidence: any}>} */
  const terms = [{ term: 'thread', state: threadState, evidence: { requested: { taskId: req.taskId, childThreadId: req.childThreadId },
    actual: ids, echoedRequestFields: echoed } }];
  const target = req.delegateArgs.target;
  const executed = present(run?.executedModel) ? run.executedModel : null;
  const suffix = executed && executed !== target.model ? EFFORT_SUFFIX.exec(executed) : null;
  const actualModel = suffix ? suffix[1] : executed;
  const wantEffort = optionValue(target.options, EFFORT_IDS);
  const actualEffort = optionValue(task?.options, EFFORT_IDS);
  const effort = () => {
    if (wantEffort === null && actualEffort === null && !suffix) return 'n/a';
    if (!present(wantEffort) || !present(actualEffort)) return 'unknown';
    return actualEffort === wantEffort && (!suffix || suffix[2] === wantEffort) ? 'pass' : 'fail';
  };
  const threadEnv = environment(thread?.link);
  const taskEnv = environment(task?.link);
  const env = !threadEnv || !taskEnv ? 'unknown' : threadEnv !== taskEnv ? 'fail' : same(req.environmentId, threadEnv);
  const isolation = () => {
    // Both paths are nullable values; an omitted one is unknown.
    const path = thread?.worktreePath;
    const parent = req.parentWorktreePath;
    if (!(path === null || present(path)) || !(parent === null || present(parent))) return 'unknown';
    if (req.delegateArgs.isolation === 'shared') return path === parent ? 'pass' : 'fail';
    return path !== null && path !== parent ? 'pass' : 'fail';
  };
  const reviewerLab = () => {
    if (req.delegateArgs.role !== 'review' || writerLabs.length === 0) return 'n/a';
    const family = modelFamily(actualModel);
    if (!family) return 'unknown';
    return writerLabs.some((lab) => writerFamily(lab) === family) ? 'fail' : 'pass';
  };
  /** @type {Array<[string, string, any]>} */
  const rows = [
    ['environment', env, { requested: req.environmentId, thread: threadEnv, task: taskEnv }],
    ['project', same(req.projectId, thread?.projectId), { requested: req.projectId, actual: thread?.projectId ?? null }],
    ['provider', same(target.providerInstanceId, run?.providerInstanceId), { requested: target.providerInstanceId,
      actual: run?.providerInstanceId ?? null, runOrdinal: run?.ordinal ?? null }],
    ['model', same(target.model, actualModel), { requested: target.model, executedModel: executed }],
    ['effort', effort(), { requested: wantEffort, taskOption: actualEffort, executedSuffix: suffix?.[2] ?? null }],
    ['runtime-mode', same(req.runtimeMode, thread?.runtimeMode), { requested: req.runtimeMode, actual: thread?.runtimeMode ?? null }],
    ['isolation', isolation(), { requested: req.delegateArgs.isolation,
      worktreePath: thread?.worktreePath === undefined ? 'omitted' : thread.worktreePath,
      parentWorktreePath: req.parentWorktreePath === undefined ? 'omitted' : req.parentWorktreePath }],
    ['reviewer-lab', reviewerLab(), { role: req.delegateArgs.role, reviewerFamily: modelFamily(actualModel), writerLabs }],
  ];
  // Facts from a wrong or unproven thread describe nothing; only the role-based n/a survives.
  const trusted = (term, state) => threadState === 'pass' || (term === 'reviewer-lab' && state === 'n/a');
  for (const [term, state, evidence] of rows) terms.push({ term, state: trusted(term, state) ? state : 'unknown', evidence });
  return terms;
}

function cancelTerms(taskId, { task, thread, run }) {
  const child = task?.childThreadId ?? null, threadId = thread?.threadId ?? null;
  const threadState = !present(child) || !present(threadId) ? 'unknown' : child === threadId ? 'pass' : 'fail';
  const statuses = [task?.status, task?.latestTerminalStatus, threadState === 'pass' ? run?.status : null].filter(present);
  const cancelled = !task || !present(task.taskId) ? 'unknown' : task.taskId !== taskId ? 'fail'
    : statuses.some((status) => CANCELLED.includes(status)) ? 'pass' : statuses.length ? 'fail' : 'unknown';
  return [
    { term: 'thread', state: threadState, evidence: { taskChildThreadId: child, threadId } },
    { term: 'cancelled', state: cancelled, evidence: { requested: taskId, taskId: task?.taskId ?? null, statuses } },
  ];
}

export function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') { console.log(help); return 0; }
  let mode, args, req;
  try {
    ({ mode, args } = parse(argv));
    if (mode === 'compare') req = readRequest(args['--request']);
  } catch (error) {
    console.error(`launch-check: ${error.message}`);
    return 1;
  }
  const projection = readProjection(args['--projection']);
  const terms = mode === 'compare' ? compareTerms(req, projection, args['--writer-lab']) : cancelTerms(args['--task'], projection);
  const failed = terms.some((row) => row.state === 'fail');
  const cancel = mode === 'compare' && failed ? { taskId: req.taskId, threadId: req.childThreadId } : null;
  console.log(JSON.stringify({ schemaVersion: 1, tool: 'launch-check', mode, terms, cancel, grantsAuthority: false }, null, 2));
  return terms.every((row) => ['pass', 'n/a'].includes(row.state)) ? 0 : 2;
}

if (import.meta.main) process.exitCode = main(Bun.argv.slice(2));
