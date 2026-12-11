import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { evaluate } from '../../skills/voa/scripts/evaluate.js';
import { nativeState } from '../../skills/voa/scripts/observations.js';
import { extractActivityReceipt } from '../../skills/voa/scripts/records.js';
import { boundedRun, readback } from '../../skills/voa/scripts/voa.js';
import {
  at, closingRecord, commandItem, editWait, envelope, fixture, helpers, owner, prUrl, register, revalidation,
  runId, selfCheckCommand, thread, waitRecord,
} from './voa-fixtures.js';

const recovery = (input) => evaluate(input, 'recovery');
const sendCheck = (input) => evaluate(input, 'send-check');
const one = (input, mode = 'recovery') => expect(evaluate(input, mode).continuations).toHaveLength(1);
const none = (input, mode = 'recovery') => expect(evaluate(input, mode).continuations).toEqual([]);
const termState = (result, name) => result.owners[0].terms.find((entry) => entry.term === name)?.state;
// Replaces the self-check command item (position 2) in the owner's latest-run activity.
function selfCheck(input, change) {
  const row = thread(input);
  const index = row.activity.findIndex((entry) => entry.type === 'command_execution');
  row.activity[index] = change(row.activity[index], row);
}
const stdout = (input) => JSON.stringify(envelope(thread(input).waitRecord.record));
const later = (input, entry) => { thread(input).activity.splice(2, 0, { position: 2.5, sourceThreadId: owner.threadId, runId,
  status: 'completed', textTruncated: false, nextTextOffset: null, text: 'later', ...entry }); };

test('an exact WR-5 record without path or sha256 passes records.js and evaluate.js end to end', () => {
  const input = fixture();
  const record = thread(input).waitRecord.record;
  expect(record).not.toHaveProperty('path');
  expect(record).not.toHaveProperty('sha256');
  expect(record.schemaVersion).toBe(2);
  const result = recovery(input);
  expect(termState(result, 'current-record')).toBe('pass');
  expect(result.continuations).toHaveLength(1);
});

test('receipts from every installed harness root are accepted; unlisted checkouts are rejected', () => {
  for (const helper of helpers) {
    const input = fixture();
    selfCheck(input, () => commandItem(2, selfCheckCommand(owner.threadId, runId, helper), stdout(input)));
    one(input);
  }
  for (const helper of ['/home/xzat/dev/axstack/skills/axstack/scripts/wait-record.js',
    '/home/xzat/.t3/worktrees/axstack/t3-1/skills/axstack/scripts/wait-record.js', '/tmp/axstack/scripts/wait-record.js']) {
    const input = fixture();
    selfCheck(input, () => commandItem(2, selfCheckCommand(owner.threadId, runId, helper), stdout(input)));
    none(input);
  }
  for (const paths of [[], null, ['relative/scripts/wait-record.js'], ['/x/../y/scripts/wait-record.js']]) {
    const input = fixture(); thread(input).allowedHelperPaths = paths; none(input);
  }
});

test('Antigravity, Claude Agent and Codex command wrappers parse; compound commands do not', () => {
  const wrappers = [
    (cmd, out) => `${cmd}\nCreated At: 2026-10-30T16:30:06+05:30\nCompleted At: 2026-10-30T16:30:06+05:30\nCommand exited with code 0.\n\nCommand output:\n${out}\r`,
    (cmd, out) => `${cmd.replace('cd / && ', '')}\n${out}`,
    (cmd, out) => `/usr/bin/bash -lc '${cmd}'\n${out}`,
    (cmd, out) => `sh -c "${cmd}"\n${out}`,
  ];
  for (const wrap of wrappers) {
    const input = fixture();
    selfCheck(input, (entry) => ({ ...entry, text: `$ ${wrap(selfCheckCommand(), stdout(input))}` }));
    one(input);
  }
  const failed = fixture();
  selfCheck(failed, (entry) => ({ ...entry, text: `$ ${selfCheckCommand()}\nCreated At: x\nCommand exited with code 2.\n\nCommand output:\n${stdout(failed)}` }));
  none(failed);
  for (const suffix of [' --workspace /srv;id', ' --state-dir /s|id', '; rm -rf x', ' && echo ok', ' || true', ' | cat', ' > /tmp/out', ' $(id)', ' `id`', ' --host-for-test axat-vps']) {
    const input = fixture();
    selfCheck(input, (entry) => ({ ...entry, text: `$ ${selfCheckCommand()}${suffix}\n${stdout(input)}` }));
    none(input);
  }
  for (const command of [selfCheckCommand('other'), selfCheckCommand(owner.threadId, 'native:run-0'),
    selfCheckCommand().replace(' --no-env-file', ''), selfCheckCommand().replace(' read', ' ssh-argv'),
    `(${selfCheckCommand()})`]) {
    const input = fixture();
    selfCheck(input, (entry) => ({ ...entry, text: `$ ${command}\n${stdout(input)}` }));
    none(input);
  }
});

