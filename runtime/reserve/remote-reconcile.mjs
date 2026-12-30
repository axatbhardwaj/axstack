// Adapted from Axstack 12.0.0, scripts/remote-reconcile.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { createHash } from 'node:crypto';
import { modelFamily } from './model-binding.mjs';

const ACTIVE = [
  'preparing', 'queued', 'starting', 'running', 'waiting',
];
const STOPPED = ['cancelled', 'interrupted'];
const TERMINAL = ['completed', 'failed', 'rolled_back', ...STOPPED];
const ROLES = [
  'implementation', 'review', 'research', 'test', 'general', 'design',
];
const MODES = ['approval-required', 'auto-accept-edits', 'auto',
  'full-access'];
const EFFORT = ['effort', 'reasoningEffort', 'thought_level'];
const LABS = new Map([
  ['openai', 'codex'], ['codex', 'codex'], ['claude', 'claude'],
  ['google', 'google'], ['grok', 'grok'],
]);
const MAX_AGE_MS = 60_000;
const PAGE_LIMIT = 128;
const ROW_LIMIT = 4096;
const record = (v) => v !== null && typeof v === 'object' &&
  !Array.isArray(v);
const id = (v) => typeof v === 'string' && v.length <= 512 &&
  /^[A-Za-z0-9][A-Za-z0-9._:%-]*$/.test(v);
const label = (v) => typeof v === 'string' && v.length > 0 &&
  v.length <= 128 && /^[\p{L}\p{N}_. ()@-]+$/u.test(v);
const sha = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const oid = (v) => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v);
const path = (v) => typeof v === 'string' && v.length <= 1024 &&
  v.split('/').every((part) => /^[\w.-]+$/.test(part) &&
    !['.', '..', '.git'].includes(part.toLowerCase()));
const absolute = (v) => typeof v === 'string' && v.startsWith('/') &&
  path(v.slice(1));
const unique = (values) => new Set(values).size === values.length;
const paths = (v) => Array.isArray(v) && v.length <= ROW_LIMIT &&
  v.every(path) && unique(v);
const lab = (value) => LABS.get(value) ?? modelFamily(value);
const echo = (v) => record(v) && ['target', 'delegateArgs', 'request',
  'attempt'].some((key) => Object.hasOwn(v, key));
const canonical = (v) => JSON.stringify(v, (_, item) => record(item)
  ? Object.fromEntries(
    Object.keys(item).sort().map((k) => [k, item[k]]),
  )
  : item);
const equal = (a, b) => canonical(a) === canonical(b);
const time = (v) => {
  if (typeof v !== 'string' || !/^\d{4}-.*Z$/.test(v)) return NaN;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v
    ? ms : NaN;
};
const between = (v, min, max) => time(v) >= time(min) &&
  time(v) <= time(max);
const fresh = (at, now, since) => between(at, since, now) &&
  time(now) - time(at) <= MAX_AGE_MS;
const options = (v) => record(v) &&
  Object.entries(v).every(([key, val]) => id(key) &&
    (id(val) || (!EFFORT.includes(key) && typeof val === 'boolean'))) &&
  EFFORT.filter((key) => Object.hasOwn(v, key)).length <= 1;
const sameParent = (a, b) => a?.environmentId === b.environmentId &&
  a?.threadId === b.threadId && a?.runId === b.runId;

export function isSavedAttempt(value) {
  const { parent, target, inputs, writerLabs } = value ?? {};
  return value?.schemaVersion === 1 &&
    [value.attemptId, value.clientRequestId, value.marker].every(id) &&
    Number.isFinite(time(value.savedAt)) && record(parent) &&
    [parent.environmentId, parent.threadId, parent.runId].every(id) &&
    record(target) && [target.environmentId, target.projectId,
      target.providerInstanceId, target.model].every(id) &&
    parent.environmentId !== target.environmentId &&
    label(target.label) &&
    absolute(target.projectPath) && ROLES.includes(target.role) &&
    MODES.includes(target.runtimeMode) &&
    ['worktree', 'shared'].includes(target.isolation) &&
    options(target.options) && record(inputs) && id(inputs.grantId) &&
    sha(inputs.briefSha256) &&
    path(inputs.repository) &&
    inputs.repository.split('/').length === 2 &&
    oid(inputs.base) && oid(inputs.head) && paths(inputs.paths) &&
    inputs.paths.length > 0 && Array.isArray(writerLabs) &&
    writerLabs.every((v) => id(v) && lab(v)) &&
    (target.role !== 'review' || (target.isolation === 'shared' &&
      inputs.head !== inputs.base && writerLabs.length > 0 &&
      expectedEffort(target) === 'high'));
}

