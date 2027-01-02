import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { readCouncilSeat, readPriorReleaseHistory, readPriorReviewHistory } from '../runtime/allocation/council-t3.mjs';

const directory = mkdtempSync(join(tmpdir(), 'axstack-t3-reader-'));
const response = join(directory, 'response.json');
const originalPath = process.env.PATH;
const fakeT3 = join(directory, 't3');
writeFileSync(fakeT3, `#!/bin/sh
test "$#" = 6 && test "$1" = thread && test "$2" = show &&
test "$4" = --messages && test "$5" = 1000 && test "$6" = --json || exit 91
test "$3" = 'thread:delegated-task:command%3Amcp%3Afixture' || exit 92
/bin/cat '${response}'
`, { mode: 0o700 });
process.env.PATH = `${directory}:${originalPath}`;
after(() => {
  process.env.PATH = originalPath;
  rmSync(directory, { recursive: true, force: true });
});

const threadId = 'thread:delegated-task:command%3Amcp%3Afixture';
const run = (ordinal) => `run:thread:${encodeURIComponent(threadId)}:ordinal:${ordinal}`;
const seat = {
  threadId, runId: run(1), parentThreadId: 'mcp:launch:parent', projectId: 'project-fixture',
  providerInstanceId: 'codex', model: 'gpt-6.3-astra', role: 'design',
  request: 'Frozen brief\nwith an exact trailing newline.\n',
  output: 'The exact final reply.\n',
  startedAt: Date.parse('2027-01-01T10:00:01.000Z'),
  completedAt: Date.parse('2027-01-01T10:02:00.000Z'),
};

function payload() {
  const { threadId, parentThreadId, projectId, providerInstanceId, model } = seat;
  return {
    error: null,
    thread: {
      threadId, parentThreadId, projectId, providerInstanceId, model,
      createdBy: 'agent', creationSource: 'mcp', relationshipToParent: 'subagent',
      status: 'completed', activeRunId: null, pendingRequestCount: 0, latestRunId: run(1),
      runCount: 1, itemCount: 12, createdAt: '2027-01-01T10:00:00.000Z',
      updatedAt: '2027-01-01T10:02:10.000Z', settled: false, settledAt: null,
    },
    messages: [
      { role: 'user', runId: run(1), createdBy: 'agent', creationSource: 'mcp',
        senderThreadId: parentThreadId, text: `Act as the design sub-agent for this task.\n\n${seat.request}` },
      assistant(1, 'A progress update.'),
      assistant(1, seat.output),
    ],
  };
}

function assistant(ordinal, text) {
  return { role: 'assistant', runId: run(ordinal), createdBy: 'agent', creationSource: 'provider',
    senderThreadId: null, text };
}

function stub(value) {
  writeFileSync(response, JSON.stringify(value));
}

test('reads exactly one real CLI request and the final reply of the first run', () => {
  stub(payload());
  const result = readCouncilSeat(seat);
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.runId, run(1));
  assert.equal(result.model, seat.model);
  for (const field of ['executedModel', 'effort', 'startedAt', 'completedAt']) {
    assert.equal(Object.hasOwn(result, field), false);
  }
});