test('the latest command wins: later commands, edits, tools or user input invalidate an earlier self-check', () => {
  const earlier = fixture();
  thread(earlier).activity.splice(1, 0, commandItem(1.5, 'git status --short', ''));
  one(earlier);
  for (const entry of [
    { type: 'command_execution', status: 'failed', text: `$ ${selfCheckCommand()}\n{}` },
    { type: 'file_change', text: '/home/xzat/dev/example/progress.md' },
    { type: 'dynamic_tool', text: '{"toolName":"t3-code.watch_pull_request"}' },
    { type: 'user_message', text: 'please stop' },
    { type: 'assistant_message' },
  ]) { const input = fixture(); later(input, entry); none(input); }
  const tool = fixture();
  selfCheck(tool, (entry) => ({ ...entry, type: 'dynamic_tool' })); // non-command tool output
  none(tool);
  for (const change of [{ textTruncated: true }, { nextTextOffset: 600 }, { status: 'running' }, { sourceThreadId: 'other' }]) {
    const input = fixture(); selfCheck(input, (entry) => ({ ...entry, ...change })); none(input);
  }
  const unordered = fixture(); thread(unordered).activity.reverse(); none(unordered);
  const incomplete = fixture(); thread(incomplete).activityComplete = false; none(incomplete);
  const standalone = fixture(); // a caller-supplied receipt without ordered activity is never accepted
  thread(standalone).activityReceipt = envelope(thread(standalone).waitRecord.record);
  delete thread(standalone).activity;
  none(standalone);
  expect(extractActivityReceipt(undefined, owner, runId, helpers, true)).toBeNull();
});

test('receipt and helper envelope must match each other and the record exactly', () => {
  const mutations = [
    (input) => selfCheck(input, (entry) => ({ ...entry, text: entry.text.replace(/"sha256":"a+"/, `"sha256":"${'b'.repeat(64)}"`) })),
    (input) => selfCheck(input, (entry) => ({ ...entry, text: entry.text.replace('"conditionId":"upstream-1"', '"conditionId":"other"') })),
    (input) => selfCheck(input, (entry) => ({ ...entry, text: entry.text.replace('"state":"pass"', '"state":"fail"') })),
    (input) => { thread(input).waitRecord.path = '/home/xzat/other/progress.md'; },
    (input) => { thread(input).waitRecord.runId = 'native:run-0'; },
    (input) => { thread(input).waitRecord.recordType = 'closing'; },
    (input) => { thread(input).waitRecord.sha256 = 'not-a-hash'; },
    (input) => { thread(input).waitRecord.destinationEnvironmentId = 'env-other'; },
    (input) => { thread(input).waitRecord.destinationHost = 'io'; },
    (input) => { thread(input).waitRecord.terms.pop(); },
    (input) => { thread(input).waitRecord.terms[6] = { ...thread(input).waitRecord.terms[5] }; },
    (input) => { thread(input).waitRecord.terms.push({ term: 'extra', state: 'pass', evidence: 'x' }); },
    (input) => { thread(input).waitRecord.terms[2].state = 'unknown'; },
    (input) => { thread(input).waitRecord.schemaVersion = 2; },
  ];
  for (const mutate of mutations) { const input = fixture(); mutate(input); none(input); }
});

test('message tail: trailing user or tool messages and empty history reject; a silent scheduled wake is accepted', () => {
  for (const role of ['user', 'tool']) {
    const input = fixture();
    thread(input).messages.push({ id: 'native:later', runId, source: 'native', role, author: owner, text: 'later' });
    none(input);
  }
  const empty = fixture(); thread(empty).messages = []; none(empty);
  const wake = fixture();
  thread(wake).messages = [{ id: 'native:wake', runId, source: 'schedule', role: 'user', text: 'Scheduled wake' }];
  thread(wake).activity = thread(wake).activity.filter((entry) => entry.type !== 'assistant_message');
  one(wake);
  thread(wake).messages[0].runId = 'native:run-0'; none(wake);
});

test('skew-safe owner and VOA clock windows fail closed', () => {
  const skew = fixture(); // run start is truncated to the second on the owner clock
  editWait(skew, (record) => { record.recordedAt = '2026-10-30T11:00:00Z'; });
  one(skew);
  for (const mutate of [
    (input) => { thread(input).latestRunCompletedAt = '2026-10-30T11:00:10'; },
    (input) => { thread(input).latestRunCompletedAt = '2026-10-30T11:00:04Z'; },
    (input) => { thread(input).latestRunStartedAt = '2026-10-30T11:00:06Z'; },
    (input) => { delete thread(input).latestRunStartedAt; },
    (input) => { editWait(input, (record) => { record.recordedAt = '2026-10-30T11:00:07Z'; }); },
    (input) => { thread(input).waitRecord.readAt = '2026-10-30T11:59:59Z'; },
    (input) => { thread(input).waitRecord.readAt = '2026-10-30T12:00:01Z'; },
    (input) => { thread(input).waitRecord.readAt = 'yesterday'; },
  ]) { const input = fixture(); mutate(input); none(input); }
  const open = fixture(); thread(open).latestRunCompletedAt = null; one(open);
});

