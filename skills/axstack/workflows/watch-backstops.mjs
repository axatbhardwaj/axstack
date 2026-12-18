export const NAME = 'axstack-watch-backstops';
export const VERSION = 2;
export const IDENTITY = NAME + '@' + VERSION;
export const COALESCE_MS = 5000;
export const CHECK_MS = 300_000;

const intervals = { watch: 3_600_000, writer: CHECK_MS, recovery: CHECK_MS, autopilot: 3_600_000 };
const states = ['active', 'parked', 'user-stopped', 'complete'];
// One-line copy of wait-record.js validId, pinned by a parity test, so that the bundle inlines only workflow
// files and native ids (%3A, %253A, run ids past 160 characters) pass.
export const validId = (v) => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$/.test(v) && !v.includes('..');
export const safePath = (path) => typeof path === 'string' && /^\/(?:[A-Za-z0-9._:-]+\/)*[A-Za-z0-9._:-]+$/.test(path) &&
  !path.split('/').some((segment) => segment === '.' || segment === '..');
// One-line copy of relay-facts.js path, pinned by a parity test, so that a worktree is never judged by a narrower
// grammar than the helper that reads it.
export const workspacePath = (v) => typeof v === 'string' && /^\/(?:[A-Za-z0-9._@+-]+\/)*[A-Za-z0-9._@+-]+$/.test(v) && !v.split('/').some((part) => part === '.' || part === '..');
const MAX_CHILDREN = 8;

// A private file is named by the sha256 of its id, so that every valid id maps to a short safe name.
export async function fileName(id) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
const label = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value);
const timestamp = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)
  ? Date.parse(value) : NaN;

function validModel(model) {
  return label(model?.instanceId) && label(model.model) && Array.isArray(model.options) &&
    model.options.every((option) => label(option?.id) && (typeof option.value === 'boolean' || label(option.value))) &&
    new Set(model.options.map(({ id }) => id)).size === model.options.length;
}

export function sameBinding(expected, observed) {
  return expected?.projectId === observed?.projectId && expected?.runtimeMode === observed?.runtimeMode &&
    validModel(expected?.model) && validModel(observed?.model) &&
    expected.model.instanceId === observed.model.instanceId && expected.model.model === observed.model.model &&
    expected.model.options.length === observed.model.options.length && expected.model.options.every(({ id, value }) =>
      observed.model.options.some((item) => item.id === id && item.value === value));
}

export function ownerReceipt(input, ownerId, now) {
  if (input?.ownerId !== ownerId || !states.includes(input.state) ||
      !Number.isFinite(timestamp(input.capturedAt)) || timestamp(input.capturedAt) > now ||
      !label(input.binding?.projectId) || !label(input.binding.runtimeMode) || !validModel(input.binding.model) ||
      !input.timers || !Object.keys(intervals).every((timer) =>
        input.timers[timer] === null || Number.isFinite(timestamp(input.timers[timer]))) ||
      !validChildren(input.children, ownerId) || !validPrs(input.prs)) return null;
  const dueAt = {};
  for (const timer of Object.keys(intervals)) {
    if (input.timers[timer] !== null) dueAt[timer] = timestamp(input.timers[timer]);
  }
  return { state: input.state, binding: input.binding, dueAt, children: input.children ?? [], prs: input.prs ?? null };
}

// The owner names the children it delegated; native lineage verifies each one.
function validChildren(children, ownerId) {
  return children === undefined || (Array.isArray(children) && children.length <= MAX_CHILDREN &&
    children.every((id) => validId(id) && id !== ownerId) && new Set(children).size === children.length);
}

// PRs the hourly backstop may skip when pr-digest wake passes every fact term.
function validPrs(prs) {
  return prs === undefined || (typeof prs?.repo === 'string' && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(prs.repo) &&
    Array.isArray(prs.numbers) && prs.numbers.length >= 1 && prs.numbers.length <= 20 &&
    prs.numbers.every((number) => Number.isSafeInteger(number) && number > 0) &&
    new Set(prs.numbers).size === prs.numbers.length && safePath(prs.watermark));
}

// A thread's current run is the latest entry of its own validated run history, because the native
// projection carries runs and no latestRunId.
export function currentRun(projection, threadId) {
  const own = (Array.isArray(projection?.runs) ? projection.runs : []).filter((run) =>
    run?.threadId === threadId && validId(run.id) && Number.isSafeInteger(run.ordinal));
  return own.length ? own.reduce((latest, run) => (run.ordinal > latest.ordinal ? run : latest)).id : null;
}

// A child is verified only by its own native projection naming the owner as its parent.
export function verifiedChild(ownerId, childId, projection) {
  const thread = projection?.thread;
  return thread?.id === childId && thread.lineage?.parentThreadId === ownerId &&
    thread.archivedAt === null && thread.deletedAt === null && currentRun(projection, childId) !== null;
}