function expectedEffort(target) {
  const key = EFFORT.find((id) => Object.hasOwn(target.options, id));
  return key ? target.options[key] : null;
}

function readResult(raw) {
  if (!record(raw)) return null;
  if (!['content', 'structuredContent', 'isError'].some((key) =>
    Object.hasOwn(raw, key))) return raw;
  if ((raw.isError !== undefined && raw.isError !== false) ||
    !Array.isArray(raw.content)) return null;
  try {
    const texts = raw.content.filter((item) => item?.type === 'text')
      .map((item) => JSON.parse(item.text));
    if (Object.hasOwn(raw, 'structuredContent')) {
      return record(raw.structuredContent) &&
        texts.every((item) => equal(item, raw.structuredContent))
        ? raw.structuredContent : null;
    }
    return texts.length === 1 && record(texts[0]) ? texts[0] : null;
  } catch {
    return null;
  }
}

function linkMatches(value, environmentId, threadId) {
  if (typeof value !== 'string') return false;
  const dest = /\]\(([^()\s]*)\)$/.exec(value)?.[1] ?? value;
  return dest === `t3-thread://v2/${environmentId}/${threadId}`;
}

function matchAttempt(observed, req) {
  return observed?.clientRequestId === req.clientRequestId &&
    observed?.marker === req.marker &&
    sameParent(observed?.parent, req.parent);
}

function remoteTask(raw, target) {
  const task = readResult(raw);
  const remote = task?.remoteChild;
  return id(task?.taskId) && !echo(task) && !echo(remote) &&
    id(remote?.environmentId) && id(remote?.threadId) &&
    label(remote.label) &&
    remote.environmentId === target.environmentId &&
    [task.childThreadId, task.childRunId, task.latestTerminalRunId]
      .every((value) => value === null) &&
    linkMatches(task.link, remote.environmentId, remote.threadId)
    ? task : null;
}

function taskPin(req, receipt) {
  if (!matchAttempt(receipt, req) ||
    receipt.attemptId !== req.attemptId ||
    echo(receipt)) return null;
  return remoteTask(receipt.result, req.target);
}

function fullPeer(peer) {
  if (!Array.isArray(peer?.pages) || !peer.pages.length ||
    peer.pages.length > PAGE_LIMIT || !id(peer.environmentId)) {
    return null;
  }
  let thread;
  const runs = new Map();
  const items = [];
  for (const [index, page] of peer.pages.entries()) {
    const read = readResult(page?.read);
    const row = read?.thread;
    const more = index < peer.pages.length - 1;
    if (!id(row?.threadId) || !linkMatches(row.link, peer.environmentId,
      row.threadId) || echo(read) || echo(row) ||
      (thread && !equal(thread, row)) ||
      page.afterPosition !== items.length - 1 ||
      read.hasMore !== more ||
      !Array.isArray(read.items) || !Array.isArray(read.recentRuns) ||
      read.items.length + items.length > ROW_LIMIT ||
      read.recentRuns.length > ROW_LIMIT ||
      (more && read.items.length === 0)) return null;
    thread = row;
    for (const item of read.items) {
      if (!id(item?.itemId) || item.position !== items.length) {
        return null;
      }
      items.push(item);
    }
    const lastPosition = read.items.at(-1)?.position ?? null;
    if (read.nextPosition !== lastPosition) return null;
    for (const run of read.recentRuns) {
      if (!id(run?.runId) || echo(run) ||
        !Number.isSafeInteger(run.ordinal) ||
        run.ordinal < 1 || (runs.has(run.runId) &&
        !equal(runs.get(run.runId), run))) return null;
      runs.set(run.runId, run);
    }
    if (!unique(read.recentRuns.map((run) => run.runId))) return null;
  }
  const allRuns = [...runs.values()];
  return thread.itemCount === items.length &&
    unique(items.map((item) => item.itemId)) &&
    unique(allRuns.map((run) => run.ordinal))
    ? { thread, items, runs: allRuns } : null;
}

