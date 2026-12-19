export const NAME = 'axstack-watch-backstops';
export const VERSION = 2;
export const IDENTITY = NAME + '@' + VERSION;
export const COALESCE_MS = 5000;
export const CHECK_MS = 300_000;

const intervals = { watch: 3_600_000, writer: CHECK_MS, recovery: CHECK_MS, autopilot: 3_600_000 };
const states = ['active', 'parked', 'user-stopped', 'complete'];
const nativeStates = ['idle', 'completed', 'running', 'starting', 'waiting', 'queued', 'preparing',
  'interrupted', 'failed', 'cancelled', 'rolled_back'];
// Match the Wait v2 id and relay-facts worktree grammars.
export const validId = (id) => typeof id === 'string' &&
  /^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$/.test(id) && !id.includes('..');
export const workspacePath = (path) => typeof path === 'string' &&
  /^\/(?:[A-Za-z0-9._@+-]+\/)*[A-Za-z0-9._@+-]+$/.test(path) &&
  !path.split('/').some((part) => part === '.' || part === '..');
const digest = /^[0-9a-f]{64}$/;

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
  return { state: input.state, binding: input.binding, dueAt,
    children: (input.children ?? []).slice().sort(), prs: input.prs ?? null };
}

function validChildren(children, ownerId) {
  return children === undefined || (Array.isArray(children) && children.length <= 8 &&
    children.every((id) => validId(id) && id !== ownerId) &&
    new Set(children).size === children.length);
}

function validPrs(prs) {
  return prs === undefined || (typeof prs?.repo === 'string' &&
    /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(prs.repo) &&
    Array.isArray(prs.numbers) && prs.numbers.length >= 1 && prs.numbers.length <= 20 &&
    prs.numbers.every((number) => Number.isSafeInteger(number) && number > 0) &&
    new Set(prs.numbers).size === prs.numbers.length && workspacePath(prs.watermark));
}

export function childInput(ownerId, childId, projection, view, host, environmentId) {
  const thread = projection?.thread;
  if (thread?.id !== childId || thread.lineage?.parentThreadId !== ownerId ||
      thread.archivedAt !== null || thread.deletedAt !== null) return null;
  const own = (Array.isArray(projection.runs) ? projection.runs : [])
    .filter((run) => run?.threadId === childId);
  if (!own.length || own.some(({ id, ordinal }) => !validId(id) ||
      !Number.isSafeInteger(ordinal) || ordinal < 1) ||
      new Set(own.map(({ ordinal }) => ordinal)).size !== own.length) return null;
  const latestRun = own.reduce((latest, item) => item.ordinal > latest.ordinal ? item : latest);
  if (view?.thread?.threadId !== childId || view.thread.latestRunId !== latestRun.id ||
      !Array.isArray(projection.messages)) return null;
  const workspace = thread.worktreePath;
  if (workspace != null && !workspacePath(workspace)) return null;
  const reply = projection.messages.findLast((message) => message?.threadId === childId &&
    message.role === 'assistant' && message.runId === latestRun.id);
  const statusLine = typeof reply?.text === 'string' ?
    reply.text.split('\n').findLast((line) => line.startsWith('axstack-status/1 ')) ?? null : null;
  return { threadId: childId, runId: latestRun.id, statusLine, host,
    link: `t3-thread://v2/${environmentId}/${childId}`,
    state: nativeStates.includes(view.thread.status) ? view.thread.status : null,
    ...(workspace != null && { workspace }) };
}

function readableHistory(messages) {
  return Array.isArray(messages) && messages.every((message) =>
    message && typeof message.id === 'string' &&
    Number.isFinite(timestamp(message.createdAt)));
}

export function serverTexts(messages, threadId) {
  if (!readableHistory(messages)) return null;
  return messages.filter((message) => message?.threadId === threadId &&
    message.createdBy === 'system' && message.creationSource === 'server' &&
    typeof message.text === 'string').map(({ text }) => text);
}

// Fold the visible window in delivery order so that only the latest key for
// each subject supplements the durable store.
export function foldKeys(prior, target, texts, owner = false) {
  const next = {
    screens: { ...prior?.screens }, cards: prior?.cards ?? null,
    bounced: { ...prior?.bounced },
  };
  for (const text of texts ?? []) {
    const [header, slot, ...keys] = text.split('\n');
    const prefix = `AXSTACK-WAKE ${IDENTITY} run `;
    const sender = /^Owner (\S+) slot [1-9][0-9]*$/.exec(slot)?.[1];
    if (!header.startsWith(prefix) || !validId(header.slice(prefix.length)) ||
        !validId(sender) || (owner && sender !== target)) continue;
    for (const key of keys) {
      const [kind, child, hash, word] = key.split(' ');
      if (owner && kind === 'Screen' && validId(child) && digest.test(hash) && word === undefined) {
        next.screens[child] = hash;
      } else if (owner && kind === 'Card' && digest.test(child) && hash === undefined) {
        next.cards = child;
      } else if (kind === 'Child' && child === target) {
        const [, , runWord, run, holdWord, fingerprint, extra] = key.split(' ');
        if (runWord === 'run' && validId(run) && holdWord === 'hold' &&
            digest.test(fingerprint) && extra === undefined) next.bounced[child] = `${run} ${fingerprint}`;
      }
    }
  }
  return next;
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
  const statusKnown = nativeStates.includes(thread.status);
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
  if (!readableHistory(messages)) {
    return { decision: 'wake', activity: 'unknown', gap: 'native PR message coverage is unavailable' };
  }
  const native = messages.find((message) => message.threadId === ownerId && message.createdBy === 'agent' && message.creationSource === 'server' &&
    message.id.startsWith('message:pr-watch:') && message.notification?.source?.kind === 'monitor' &&
    message.notification.source.pullRequest && timestamp(message.createdAt) >= since && timestamp(message.createdAt) <= now);
  return native
    ? { decision: 'native', activity: 'pass', eventId: native.id }
    : { decision: 'wake', activity: 'fail' };
}
