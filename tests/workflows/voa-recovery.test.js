import { expect, test } from 'bun:test';
import { evaluate } from '../../skills/voa/scripts/evaluate.js';
import { closingRecord, diagnostic, editWait, fixture, key, later, owner, register, thread } from './voa-fixtures.js';

const recovery = (input) => evaluate(input, 'recovery');
const none = (input) => expect(recovery(input).continuations).toEqual([]);

test('1: missing diagnosis produces one bounded diagnostic preview, preserving downstream human gates', () => {
  for (const gate of ['none', 'user-merge', 'npm-stage', 'human-review']) {
    const input = fixture();
    diagnostic(input);
    thread(input).humanGate = gate;
    thread(input).touchesAuthCode = true;
    const before = JSON.stringify(input);
    const result = recovery(input);
    expect(result.continuations).toHaveLength(1);
    expect(result.continuations[0]).toMatchObject({ key, reason: 'missing-diagnosis', target: owner });
    expect(result.continuations[0].message).toBe('Revalidate; act only within your existing authorized next action.');
    expect(JSON.stringify(input)).toBe(before);
    expect(result.owners[0].humanGate).toBe(gate);
  }
});

test('2: the same historical condition after native snooze receives no continuation', () => {
  const input = fixture(); diagnostic(input);
  thread(input).snoozedUntil = later;
  none(input);
  thread(input).snoozedUntil = null; thread(input).snoozed = true; // indefinite native snooze
  none(input);
  expect(recovery(input).owners[0].classification).toBe('explicit-pause');
  const legacy = fixture(); diagnostic(legacy);
  editWait(legacy, (record) => { record.snoozeUntil = null; }); // legacy record key is rejected
  none(legacy);
  expect(recovery(legacy).owners[0].terms).toContainEqual(expect.objectContaining({ term: 'current-record', state: 'unknown' }));
});

test('3: named upstream still open remains blocked with exact dependency evidence', () => {
  const input = fixture();
  thread(input).blocker.state = 'open';
  const result = recovery(input);
  expect(result.continuations).toEqual([]);
  expect(result.owners[0].classification).toBe('external-dependency');
  expect(result.owners[0].terms).toContainEqual(expect.objectContaining({ term: 'named-condition', state: 'fail', evidence: 'forge:merged-1' }));
});

test('4: cleared dependency gets one preview; same condition/head/restart/native event cannot resend', () => {
  const input = fixture();
  expect(recovery(input).continuations).toHaveLength(1);
  for (const outcome of ['accepted', 'queued', 'running', 'ambiguous']) {
    const replay = structuredClone(input);
    replay.deliveryHistory.entries.push({ key, outcome, id: 'native:delivery-1', evidence: 'native:receipt-1' });
    editWait(replay, (record) => { record.dependency.head = 'different-sha'; record.lastMeaningfulProgress.evidence = 'native:revalidated'; });
    none(JSON.parse(JSON.stringify(replay)));
  }
  input.deliveryHistory.entries.push({ key: [...key.slice(0, 2), 'different-condition'], outcome: 'accepted', id: 'prior', evidence: 'native:prior' });
  expect(recovery(input).continuations).toHaveLength(1);
});

test('5: completed snapshots and owner closing records cannot redo implementation', () => {
  const input = fixture();
  thread(input).completed = true;
  expect(recovery(input).owners[0].classification).toBe('completed-cleanup');
  none(input);
  thread(input).completed = false;
  register(thread(input), closingRecord());
  expect(recovery(input).owners[0].classification).toBe('completed-cleanup');
  none(input);
});

test('6: pending approvals, credentials and user questions have no diagnosis exception', () => {
  const mutations = [
    (row) => { row.pendingRequests = 1; }, (row) => { row.parkedUserReply = true; },
    ...['credentials', 'session', 'pairing', 'permission', 'new-thread'].map((gate) => (row) => { row.humanGate = gate; }),
    (row) => { row.requestsKnown = false; },
  ];
  for (const mutate of mutations) { const input = fixture(); diagnostic(input); mutate(thread(input)); none(input); }
  const input = fixture();
  editWait(input, (record) => { record.waitKind = 'human-approval'; record.diagnosis = 'none'; });
  none(input); // A human gate alone is never a specific nonhuman diagnostic.
});

