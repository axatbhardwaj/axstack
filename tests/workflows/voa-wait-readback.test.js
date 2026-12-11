import { expect, test } from 'bun:test';
import { evaluate } from '../../skills/voa/scripts/evaluate.js';
import { nativeState } from '../../skills/voa/scripts/observations.js';
import { extractActivityReceipt } from '../../skills/voa/scripts/records.js';
import { readback } from '../../skills/voa/scripts/voa.js';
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

// ---- VOA-4: recovery-only readback ----------------------------------------------------------
const sshPlan = (host = 'iosatellite', environmentId = 'env-iosatellite') => ({
  schemaVersion: 1, host, environmentId, allowedHelperPaths: helpers, timeoutMs: 10000, maxStdoutBytes: 65536,
  argv: ['ssh', '-T', ...['BatchMode=yes', 'StrictHostKeyChecking=yes', 'IdentitiesOnly=yes', 'ConnectTimeout=5',
    'ConnectionAttempts=1', 'ServerAliveInterval=2', 'ServerAliveCountMax=2', 'ControlMaster=no', 'ControlPath=none',
    'ClearAllForwardings=yes', 'PermitLocalCommand=no', 'RemoteCommand=none', 'SendEnv=-*'].flatMap((o) => ['-o', o]),
  '--', 'xzat@iosatellite', `cd / && /usr/bin/env -i PATH=/usr/bin:/bin '/usr/bin/bun' --no-env-file '${helpers[0]}' read --state-dir '/home/xzat/.local/state/axstack' --thread 'driver' --run '${runId}'`],
  terms: [] });
const remoteOwner = { host: 'iosatellite', environmentId: 'env-iosatellite', threadId: 'driver', threadLink: 't3-thread://v2/env-iosatellite/driver' };
function spawner(stdout = JSON.stringify({ ...envelope({ ...waitRecord(), owner: remoteOwner }) }), exitCode = 0) {
  const calls = [];
  return { calls, spawn: (argv, options) => { calls.push({ argv, options }); return { exitCode, stdout: Buffer.from(stdout) }; } };
}
const now = () => Date.parse('2026-10-30T12:00:30Z');
const request = (extra = {}) => ({ mode: 'recovery', plan: sshPlan(), owner: remoteOwner, deadlineAt: '2026-10-30T12:10:00Z', ...extra });

test('recovery readback runs the ssh-argv plan directly with cwd / and a bounded timeout, then stamps it', () => {
  for (const mode of ['recovery', 'send-check']) {
    const fake = spawner();
    const result = readback(request({ mode }), { spawn: fake.spawn, now });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].argv).toEqual(sshPlan().argv);
    expect(fake.calls[0].options).toMatchObject({ cwd: '/', timeout: 10000 });
    expect(fake.calls[0].options).not.toHaveProperty('shell');
    expect(result.waitRecord).toMatchObject({ destinationHost: 'iosatellite', destinationEnvironmentId: 'env-iosatellite',
      readAt: '2026-10-30T12:00:30.000Z', host: 'iosatellite' });
  }
  const tight = spawner();
  readback(request({ deadlineAt: '2026-10-30T12:00:32Z' }), { spawn: tight.spawn, now });
  expect(tight.calls[0].options.timeout).toBe(2000);
});

test('stale environment, exhausted budget, status mode or a tampered plan skip SSH entirely', () => {
  for (const extra of [
    { plan: sshPlan('iosatellite', 'env-stale') }, { owner: { ...remoteOwner, environmentId: 'env-new' } },
    { deadlineAt: '2026-10-30T12:00:30Z' }, { deadlineAt: '2026-10-30T12:00:00Z' }, { mode: 'status' }, { mode: undefined },
    { plan: { ...sshPlan(), argv: [...sshPlan().argv.slice(0, -1), `${sshPlan().argv.at(-1)}; rm -rf ~`] } },
    { plan: { ...sshPlan(), argv: sshPlan().argv.filter((value) => value !== 'BatchMode=yes' && value !== '-o' || value === '-o') } },
    { plan: { ...sshPlan(), allowedHelperPaths: ['/tmp/scripts/wait-record.js'] } },
    { plan: { ...sshPlan(), timeoutMs: 600000 } },
    { plan: { ...sshPlan(), argv: ['sh', '-c', 'id'] } },
  ]) {
    const fake = spawner();
    const result = readback(request(extra), { spawn: fake.spawn, now });
    expect(fake.calls).toEqual([]);
    expect(result.waitRecord).toBeNull();
  }
  const local = spawner(JSON.stringify(envelope(waitRecord())));
  const plan = { ...sshPlan('axat-vps', 'env-vps'), argv: ['bun', '--no-env-file', helpers[2], 'read', '--thread', 'driver', '--run', runId] };
  expect(readback({ mode: 'status', plan, owner, deadlineAt: '2026-10-30T12:10:00Z' }, { spawn: local.spawn, now }).waitRecord)
    .toMatchObject({ destinationHost: 'axat-vps' });
});

test('SSH errors, timeouts, oversize or malformed output record waitRecord null with no retry', () => {
  for (const fake of [spawner('{}', 255), spawner('', null), spawner('not json'), spawner('x'.repeat(65537)),
    spawner(JSON.stringify(envelope(waitRecord())))]) { // a helper envelope from the wrong host
    expect(readback(request(), { spawn: fake.spawn, now }).waitRecord).toBeNull();
    expect(fake.calls).toHaveLength(1);
  }
});

test('a downstream forge gate plus remote readback still yields the diagnostic preview', () => {
  for (const gate of ['user-merge', 'npm-stage', 'human-review']) {
    const input = fixture();
    editWait(input, (record) => { record.owner = remoteOwner; record.cleanupOwner = remoteOwner;
      record.diagnosis = 'none'; record.waitKind = 'own-pr-ci-review'; });
    const row = thread(input);
    row.threadLink = remoteOwner.threadLink; row.humanGate = gate; row.blocker.state = 'unexplained';
    row.waitRecord = readback(request(), { spawn: spawner(JSON.stringify(envelope(row.waitRecord.record))).spawn,
      now: () => Date.parse(at) }).waitRecord;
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