test('send-check needs an ordered matching second read that independently passes', () => {
  const input = fixture();
  none(input, 'send-check'); // missing revalidation
  thread(input).revalidation = revalidation(input);
  one(input, 'send-check');
  expect(sendCheck(input).owners[0].terms).toContainEqual(expect.objectContaining({ term: 'revalidation', state: 'pass' }));
  one(input); // recovery stays a one-read preview
  for (const mutate of [
    (r) => { r.collectedAt = '2026-10-30T11:59:00Z'; r.waitRecord.readAt = '2026-10-30T11:59:00Z'; }, // reversed order
    (r) => { r.waitRecord.readAt = '2026-10-30T12:00:30Z'; }, // read before its own collection
    (r) => { r.at = '2026-10-30T12:10:00Z'; }, // at the deadline
    (r) => { r.waitRecord = null; }, // failed second read
    (r) => { r.waitRecord.terms[6].state = 'fail'; },
    (r) => { r.messages.push({ id: 'native:reply', runId, source: 'native', role: 'user', author: owner, text: 'wait' }); },
    (r) => { r.rawGuards.pendingRequests = 1; }, // newly pending request with identical bytes
    (r) => { r.rawGuards.activeRunId = 'native:run-2'; },
    (r) => { r.rawGuards.snoozed = true; },
    (r) => { r.waitRecord.sha256 = 'b'.repeat(64); r.activity[1].text = r.activity[1].text.replace(/"sha256":"a+"/, `"sha256":"${'b'.repeat(64)}"`); },
    (r) => { r.activityComplete = false; },
    (r) => { delete r.rawGuards; },
  ]) {
    const data = fixture();
    const second = revalidation(data);
    mutate(second);
    thread(data).revalidation = second;
    none(data, 'send-check');
  }
});

test('raw detailed-owner fields normalize without inference', () => {
  const raw = { activeRunId: null, latestRunStatus: 'completed', blockedOnThreadWait: false, pendingBackgroundTasks: [],
    snoozed: false, snoozedUntil: '2026-10-30T13:00:00Z', paused: false, worktreePath: null, workspaceRoot: '/repo' };
  expect(nativeState(raw)).toMatchObject({ snoozeUntil: '2026-10-30T13:00:00Z', workspacePath: '/repo',
    blockedOnThreadWait: false, pendingBackgroundTasks: [], snoozed: false, paused: false });
  expect(nativeState({ snoozeUntil: 'legacy' }).snoozeUntil).toBe('legacy');
  expect(nativeState({ blockedOnThreadWait: 'no', snoozed: 0, paused: undefined, pendingBackgroundTasks: {} }))
    .toMatchObject({ blockedOnThreadWait: null, snoozed: null, paused: null, pendingBackgroundTasks: null, snoozeUntil: null });
  for (const [change, expected] of [
    [(row) => { row.snoozed = true; row.snoozedUntil = null; }, 'explicit-pause'],
    [(row) => { row.snoozedUntil = '2026-10-30T13:00:00Z'; }, 'explicit-pause'],
    [(row) => { row.paused = true; }, 'explicit-pause'],
    [(row) => { row.pendingBackgroundTasks = [{ taskId: 'child' }]; }, 'active-worker'],
    [(row) => { row.blockedOnThreadWait = true; }, 'active-worker'],
    [(row) => { row.blockedOnThreadWait = 'yes'; }, 'unknown'],
    [(row) => { row.snoozed = null; }, 'unknown'],
  ]) {
    const input = fixture(); change(thread(input));
    expect(evaluate(input).owners[0].classification).toBe(expected);
  }
  const paused = fixture(); editWait(paused, (record) => { record.pause = true; });
  expect(evaluate(paused).owners[0].classification).toBe('explicit-pause');
  none(paused);
});

test('display-only status may skip the activity receipt; recovery may not', () => {
  const input = fixture();
  delete thread(input).activity;
  expect(evaluate(input).owners[0].classification).toBe('external-dependency');
  none(input);
});