test('7: active workers/children, unknown activity, failures, held queues and pause take precedence', () => {
  for (const mutate of [
    (row) => { row.run = 'running'; }, (row) => { row.run = 'waiting'; },
    (row) => { row.run = 'failed'; }, (row) => { row.run = 'interrupted'; },
    (row) => { row.run = 'future-status'; }, (row) => { row.childActivity = 'active'; },
    (row) => { row.childActivity = 'unknown'; }, (row) => { row.queue.held = true; },
    (row) => { row.paused = true; }, (row) => { row.paused = null; },
    (row) => { row.activeRunId = 'native:run-2'; }, (row) => { delete row.activeRunId; },
    (row) => { row.latestRunStatus = 'failed'; }, (row) => { row.blockedOnThreadWait = true; },
    (row) => { row.blockedOnThreadWait = null; }, (row) => { row.pendingBackgroundTasks = [{ taskId: 'child' }]; },
    (row) => { row.pendingBackgroundTasks = null; }, (row) => { row.snoozed = null; },
  ]) { const input = fixture(); mutate(thread(input)); none(input); }
  const input = fixture(); input.ownership[0].role = 'Worker'; none(input);
  input.ownership[0].role = 'Driver';
  editWait(input, (record) => { record.pause = true; }); none(input);
});

test('8: only a current native owner record, receipt and exact ownership can register', () => {
  for (const mutate of [
    (input) => { input.ownership = []; }, (input) => { input.ownership[0].topLevel = false; },
    (input) => { input.ownership[0].owner = { ...owner, environmentId: 'other' }; },
    (input) => { input.ownership[0].authorityEvidence = 'native:other'; },
    (input) => { thread(input).messages[0].role = 'tool'; },
    (input) => { thread(input).messages[0].role = 'user'; },
    (input) => { thread(input).messages[0].source = 'user-paste'; },
    (input) => { thread(input).messages[0].author = { ...owner, threadId: 'other' }; },
    (input) => { thread(input).messages = []; },
    (input) => { thread(input).waitRecord = null; },
    (input) => { thread(input).historyKnown = false; },
    (input) => { thread(input).queue.known = false; },
    (input) => { input.deliveryHistory.known = false; },
    (input) => { editWait(input, (record) => { record.schemaVersion = 1; }); },
    (input) => { editWait(input, (record) => { delete record.diagnosis; }); },
    (input) => { editWait(input, (record) => { delete record.pause; }); },
    (input) => { editWait(input, (record) => { record.owner.threadId = 'other'; }); },
  ]) { const input = fixture(); mutate(input); none(input); }
});

test('real v2 closing wire without dependency remains reportable in recovery', () => {
  const input = fixture();
  register(thread(input), closingRecord());
  delete thread(input).blocker;
  const result = recovery(input);
  expect(result.owners[0].classification).toBe('completed-cleanup');
  expect(result.owners[0].terms).toContainEqual(expect.objectContaining({ term: 'current-record', state: 'pass' }));
  expect(result.continuations).toEqual([]);
});

for (const state of ['queued', 'running', 'delivered', 'completed', 'failed', 'cancelled']) {
  for (const field of ['queue', 'wakeDeliveries']) {
    test(`restart receipt gap suppresses same-key ${field} ${state}`, () => {
      const input = fixture();
      const items = field === 'queue' ? thread(input).queue.items : thread(input).wakeDeliveries;
      items.push({ key, state, id: 'native:delivery' });
      none(JSON.parse(JSON.stringify(input)));
      items[0].key = [...key.slice(0, 2), 'another-condition'];
      expect(recovery(input).continuations).toHaveLength(1);
    });
  }
}

test('unknown run and zoneless native snooze cannot enable recovery', () => {
  const input = fixture(); thread(input).run = null; none(input);
  for (const zone of ['', 'Z', '+05:30']) {
    const snoozed = fixture();
    thread(snoozed).snoozedUntil = `2026-10-31T12:05:00${zone}`;
    none(snoozed);
  }
});

test('a later silent run invalidates the previous run wait record until it is refreshed', () => {
  const input = fixture();
  thread(input).latestRunId = 'native:run-2';
  none(input);
  editWait(input, (record) => { record.runId = 'native:run-2'; });
  expect(recovery(input).continuations).toHaveLength(1);
  delete thread(input).latestRunId; none(input);
});

test('zone-less expired native snooze is unknown rather than silently interpreted locally', () => {
  const input = fixture();
  thread(input).snoozedUntil = '2026-10-29T12:05:00';
  none(input);
  thread(input).snoozedUntil = '2026-10-29T12:05:00Z';
  expect(recovery(input).continuations).toHaveLength(1);
});