function originalPeer(req, view) {
  const { thread, items, runs } = view;
  const origin = thread.delegatedFrom;
  if (origin !== undefined &&
    (!id(origin?.environmentId) || !id(origin?.threadId))) {
    return { state: 'unresolved' };
  }
  if (origin?.environmentId !== req.parent.environmentId ||
    origin?.threadId !== req.parent.threadId) {
    return { state: 'unrelated' };
  }
  const prompts = items.filter((item) => item.type === 'user_message' &&
    item.visibility === 'local' &&
    item.sourceThreadId === thread.threadId);
  if (prompts.some((item) => item.textTruncated !== false ||
    typeof item.text !== 'string')) return { state: 'unresolved' };
  const markerLine = `Placement-Original: ${req.marker}`;
  const hits = prompts.flatMap((item) =>
    item.text.split(/\r?\n/).filter((line) => line === markerLine)
      .map(() => item));
  if (!hits.length) return { state: 'unrelated' };
  const run = runs.find((row) => row.ordinal === 1 &&
    row.runId === hits[0].runId);
  if (hits.length !== 1 || !run || prompts[0] !== hits[0]) {
    return { state: 'unresolved' };
  }
  return { state: 'matched', run };
}

function report(mode, req) {
  const attempt = isSavedAttempt(req) ? {
    attemptId: req.attemptId, clientRequestId: req.clientRequestId,
    marker: req.marker, savedAt: req.savedAt,
    parent: {
      environmentId: req.parent.environmentId,
      threadId: req.parent.threadId, runId: req.parent.runId,
    },
    environmentId: req.target.environmentId,
    projectId: req.target.projectId, label: req.target.label,
  } : null;
  return {
    schemaVersion: 1, tool: 'launch-check', mode, attempt, terms: [],
    ok: false, state: 'unresolved', original: null, cancel: null,
    observedAt: null,
    executionPending: false, settledEffects: false,
    retry: false, release: false, grantsAuthority: false,
  };
}

function term(out, name, actual, detail) {
  out.terms.push({
    term: name, state: actual === true ? 'pass' : actual === false
      ? 'fail' : actual ?? 'unknown', evidence: detail,
  });
  return actual === true;
}

function witness(req, p, original, value, source) {
  return record(value) && !echo(value) && value.source === source &&
    value.attemptId === req.attemptId &&
    value.environmentId === original.environmentId &&
    value.threadId === original.threadId &&
    value.runId === original.runId &&
    fresh(value.observedAt, p.now, req.savedAt);
}

function inputTerms(req, p, out, thread) {
  const w = p.witnesses?.inputs;
  const { target, inputs } = req;
  const trusted = witness(req, p, out.original, w, 'verified-inputs');
  term(out, 'inputs', trusted ? Boolean(w.assignment &&
    !echo(w.assignment) &&
    sameParent(w.assignment.parent, req.parent) &&
    w.assignment.role === target.role &&
    ['grantId', 'briefSha256', 'repository', 'base', 'head']
      .every((key) => w.assignment[key] === inputs[key]) &&
    paths(w.assignment.paths) &&
    equal([...w.assignment.paths].sort(), [...inputs.paths].sort())
  ) : null,
  'verified parent grant, brief, repo, commits, paths and role');
  const workspace = w?.workspace;
  term(out, 'isolation', trusted ? Boolean(workspace &&
    workspace.projectId === target.projectId &&
    workspace.projectPath === target.projectPath &&
    workspace.isolation === target.isolation &&
    workspace.worktreePath === thread.worktreePath &&
    (target.isolation === 'shared' ? workspace.worktreePath === null
      : absolute(workspace.worktreePath) &&
        workspace.worktreePath !== target.projectPath)) : null,
  'host-qualified peer project and actual checkout');
  return trusted;
}