test('rejects a forged or replayed Council seat and incomplete CLI evidence', () => {
  const changes = {
    'wrong thread': (record) => { record.thread.threadId = 'other'; },
    'wrong project': (record) => { record.thread.projectId = 'other'; },
    'wrong parent': (record) => { record.thread.parentThreadId = 'other'; },
    'wrong model': (record) => { record.thread.model = 'other'; },
    'wrong provider': (record) => { record.thread.providerInstanceId = 'other'; },
    'fork': (record) => { record.thread.relationshipToParent = 'fork'; },
    'error': (record) => { record.error = { message: 'run error' }; },
    'pending request': (record) => { record.thread.pendingRequestCount = 1; },
    'active run': (record) => { record.thread.activeRunId = run(2); },
    'pending background work': (record) => { record.thread.pendingBackgroundTasks = [{ id: 'task' }]; },
    'unfinished run': (record) => { record.thread.status = 'waiting'; },
    'reused thread': (record) => { record.thread.runCount = 2; },
    'another run output': (record) => { record.messages.at(-1).runId = run(2); },
    'missing identity': (record) => { delete record.messages[0].senderThreadId; },
    'extra request': (record) => { record.messages.splice(1, 0, record.messages[0]); },
    'untrusted sender': (record) => { record.messages[0].senderThreadId = 'other'; },
    'changed request bytes': (record) => { record.messages[0].text = record.messages[0].text.trimEnd(); },
    'changed role prefix': (record) => { record.messages[0].text = record.messages[0].text.replace('design', 'review'); },
    'changed final bytes': (record) => { record.messages.at(-1).text += ' '; },
    'matching interim response': (record) => { record.messages.push(assistant(1, 'Different final reply.')); },
    'impossible timing': (record) => { record.thread.createdAt = '2027-01-01T10:01:00.000Z'; },
    'missing timing': (record) => { delete record.thread.updatedAt; },
    'clipped message': (record) => { record.messages.at(-1).textTruncated = true; },
    'limit reached': (record) => {
      record.messages.splice(1, 0, ...Array.from({ length: 997 }, () => assistant(1, 'Progress.')));
      record.thread.itemCount = 1000;
    },
  };
  for (const [label, change] of Object.entries(changes)) {
    const record = payload();
    change(record);
    stub(record);
    assert.notEqual(readCouncilSeat(seat).status, 'pass', label);
  }
  stub(payload());
  assert.notEqual(readCouncilSeat({ ...seat, threadId: '--help' }).status, 'pass');
  assert.notEqual(readCouncilSeat({ ...seat, runId: run(2) }).status, 'pass');
});

const base = '1'.repeat(40);
const head = '2'.repeat(40);
const digest = '3'.repeat(64);
const revision = `base=${base} head=${head} digest=${digest}`;
const prior = {
  threadId, runId: run(3), parentThreadId: seat.parentThreadId, projectId: seat.projectId,
  providerInstanceId: seat.providerInstanceId, model: seat.model,
  requestLine: `Axstack-Review: ${revision}`,
  replyLine: `Axstack-Review: REQUEST_CHANGES lane=sensitive ${revision}`,
};

function priorPayload() {
  const record = payload();
  Object.assign(record.thread, { runCount: 3, latestRunId: run(3) });
  record.messages[0].text = `Act as the review sub-agent for this task.\n\nReview the frozen revision.\n${prior.requestLine}\n`;
  record.messages.push(assistant(2, 'Waiting for the tests.'), assistant(3, `\n${prior.replyLine}\nFindings.`));
  return record;
}

test('counts one formal review request even when its reply follows continuations', () => {
  const record = priorPayload();
  stub(record);
  const history = reviewHistory(record);
  const result = readPriorReviewHistory(history);
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.runId, run(3));
  assert.equal(result.runCount, 3);
  assert.equal(result.invalidatedByFollowUp, false);
  assert.equal(result.replies.at(-1).replyLine, prior.replyLine);
  assert.notEqual(readPriorReviewHistory({ ...history, runId: run(2) }).status, 'pass');
});

test('requires a prior review’s actual request and exact final reply lines', () => {
  for (const change of [
    (record) => { record.messages[0].text += prior.requestLine; },
    (record) => { record.messages[0].text = record.messages[0].text.replace(prior.requestLine, 'Another request.'); },
    (record) => { record.messages[0].text = record.messages[0].text.replace('Act as the review', 'Act as the design'); },
    (record) => { record.messages.splice(-1, 0, { ...record.messages[0], runId: run(3) }); },
    (record) => { record.messages.at(-1).text = record.messages.at(-1).text.replace('REQUEST_CHANGES', 'APPROVE'); },
    (record) => { record.messages.at(-1).text += `\n${prior.replyLine}`; },
    (record) => { record.messages.at(-1).runId = run(2); },
  ]) {
    const record = priorPayload();
    const history = reviewHistory(record);
    change(record);
    stub(record);
    assert.notEqual(readPriorReviewHistory(history).status, 'pass');
  }
});

const reviewRequest = `Review the frozen revision.\n${prior.requestLine}\n`;
const normalApproval = `Axstack-Review: APPROVE lane=normal ${revision}`;
const marker = (ordinal, text) => ({ runId: run(ordinal), text });

function reviewHistory(record) {
  const { threadId, runId, parentThreadId, projectId, providerInstanceId, model } = prior;
  return {
    threadId, runId, parentThreadId, projectId, providerInstanceId, model,
    status: record.thread.status, role: 'review', request: reviewRequest,
    target: { base, head, digest },
    markerReplies: record.messages.filter(({ role, text }) => role === 'assistant' && text.includes('Axstack-Review:'))
      .map(({ runId, text }) => ({ runId, text })),
  };
}