test('wakeNative and legacyWaitBlock are non-gating signals outside the terms', () => {
  const signal = (input) => evaluate(input, 'recovery').owners[0].signals;
  const input = fixture();
  expect(signal(input)).toEqual({ wakeNative: 'pass', legacyWaitBlock: false });
  const cases = [
    [(row) => { row.prWatches[0].watching = false; }, 'fail'],
    [(row) => { row.prWatches = []; }, 'fail'],
    [(row) => { row.prWatches = null; }, 'unknown'],
  ];
  for (const [change, expected] of cases) {
    const data = fixture(); change(thread(data));
    expect(signal(data).wakeNative).toBe(expected);
    expect(recovery(data).continuations).toHaveLength(1); // never gating
    expect(recovery(data).owners[0].terms.map((entry) => entry.term)).not.toContain('wakeNative');
  }
  const schedule = fixture();
  editWait(schedule, (record) => { record.wake = { mechanism: 'native-event', id: 'schedule-1', scope: 'hourly check' }; });
  thread(schedule).schedules = [{ scheduledTaskId: 'schedule-1', boundThreadId: owner.threadId, enabled: true, nextRunAt: at }];
  expect(signal(schedule).wakeNative).toBe('pass');
  thread(schedule).schedules[0].boundThreadId = 'other'; expect(signal(schedule).wakeNative).toBe('fail');
  thread(schedule).schedules = null; expect(signal(schedule).wakeNative).toBe('unknown');
  const child = fixture();
  editWait(child, (record) => { record.wake = { mechanism: 'native-event', id: 'task-1', scope: 'child handback' }; });
  thread(child).pendingBackgroundTasks = [{ taskId: 'task-1', childThreadId: 'child-1' }];
  expect(signal(child).wakeNative).toBe('pass');
  for (const change of [
    (record) => { record.wake = { mechanism: 'user-reply', id: null, scope: 'question' }; },
    (record) => { record.wake = { mechanism: 'named-external-check', id: 'check-1', scope: 'probe' }; },
    (record) => { record.wake.id = null; },
  ]) { const data = fixture(); editWait(data, change); expect(signal(data).wakeNative).toBe('n/a'); }
  const closed = fixture(); register(thread(closed), closingRecord());
  expect(signal(closed).wakeNative).toBe('n/a');
  const legacy = fixture();
  thread(legacy).waitRecord = null;
  thread(legacy).messages[0].text = ['Waiting.', '```json', JSON.stringify({ ...waitRecord(), schemaVersion: 1 }), '```'].join('\n');
  expect(signal(legacy)).toEqual({ wakeNative: 'n/a', legacyWaitBlock: true });
  expect(recovery(legacy).continuations).toEqual([]); // v1 chat blocks never register
});

// ---- review r1: independent send-check, guard order, receipt binding, honest signals --------
test('F2: send-check needs every fresh guard, fresh dedupe history and authority unexpired at the second read', () => {
  const ok = fixture(); thread(ok).revalidation = revalidation(ok); one(ok, 'send-check');
  const guardKeys = Object.keys(revalidation(fixture()).rawGuards);
  const mutations = [
    (r) => { r.rawGuards = {}; },
    ...guardKeys.map((key) => (r) => { delete r.rawGuards[key]; }),
    (r) => { delete r.deliveryHistory; },
    (r) => { r.deliveryHistory = { known: false, entries: [] }; },
    (r) => { r.deliveryHistory.entries.push({ key: ['axat-vps', 'driver', 'upstream-1'], outcome: 'accepted', id: 'native:d-1', evidence: 'native:r-1' }); },
  ];
  for (const mutate of mutations) {
    const data = fixture(); const second = revalidation(data); mutate(second);
    thread(data).revalidation = second; none(data, 'send-check');
  }
  const expired = fixture(); // recovery authority lapses between the reads
  expired.recovery.expiresAt = '2026-10-30T12:01:30Z';
  one(expired); thread(expired).revalidation = revalidation(expired); none(expired, 'send-check');
  const schedule = fixture(); // the authorized schedule binding lapses between the reads
  schedule.recovery.trigger.source = 'authorized-schedule';
  schedule.recovery.schedule = { id: 'recovery-schedule', owner: schedule.recovery.owner, scope: 'accepted-run',
    expiresAt: '2026-10-30T12:01:30Z', bindingVerified: true, evidence: 'native:schedule' };
  one(schedule); thread(schedule).revalidation = revalidation(schedule); none(schedule, 'send-check');
});

test('F3: native human, pause and activity guards outrank a closing record', () => {
  const classOf = (change) => {
    const input = fixture(); register(thread(input), closingRecord()); change(thread(input));
    return evaluate(input).owners[0].classification;
  };
  expect(classOf(() => {})).toBe('completed-cleanup');
  expect(classOf((row) => { row.pendingRequests = 1; })).toBe('human-approval');
  expect(classOf((row) => { row.snoozed = true; })).toBe('explicit-pause');
  expect(classOf((row) => { row.paused = true; })).toBe('explicit-pause');
  expect(classOf((row) => { row.pendingBackgroundTasks = [{ taskId: 'child' }]; })).toBe('active-worker');
  expect(classOf((row) => { row.blockedOnThreadWait = true; })).toBe('active-worker');
  expect(classOf((row) => { row.completed = true; row.pendingRequests = 1; })).toBe('completed-cleanup');
});