function taskOptions(task) {
  if (!Array.isArray(task?.options) || !task.options.every((row) =>
    id(row?.id) && (id(row.value) || typeof row.value === 'boolean')) ||
    !unique(task.options.map((row) => row.id))) return null;
  return Object.fromEntries(task.options.map(({ id: key, value }) =>
    [key, value]));
}

function executionTerms(req, p, out, run, task) {
  const { target } = req;
  const effort = expectedEffort(target);
  const suffix = effort === null
    ? target.model : `${target.model}-${effort}`;
  const observed = task ? [run.executedModel, task.executedModel]
    : [run.executedModel];
  const pending = observed.some((v) => v === null || v === undefined);
  const modelsMatch = observed.every((v) =>
    v == null || v === target.model || v === suffix);
  const execution = p.witnesses?.execution;
  const supplied = execution != null;
  const trusted = witness(
    req, p, out.original, execution, 'provider-turn',
  );
  const instanceMatches = trusted && execution.model === target.model &&
    execution.effort === effort &&
    execution.providerInstanceId === target.providerInstanceId;
  // A provider's selected options only describe its request.
  const effortSeen = effort === null || instanceMatches ||
    run.executedModel === suffix;
  const executionState = !modelsMatch || (trusted && !instanceMatches)
    ? false : supplied && !trusted ? null
      : pending || !effortSeen ? 'pending' : true;
  out.executionPending = executionState === 'pending';
  term(out, 'execution', executionState,
    'original provider-reported model and observed effort');
  const reviewer = target.role === 'review';
  const family = modelFamily(target.model);
  term(out, 'reviewer-lab', reviewer ? Boolean(family &&
    req.writerLabs.every((writer) => lab(writer) !== family)) : 'n/a',
  'reviewer family outside every writing lab');
}

function singleRun(thread, run, runs) {
  const active = ACTIVE.includes(run.status);
  return runs.length === 1 && thread.runCount === 1 &&
    thread.latestRunId === run.runId && thread.status === run.status &&
    (active ? thread.activeRunId === run.runId
      : TERMINAL.includes(run.status) && thread.activeRunId === null);
}

function terminalEffects(req, p, out, thread, run) {
  const w = p.witnesses?.effects;
  return TERMINAL.includes(run.status) && thread.activeRunId === null &&
    thread.pendingRequestCount === 0 &&
    !thread.blockedOnThreadWait &&
    (thread.pendingQuestionRequestIds === undefined ||
      (Array.isArray(thread.pendingQuestionRequestIds) &&
        thread.pendingQuestionRequestIds.length === 0)) &&
    (thread.pendingBackgroundTasks === undefined ||
      (Array.isArray(thread.pendingBackgroundTasks) &&
        thread.pendingBackgroundTasks.length === 0)) &&
    witness(req, p, out.original, w, 'verified-effects') &&
    w.settled === true && between(w.observedAt, run.completedAt, p.now);
}

const digest = (text) =>
  createHash('sha256').update(text).digest('hex');

function outputTerms(req, p, out, items, run) {
  const w = p.witnesses?.output;
  const message = items.findLast((item) =>
    item.type === 'assistant_message' && item.visibility === 'local' &&
    item.sourceThreadId === out.original.threadId &&
    item.runId === run.runId);
  const ok = witness(req, p, out.original, w, 'verified-output') &&
    between(w.observedAt, run.completedAt, p.now) &&
    message?.itemId === w.itemId && message.status === 'completed' &&
    message.textTruncated === false &&
    typeof message.text === 'string' && message.text.length > 0 &&
    digest(message.text) === w.textSha256 && paths(w.paths) &&
    (req.target.isolation === 'shared'
      ? w.head === req.inputs.head && w.paths.length === 0
      : oid(w.head) && w.head !== req.inputs.base &&
        w.paths.every((file) => req.inputs.paths.some((allowed) =>
          file === allowed || file.startsWith(`${allowed}/`))));
  term(out, 'output', ok, 'verified terminal message and output scope');
}