test('reports earlier dissent and later verdicts with each observed lane and exact body', () => {
  const record = priorPayload();
  const earlier = `\n${prior.replyLine}\nBlock on the reproduced issue.\n`;
  const approval = `${normalApproval}\r\nIndependently ran the security check.\r\n`;
  record.messages = [record.messages[0], assistant(1, earlier), assistant(2, 'Waiting for tests.'),
    assistant(3, approval)];
  stub(record);
  const result = readPriorReviewHistory(reviewHistory(record));
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.role, 'review');
  assert.equal(result.request, reviewRequest);
  assert.deepEqual(result.target, { base, head, digest });
  assert.deepEqual(result.replies, [
    { ...marker(1, earlier), kind: 'verdict', verdict: 'REQUEST_CHANGES', lane: 'sensitive', replyLine: prior.replyLine },
    { ...marker(2, 'Waiting for tests.'), kind: 'absent' },
    { ...marker(3, approval), kind: 'verdict', verdict: 'APPROVE', lane: 'normal', replyLine: normalApproval },
  ]);
});

test('keeps preamble, repeated and embedded review markers as exact malformed evidence', () => {
  const record = priorPayload();
  const malformed = [
    `Done.\n${prior.replyLine}\nFindings.`,
    `${normalApproval}\nThe Axstack-Review: marker was quoted again.`,
    'Flagged a defect while composing an Axstack-Review: marker.',
  ];
  record.messages = [record.messages[0], ...malformed.map((text, index) => assistant(index + 1, text))];
  stub(record);
  const result = readPriorReviewHistory(reviewHistory(record));
  assert.equal(result.status, 'pass', result.reason);
  assert.deepEqual(result.replies, [
    { ...marker(1, malformed[0]), kind: 'malformed', lane: 'sensitive' },
    { ...marker(2, malformed[1]), kind: 'malformed', lane: 'normal' },
    { ...marker(3, malformed[2]), kind: 'malformed' },
  ]);
});

test('records wrong-target verdicts as malformed and preserves their strictest declared lanes', () => {
  const record = priorPayload();
  const wrongDigest = prior.replyLine.replace(digest, '0'.repeat(64));
  const wrongHead = normalApproval.replace(`head=${head}`, `head=${base}`);
  const repeated = `${normalApproval}\n${wrongDigest}`;
  record.messages = [record.messages[0], assistant(1, wrongDigest),
    assistant(2, `Preamble.\n${wrongHead}`), assistant(3, repeated)];
  stub(record);
  const result = readPriorReviewHistory(reviewHistory(record));
  assert.equal(result.status, 'pass', result.reason);
  assert.deepEqual(result.replies, [
    { ...marker(1, wrongDigest), kind: 'malformed', lane: 'sensitive' },
    { ...marker(2, `Preamble.\n${wrongHead}`), kind: 'malformed', lane: 'normal' },
    { ...marker(3, repeated), kind: 'malformed', lane: 'sensitive' },
  ]);
});

test('reconciles exact parent follow-ups and invalidates earlier and later verdicts', () => {
  const record = priorPayload();
  const first = marker(2, 'Please continue with the same scope.\n');
  const second = marker(2, 'Keep the earlier objection in the report.');
  const original = record.messages[0];
  record.messages = [original, assistant(1, prior.replyLine), { ...original, ...first },
    assistant(2, 'Still checking.'), { ...original, ...second }, assistant(3, normalApproval)];
  const followUpRequests = [first, second];
  stub(record);
  const history = { ...reviewHistory(record), followUpRequests };
  const result = readPriorReviewHistory(history);
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.invalidatedByFollowUp, true);
  assert.deepEqual(result.followUpRequests, followUpRequests);
  assert.deepEqual(result.replies, [
    { ...marker(1, prior.replyLine), kind: 'malformed', lane: 'sensitive' },
    { ...marker(2, 'Still checking.'), kind: 'absent' },
    { ...marker(3, normalApproval), kind: 'malformed', lane: 'normal' },
  ]);

  for (const [label, expected] of [
    ['unrecorded request', undefined],
    ['extra recorded request', [first, second, second]],
    ['reordered requests', [second, first]],
    ['rewritten request', [{ ...first, text: first.text.trimEnd() }, second]],
    ['changed run ID', [{ ...first, runId: run(1) }, second]],
  ]) {
    assert.notEqual(readPriorReviewHistory({ ...history, followUpRequests: expected }).status, 'pass', label);
  }
  for (const [label, fields] of [
    ['different sender', { senderThreadId: 'other' }],
    ['human sender', { createdBy: 'user' }],
    ['wrong creation source', { creationSource: 'provider' }],
    ['out-of-order run', { runId: run(1) }],
  ]) {
    record.messages[4] = { ...original, ...second, ...fields };
    stub(record);
    assert.notEqual(readPriorReviewHistory({ ...history, followUpRequests: [first, record.messages[4]] }).status, 'pass', label);
  }
});

