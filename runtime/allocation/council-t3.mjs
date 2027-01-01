import { spawnSync } from 'node:child_process';
import { decodeUtf8 } from './lib/strict-input.mjs';

const MAX_MESSAGES = 1000;
const MAX_OUTPUT = 8 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;
const COUNCIL_ROLES = ['design', 'research', 'review'];
const REVIEW_ENDS = ['completed', 'failed', 'interrupted', 'cancelled', 'rolled_back'];
const THREAD_IDENTITY = ['threadId', 'parentThreadId', 'projectId', 'providerInstanceId', 'model'];
const IDENTIFIER = /^[A-Za-z0-9](?:[A-Za-z0-9._~:-]|%[0-9A-Fa-f]{2})*$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const REVIEW_MARKER = 'Axstack-Review:';
const REVIEW_REPLY = /^Axstack-Review: (?<verdict>APPROVE|REQUEST_CHANGES|INCOMPLETE) lane=(?<lane>fast|normal|sensitive) (?<revision>base=(?<base>[0-9a-f]{40}|[0-9a-f]{64}) head=(?<head>[0-9a-f]{40}|[0-9a-f]{64}) digest=[0-9a-f]{64})$/;
const GIT_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const PROOF_DIGEST = /^[0-9a-f]{64}$/;

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = (value) => typeof value === 'string' && value.length <= 2048 && IDENTIFIER.test(value);
const messageText = (value) => typeof value === 'string' && value.isWellFormed() && value.trim() !== '';
const runId = (id, ordinal) => `run:thread:${encodeURIComponent(id)}:ordinal:${ordinal}`;
const rolePrefix = (role) => `Act as the ${role} sub-agent for this task.\n\n`;
const clipped = (value) => value.truncated === true || value.textTruncated === true
  || value.hasMore === true || value.messagesTruncated === true || value.nextTextOffset != null;
const fail = (threadId, reason) => ({ status: 'fail', threadId, reason });
const unknown = (threadId, reason) => ({ status: 'unknown', threadId, reason });

