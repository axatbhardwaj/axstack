import { LANES } from './lane-vote.js';
import { decodeUtf8 } from './lib/strict-input.js';
import { labOf, REVIEWER_MODELS } from './quota-pick.js';

export const DEFAULT_TIMEOUT_MS = 15_000;

const VERDICTS = Object.freeze(['APPROVE', 'REQUEST_CHANGES', 'INCOMPLETE']);
const REQUEST_PREFIX = /^Axstack-Review:\s+base=/;
const REQUEST_RE = /^Axstack-Review: base=([0-9a-f]{40}|[0-9a-f]{64}) head=([0-9a-f]{40}|[0-9a-f]{64}) digest=([0-9a-f]{64})$/;
const REPLY_RE = /^Axstack-Review: (APPROVE|REQUEST_CHANGES|INCOMPLETE) lane=(fast|normal|sensitive) base=([0-9a-f]{40}|[0-9a-f]{64}) head=([0-9a-f]{40}|[0-9a-f]{64}) digest=([0-9a-f]{64})$/;
const MAX_MESSAGES = 1000;

const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const unknown = (threadId, reason) => ({ status: 'unknown', threadId, reason });
const validThreadId = (id) => typeof id === 'string' && id.length > 0 && id.isWellFormed()
  && !id.startsWith('-') && !/[\s\p{Cc}\p{Cf}]/u.test(id);

export function reviewLines({ base, head, digest }) {
  return {
    requestLine: `Axstack-Review: base=${base} head=${head} digest=${digest}`,
    replyLine: `Axstack-Review: <${VERDICTS.join('|')}> lane=<${LANES.join('|')}> base=${base} head=${head} digest=${digest}`,
  };
}

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const FENCE_CLOSE_RE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;

function inspectReplyLines(text) {
  const nonblank = [];
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    let inFence = fence !== null;
    if (!fence) {
      const open = FENCE_OPEN_RE.exec(line);
      if (open && (open[1][0] !== '`' || !open[2].includes('`'))) {
        fence = { char: open[1][0], len: open[1].length };
        inFence = true;
      }
    } else {
      const close = FENCE_CLOSE_RE.exec(line);
      if (close && close[1][0] === fence.char && close[1].length >= fence.len) {
        fence = null;
      }
    }
    if (line.trim() !== '') nonblank.push({ line, inFence });
  }
  return nonblank;
}