test('keeps fresh Council and release seat reads strict even with a recorded follow-up', () => {
  const record = payload();
  const followUp = marker(1, 'Continue.');
  record.messages.splice(1, 0, { ...record.messages[0], ...followUp });
  stub(record);
  assert.notEqual(readCouncilSeat({ ...seat, followUpRequests: [followUp] }).status, 'pass');
});

test('returns exact non-verdict evidence for a terminal review with no marker', () => {
  const record = priorPayload();
  record.thread.status = 'interrupted';
  record.messages = [record.messages[0], assistant(1, 'I could not run the required security check.\n')];
  stub(record);
  const result = readPriorReviewHistory(reviewHistory(record));
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.terminalStatus, 'interrupted');
  assert.deepEqual(result.replies, [
    { ...marker(1, 'I could not run the required security check.\n'), kind: 'absent' },
  ]);
  record.messages.pop();
  stub(record);
  assert.deepEqual(readPriorReviewHistory(reviewHistory(record)).replies, []);
});

test('holds missing, reordered, rewritten, misbound and fabricated review history', () => {
  const record = priorPayload();
  record.messages[1].text = prior.replyLine;
  record.messages.at(-1).text = normalApproval;
  const history = reviewHistory(record);
  stub(record);
  for (const [label, change] of Object.entries({
    'removed earlier dissent': { markerReplies: history.markerReplies.slice(1) },
    'reordered replies': { markerReplies: [...history.markerReplies].reverse() },
    'altered text': { markerReplies: [marker(1, `${prior.replyLine} `), history.markerReplies[1]] },
    'duplicate reply': { markerReplies: [...history.markerReplies, history.markerReplies[1]] },
    'wrong ordinal': { markerReplies: [marker(2, prior.replyLine), history.markerReplies[1]] },
    'changed request body': { request: `Extra context.\n${reviewRequest}` },
    'wrong role': { role: 'design' },
    'wrong target': { target: { ...history.target, head: base } },
    'wrong parent': { parentThreadId: 'other' },
    'wrong terminal status': { status: 'failed' },
  })) {
    assert.notEqual(readPriorReviewHistory({ ...history, ...change }).status, 'pass', label);
  }
  record.messages[0].text = record.messages[0].text.replace('the review sub-agent', 'the design sub-agent');
  stub(record);
  assert.notEqual(readPriorReviewHistory(history).status, 'pass', 'actual wrong role');

  record.messages[0].text = `Act as the review sub-agent for this task.\n\n${reviewRequest}`;
  record.messages.at(-1).text = normalApproval.replace(`head=${head}`, `head=${base}`);
  stub(record);
  assert.notEqual(readPriorReviewHistory(history).status, 'pass', 'wrong revision also differs from the recorded text');

  record.messages.at(-1).text = normalApproval;
  const duplicateRequest = reviewRequest + prior.requestLine;
  record.messages[0].text += prior.requestLine;
  stub(record);
  assert.notEqual(readPriorReviewHistory({ ...history, request: duplicateRequest }).status, 'pass', 'duplicate actual marker in request');
});

test('applies the existing custody and incomplete transport checks to review history', () => {
  const record = priorPayload();
  const history = reviewHistory(record);
  const location = { environmentId: 'review-node', worktreePath: '/private/review-fixture' };
  record.thread.worktreePath = location.worktreePath;
  record.thread.environmentId = location.environmentId;
  stub(record);
  assert.equal(readPriorReviewHistory(history, { location }).status, 'pass');
  assert.notEqual(readPriorReviewHistory(history, { location: { ...location, environmentId: 'other' } }).status, 'pass');
  assert.notEqual(readPriorReviewHistory(history, { location: { ...location, worktreePath: '/other' } }).status, 'pass');
  record.messages[1].textTruncated = true;
  stub(record);
  assert.equal(readPriorReviewHistory(history, { location }).status, 'unknown');
});