function utcMillis(value) {
  if (typeof value !== 'string' || !UTC_TIME.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString() === value ? time : null;
}

function evidenceMillis(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : utcMillis(value);
}

function showThread(threadId, timeoutMs) {
  let result;
  try {
    result = spawnSync('t3', ['thread', 'show', threadId, '--messages', String(MAX_MESSAGES), '--json'], {
      cwd: '/',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: timeoutMs,
      maxBuffer: MAX_OUTPUT,
      killSignal: 'SIGKILL',
    });
  } catch {
    return unknown(threadId, 'could not start t3 thread show');
  }
  if (result.error?.code === 'ETIMEDOUT') return unknown(threadId, 't3 thread show timed out');
  if (result.error?.code === 'ENOBUFS') return unknown(threadId, 't3 thread show exceeded its output limit');
  if (result.error || result.signal || result.status !== 0) return unknown(threadId, 't3 thread show failed');

  const text = decodeUtf8(result.stdout);
  if (text === null) return unknown(threadId, 't3 returned invalid UTF-8');
  try {
    return { payload: JSON.parse(text) };
  } catch {
    return unknown(threadId, 't3 returned invalid JSON');
  }
}

function threadTimes(thread) {
  const created = utcMillis(thread.createdAt);
  const updated = utcMillis(thread.updatedAt);
  if (created === null || updated === null || created > updated) return null;
  if (thread.settled === false && thread.settledAt === null) return { created, end: updated };
  if (thread.settled !== true) return null;
  const settled = utcMillis(thread.settledAt);
  if (settled === null || settled < created || settled > updated) return null;
  return { created, end: settled };
}

function checkMessages(messages, thread, terminalStatus) {
  const { threadId, parentThreadId, runCount } = thread;
  const [request, ...replies] = messages;
  if (request?.role !== 'user' || request.runId !== runId(threadId, 1)
    || request.createdBy !== 'agent' || request.creationSource !== 'mcp'
    || request.senderThreadId !== parentThreadId) {
    return fail(threadId, 'missing the delegated request on the first run');
  }

  let previousOrdinal = 1;
  for (const reply of replies) {
    if (reply.role !== 'assistant' || reply.createdBy !== 'agent'
      || reply.creationSource !== 'provider' || reply.senderThreadId !== null) {
      return fail(threadId, 'expected only assistant messages after the delegated request');
    }
    const ordinal = Number(reply.runId.split(':').at(-1));
    if (!Number.isSafeInteger(ordinal) || ordinal < previousOrdinal || ordinal > runCount
      || reply.runId !== runId(threadId, ordinal)) {
      return fail(threadId, 'assistant message refers to an unexpected run');
    }
    previousOrdinal = ordinal;
  }

  const final = replies.at(-1);
  if (terminalStatus === 'completed' && (final?.runId !== thread.latestRunId || !messageText(final.text))) {
    return fail(threadId, 'missing final assistant reply on the latest run');
  }
  return { request, final, replies };
}

function readThread(expected, timeoutMs, firstRunOnly, location, terminalStatus = 'completed') {
  const id = expected?.threadId;
  if (!object(expected) || !THREAD_IDENTITY.every((field) => identifier(expected[field]))
    || id === expected.parentThreadId
    || !messageText(expected.runId) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30_000) {
    return fail(id, 'invalid T3 thread expectation or timeout');
  }

  const loaded = showThread(id, timeoutMs);
  if (loaded.status) return loaded;
  const { payload } = loaded;
  if (!object(payload) || !object(payload.thread) || !Array.isArray(payload.messages)
    || !Object.hasOwn(payload, 'error')) {
    return unknown(id, 't3 returned an incomplete thread payload');
  }

  const { thread, messages, error } = payload;
  if (clipped(payload) || clipped(thread) || messages.length >= MAX_MESSAGES
    || !Number.isSafeInteger(thread.itemCount) || thread.itemCount < messages.length
    || messages.some((message) => !object(message) || clipped(message)
      || typeof message.text !== 'string' || !message.text.isWellFormed() || typeof message.runId !== 'string')) {
    return unknown(id, 't3 messages are malformed or clipped');
  }
  const times = threadTimes(thread);
  if (times === null) return unknown(id, 't3 thread timestamps are missing or inconsistent');

  if (error !== null || thread.status !== terminalStatus || thread.activeRunId !== null
    || thread.pendingRequestCount !== 0
    || ['pendingQuestionRequestIds', 'pendingBackgroundTasks'].some((field) =>
      thread[field] != null && (!Array.isArray(thread[field]) || thread[field].length !== 0))) {
    return fail(id, 'thread has an error, unfinished work, or pending requests');
  }
  if (thread.createdBy !== 'agent' || thread.creationSource !== 'mcp'
    || thread.relationshipToParent !== 'subagent'
    || !THREAD_IDENTITY.every((field) => thread[field] === expected[field])) {
    return fail(id, 'delegated thread identity does not match');
  }
  if (location !== undefined) {
    if (!object(location) || !messageText(location.worktreePath) || !identifier(location.environmentId)
      || thread.worktreePath !== location.worktreePath) {
      return fail(id, 'delegated thread worktree is missing or does not match');
    }
    // The local CLI does not always report an environment ID.
    const environments = [thread.environmentId, payload.environmentId].filter(value => value != null);
    if (environments.some(value => value !== location.environmentId)) {
      return fail(id, 'delegated thread environment does not match');
    }
  }
  if (!Number.isSafeInteger(thread.runCount) || thread.runCount < 1
    || (firstRunOnly && thread.runCount !== 1)
    || thread.latestRunId !== runId(id, thread.runCount) || thread.latestRunId !== expected.runId) {
    return fail(id, 'thread run does not match the expected ordinal');
  }

  const checked = checkMessages(messages, thread, terminalStatus);
  if (checked.status) return checked;
  const { parentThreadId, projectId, providerInstanceId, model, runCount, createdAt, updatedAt, settledAt } = thread;
  return {
    ...checked, times,
    observed: { status: 'pass', threadId: id, runId: thread.latestRunId, parentThreadId, projectId,
      providerInstanceId, model, runCount, createdAt, updatedAt, settledAt },
  };
}

/**
 * Match a fresh Council seat with direct T3 CLI evidence.
 * A location expectation requires the observed worktree and checks any reported environment.
 * Thread metadata bounds the declared run times. The owner must reconcile exact
 * run times, executed model, effort, other seats and complete activity separately.
 */
export function readCouncilSeat(seat, { timeoutMs = DEFAULT_TIMEOUT_MS, location } = {}) {
  const id = seat?.threadId;
  const started = evidenceMillis(seat?.startedAt);
  const completed = evidenceMillis(seat?.completedAt);
  if (!COUNCIL_ROLES.includes(seat?.role) || !messageText(seat?.request) || !messageText(seat?.output)
    || started === null || completed === null || started > completed) {
    return fail(id, 'invalid Council seat content or run timestamps');
  }

  const read = readThread(seat, timeoutMs, true, location);
  if (read.status) return read;
  if (started < read.times.created || completed > read.times.end) {
    return fail(id, 'Council run timestamps are outside the observed thread lifetime');
  }
  if (read.request.text !== rolePrefix(seat.role) + seat.request || read.final.text !== seat.output) {
    return fail(id, 'Council request or final reply differs from the supplied seat');
  }
  return read.observed;
}

function reviewRequestLines(text) {
  return text.split(/\r?\n/).filter(line => /^Axstack-Review:\s+base=/.test(line.trim()));
}

function firstReviewLine(text) {
  return text.replace(/^[\r\n]+/, '').split(/\r?\n/, 1)[0];
}

/** Match a prior formal review request and final reply, including resumed runs. */
export function readPriorReview(prior, { timeoutMs = DEFAULT_TIMEOUT_MS, location } = {}) {
  const id = prior?.threadId;
  const reply = typeof prior?.replyLine === 'string' && REVIEW_REPLY.exec(prior.replyLine)?.groups;
  if (!reply || reply.base.length !== reply.head.length || prior.requestLine !== `${REVIEW_MARKER} ${reply.revision}`) {
    return fail(id, 'invalid formal review request and reply lines');
  }

  const read = readThread(prior, timeoutMs, false, location);
  if (read.status) return read;
  const requests = reviewRequestLines(read.request.text);
  const firstLine = firstReviewLine(read.final.text);
  if (!read.request.text.startsWith(rolePrefix('review')) || requests.length !== 1 || requests[0] !== prior.requestLine
    || firstLine !== prior.replyLine || read.final.text.split(REVIEW_MARKER).length !== 2) {
    return fail(id, 'formal review request or final reply differs from the supplied lines');
  }
  return read.observed;
}

/** Reconcile a launched prior attempt with no formal verdict on any observed run. */
export function readPriorAttempt(prior, { timeoutMs = DEFAULT_TIMEOUT_MS, location } = {}) {
  if (!REVIEW_ENDS.includes(prior?.status)) return fail(prior?.threadId, 'invalid prior attempt status');
  const read = readThread(prior, timeoutMs, false, location, prior.status);
  if (read.status) return read;
  if (!read.request.text.startsWith(rolePrefix('review')) || read.replies.some(reply =>
    reply.text.split(/\r?\n/).some(line => line.trimStart().startsWith(REVIEW_MARKER)))) {
    return fail(prior.threadId, 'prior attempt contains a formal review or differs from its delegated role');
  }
  return read.observed;
}

function reviewRevision(target) {
  if (!object(target)) return null;
  const { base, head, digest } = target;
  if (typeof base !== 'string' || typeof head !== 'string' || base.length !== head.length
    || !GIT_HASH.test(base) || !GIT_HASH.test(head) || typeof digest !== 'string' || !PROOF_DIGEST.test(digest)) {
    return null;
  }
  return `base=${base} head=${head} digest=${digest}`;
}

function observeReviewReply({ runId, text }, revision) {
  const observed = { runId, text };
  const marker = text.indexOf(REVIEW_MARKER);
  if (marker === -1) return { ...observed, kind: 'absent' };

  const replyLine = firstReviewLine(text);
  const header = REVIEW_REPLY.exec(replyLine)?.groups;
  if (header && header.revision !== revision) return null;
  if (header && text.indexOf(REVIEW_MARKER, marker + REVIEW_MARKER.length) === -1) {
    return { ...observed, kind: 'verdict', verdict: header.verdict, lane: header.lane, replyLine };
  }
  return { ...observed, kind: 'malformed' };
}

/**
 * Compare the exact delegated review request and every marker-bearing reply
 * with the ordered history supplied by the owner. Return all observed assistant
 * messages as evidence. Verdicts and prose still need owner reconciliation
 * against full activity and confer no approval on this read.
 */
export function readPriorReviewHistory(prior, { timeoutMs = DEFAULT_TIMEOUT_MS, location } = {}) {
  const id = prior?.threadId;
  const revision = reviewRevision(prior?.target);
  if (!revision || prior.role !== 'review' || !REVIEW_ENDS.includes(prior.status)
    || !messageText(prior.request) || !Array.isArray(prior.markerReplies)
    || prior.markerReplies.length >= MAX_MESSAGES) {
    return fail(id, 'invalid prior review history expectation');
  }

  const read = readThread(prior, timeoutMs, false, location, prior.status);
  if (read.status) return read;
  const requests = reviewRequestLines(read.request.text);
  if (read.request.text !== rolePrefix(prior.role) + prior.request
    || requests.length !== 1 || requests[0] !== `${REVIEW_MARKER} ${revision}`) {
    return fail(id, 'prior review request, role or target differs from recorded history');
  }

  const replies = [];
  let markerIndex = 0;
  for (const reply of read.replies) {
    const observed = observeReviewReply(reply, revision);
    if (!observed) return fail(id, 'prior review verdict refers to a different target');
    if (observed.kind !== 'absent') {
      const expected = prior.markerReplies[markerIndex++];
      if (expected?.runId !== observed.runId || expected.text !== observed.text) {
        return fail(id, 'prior review marker replies differ from recorded history');
      }
    }
    replies.push(observed);
  }
  if (markerIndex !== prior.markerReplies.length) return fail(id, 'recorded prior review markers were not observed');

  const { base, head, digest } = prior.target;
  return { ...read.observed, terminalStatus: prior.status, role: prior.role, request: prior.request,
    target: { base, head, digest }, replies };
}
