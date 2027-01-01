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
const REVIEW_REPLY = /^Axstack-Review: (?<verdict>APPROVE|REQUEST_CHANGES|INCOMPLETE) lane=(?<lane>fast|normal|sensitive) (?<revision>base=(?:[0-9a-f]{40}|[0-9a-f]{64}) head=(?:[0-9a-f]{40}|[0-9a-f]{64}) digest=[0-9a-f]{64})$/;
const REVIEW_LANES = ['fast', 'normal', 'sensitive'];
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

function fromParent(message, parentThreadId) {
  return message?.role === 'user' && message.createdBy === 'agent'
    && message.creationSource === 'mcp' && message.senderThreadId === parentThreadId;
}

function checkMessages(messages, thread, terminalStatus, expectedFollowUps) {
  const { threadId, parentThreadId, runCount } = thread;
  const [request, ...laterMessages] = messages;
  if (!fromParent(request, parentThreadId) || request.runId !== runId(threadId, 1)) {
    return fail(threadId, 'missing the delegated request on the first run');
  }

  const replies = [];
  const followUpRequests = [];
  let previousOrdinal = 1;
  for (const message of laterMessages) {
    const ordinal = Number(message.runId.split(':').at(-1));
    if (!Number.isSafeInteger(ordinal) || ordinal < previousOrdinal || ordinal > runCount
      || message.runId !== runId(threadId, ordinal)) {
      return fail(threadId, 'message refers to an unexpected run');
    }
    previousOrdinal = ordinal;
    if (fromParent(message, parentThreadId)) {
      const { runId, text } = message;
      const expected = expectedFollowUps[followUpRequests.length];
      if (!messageText(text) || expected?.runId !== runId || expected.text !== text) {
        return fail(threadId, 'follow-up request differs from the recorded review history');
      }
      followUpRequests.push({ runId, text });
    } else if (message.role === 'assistant' && message.createdBy === 'agent'
      && message.creationSource === 'provider' && message.senderThreadId === null) {
      replies.push(message);
    } else {
      return fail(threadId, 'unexpected message source after the delegated request');
    }
  }

  if (followUpRequests.length !== expectedFollowUps.length) return fail(threadId, 'recorded follow-up was not observed');
  const final = laterMessages.at(-1);
  if (terminalStatus === 'completed' && (final?.role !== 'assistant'
    || final.runId !== thread.latestRunId || !messageText(final.text))) {
    return fail(threadId, 'missing final assistant reply on the latest run');
  }
  return { request, final, replies, followUpRequests };
}

function readThread(expected, timeoutMs, firstRunOnly, location, terminalStatus = 'completed', followUpRequests = []) {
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

  // Only historical reads can request a failed terminal status.
  const validError = error === null || (terminalStatus === 'failed' && messageText(error));
  if (!validError || thread.status !== terminalStatus || thread.activeRunId !== null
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

  const checked = checkMessages(messages, thread, terminalStatus, followUpRequests);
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

function reviewRevision(target) {
  if (!object(target)) return null;
  const { base, head, digest } = target;
  if (typeof base !== 'string' || typeof head !== 'string' || base.length !== head.length
    || !GIT_HASH.test(base) || !GIT_HASH.test(head) || typeof digest !== 'string' || !PROOF_DIGEST.test(digest)) {
    return null;
  }
  return `base=${base} head=${head} digest=${digest}`;
}

function observeReviewReply({ runId, text }, revision, invalidatedByFollowUp) {
  const observed = { runId, text };
  const marker = text.indexOf(REVIEW_MARKER);
  if (marker === -1) return { ...observed, kind: 'absent' };

  const replyLine = firstReviewLine(text);
  const header = REVIEW_REPLY.exec(replyLine)?.groups;
  if (!invalidatedByFollowUp && header?.revision === revision
    && text.indexOf(REVIEW_MARKER, marker + REVIEW_MARKER.length) === -1) {
    return { ...observed, kind: 'verdict', verdict: header.verdict, lane: header.lane, replyLine };
  }
  let laneIndex = -1;
  for (const [, lane] of text.matchAll(/Axstack-Review: (?:APPROVE|REQUEST_CHANGES|INCOMPLETE) lane=(fast|normal|sensitive)(?=\s|$)/g)) {
    laneIndex = Math.max(laneIndex, REVIEW_LANES.indexOf(lane));
  }
  return { ...observed, kind: 'malformed', ...(laneIndex >= 0 && { lane: REVIEW_LANES[laneIndex] }) };
}

function readHistoryThread(prior, timeoutMs, location) {
  const { threadId, role, status, request, followUpRequests = [] } = prior;
  if (role !== 'review' || !REVIEW_ENDS.includes(status) || !messageText(request)
    || !Array.isArray(followUpRequests) || followUpRequests.length >= MAX_MESSAGES) {
    return fail(threadId, 'invalid historical review request');
  }
  const read = readThread(prior, timeoutMs, false, location, status, followUpRequests);
  if (read.status) return read;
  if (read.request.text !== rolePrefix(role) + request) {
    return fail(threadId, 'delegated review request or role differs from recorded history');
  }
  return read;
}

function historyObservation(read, prior, replies) {
  return { ...read.observed, terminalStatus: prior.status, role: prior.role, request: prior.request,
    followUpRequests: read.followUpRequests, invalidatedByFollowUp: read.followUpRequests.length > 0, replies };
}

/**
 * Compare the exact delegated review request and every marker-bearing reply
 * with the ordered history supplied by the owner. Return all observed assistant
 * messages as evidence. Independently recorded parent follow-ups invalidate
 * the whole attempt. Marker replies then carry evidence without verdict credit.
 * The owner must reconcile full activity and any dispositions separately.
 */
export function readPriorReviewHistory(prior, { timeoutMs = DEFAULT_TIMEOUT_MS, location } = {}) {
  const id = prior?.threadId;
  const revision = reviewRevision(prior?.target);
  if (!revision || !Array.isArray(prior.markerReplies) || prior.markerReplies.length >= MAX_MESSAGES) {
    return fail(id, 'invalid prior review history expectation');
  }

  const read = readHistoryThread(prior, timeoutMs, location);
  if (read.status) return read;
  const requests = reviewRequestLines(read.request.text);
  if (requests.length !== 1 || requests[0] !== `${REVIEW_MARKER} ${revision}`) {
    return fail(id, 'prior review target differs from recorded history');
  }

  const replies = [];
  const invalidatedByFollowUp = read.followUpRequests.length > 0;
  let markerIndex = 0;
  for (const reply of read.replies) {
    const observed = observeReviewReply(reply, revision, invalidatedByFollowUp);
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
  return { ...historyObservation(read, prior, replies), target: { base, head, digest } };
}

/** Match every observed assistant message to release history without interpreting replies. */
export function readPriorReleaseHistory(prior, { timeoutMs = DEFAULT_TIMEOUT_MS, location } = {}) {
  const id = prior?.threadId;
  if (!Array.isArray(prior?.replies) || prior.replies.length >= MAX_MESSAGES) {
    return fail(id, 'invalid prior release reply history');
  }
  const read = readHistoryThread(prior, timeoutMs, location);
  if (read.status) return read;
  const replies = read.replies.map(({ runId, text }) => ({ runId, text }));
  if (replies.length !== prior.replies.length || replies.some(({ runId, text }, index) =>
    prior.replies[index]?.runId !== runId || prior.replies[index].text !== text)) {
    return fail(id, 'prior release replies differ from recorded history');
  }
  return historyObservation(read, prior, replies);
}