// relay-facts input for one verified child: its current run, the final axstack-status/1 line of that run,
// its T3 state and worktree. An unreadable status or state is an explicit null and a rejected worktree is a
// gap, so that no field is silently dropped. Every hold fact comes from relay-facts, never from here.
export function childInput(projection, view, host, environmentId) {
  const { id, worktreePath } = projection.thread;
  const latestRunId = currentRun(projection, id);
  if (worktreePath != null && !workspacePath(worktreePath)) return { gap: 'child worktree path is rejected' };
  // The CLI view names the latest run too; a disagreement is a gap, so that no stale run is relayed.
  if (view?.thread?.threadId === id && view.thread.latestRunId != null && view.thread.latestRunId !== latestRunId) {
    return { gap: 'child run disagrees between T3 views' };
  }
  const replies = Array.isArray(projection.messages) ? projection.messages.filter((message) =>
    message?.role === 'assistant' && message.runId === latestRunId && typeof message.text === 'string') : [];
  const statusLine = replies.at(-1)?.text.split('\n').findLast((line) => line.startsWith('axstack-status/1 ')) ?? null;
  return { threadId: id, runId: latestRunId, statusLine, host, link: `t3-thread://v2/${environmentId}/${id}`,
    state: view?.thread?.threadId === id && typeof view.thread.status === 'string' ? view.thread.status : null,
    ...(worktreePath != null && { workspace: worktreePath }) };
}

// Acknowledge a delivered relay and clear its outbox: store next, except bounces not confirmed delivered,
// which keep their prior digest so that the next tick proposes them again. The step returns JSON, because
// T3 rejects undefined.
export function acknowledge(entry, next, pending = [], outbox = null) {
  return T3.store.transaction(Effect.gen(function* () {
    const stored = yield* entry.get;
    const prior = Option.isSome(stored) ? stored.value?.bounced ?? {} : {};
    const bounced = { ...next.bounced };
    for (const child of pending) {
      if (Object.hasOwn(prior, child)) bounced[child] = prior[child];
      else delete bounced[child];
    }
    yield* entry.set({ ...next, bounced });
    if (outbox) yield* outbox.set(null);
    return { acked: true, pending };
  }));
}

export function ownerState(ownerId, binding, view, projection, ending = false) {
  const thread = view?.thread;
  if (thread?.threadId !== ownerId) return { hold: 'native owner evidence is missing or mismatched' };
  if (thread.archived === true) return { hold: 'owner is archived' };
  if (!ending && (thread.snoozed === true || thread.pendingRequestCount > 0)) return { hold: 'owner is protected or awaiting user input' };
  if (thread.archived !== false || typeof thread.snoozed !== 'boolean' ||
      !Number.isSafeInteger(thread.pendingRequestCount) || thread.pendingRequestCount < 0) {
    return { hold: 'native owner state is unknown' };
  }
  const observed = projection?.thread;
  const model = observed?.modelSelection;
  if (observed?.id !== ownerId || observed.archivedAt !== null || observed.deletedAt !== null ||
      thread.projectId !== observed.projectId || thread.model !== model?.model ||
      thread.providerInstanceId !== model?.instanceId ||
      thread.runtimeMode !== observed.runtimeMode || !sameBinding(binding, {
        projectId: observed.projectId, model: { ...model, options: model?.options === undefined ? [] : model.options },
        runtimeMode: observed.runtimeMode,
      })) return { hold: 'effective owner binding is unknown or mismatched' };
  const runsKnown = Array.isArray(projection.runs);
  if (!ending && runsKnown && projection.runs.some((run) => run?.status === 'queued' && run.queueHeld === true)) {
    return { hold: 'owner is protected by a held queue' };
  }
  const statusKnown = ['idle', 'completed', 'running', 'starting', 'waiting', 'queued', 'preparing',
    'interrupted', 'failed', 'cancelled', 'rolled_back'].includes(thread.status);
  const gaps = [];
  if (!statusKnown) gaps.push('native owner status is unknown');
  if (!runsKnown) gaps.push('native owner run coverage is unavailable');
  return { status: statusKnown ? thread.status : 'unknown', gaps };
}

export function timerPlan(receipt, consumed, now) {
  if (receipt.state !== 'active') return { stop: receipt.state };
  const deadlines = Object.entries(receipt.dueAt).map(([timer, at]) =>
    [timer, Math.max(at, (consumed[timer] ?? -Infinity) + intervals[timer])]);
  if (!deadlines.length) return { stop: 'no-timers' };
  const due = deadlines.filter(([, at]) => at <= now);
  if (!due.length) return { waitMs: Math.min(CHECK_MS, Math.min(...deadlines.map(([, at]) => at)) - now) };
  const handled = due.map(([timer, at]) => [timer, at + Math.floor((now - at) / intervals[timer]) * intervals[timer]]);
  return { due: handled.map(([timer]) => timer), consumed: { ...consumed, ...Object.fromEntries(handled) },
    since: Math.min(...handled.map(([, at]) => at)) - COALESCE_MS };
}

export function activity(messages, ownerId, since, now) {
  if (!Array.isArray(messages) || messages.some((message) =>
    !message || typeof message.id !== 'string' || !Number.isFinite(timestamp(message.createdAt)))) {
    return { decision: 'wake', activity: 'unknown', gap: 'native PR message coverage is unavailable' };
  }
  const native = messages.find((message) => message.threadId === ownerId && message.createdBy === 'agent' && message.creationSource === 'server' &&
    message.id.startsWith('message:pr-watch:') && message.notification?.source?.kind === 'monitor' &&
    message.notification.source.pullRequest && timestamp(message.createdAt) >= since && timestamp(message.createdAt) <= now);
  return native
    ? { decision: 'native', activity: 'pass', eventId: native.id }
    : { decision: 'wake', activity: 'fail' };
}