function inspect(req, p, out, allowOrphan = false) {
  if (!allowOrphan &&
    !term(out, 'saved-attempt', !!out.attempt, 'versioned input')) {
    return null;
  }
  const pin = taskPin(req, p?.receipt);
  const task = remoteTask(p?.task, req.target);
  const pinId = pin?.remoteChild;
  const taskId = task?.remoteChild;
  const counterpart = Boolean(pin && task &&
    pin.taskId === task.taskId &&
    pinId.threadId === taskId.threadId &&
    pinId.environmentId === taskId.environmentId);
  const orphan = allowOrphan && !p?.receipt && !p?.task;
  const view = fullPeer(p?.peer);
  const match = view ? originalPeer(req, view) : null;
  const thread = view?.thread;
  const run = match?.run;
  const samePeer = Boolean(thread && (orphan ||
    (counterpart && pinId.threadId === thread.threadId)));
  const anchored = samePeer && Boolean(run) &&
    [pinId, taskId].every((remote) => remote?.runId === undefined ||
      remote.runId === run.runId);
  const ok = term(out, 'original', anchored,
    'original parent, task, remote IDs and unique first-run marker');
  const onRoute = p?.peer?.environmentId === req.target.environmentId;
  const freshRead = fresh(p?.peer?.observedAt, p?.now, req.savedAt);
  const labelMatches = p?.peer?.label === req.target.label &&
    (orphan || [pinId, taskId].every((remote) =>
      remote?.label === req.target.label));
  term(out, 'route', onRoute && labelMatches, 'environment and label');
  if (pin && onRoute && freshRead &&
    ((!ok && samePeer && match?.state === 'unrelated') ||
      (ok && !labelMatches))) {
    out.cancel = cancellation(pin);
  }
  if (!ok || !onRoute || !freshRead) {
    term(out, 'freshness', !ok || !onRoute ? null : false, 'peer read');
    return null;
  }
  out.original = { taskId: task?.taskId ?? null,
    environmentId: p.peer.environmentId, threadId: thread.threadId,
    runId: run.runId };
  out.observedAt = p.peer.observedAt;
  const chronology = between(
    run.requestedAt, req.savedAt, p.peer.observedAt,
  );
  term(out, 'freshness', chronology, 'peer read follows saved attempt');
  return { pin, task, thread, run, view, chronology };
}

function cancellation(pin) {
  return { taskId: pin.taskId, threadId: pin.remoteChild.threadId,
    environmentId: pin.remoteChild.environmentId };
}

function bindingTerms(req, p, out, inspected) {
  const { target } = req;
  const { thread, run, task } = inspected;
  term(out, 'project', thread.projectId === target.projectId,
    'peer project identity');
  const bindingMatches = [thread, run, ...(task ? [task] : [])]
    .every((row) =>
      row.providerInstanceId === target.providerInstanceId &&
      row.model === target.model);
  term(out, 'dispatch', bindingMatches &&
    thread.runtimeMode === target.runtimeMode,
  'exact requested provider, model and runtime');
  const trusted = inputTerms(req, p, out, thread);
  const observed = task ? taskOptions(task)
    : trusted ? p.witnesses.inputs.options : null;
  const verifiedOptions = p.witnesses?.inputs?.options;
  const corroborates = !trusted || verifiedOptions === undefined ||
    equal(verifiedOptions, observed);
  term(out, 'options', observed == null ? null :
    equal(observed, target.options) && corroborates, 'exact options');
}

function compare(mode, req, p) {
  const out = report(mode, req);
  const info = inspect(req, p, out);
  if (!info) return out;
  const { pin, task, thread, run, view } = info;
  const final = mode === 'compare-final';
  bindingTerms(req, p, out, info);
  executionTerms(req, p, out, run, task);
  const active = ACTIVE.includes(run.status);
  const complete = run.status === 'completed' &&
    task.status === 'completed' &&
    task.latestTerminalStatus === 'completed' &&
    task.workState === 'result_available' &&
    task.hasPendingChildRuns === false &&
    between(run.completedAt, run.startedAt, p.peer.observedAt);
  term(out, 'original-run', singleRun(thread, run, view.runs) &&
    between(run.startedAt, run.requestedAt, p.peer.observedAt) &&
    (complete || (!final && active && ACTIVE.includes(task.status) &&
      task.workState === 'working' &&
      task.latestTerminalStatus === null &&
      task.hasPendingChildRuns === false)), 'only the original run');
  if (final) outputTerms(req, p, out, view.items, run);
  out.ok = out.terms.every(({ state }) =>
    ['pass', 'n/a'].includes(state) ||
    (!final && !complete && state === 'pending'));
  if (out.ok) out.state = complete ? 'terminal' : 'live';
  const binding = ['project', 'dispatch', 'isolation', 'inputs',
    'options', 'execution', 'reviewer-lab'];
  if (!final && out.terms.some(({ term: name, state }) =>
    state === 'fail' && binding.includes(name))) {
    out.cancel = cancellation(pin);
  }
  return out;
}