test('F4: the assistant suffix and nested receipt host bind to the owner', () => {
  const foreign = fixture();
  thread(foreign).activity.find((entry) => entry.type === 'assistant_message').sourceThreadId = 'other';
  none(foreign);
  const host = fixture();
  selfCheck(host, (entry) => ({ ...entry, text: entry.text.replace('"host":"axat-vps"', '"host":"iobox"') }));
  none(host);
});

test('F8: unknown native wake facts stay unknown; legacy blocks bind to the owner', () => {
  const signal = (input) => evaluate(input, 'recovery').owners[0].signals;
  const watch = fixture(); delete thread(watch).prWatches[0].watching;
  expect(signal(watch).wakeNative).toBe('unknown');
  const sched = (rows) => {
    const data = fixture();
    editWait(data, (record) => { record.wake = { mechanism: 'native-event', id: 'schedule-1', scope: 'hourly check' }; });
    thread(data).schedules = rows; return signal(data).wakeNative;
  };
  const row = { scheduledTaskId: 'schedule-1', boundThreadId: owner.threadId, enabled: true, nextRunAt: at };
  expect(sched([{ ...row, enabled: undefined }])).toBe('unknown');
  expect(sched([{ ...row, boundThreadId: null }])).toBe('unknown');
  expect(sched([row, { ...row, enabled: false }])).toBe('unknown');
  expect(sched([row])).toBe('pass');
  expect(sched([{ ...row, enabled: false }])).toBe('fail');
  const other = fixture();
  thread(other).waitRecord = null;
  thread(other).messages[0].author = { ...owner, threadId: 'someone-else' };
  thread(other).messages[0].text = ['```json', JSON.stringify({ ...waitRecord(), schemaVersion: 1 }), '```'].join('\n');
  expect(signal(other).legacyWaitBlock).toBe(false);
});

// ---- review r2: fresh second blocker, unknown guards, deadline-bound readback, row identity ----
test('F2 r2: the second blocker must be inspected inside the second observation window', () => {
  const at = (minutesAfterPreview) => new Date(Date.parse('2026-10-30T12:00:00Z') + minutesAfterPreview * 60000).toISOString();
  for (const [inspectedAt, count] of [[at(0), 0], [at(0.5), 0], [at(1), 1], [at(1.5), 1], [at(2), 1], [at(2.5), 0],
    ['2026-10-30T12:01:30', 0], ['not a time', 0]]) {
    const input = fixture();
    const second = revalidation(input); // collectedAt 12:01, at 12:02
    second.rawGuards.blocker.inspectedAt = inspectedAt;
    thread(input).revalidation = second;
    expect(evaluate(input, 'send-check').continuations, inspectedAt).toHaveLength(count);
  }
});

test('F3 r2: a closing record cannot clear incomplete native guards', () => {
  const classOf = (change) => {
    const input = fixture(); register(thread(input), closingRecord()); change(thread(input));
    return evaluate(input).owners[0].classification;
  };
  for (const change of [(row) => { row.paused = null; }, (row) => { row.snoozed = 'unknown'; },
    (row) => { delete row.blockedOnThreadWait; }, (row) => { delete row.pendingBackgroundTasks; },
    (row) => { delete row.pendingRequests; }, (row) => { delete row.activeRunId; }]) {
    expect(classOf(change)).toBe('unknown');
  }
  expect(classOf(() => {})).toBe('completed-cleanup');
  expect(classOf((row) => { row.completed = true; row.paused = null; })).toBe('completed-cleanup');
});

test('F3 r3: a closing record cannot clear unverified request or parked-reply coverage', () => {
  const classOf = (change, mode) => {
    const input = fixture(); register(thread(input), closingRecord()); change(thread(input));
    return evaluate(input, mode).owners[0].classification;
  };
  for (const mode of ['status', 'recovery']) {
    for (const change of [(row) => { row.requestsKnown = false; }, (row) => { delete row.requestsKnown; },
      (row) => { row.parkedUserReply = null; }, (row) => { delete row.parkedUserReply; }]) {
      expect(classOf(change, mode), mode).toBe('unknown');
    }
    expect(classOf(() => {}, mode)).toBe('completed-cleanup');
    expect(classOf((row) => { row.completed = true; row.requestsKnown = false; }, mode)).toBe('completed-cleanup');
  }
});