/** Validate one `t3 thread show --messages 1000 --json` payload for a single review run. */
function parseReview(id, payload) {
  if (!plainObject(payload)) return unknown(id, 't3 returned a non-object JSON payload');
  if (!Object.hasOwn(payload, 'error')) return unknown(id, 't3 payload missing error field');
  const { thread, messages, error } = payload;
  if (!plainObject(thread) || !Array.isArray(messages)) return unknown(id, 't3 payload missing thread or messages');
  if (typeof thread.threadId !== 'string') return unknown(id, 't3 payload missing threadId');
  if (thread.threadId !== id) return unknown(id, `t3 returned thread ${thread.threadId} instead of ${id}`);
  if (typeof thread.status !== 'string' || !Number.isSafeInteger(thread.pendingRequestCount)
    || !Number.isSafeInteger(thread.runCount) || !Object.hasOwn(thread, 'activeRunId')
    || !Object.hasOwn(thread, 'createdBy') || !Object.hasOwn(thread, 'relationshipToParent')
    || !Object.hasOwn(thread, 'model') || !Object.hasOwn(thread, 'latestRunId')) {
    return unknown(id, 't3 payload missing required thread fields');
  }
  if (!messages.every((m) => plainObject(m) && typeof m.role === 'string' && typeof m.text === 'string')) {
    return unknown(id, 't3 payload has malformed messages');
  }
  if (messages.length >= MAX_MESSAGES) return unknown(id, `t3 message list reached the ${MAX_MESSAGES}-message limit`);

  const lab = typeof thread.model === 'string' && REVIEWER_MODELS.includes(thread.model) ? labOf(thread.model) : null;
  const meta = {
    threadId: id,
    ...(typeof thread.model === 'string' && { model: thread.model }),
    ...(lab && { lab }),
  };
  const fail = (reason, extra = {}) => ({ status: 'fail', ...meta, ...extra, reason });

  if (error !== null) return fail('t3 thread has an error');
  if (thread.status !== 'completed') return fail(`review thread status is ${thread.status}`);
  if (thread.activeRunId !== null) return fail('review thread still has an active run');
  if (thread.pendingRequestCount !== 0) return fail(`review thread has ${thread.pendingRequestCount} pending requests`);
  if (thread.createdBy !== 'agent') return fail(`review thread createdBy is ${thread.createdBy}, expected agent`);
  if (thread.relationshipToParent !== 'subagent') {
    return fail(`review thread relationshipToParent is ${thread.relationshipToParent}, expected subagent`);
  }
  if (thread.runCount < 1) return fail(`review thread runCount is ${thread.runCount}, expected at least 1`);
  if (typeof thread.latestRunId !== 'string' || thread.latestRunId.trim() === '') {
    return fail('review thread missing latestRunId');
  }
  if (!lab) return fail(`unpermitted reviewer model: ${String(thread.model)}`);

  const userMessages = messages.filter((m) => m.role === 'user');
  if (userMessages.length !== 1) return fail(`expected 1 user message, found ${userMessages.length}`);

  const userLines = userMessages[0].text.split(/\r?\n/).map((line) => line.trim());
  const requestCandidates = userLines.filter((line) => REQUEST_PREFIX.test(line));
  if (requestCandidates.length === 0) return fail('missing request line in user message');
  if (requestCandidates.length > 1) return fail(`expected 1 request line in user message, found ${requestCandidates.length}`);
  const reqMatch = REQUEST_RE.exec(requestCandidates[0]);
  if (!reqMatch || reqMatch[1].length !== reqMatch[2].length) return fail('malformed request line in user message');
  const [, base, head, digest] = reqMatch;

  const last = messages.at(-1);
  if (last?.role !== 'assistant') return fail('last message is not from the assistant');
  if (typeof last.runId !== 'string' || last.runId.trim() === '') return fail('last message missing runId');
  if (last.runId !== thread.latestRunId) return fail('last message does not belong to latestRunId');
  const nonblank = inspectReplyLines(last.text);
  if (!nonblank.length) return fail('last assistant message is blank');

  const reviewTagLines = nonblank.filter(({ line }) => line.trimStart().startsWith('Axstack-Review:'));
  if (reviewTagLines.length === 0) return fail('missing Axstack-Review reply line');
  if (reviewTagLines.length > 1) return fail(`expected 1 Axstack-Review line in reply, found ${reviewTagLines.length}`);

  const lastEntry = nonblank.at(-1);
  if (lastEntry.inFence) return fail('Axstack-Review reply line must not be inside a code fence');
  if (/^\s/.test(lastEntry.line)) return fail('Axstack-Review reply line must start at column one');
  const lastLine = lastEntry.line.replace(/[ \t]+$/, '');
  if (!lastLine.startsWith('Axstack-Review:')) return fail('Axstack-Review reply line must be the last nonblank line');
  const repMatch = REPLY_RE.exec(lastLine);
  if (!repMatch || repMatch[3].length !== repMatch[4].length) return fail('malformed Axstack-Review reply line');
  const [, verdict, lane, repBase, repHead, repDigest] = repMatch;
  if (repBase !== base || repHead !== head || repDigest !== digest) {
    return fail('reply line does not match request line base, head and digest', {
      verdict,
      lane,
      base: repBase,
      head: repHead,
      digest: repDigest,
    });
  }
  if (verdict !== 'APPROVE') return fail(`reviewer returned ${verdict}`, { verdict, lane, base, head, digest });
  return { status: 'pass', ...meta, verdict, lane, base, head, digest };
}

/** Read and validate one completed T3 review thread via `t3 thread show`. */
export function readReview(id, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!validThreadId(id)) return { status: 'fail', threadId: id, reason: 'invalid thread ID' };
  let result;
  try {
    result = Bun.spawnSync(['t3', 'thread', 'show', id, '--messages', String(MAX_MESSAGES), '--json'], {
      cwd: '/',
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: timeoutMs,
    });
  } catch (error) {
    return unknown(id, `t3 is unavailable: ${error.message}`);
  }
  if (result.exitedDueToTimeout) return unknown(id, `t3 timed out after ${timeoutMs}ms`);
  if (result.signalCode) return unknown(id, `t3 terminated by signal ${result.signalCode}`);
  if (result.exitCode !== 0) {
    const detail = result.stderr.toString().trim() || `exit ${result.exitCode}`;
    return unknown(id, `t3 thread show failed: ${detail}`);
  }
  const text = decodeUtf8(result.stdout);
  if (text === null) return unknown(id, 't3 returned invalid UTF-8');
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    return unknown(id, 't3 returned invalid JSON');
  }
  return parseReview(id, payload);
}
