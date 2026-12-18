#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { modelFamily } from './model-binding.js';

const help = `Usage:
  bun launch-check.js compare --request FILE --projection FILE [--writer-lab LAB ...] [--json]
  bun launch-check.js verify-cancel --projection FILE --task ID [--json]

Compare the binding a parent requested for a delegated child with the binding
the child's own T3 projection shows, and verify that a cancelled task stopped.

--request FILE     Parent-side JSON: {taskId, childThreadId, parentWorktreePath|null,
                   environmentId, projectId, runtimeMode, delegateArgs: {role, isolation
                   worktree|shared, target: {providerInstanceId, model, options: {ID: value}}}}.
                   delegateArgs is the dispatch output used unchanged. taskId and childThreadId
                   come from the delegate_task result. An unreadable or malformed request exits 1.
--projection FILE  A saved t3_thread_read of the child: {thread: {threadId|id, environmentId,
                   projectId, runtimeMode, worktreePath|null, latestRunId, taskId?, modelSelection:
                   {instanceId, model, options: [{id, value}]}}, recentRuns: [{runId, status,
                   executedModel, providerInstanceId?, taskId?}]}. MCP structuredContent or text
                   content wrappers are accepted. An unreadable projection makes every term unknown.
--writer-lab LAB   Repeatable writer lab (claude, openai, google, grok) or writer model ID.
                   Enables the reviewer-lab term for a review role; otherwise it is n/a.
--task ID          verify-cancel: the exact delegate_task taskId that was cancelled.
--json             Print the JSON report (default output is also JSON).
--help             Show this help.

compare terms, in order:
  thread        projection names its own thread id equal to childThreadId and carries no
                requested fields (delegateArgs, target); another thread fails, a missing id is unknown.
                When thread does not pass every later term is unknown.
  environment   thread.environmentId equals the requested environmentId.
  project       thread.projectId equals the requested projectId.
  provider      run providerInstanceId, else thread.modelSelection.instanceId, equals the target.
  model         the run's executedModel only: exact, or model-EFFORT (gemini-4-neon-high matches
                gemini-4-neon). Thread modelSelection echoes the request and never counts here.
  effort        the executedModel suffix, else the thread modelSelection effort option
                (effort, reasoningEffort, thought_level), equals the requested option.
  runtime-mode  thread.runtimeMode equals the requested runtimeMode.
  isolation     worktree needs a worktreePath that differs from parentWorktreePath;
                shared needs no worktreePath or the parent's own path.
  reviewer-lab  review role with --writer-lab: the executed model family (model-binding.js)
                must differ from every writer family.
  The run is the recentRuns entry whose runId equals thread.latestRunId.

verify-cancel terms, in order:
  thread        the projection names its own thread id.
  cancelled     the task's run is cancelled or interrupted. The task is linked by run.taskId,
                thread.taskId or a thread id of delegated-task:<encoded taskId>; the run is the
                one carrying taskId, else the latest run. No link is unknown; other states fail.

Freshness: read the projection after the child's first run starts (compare) or after
task_cancel returns (verify-cancel). A projection read before that is not evidence.
Missing or malformed projection fields are unknown, never pass.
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

// Unwrap MCP packaging; any read or parse failure is missing evidence.
function readProjection(path) {
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'));
    if (record(value?.structuredContent)) return value.structuredContent;
    if (Array.isArray(value?.content)) return JSON.parse(value.content.find((item) => item?.type === 'text')?.text);
    return record(value) ? value : null;
  } catch { return null; }
}

const threadId = (thread) => present(thread?.threadId) ? thread.threadId : present(thread?.id) ? thread.id : null;
const runs = (projection) => Array.isArray(projection?.recentRuns) ? projection.recentRuns.filter(record) : [];
const latestRun = (projection) => runs(projection).find((run) => present(run.runId) && run.runId === projection.thread?.latestRunId) ?? null;
const optionValue = (options, ids) => {
  if (Array.isArray(options)) return options.find((option) => ids.includes(option?.id))?.value ?? null;
  return record(options) ? ids.map((id) => options[id]).find(present) ?? null : null;
};

// pass when equal, fail when both sides are known and differ, unknown when the actual side is missing.
const same = (expected, actual) => !present(actual) ? 'unknown' : expected === actual ? 'pass' : 'fail';

function compareTerms(req, projection, writerLabs) {
  const thread = record(projection?.thread) ? projection.thread : null;
  const ownId = threadId(thread);
  const echoed = record(projection) && ['delegateArgs', 'target'].some((key) => Object.hasOwn(projection, key) ||
    Object.hasOwn(thread ?? {}, key));
  const threadState = echoed || ownId && ownId !== req.childThreadId ? 'fail' : ownId ? 'pass' : 'unknown';
  /** @type {Array<{term: string, state: string, evidence: any}>} */
  const terms = [{ term: 'thread', state: threadState,
    evidence: { requested: req.childThreadId, actual: ownId, echoedRequestFields: echoed } }];
  const target = req.delegateArgs.target;
  const run = latestRun(projection);
  const executed = present(run?.executedModel) ? run.executedModel : null;
  const suffix = executed && executed !== target.model ? EFFORT_SUFFIX.exec(executed) : null;
  const actualModel = suffix ? suffix[1] : executed;
  const wantEffort = optionValue(target.options, EFFORT_IDS);
  const actualEffort = suffix ? suffix[2] : optionValue(thread?.modelSelection?.options, EFFORT_IDS);
  const provider = present(run?.providerInstanceId) ? run.providerInstanceId : thread?.modelSelection?.instanceId;
  const isolation = () => {
    const path = thread?.worktreePath;
    if (path !== null && path !== undefined && !present(path)) return 'unknown';
    const parent = req.parentWorktreePath ?? null;
    if (req.delegateArgs.isolation === 'shared') return !path || path === parent ? 'pass' : 'fail';
    if (!path) return 'fail';
    return parent === null ? 'unknown' : path !== parent ? 'pass' : 'fail';
  };
  const reviewerLab = () => {
    if (req.delegateArgs.role !== 'review' || writerLabs.length === 0) return 'n/a';
    const family = modelFamily(actualModel);
    if (!family) return 'unknown';
    return writerLabs.some((lab) => writerFamily(lab) === family) ? 'fail' : 'pass';
  };
  /** @type {Array<[string, string, any]>} */
  const rows = [
    ['environment', same(req.environmentId, thread?.environmentId), { requested: req.environmentId, actual: thread?.environmentId ?? null }],
    ['project', same(req.projectId, thread?.projectId), { requested: req.projectId, actual: thread?.projectId ?? null }],
    ['provider', same(target.providerInstanceId, provider), { requested: target.providerInstanceId, actual: provider ?? null }],
    ['model', same(target.model, actualModel), { requested: target.model, executedModel: executed, runId: run?.runId ?? null }],
    ['effort', wantEffort === null && actualEffort === null ? 'n/a' : !present(wantEffort) ? 'unknown' : same(wantEffort, actualEffort),
      { requested: wantEffort, actual: actualEffort }],
    ['runtime-mode', same(req.runtimeMode, thread?.runtimeMode), { requested: req.runtimeMode, actual: thread?.runtimeMode ?? null }],
    ['isolation', isolation(), { requested: req.delegateArgs.isolation, worktreePath: thread?.worktreePath ?? null,
      parentWorktreePath: req.parentWorktreePath ?? null }],
    ['reviewer-lab', reviewerLab(), { role: req.delegateArgs.role, reviewerFamily: modelFamily(actualModel), writerLabs }],
  ];
  // Facts from a wrong or unproven thread describe nothing; only the role-based n/a survives.
  const trusted = (term, state) => threadState === 'pass' || (term === 'reviewer-lab' && state === 'n/a');
  for (const [term, state, evidence] of rows) terms.push({ term, state: trusted(term, state) ? state : 'unknown', evidence });
  return terms;
}

function cancelTerms(task, projection) {
  const thread = record(projection?.thread) ? projection.thread : null;
  const ownId = threadId(thread);
  const tagged = runs(projection).find((run) => run.taskId === task);
  const linked = tagged || thread?.taskId === task || ownId === `delegated-task:${encodeURIComponent(task)}`;
  const run = tagged ?? latestRun(projection);
  const status = present(run?.status) ? run.status : null;
  const cancelled = !ownId || !linked || !status ? 'unknown' : CANCELLED.includes(status) ? 'pass' : 'fail';
  return [
    { term: 'thread', state: ownId ? 'pass' : 'unknown', evidence: { threadId: ownId } },
    { term: 'cancelled', state: cancelled, evidence: { taskId: task, linked: Boolean(linked), runId: run?.runId ?? null, status } },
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