test('F8 r2: a wake list row without its identity cannot prove absence', () => {
  const signal = (input) => evaluate(input, 'recovery').owners[0].signals.wakeNative;
  for (const [watches, expected] of [[[{ watching: true }], 'unknown'], [[null], 'unknown'], [[{ url: 7, watching: true }], 'unknown'],
    [[], 'fail'], [[{ url: 'https://github.com/example/repo/pull/2', watching: true }], 'fail']]) {
    const input = fixture(); thread(input).prWatches = watches;
    expect(signal(input), JSON.stringify(watches)).toBe(expected);
  }
  for (const [schedules, expected] of [[[{ boundThreadId: owner.threadId, enabled: true }], 'unknown'], [['row'], 'unknown'],
    [[], 'fail'], [[{ scheduledTaskId: 'schedule-2', boundThreadId: owner.threadId, enabled: true }], 'fail']]) {
    const input = fixture();
    editWait(input, (record) => { record.wake = { mechanism: 'native-event', id: 'schedule-1', scope: 'hourly check' }; });
    thread(input).schedules = schedules;
    expect(signal(input), JSON.stringify(schedules)).toBe(expected);
  }
});

// ---- VOA-4: readback derived only from the private binding and the named owner ---------------
const sibling = Bun.fileURLToPath(new URL('../../skills/axstack/scripts/wait-record.js', import.meta.url));
const remoteOwner = { host: 'iosatellite', environmentId: 'env-iosatellite', threadId: 'driver',
  threadLink: 't3-thread://v2/env-iosatellite/driver' };
const tmp = realpathSync(mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/voa-readback-`));
chmodSync(tmp, 0o700);
afterAll(() => rmSync(tmp, { recursive: true, force: true }));
function binding(entry = {}, mode = 0o600) {
  const path = `${tmp}/binding-${Math.random().toString(36).slice(2)}.json`;
  writeFileSync(path, JSON.stringify({ waitReadback: { iosatellite: { sshTarget: 'xzat@iosatellite',
    environmentId: 'env-iosatellite', bunPath: '/usr/bin/bun', installedAxstackDir: '/srv/skills/axstack',
    installedAxstackDirs: ['/srv/skills/axstack', '/srv/agents/axstack'], stateDir: '/srv/state/axstack', ...entry } } }));
  chmodSync(path, mode);
  return path;
}
// The plan the real producer prints for exactly this owner and run.
function producerPlan(path, run = runId) {
  const out = Bun.spawnSync([process.execPath, '--no-env-file', sibling, 'ssh-argv', '--host', 'iosatellite',
    '--binding', path, '--thread', 'driver', '--run', run], { cwd: '/', stdout: 'pipe', stderr: 'pipe' });
  expect(out.exitCode, out.stderr.toString()).toBe(0);
  return JSON.parse(out.stdout.toString());
}
const remoteEnvelope = () => JSON.stringify(envelope({ ...waitRecord(), owner: remoteOwner, cleanupOwner: remoteOwner }));
function runner(stdout = remoteEnvelope(), exitCode = 0) {
  const calls = [];
  return { calls, run: async (argv, options) => { calls.push({ argv, options }); return { exitCode, stdout: Buffer.from(stdout) }; } };
}
const now = () => Date.parse('2026-10-30T12:00:30Z');
const remote = (extra = {}) => ({ mode: 'recovery', owner: { ...remoteOwner, latestRunId: runId },
  deadlineAt: '2026-10-30T12:10:00Z', bindingPath: binding(), ...extra });

test('F1: remote readback runs exactly the producer plan from the private binding for the named owner and run', async () => {
  for (const mode of ['recovery', 'send-check']) {
    const fake = runner();
    const input = remote({ mode });
    const plan = producerPlan(input.bindingPath);
    const result = await readback(input, { run: fake.run, now });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].argv).toEqual(plan.argv);
    expect(fake.calls[0].options).toMatchObject({ timeoutMs: 10000, maxBytes: 65536 });
    expect(result.waitRecord).toMatchObject({ destinationHost: 'iosatellite', destinationEnvironmentId: 'env-iosatellite',
      readAt: '2026-10-30T12:00:30.000Z', host: 'iosatellite' });
    const matching = runner(); // a saved plan identical to the producer's is accepted
    expect((await readback({ ...input, plan }, { run: matching.run, now })).waitRecord).not.toBeNull();
  }
  const tight = runner();
  await readback(remote({ deadlineAt: '2026-10-30T12:00:32Z' }), { run: tight.run, now });
  expect(tight.calls[0].options.timeoutMs).toBe(2000);
});

test('F1: altered destination, executable, helper, thread or run never reaches spawn', async () => {
  const input = remote();
  const plan = producerPlan(input.bindingPath);
  const swap = (from, to) => ({ ...plan, argv: plan.argv.map((value) => value.replaceAll(from, to)) });
  const tampered = [
    { ...plan, argv: [...plan.argv.slice(0, -2), 'root@iobox', plan.argv.at(-1)] }, swap("'/usr/bin/bun'", "'/tmp/bun'"),
    swap('/srv/skills/axstack/scripts', '/tmp/x/scripts'), swap("--thread 'driver'", "--thread 'victim'"),
    swap(`--run '${runId}'`, "--run 'native:run-9'"), { ...plan, environmentId: 'env-other' },
    { ...plan, allowedHelperPaths: ['/tmp/x/scripts/wait-record.js'] }, { ...plan, argv: ['sh', '-c', 'id'] },
  ];
  for (const bad of tampered) {
    const fake = runner();
    expect((await readback({ ...input, plan: bad }, { run: fake.run, now })).waitRecord).toBeNull();
    expect(fake.calls).toEqual([]);
  }
  for (const extra of [{ mode: 'status' }, { mode: undefined }, { bindingPath: undefined }, { bindingPath: 'relative.json' },
    { bindingPath: binding({}, 0o644) }, { bindingPath: binding({ environmentId: 'env-stale' }) },
    { owner: { ...remoteOwner, latestRunId: runId, environmentId: 'env-new' } }, { owner: { ...remoteOwner } },
    { deadlineAt: '2026-10-30T12:00:30Z' }]) {
    const fake = runner();
    expect((await readback(remote(extra), { run: fake.run, now })).waitRecord).toBeNull();
    expect(fake.calls).toEqual([]);
  }
});

function stateWith(record) {
  const state = `${tmp}/state-${Math.random().toString(36).slice(2)}`;
  mkdirSync(`${state}/runs/r1`, { recursive: true, mode: 0o700 });
  chmodSync(state, 0o700); chmodSync(`${state}/runs`, 0o700);
  const file = `${state}/runs/r1/progress.md`;
  writeFileSync(file, `# Run\n\nDriver: ${record.owner.threadId} (sole writer)\nStatus: Active\n\n## Wait\n\n\`\`\`json\n${JSON.stringify(record)}\n\`\`\`\n`);
  chmodSync(file, 0o600);
  return state;
}