// The driver supplies the clock separately from captured evidence.
export const compareInitial = (req, projection, now) =>
  compare('compare-initial', req, { ...projection, now });
export const compareFinal = (req, projection, now) =>
  compare('compare-final', req, { ...projection, now });

export function verifyRemoteCancel(req, projection, now) {
  const p = { ...projection, now };
  const out = report('verify-remote-cancel', req);
  const info = inspect(req, p, out);
  if (!info) return out;
  const { task, thread, run, view } = info;
  const stop = p.cancellation;
  const after = stop?.completedAt;
  term(out, 'cancel-receipt', stop?.result?.taskId === task.taskId &&
    STOPPED.includes(stop?.result?.status) &&
    fresh(after, p.now, req.savedAt) &&
    between(after, req.savedAt, p.peer.observedAt) &&
    between(p.taskObservedAt, after, p.now),
  'matched cancel result followed by fresh parent and peer reads');
  const stopped = STOPPED.includes(run.status) &&
    STOPPED.includes(task.status) &&
    task.latestTerminalStatus === task.status &&
    task.workState === 'result_available' &&
    task.hasPendingChildRuns === false &&
    singleRun(thread, run, view.runs) &&
    between(run.completedAt, run.requestedAt, p.peer.observedAt);
  term(out, 'stopped', stopped, 'original peer stopped with no queue');
  const effects = terminalEffects(req, p, out, thread, run) &&
    between(p.witnesses.effects.observedAt, after, p.now);
  term(out, 'effects', effects, 'fresh settled-effects witness');
  out.ok = out.terms.every(({ state }) => state === 'pass');
  if (out.ok) {
    out.state = 'stopped';
    out.settledEffects = true;
  }
  return out;
}

function catalog(history, now, since) {
  if (!fresh(history?.observedAt, now, since) ||
    !Array.isArray(history.pages) || !history.pages.length ||
    history.pages.length > PAGE_LIMIT) return null;
  let cursor = null;
  const seen = new Set();
  const records = [];
  for (const [index, page] of history.pages.entries()) {
    const more = index < history.pages.length - 1;
    const next = page?.nextCursor;
    if (page?.cursor !== cursor || !Array.isArray(page.records) ||
      records.length + page.records.length > ROW_LIMIT ||
      !page.records.every(record) ||
      (more && (!id(next) || seen.has(next))) ||
      (!more && next !== null)) return null;
    seen.add(next);
    records.push(...page.records);
    cursor = next;
  }
  return records;
}

function reconcilePeer(req, p, row, parentRow, out) {
  const projection = {
    now: p.now, peer: row.peer, witnesses: row.witnesses,
    receipt: parentRow ? { ...parentRow, attemptId: req.attemptId,
      result: parentRow.task } : null,
    task: parentRow?.task, cancellation: parentRow?.cancellation,
    taskObservedAt: parentRow?.observedAt,
  };
  const details = inspect(req, projection, out, true);
  if (!details) return;
  const { thread, run, task, view } = details;
  bindingTerms(req, projection, out, details);
  if (!out.terms.every(({ state }) => state === 'pass')) return;
  if (!term(out, 'original-run', singleRun(thread, run, view.runs),
    'original run and thread pointers agree')) return;
  if (ACTIVE.includes(run.status)) {
    if (task && (!ACTIVE.includes(task.status) ||
      task.workState !== 'working' ||
      task.latestTerminalStatus !== null)) {
      return;
    }
    out.state = 'live';
    out.ok = true;
    return;
  }
  if (!between(run.completedAt, run.requestedAt, row.peer.observedAt)) {
    return;
  }
  if (task && (task.workState !== 'result_available' ||
    task.hasPendingChildRuns !== false ||
    task.latestTerminalStatus !== run.status ||
    task.status !== run.status)) {
    return;
  }
  const effects = terminalEffects(req, projection, out, thread, run);
  if (!term(out, 'effects', effects, 'verified settled effects')) {
    return;
  }
  out.ok = true;
  out.state = STOPPED.includes(run.status) ? 'stopped' : 'terminal';
  out.settledEffects = true;
}