test('fails closed on malformed, clipped, or unavailable CLI transport', () => {
  for (const bytes of [Buffer.from([0xff]), '{', 'null', '[]', '{"thread": {}}', ' '.repeat(8 * 1024 * 1024 + 1)]) {
    writeFileSync(response, bytes);
    assert.equal(readCouncilSeat(seat).status, 'unknown');
  }
  rmSync(response);
  assert.equal(readCouncilSeat(seat).status, 'unknown');
});

test('reads release history as exact messages without interpreting approval syntax', () => {
  const record = priorPayload();
  const request = 'Review the frozen release candidate.\n{"artifact":"fixture","rollback":"fixture"}';
  const original = record.messages[0];
  original.text = `Act as the review sub-agent for this task.\n\n${request}`;
  const followUp = marker(2, 'Please include the rollback check.\n');
  const replies = [marker(1, 'Starting verification.'), marker(3, 'Malformed JSON: {\nAxstack-Review: example')];
  record.messages = [original, assistant(1, replies[0].text),
    { ...original, ...followUp }, assistant(3, replies[1].text)];
  const history = { ...seat, runId: run(3), role: 'review', request, status: 'completed',
    followUpRequests: [followUp], replies };
  stub(record);
  const result = readPriorReleaseHistory(history);
  assert.equal(result.status, 'pass', result.reason);
  assert.equal(result.terminalStatus, 'completed');
  assert.equal(result.runCount, 3);
  assert.equal(result.invalidatedByFollowUp, true);
  assert.deepEqual(result.followUpRequests, [followUp]);
  assert.deepEqual(result.replies, replies);
  assert.notEqual(readCouncilSeat({ ...history, output: replies[1].text }).status, 'pass');

  for (const change of [
    { replies: undefined }, { replies: replies.slice(1) }, { replies: [...replies].reverse() },
    { replies: [{ ...replies[0], text: 'Changed progress.' }, replies[1]] },
    { replies: [replies[0], { ...replies[1], runId: run(2) }] },
    { request: request + '\n' }, { role: 'design' }, { followUpRequests: [] },
  ]) {
    assert.notEqual(readPriorReleaseHistory({ ...history, ...change }).status, 'pass');
  }
  record.thread.status = 'failed';
  record.messages.pop();
  stub(record);
  const failed = readPriorReleaseHistory({ ...history, status: 'failed', replies: replies.slice(0, 1) });
  assert.equal(failed.status, 'pass', failed.reason);
  assert.equal(failed.terminalStatus, 'failed');
  assert.deepEqual(failed.replies, replies.slice(0, 1));
});

test('only matching failed historical threads may report a private error string', async (t) => {
  const record = priorPayload();
  const privateError = 'Synthetic private failure detail.';
  record.thread.status = 'failed';
  record.messages.pop();
  const history = reviewHistory(record);
  const release = { ...history, replies: record.messages.slice(1).map(({ runId, text }) => ({ runId, text })) };
  const readers = [[readPriorReviewHistory, history], [readPriorReleaseHistory, release]];
  for (const [read, expected] of readers) await t.test(read.name, () => {
    for (const error of [null, privateError]) {
      stub({ ...record, error });
      const observed = read(expected);
      assert.equal(observed.status, 'pass', observed.reason);
      assert.equal(observed.terminalStatus, 'failed');
      assert.equal(Object.hasOwn(observed, 'error'), false);
      assert.equal(JSON.stringify(observed).includes(privateError), false);
    }
    for (const error of [undefined, '', ' \n', '\ud800', 3, { message: privateError }]) {
      stub({ ...record, error });
      const observed = read(expected);
      assert.notEqual(observed.status, 'pass');
      assert.equal(JSON.stringify(observed).includes(privateError), false);
    }
    for (const changes of [{ status: 'interrupted' }, { pendingRequestCount: 1 }, { textTruncated: true }]) {
      const thread = { ...record.thread, ...changes };
      stub({ ...record, thread, error: privateError });
      assert.notEqual(read(expected).status, 'pass');
      if (thread.status !== expected.status) assert.notEqual(read({ ...expected, status: thread.status }).status, 'pass');
    }
    stub({ ...priorPayload(), error: privateError });
    assert.notEqual(read({ ...expected, status: 'completed' }).status, 'pass');
  });
  stub({ ...payload(), error: privateError });
  assert.notEqual(readCouncilSeat(seat).status, 'pass');
});