test('F1: local readback derives the fixed helper argv from the owner and runs the real helper', async () => {
  const state = stateWith(waitRecord());
  const local = { mode: 'status', owner: { ...owner, latestRunId: runId }, deadlineAt: '2026-10-30T12:10:00Z', local: true, stateDir: state };
  const derived = [process.execPath, '--no-env-file', sibling, 'read', '--thread', 'driver', '--run', runId, '--state-dir', state];
  const fake = runner(JSON.stringify(envelope(waitRecord())));
  expect((await readback(local, { run: fake.run, now })).waitRecord).toMatchObject({ destinationHost: 'axat-vps' });
  expect(fake.calls[0].argv).toEqual(derived);
  const withWorkspace = runner(JSON.stringify(envelope(waitRecord())));
  await readback({ ...local, owner: { ...local.owner, workspacePath: '/srv/repo' } }, { run: withWorkspace.run, now });
  expect(withWorkspace.calls[0].argv).toEqual([...derived.slice(0, 8), '--workspace', '/srv/repo', ...derived.slice(8)]);
  const real = Bun.spawnSync(derived, { cwd: '/', stdout: 'pipe', stderr: 'pipe' }); // the real producer agrees
  expect(real.exitCode, real.stderr.toString()).toBe(0);
  expect(JSON.parse(real.stdout.toString()).terms.every((entry) => entry.state === 'pass')).toBe(true);
  for (const argv of [derived.map((v) => (v === 'driver' ? 'victim' : v)), derived.map((v) => (v === runId ? 'native:run-9' : v)),
    ['/tmp/bun', ...derived.slice(1)], derived.map((v) => (v === sibling ? '/tmp/x/scripts/wait-record.js' : v))]) {
    const tampered = runner();
    expect((await readback({ ...local, plan: { argv } }, { run: tampered.run, now })).waitRecord).toBeNull();
    expect(tampered.calls).toEqual([]);
  }
});

test('F5: missing plans, spawn errors and incomplete output stay report-only', async () => {
  for (const input of [null, undefined, {}, { mode: 'recovery' }, { ...remote(), owner: null }]) {
    const fake = runner();
    expect((await readback(input, { run: fake.run, now })).waitRecord).toBeNull();
    expect(fake.calls).toEqual([]);
  }
  const thrown = await readback(remote(), { run: async () => { throw new Error('spawn ENOENT'); }, now });
  expect(thrown.waitRecord).toBeNull();
  for (const stdout of [JSON.stringify({ schemaVersion: 1, host: 'iosatellite' }), 'not json', '',
    JSON.stringify({ ...JSON.parse(remoteEnvelope()), terms: JSON.parse(remoteEnvelope()).terms.slice(0, 6) }),
    JSON.stringify(envelope({ ...waitRecord(), runId: 'native:run-0', owner: remoteOwner, cleanupOwner: remoteOwner })), // other run
    JSON.stringify(envelope(waitRecord()))]) { // wrong host
    expect((await readback(remote(), { run: runner(stdout).run, now })).waitRecord).toBeNull();
  }
  for (const [stdout, code] of [[remoteEnvelope(), 255], [remoteEnvelope(), null], [null, 0]]) {
    expect((await readback(remote(), { run: async () => ({ exitCode: code, stdout }), now })).waitRecord).toBeNull();
  }
});