function authoritativeAbsence(req, p, verifier) {
  // History can locate a child, but cannot fence an interrupted launch.
  if (typeof verifier !== 'function' || p.nonlaunchEvidence == null) {
    return null;
  }
  let proof;
  try {
    proof = verifier(p.nonlaunchEvidence);
  } catch {
    return null;
  }
  return matchAttempt(proof, req) &&
    proof.attemptId === req.attemptId &&
    proof.environmentId === req.target.environmentId &&
    proof.projectId === req.target.projectId &&
    fresh(proof.observedAt, p.now, req.savedAt) &&
    proof.disposition === 'final-nonlaunch' &&
    proof.inFlight === false && proof.queued === false &&
    proof.delayed === false && proof.laterLaunchPossible === false
    ? proof.observedAt : null;
}

/**
 * Supply authenticated catalogs and independently verified witnesses.
 * The optional verifier is trusted code, never JSON.
 */
export function reconcileLaunch(
  req, evidence, now, verifyNonlaunch = undefined,
) {
  const p = { ...evidence, now };
  const out = report('reconcile-launch', req);
  if (!term(out, 'saved-attempt', !!out.attempt, 'versioned input')) {
    return out;
  }
  const parentHistory = p?.parentHistory;
  const peerHistory = p?.peerHistory;
  const parentRows = catalog(parentHistory, p?.now, req.savedAt);
  const peerRows = catalog(peerHistory, p?.now, req.savedAt);
  const { target } = req;
  const complete = Boolean(parentRows && peerRows &&
    sameParent(parentHistory, req.parent) &&
    peerHistory.environmentId === target.environmentId &&
    peerHistory.projectId === target.projectId &&
    peerHistory.label === target.label);
  if (!term(out, 'histories', complete,
    'complete fresh parent and destination catalog pages')) return out;
  const parents = parentRows.filter((row) =>
    row.marker === req.marker ||
    row.clientRequestId === req.clientRequestId);
  const peers = [];
  const threads = new Set();
  for (const row of peerRows) {
    const view = fullPeer(row.peer);
    if (!view || threads.has(view.thread.threadId) ||
      !fresh(row.peer.observedAt, p.now, req.savedAt) ||
      row.peer.environmentId !== target.environmentId ||
      row.peer.label !== target.label) {
      term(out, 'peer-search', false, 'invalid or duplicate peer read');
      return out;
    }
    threads.add(view.thread.threadId);
    const match = originalPeer(req, view);
    if (match.state === 'unresolved') {
      term(out, 'peer-search', false, 'ambiguous original run');
      return out;
    }
    if (match.state === 'matched') peers.push(row);
  }
  const unambiguous = parentRows.every((row) =>
    id(row.marker) && id(row.clientRequestId) && record(row.parent)) &&
    peers.length <= 1 && parents.length <= 1 &&
    parents.every((row) => matchAttempt(row, req));
  if (!term(out, 'search', unambiguous,
    'unique originating task and peer marker')) return out;
  if (peers.length) {
    reconcilePeer(req, p, peers[0], parents[0], out);
    out.cancel = null;
    return out;
  }
  const nonlaunchAt = parents.length === 0
    ? authoritativeAbsence(req, p, verifyNonlaunch) : null;
  term(out, 'nonlaunch', nonlaunchAt ? true : null,
    'independent final proof that this attempt cannot launch');
  if (nonlaunchAt) {
    out.ok = true;
    out.state = 'nonlaunch';
    out.observedAt = nonlaunchAt;
  }
  return out;
}