test('F5 r2: planner failures and a deadline crossed during planning or transport stay report-only', async () => {
  const clock = (...times) => { let index = 0; return () => Date.parse(times[Math.min(index++, times.length - 1)]); };
  const planning = remote({ deadlineAt: '2026-10-30T12:01:00Z' });
  const thrown = await readback(planning, { run: runner().run, now, planSpawn: () => { throw new Error('spawn EAGAIN'); } });
  expect(thrown.waitRecord).toBeNull();
  const failing = runner();
  expect((await readback(planning, { run: failing.run, now, planSpawn: () => ({ exitCode: 1, stdout: Buffer.from('') }) })).waitRecord).toBeNull();
  expect(failing.calls).toEqual([]);
  const timed = [];
  await readback(remote({ deadlineAt: '2026-10-30T12:00:33Z' }), { run: runner().run, now,
    planSpawn: (argv, options) => { timed.push(options.timeout); return Bun.spawnSync(argv, options); } });
  expect(timed).toEqual([3000]);
  const crossedPlanning = runner(); // the clock passes the deadline while the plan is derived
  expect((await readback(planning, { run: crossedPlanning.run,
    now: clock('2026-10-30T12:00:30Z', '2026-10-30T12:01:00Z') })).waitRecord).toBeNull();
  expect(crossedPlanning.calls).toEqual([]);
  const crossedTransport = runner(); // the read returns after the deadline
  expect((await readback(planning, { run: crossedTransport.run,
    now: clock('2026-10-30T12:00:30Z', '2026-10-30T12:00:40Z', '2026-10-30T12:01:00Z') })).waitRecord).toBeNull();
  expect(crossedTransport.calls).toHaveLength(1);
  expect(crossedTransport.calls[0].options.timeoutMs).toBe(10000);
  const inTime = runner(); // positive control on the same clock shape
  expect((await readback(planning, { run: inTime.run,
    now: clock('2026-10-30T12:00:30Z', '2026-10-30T12:00:55Z', '2026-10-30T12:00:59Z') })).waitRecord)
    .toMatchObject({ readAt: '2026-10-30T12:00:59.000Z' });
  expect(inTime.calls[0].options.timeoutMs).toBe(5000);
});

test('F5: boundedRun stops reading and kills the child past the byte cap or timeout', async () => {
  const started = Date.now();
  const big = await boundedRun([process.execPath, '-e', 'process.stdout.write("x".repeat(300000)); setInterval(() => {}, 1000)'],
    { timeoutMs: 8000, maxBytes: 65536 });
  expect(big.stdout).toBeNull();
  expect(Date.now() - started).toBeLessThan(6000);
  const slow = await boundedRun([process.execPath, '-e', 'setInterval(() => {}, 1000)'], { timeoutMs: 300, maxBytes: 65536 });
  expect(slow.exitCode).not.toBe(0);
  expect(await boundedRun(['/nonexistent/bun'], { timeoutMs: 1000, maxBytes: 10 })).toMatchObject({ exitCode: null, stdout: null });
  expect((await boundedRun([process.execPath, '-e', 'process.stdout.write("ok")'], { timeoutMs: 5000, maxBytes: 10 })).stdout.toString()).toBe('ok');
});

test('a downstream forge gate plus remote readback still yields the diagnostic preview', async () => {
  for (const gate of ['user-merge', 'npm-stage', 'human-review']) {
    const input = fixture();
    editWait(input, (record) => { record.owner = remoteOwner; record.cleanupOwner = remoteOwner;
      record.diagnosis = 'none'; record.waitKind = 'own-pr-ci-review'; });
    const row = thread(input);
    row.threadLink = remoteOwner.threadLink; row.humanGate = gate; row.blocker.state = 'unexplained';
    row.waitRecord = (await readback(remote(), { run: runner(JSON.stringify(envelope(row.waitRecord.record))).run,
      now: () => Date.parse(at) })).waitRecord;
    input.hosts[3].threads = [row]; input.hosts[4].threads = [];
    input.ownership[0].owner = remoteOwner;
    input.edges = [{ from: input.recovery.owner, to: remoteOwner, c4Installed: true, writeVerified: true,
      expiresAt: input.recovery.expiresAt, evidence: 'native:directed-edge' }];
    const result = recovery(input);
    expect(result.continuations).toHaveLength(1);
    expect(result.continuations[0]).toMatchObject({ reason: 'missing-diagnosis', target: remoteOwner });
  }
});

test('the PR watch id stays a canonical URL in fixtures', () => expect(prUrl).toMatch(/^https:\/\//));
