import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const now = '2026-01-02T03:30:00Z', prior = '2026-01-02T03:00:00Z';
const pr = 'example/project#1', head = 'a'.repeat(40);
const native = (threadId, parentThreadId) => ({
  thread: { threadId, parentThreadId, projectId: 'project', status: 'completed', archived: false, settled: true },
});

function fixture(version = 4) {
  const lane = { v: version, schedule: 'schedule', captain: 'captain', project: 'project', everyMs: 1800000, retired: null };
  const thread = { ...native('captain', null).thread, status: 'running', settled: false, activeRunId: 'current' };
  const commander = { pr, threadId: 'command', taskId: 'launch', head, base: 'main', round: 2, state: 'idle' };
  const ancestors = { command: native('command', 'captain') };
  const vice = { threadId: 'vice', order: null, state: 'idle' };
  if (version === 4) {
    commander.parent = 'vice';
    ancestors.command.thread.parentThreadId = 'vice';
    ancestors.vice = native('vice', 'captain');
  }
  const input = {
    observedAt: now, repository: 'example/project', login: 'example', searches: [[], []], ancestors,
    inventory: {
      args: { projectId: lane.project, includeSubagents: true },
      value: { threads: [thread], projectId: lane.project, currentThreadId: lane.captain, total: 1, nextCursor: null },
    },
    self: { thread, recentRuns: [
      { runId: 'current', ordinal: 3, status: 'running', startedAt: now },
      { runId: 'prior', ordinal: 2, status: 'completed', completedAt: prior },
    ] },
    schedules: { tasks: [{
      scheduledTaskId: lane.schedule, projectId: lane.project, title: 'Review', enabled: true,
      boundThreadId: lane.captain, freshSession: true, sendMode: 'queue', schedule: { type: 'interval', everyMs: lane.everyMs },
    }] },
  };
  const fields = {
    Lane: lane,
    ...(version === 4 && { 'Vice Captain': vice }),
    'Pass checkpoint': { threadId: 'captain', runId: 'prior', ordinal: 2, checkpoint: 'full', workspace: 'none', recordedAt: prior },
    'Last verified pass': { threadId: 'captain', runId: 'first', ordinal: 1, checkpoint: 'full', status: 'completed', completedAt: prior },
    Commanders: [commander],
    'Active PR jobs and descendants': [],
    'Pending writes': [],
    'INCOMPLETE merge': [],
  };
  const record = () => [
    '## Lane state', ...Object.entries(fields).map(([key, value]) => '- ' + key + ': ' + JSON.stringify(value)),
    '', '## Open holds', '- none', '', '## Watermarks', '- Quiet gate: []', '- Last full pass: ' + prior,
    '## Last pass', 'Saved summary.',
  ].join('\n');
  return { input, ancestors, vice, commander, fields, record };
}

function files(t) {
  const dir = mkdtempSync(join(tmpdir(), 'quiet-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return (name, value) => {
    const path = join(dir, name);
    if (value !== undefined) writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value));
    return path;
  };
}

const terms = ['observations', 'continuity', 'identity', 'binding', 'discovery', 'pr-list', 'full-pass-age',
  'run-sequence', 'prior-pass', 'ownership', 'lane-idle', 'pending-work'];
const invalid = { continuity: 'unknown', ownership: 'unknown', 'lane-idle': 'unknown', 'pending-work': 'unknown' };
const missing = { ownership: 'unknown', 'lane-idle': 'unknown' };
const wrong = { ownership: 'fail' };
const pending = { 'pending-work': 'fail' };

function check(t, f, expected, checker = 'runtime/quiet/check.mjs') {
  const file = files(t);
  const result = spawnSync(process.execPath, [checker, '--now', now, '--input', file('input', f.input),
    '--continuity', file('record', f.record())], { encoding: 'utf8' });
  assert.equal(result.stderr, '');
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.terms.map(term => [term.id, term.status]), terms.map(id => [id, expected[id] ?? 'pass']));
  assert.equal(result.status, Object.values(expected).includes('unknown') ? 2 : 0);
  assert.equal(report.version, checker === process.env.QUIET_PREVIOUS_CHECKER ? 3 : 4);
  const evidence = Object.fromEntries(report.terms.map(term => [term.id, term.evidence]));
  if (expected.continuity) assert.equal(evidence.continuity.reason, 'invalid continuity');
  if (expected.ownership === 'unknown') assert.match(evidence.ownership.reason, /readback|ownership evidence/);
  if (expected.ownership === 'fail') assert.equal(evidence.ownership.reason, 'ownership violations');
  if (expected['pending-work']) assert.equal(evidence['pending-work'].reason,
    expected.continuity ? 'invalid continuity' : 'unresolved work');
  if (expected['lane-idle'] === 'unknown') assert.equal(evidence['lane-idle'].reason, evidence.ownership.reason);
  return evidence;
}

function job(f, changes = {}) {
  const row = { pr, threadId: 'command', taskId: 'launch', head, runId: 'round', owner: 'command', state: 'running', ...changes };
  f.fields['Active PR jobs and descendants'].push(row);
  return row;
}

test('Commander under a stranger fails ownership', t => {
  const f = fixture();
  f.ancestors.command = native('command', 'stranger');
  f.ancestors.stranger = native('stranger', null);
  violation(t, f, 'command', 'Commander parent differs from record');
});

for (const [field, value] of [['head', 'b'.repeat(40)], ['taskId', 'other'], ['pr', 'example/project#2']]) {
  test('job on Commander thread with another ' + field + ' invalidates assignments', t => {
    const f = fixture();
    job(f, { [field]: value });
    assert.deepEqual(check(t, f, invalid).continuity.errors, ['command conflicts with Commander ' + field]);
  });
}

test('job outside the Commander children fails ownership', t => {
  const f = fixture();
  job(f, { threadId: 'worker', taskId: 'new' });
  f.ancestors.worker = native('worker', 'captain');
  violation(t, f, 'worker', 'job outside its Commander', pending);
});

test('archived idle Commander requires a full pass', t => {
  const f = fixture();
  f.ancestors.command.thread.archived = true;
  archived(t, f, 'command');
});

test('missing Commander readback leaves ownership unknown', t => {
  const f = fixture();
  delete f.ancestors.command;
  assert.deepEqual(check(t, f, missing).ownership.missing, ['command']);
});

test('Commander readback in another project leaves ownership unknown', t => {
  const f = fixture();
  f.input.inventory.args = { allProjects: true, includeSubagents: true };
  delete f.input.inventory.value.projectId;
  f.ancestors.command.thread.projectId = 'elsewhere';
  assert.deepEqual(check(t, f, missing).ownership.missing, ['command']);
});

function violation(t, f, threadId, reason, extra = {}) {
  const { ownership } = check(t, f, { ...wrong, ...extra });
  assert.deepEqual(ownership.violations, [{ threadId, reason }]);
  assert.equal(ownership.strict, true);
  assert.equal(ownership.draining, Number(f.commander.state === 'draining'));
}

function archived(t, f, id) {
  const evidence = check(t, f, { 'lane-idle': 'fail' })['lane-idle'];
  assert.equal(evidence.reason, 'archived coordinator');
  assert.deepEqual(evidence.archived, [id]);
}

function inventory(f, row) {
  const { value } = f.input.inventory;
  value.threads.push(row);
  value.total++;
}

function order() {
  const entry = { pr, commander: null, previous: null, head, base: 'main', round: 3, flags: ['--security'] };
  return { id: 'one', cutoff: now, run: [entry], collect: ['example/project#2'] };
}

function changeRecord(f, transform) {
  const original = f.record();
  f.record = () => transform(original);
}

for (const [name, edit, reason] of [
  ['missing Vice Captain', f => delete f.fields['Vice Captain'], 'Vice Captain'],
  ['malformed Vice Captain', f => changeRecord(f, s => s.replace('Captain: {', 'Captain: !')), 'Vice Captain'],
  ['duplicate Vice Captain', f => changeRecord(f, s => s.replace(/- Vice Captain:.+/, '$&\n$&')), 'Vice Captain'],
  ['extra Vice Captain key', f => f.vice.extra = true, 'Vice Captain'],
  ['Vice Captain is Captain', f => f.vice.threadId = 'captain', 'captain is also Captain'],
  ['Commander is Captain', f => f.commander.threadId = 'captain', 'captain is a coordinator'],
  ['Commander is Vice Captain', f => f.commander.threadId = 'vice', 'vice is a coordinator'],
  ['job is Vice Captain', f => job(f, { threadId: 'vice', taskId: 'work' }), 'vice is a coordinator'],
  ['job is parent of closed row', f => {
    Object.assign(f.commander, { state: 'closed', parent: 'former' });
    job(f, { threadId: 'former', taskId: 'work' });
  }, 'former is a coordinator'],
  ['idle under Captain', f => f.commander.parent = 'captain', 'command idle under another parent'],
  ['idle under former Vice Captain', f => f.commander.parent = 'former', 'command idle under another parent'],
  ['launching Commander', f => f.commander.state = 'launching', 'Commanders'],
  ['idle with open order', f => f.vice.order = order(), 'Vice Captain'],
  ['running without order', f => f.vice.state = 'running', 'Vice Captain'],
]) {
  test(name + ' invalidates continuity', t => {
    const f = fixture();
    edit(f);
    assert.ok(check(t, f, invalid).continuity.errors.includes(reason));
  });
}

for (const [name, edit] of [
  ['text', () => 'order'], ['extra key', o => ({ ...o, extra: true })],
  ['missing run field', o => { delete o.run[0].previous; return o; }],
  ['non UTC cutoff', o => ({ ...o, cutoff: now.replace('Z', '+00:00') })],
  ['third run', o => ({ ...o, run: [1, 2, 3].map(n => ({ ...o.run[0], pr: 'example/project#' + n })) })],
  ['duplicate run', o => ({ ...o, run: [...o.run, ...o.run] })],
  ['fifth collection', o => ({ ...o, collect: [1, 2, 3, 4, 5].map(n => 'example/project#' + n) })],
  ['duplicate collection', o => ({ ...o, collect: [...o.collect, ...o.collect] })],
  ['empty flag', o => { o.run[0].flags = ['']; return o; }],
]) {
  test('order rejects ' + name, t => {
    const f = fixture();
    Object.assign(f.vice, { state: 'running', order: edit(order()) });
    assert.deepEqual(check(t, f, invalid).continuity.errors, ['Vice Captain']);
  });
}

for (const [name, edit, id] of [
  ['missing Vice Captain despite inventory', f => {
    inventory(f, f.ancestors.vice.thread);
    delete f.ancestors.vice;
  }, 'vice'],
  ['missing status', f => delete f.ancestors.command.thread.status, 'command'],
  ['unknown status', f => f.ancestors.command.thread.status = 'other', 'command'],
  ['missing archive state', f => delete f.ancestors.vice.thread.archived, 'vice'],
  ['absent parent of closed row', f => Object.assign(f.commander, { state: 'closed', parent: 'former' }), 'former'],
  ['wrong parent plus missing Commander', f => {
    f.ancestors.vice.thread.parentThreadId = null;
    delete f.ancestors.command;
  }, 'command'],
]) {
  test(name + ' leaves ownership unknown', t => {
    const f = fixture();
    edit(f);
    assert.deepEqual(check(t, f, missing).ownership.missing, [id]);
  });
}

test('job requires its own readback', t => {
  const f = fixture();
  job(f, { threadId: 'worker', taskId: 'task' });
  assert.deepEqual(check(t, f, { ...missing, ...pending }).ownership.missing, ['worker']);
});

test('Vice Captain outside the Captain fails ownership', t => {
  const f = fixture();
  f.ancestors.vice.thread.parentThreadId = null;
  violation(t, f, 'vice', 'coordinator is not a child of the Captain');
});

test('Commander started directly by the Captain skips a tier', t => {
  const f = fixture();
  f.ancestors.command.thread.parentThreadId = 'captain';
  violation(t, f, 'command', 'Commander parent differs from record');
});

test('recorded parent two levels below the Captain fails ownership', t => {
  const f = fixture();
  Object.assign(f.commander, { state: 'draining', parent: 'former' });
  f.ancestors.command.thread.parentThreadId = 'former';
  f.ancestors.former = native('former', 'vice');
  violation(t, f, 'former', 'coordinator is not a child of the Captain');
});

test('closed Commander parent is checked only when observed', t => {
  const f = fixture();
  f.commander.state = 'closed';
  delete f.ancestors.command;
  check(t, f, {});
  inventory(f, native('command', 'captain').thread);
  violation(t, f, 'command', 'Commander parent differs from record');
});

test('job needs a Commander for its own pull request', t => {
  const f = fixture();
  job(f, { threadId: 'worker', taskId: 'task', pr: 'example/project#2' });
  f.ancestors.worker = native('worker', 'command');
  violation(t, f, 'worker', 'job outside its Commander', pending);
});

test('job on its Commander or a direct child is pending only', t => {
  const f = fixture();
  job(f);
  job(f, { threadId: 'worker', taskId: 'work' });
  f.ancestors.worker = native('worker', 'command');
  assert.equal(check(t, f, pending)['pending-work'].activeJobs, 2);
});

test('archived Vice Captain requires a full pass', t => {
  const f = fixture();
  f.ancestors.vice.thread.archived = true;
  archived(t, f, 'vice');
});

for (const field of ['archived', 'parentThreadId', 'projectId']) {
  test('inventory and readback conflict on ' + field, t => {
    const f = fixture();
    f.input.inventory.args = { allProjects: true, includeSubagents: true };
    delete f.input.inventory.value.projectId;
    inventory(f, { ...f.ancestors.command.thread, [field]: field === 'archived' ? true : 'other' });
    assert.equal(check(t, f, missing).ownership.reason, 'missing or conflicting ancestor readback');
  });
}

for (const [listed, read, state] of [
  ['completed', 'failed', 'idle'], ['completed', 'idle', 'idle'], ['completed', 'other', 'closed'],
  ['running', 'other', 'idle'], ['other', 'waiting', 'idle'],
]) {
  test('status conflict between ' + listed + ' and ' + read + ' holds the lane', t => {
    const f = fixture();
    f.commander.state = state;
    inventory(f, { ...f.ancestors.command.thread, status: listed });
    f.ancestors.command.thread.status = read;
    const evidence = check(t, f, missing).ownership;
    assert.equal(evidence.reason, 'missing or conflicting ancestor readback');
    assert.equal(evidence.threadId, 'command');
  });
}

test('rejected archive evidence from another project cannot trigger replacement', t => {
  const f = fixture();
  f.input.inventory.args = { allProjects: true, includeSubagents: true };
  delete f.input.inventory.value.projectId;
  Object.assign(f.ancestors.command.thread, { projectId: 'other', archived: true });
  assert.deepEqual(check(t, f, missing).ownership.missing, ['command']);
  inventory(f, { ...native('new', 'vice').thread, status: 'running' });
  assert.equal(check(t, f, { ownership: 'unknown', 'lane-idle': 'fail' })['lane-idle'].reason, 'busy lane members');
});

function busy(t, f, id, strict, extra = {}) {
  const report = check(t, f, { 'lane-idle': 'fail', ...extra });
  assert.equal(report['lane-idle'].reason, 'busy lane members');
  assert.deepEqual(report['lane-idle'].active, [id]);
  assert.equal(report.ownership.strict, strict);
}

for (const [listed, read] of [['running', 'completed'], ['completed', 'waiting'], ['waiting', 'running'], ['running', 'waiting']]) {
  test('inventory ' + listed + ' and readback ' + read + ' stay busy', t => {
    const f = fixture();
    inventory(f, { ...f.ancestors.command.thread, status: listed });
    f.ancestors.command.thread.status = read;
    busy(t, f, 'command', true);
  });
}

for (const parent of ['captain', 'vice', 'command']) {
  test('busy unrecorded child of ' + parent + ' prevents quiet', t => {
    const f = fixture();
    inventory(f, { ...native('new', parent).thread, status: 'starting' });
    busy(t, f, 'new', parent === 'command');
  });
}

test('busy child under draining Commander is outside the strict ladder', t => {
  const f = fixture();
  Object.assign(f.commander, { state: 'draining', parent: 'captain' });
  f.ancestors.command.thread.parentThreadId = 'captain';
  inventory(f, { ...native('new', 'command').thread, status: 'queued' });
  busy(t, f, 'new', false);
});

test('busy or archived beats unknown lane status', t => {
  const f = fixture();
  delete f.ancestors.command.thread.status;
  f.ancestors.vice.thread.archived = true;
  const expected = { ownership: 'unknown', 'lane-idle': 'fail' };
  assert.equal(check(t, f, expected)['lane-idle'].reason, 'archived coordinator');
  f.ancestors.vice.thread.archived = false;
  inventory(f, { ...native('new', 'vice').thread, status: 'running' });
  assert.equal(check(t, f, expected)['lane-idle'].reason, 'busy lane members');
});

for (const state of ['running', 'returned']) {
  test(state + ' Vice Captain has pending work', t => {
    const f = fixture();
    Object.assign(f.vice, { state, order: order() });
    assert.equal(check(t, f, pending)['pending-work'].pendingViceCaptain, 1);
  });

  test(state + ' Commander has pending work', t => {
    const f = fixture();
    f.commander.state = state;
    assert.equal(check(t, f, pending)['pending-work'].pendingCommanders, 1);
  });
}

for (const state of ['idle', 'draining', 'closed']) {
  test('settled Vice Captain and ' + state + ' Commander pass all twelve terms', t => {
    const f = fixture();
    f.commander.state = state;
    if (state !== 'idle') {
      f.commander.parent = 'captain';
      f.ancestors.command.thread.parentThreadId = 'captain';
      f.ancestors.command.thread.archived = true;
    }
    const { ownership } = check(t, f, {});
    assert.equal(ownership.strict, true);
    assert.equal(ownership.draining, Number(state === 'draining'));
    assert.deepEqual(ownership.violations, []);
  });
}

const mixed = { ...invalid, identity: 'unknown', binding: 'unknown', 'run-sequence': 'unknown', 'prior-pass': 'unknown' };
test('current checker holds a version 3 record', t => {
  assert.ok(check(t, fixture(3), mixed).continuity.errors.includes('Lane'));
});

test('previous checker holds a version 4 record', {
  skip: !process.env.QUIET_PREVIOUS_CHECKER && 'Set QUIET_PREVIOUS_CHECKER to the previous checker path',
}, t => {
  assert.ok(check(t, fixture(), mixed, process.env.QUIET_PREVIOUS_CHECKER).continuity.errors.includes('Lane'));
});

function migrate(args, refusal) {
  const result = spawnSync(process.execPath, ['runtime/quiet/migrate.mjs', ...args], { encoding: 'utf8' });
  assert.equal(result.status, refusal ? 2 : 0, result.stderr);
  if (refusal) {
    assert.match(result.stderr, refusal);
    assert.equal(result.stdout, '');
    return;
  }
  assert.equal(result.stderr, '');
  return JSON.parse(result.stdout);
}

function transfer(t, direction, text, source, refusal) {
  const file = files(t);
  const input = file('before', text), output = file('after'), receipt = file('receipt');
  const arg = direction === 'forward' ? source : file('reads', source);
  const result = migrate([direction, input, arg, output, receipt], refusal);
  assert.equal(readFileSync(input, 'utf8'), text);
  if (refusal) {
    for (const path of [output, receipt]) assert.equal(existsSync(path), false);
    return;
  }
  const after = readFileSync(output, 'utf8'), proof = JSON.parse(readFileSync(receipt, 'utf8'));
  assert.equal(result.inputSha256, digest(text));
  assert.equal(result.outputSha256, digest(after));
  assert.deepEqual(migrate(['verify', input, output, receipt]), result);
  return { after, proof };
}

const digest = text => createHash('sha256').update(text).digest('hex');
const rows = text => JSON.parse(/^- Commanders: (.+)$/m.exec(text)[1]);
const hold = '- review: check the latest head; resume: recheck';
const closed = { pr: 'example/project#2', threadId: 'old', taskId: 'old-task', head, base: 'main', round: 5, state: 'closed' };

test('byte identical round trip preserves closed rows, holds, CRLF and no final newline', t => {
  const f = fixture(3);
  f.fields.Commanders.push(closed);
  const original = f.record().replace('- none', hold).replaceAll('\n', '\r\n');
  const { after, proof } = transfer(t, 'forward', original, 'vice');
  assert.deepEqual(proof.manifest, ['command', 'old']);
  assert.deepEqual(rows(after), [{ ...f.commander, state: 'draining', parent: 'captain' }, { ...closed, parent: 'captain' }]);
  assert.equal(after.slice(after.indexOf('## Open holds')), original.slice(original.indexOf('## Open holds')));
  assert.match(after, /- Lane: .*\r\n- Vice Captain: {"threadId":"vice","order":null,"state":"idle"}\r\n/);
  const old = native('old', 'captain');
  old.thread.archived = true;
  const back = transfer(t, 'reverse', after, { command: native('command', 'captain'), old });
  assert.equal(back.after, original);
  assert.deepEqual(back.proof.history, []);
});

function mixedRecord() {
  const f = fixture();
  f.commander.base = 'odd; resume: user decision only\nnext/line';
  f.fields.Commanders.push({ ...closed, parent: 'captain' });
  for (const id of [3, 4, 5]) {
    f.fields.Commanders.push({ ...f.commander, threadId: 'child' + id, pr: 'example/project#' + id,
      taskId: 'task' + id, parent: 'captain', state: 'draining', round: id });
  }
  f.ancestors.child3 = native('child3', 'captain');
  f.ancestors.child4 = native('child4', 'captain');
  f.ancestors.child4.thread.archived = true;
  f.fields['INCOMPLETE merge'].push({ pr, head, owner: 'command' });
  return f;
}

test('reverse accounts once for later work, archived and unobserved Commanders', t => {
  const f = mixedRecord();
  const { after, proof } = transfer(t, 'reverse', f.record().replace('- none', hold), f.ancestors);
  const [later, , kept, archived, absent] = f.fields.Commanders;
  const { parent, ...old } = kept;
  assert.deepEqual(rows(after), [closed, { ...old, state: 'idle' }]);
  assert.deepEqual(proof.history, [later, archived, absent]);
  const carries = after.split('\n').filter(line => line.startsWith('- carryover: '));
  assert.equal(carries.length, 3);
  for (const [i, row] of proof.history.entries()) {
    assert.equal(carries[i], '- carryover: pr=' + encodeURIComponent(row.pr) + ' round=' + row.round +
      ' head=' + row.head + ' base=' + encodeURIComponent(row.base) + ' threadId=' + row.threadId +
      '; resume: start replacement Commander');
  }
  assert.ok(after.includes(hold));
  assert.equal(after.split('## Watermarks')[1], f.record().split('## Watermarks')[1]);
  if (process.env.QUIET_PREVIOUS_CHECKER) {
    const report = check(t, { ...f, record: () => after }, pending, process.env.QUIET_PREVIOUS_CHECKER);
    assert.equal(report['pending-work'].actionableHolds, 4);
  }
});

test('reverse replaces the empty holds marker and refuses a duplicate carryover', t => {
  const f = fixture();
  const { after } = transfer(t, 'reverse', f.record(), f.ancestors);
  assert.ok(!after.includes('- none'));
  const line = /^- carryover:.+$/m.exec(after)[0];
  transfer(t, 'reverse', f.record().replace('- none', line), f.ancestors, /duplicate carryover/);
});

for (const direction of ['forward', 'reverse']) {
  for (const state of direction === 'forward' ? ['launching', 'running', 'returned', 'draining'] : ['running', 'returned']) {
    test(direction + ' refuses ' + state + ' Commander', t => {
      const f = fixture(direction === 'forward' ? 3 : 4);
      f.commander.state = state;
      transfer(t, direction, f.record(), direction === 'forward' ? 'vice' : {}, /Commander state/);
    });
  }
  for (const [name, edit, reason] of [
    ['active job', f => job(f), /active job/],
    ['pending write', f => f.fields['Pending writes'].push({
      kind: 'merge', pr, head, disposition: 'open', intentAt: now, receipt: null,
    }), /pending write/],
    ['noncompact Lane', f => changeRecord(f, s => s.replace('Lane: ', 'Lane:  ')), /compact Lane/],
    ['noncompact Commanders', f => changeRecord(f, s => s.replace('Commanders: ', 'Commanders:  ')), /compact Commanders/],
    ['malformed record', f => delete f.fields['Pass checkpoint'], /invalid continuity/],
    ['wrong version', f => f.fields.Lane.v = 7, /version/],
  ]) {
    test(direction + ' refuses ' + name, t => {
      const f = fixture(direction === 'forward' ? 3 : 4);
      edit(f);
      transfer(t, direction, f.record(), direction === 'forward' ? 'vice' : {}, reason);
    });
  }
}

for (const id of ['captain', 'command', ' ']) {
  test('forward refuses invalid Vice Captain ' + JSON.stringify(id), t => {
    transfer(t, 'forward', fixture(3).record(), id, /Captain|coordinator/);
  });
}

test('forward refuses a preexisting parent', t => {
  const f = fixture(3);
  f.commander.parent = 'other';
  transfer(t, 'forward', f.record(), 'vice', /parent/);
});

for (const state of ['running', 'returned']) {
  test('reverse refuses an open ' + state + ' order', t => {
    const f = fixture();
    Object.assign(f.vice, { state, order: order() });
    transfer(t, 'reverse', f.record(), {}, /open order/);
  });
}

for (const [name, changes] of [
  ['wrong thread', { threadId: 'other' }], ['wrong project', { projectId: 'other' }],
  ['wrong parent', { parentThreadId: 'captain' }], ['missing archive', { archived: undefined }],
  ['unknown status', { status: 'other' }],
]) {
  test('reverse refuses readback with ' + name, t => {
    const f = fixture();
    Object.assign(f.ancestors.command.thread, changes);
    transfer(t, 'reverse', f.record(), f.ancestors, /readback/);
  });
}

test('reverse refuses malformed readback collection', t => {
  transfer(t, 'reverse', fixture().record(), [], /readbacks/);
});

test('forward refuses oversize output', t => {
  const before = fixture(3).record().padEnd(262144);
  transfer(t, 'forward', before, 'vice', /262144/);
});

test('migration never overwrites and cleans up when receipt creation fails', t => {
  const file = files(t), before = file('before', fixture(3).record()), after = file('after');
  const existing = file('existing', 'keep');
  migrate(['forward', before, 'vice', existing, after], /EEXIST/);
  assert.equal(existsSync(after), false);
  migrate(['forward', before, 'vice', after, existing], /EEXIST/);
  assert.equal(existsSync(after), false);
  assert.equal(readFileSync(existing, 'utf8'), 'keep');
});

test('migration needs explicit input and output paths', () => {
  for (const args of [[], ['forward'], ['reverse'], ['verify'], ['other']]) {
    assert.equal(spawnSync(process.execPath, ['runtime/quiet/migrate.mjs', ...args]).status, 1);
  }
});

for (const [name, edit] of [
  ['lost row', text => text.replace(/^- Commanders:.+$/m, '- Commanders: []')],
  ['duplicate row', text => text.replace(/^- Commanders:.+$/m, '- Commanders: ' + JSON.stringify([...rows(text), rows(text)[0]]))],
  ['task ID', text => text.replace('"old-task"', '"other-task"')],
  ['round', text => text.replace('"round":5', '"round":6')],
  ['hold', text => text.replace('check the latest head', 'wait')],
  ['carryover', text => text.replace('round=2', 'round=7')],
  ['watermark', text => text.replace('Quiet gate: []', 'Quiet gate: ' + JSON.stringify([[pr, head, prior]]))],
  ['checkpoint', text => text.replace('"runId":"prior"', '"runId":"altered"')],
  ['verified pass', text => text.replace('"runId":"first"', '"runId":"altered"')],
  ['incomplete merge', text => text.replace('"owner":"command"', '"owner":"changed"')],
  ['prose', text => text.replace('Saved summary.', 'Another summary.')],
  ['history entry', (text, proof) => { proof.history[0].round++; return text; }],
  ['duplicated history', (text, proof) => { proof.history.push(proof.history[0]); return text; }],
]) {
  test('verify refuses changed ' + name + ' even with matching digests', t => {
    const f = mixedRecord(), file = files(t), before = f.record().replace('- none', hold);
    const { after, proof } = transfer(t, 'reverse', before, f.ancestors);
    const altered = edit(after, proof);
    proof.outputSha256 = digest(altered);
    migrate(['verify', file('input', before), file('output', altered), file('proof', proof)], /mismatch|invalid|duplicate/);
  });
}

test('verify refuses a changed manifest and a changed forward parent', t => {
  const before = fixture(3).record(), file = files(t);
  const { after, proof } = transfer(t, 'forward', before, 'vice');
  const input = file('input', before);
  migrate(['verify', input, file('output', after), file('proof', { ...proof, manifest: [] })], /manifest/);
  const altered = after.replace('"parent":"captain"', '"parent":"other"');
  proof.outputSha256 = digest(altered);
  migrate(['verify', input, file('output', altered), file('proof', proof)], /mismatch/);
});

test('forward preserves a byte order mark and mixed line endings', t => {
  const before = '\uFEFF' + fixture(3).record().replace('## Lane state\n', '## Lane state\r\n\n') + '\r\n';
  const { after } = transfer(t, 'forward', before, 'vice');
  assert.equal(transfer(t, 'reverse', after, { command: native('command', 'captain') }).after, before);
});

test('reverse and verify accept the Vice Captain anywhere in Lane state', t => {
  const f = fixture();
  f.fields.Commanders = [];
  const original = f.record() + '\n- Vice Captain: prose';
  const line = /^- Vice Captain: .*\n/m.exec(original)[0];
  const rest = original.replace(line, '');
  for (const anchor of ['- Lane:', '- Pass checkpoint:', '- Pending writes:', '## Open holds']) {
    const before = rest.replace(anchor, line + anchor);
    const { after } = transfer(t, 'reverse', before, {});
    assert.equal(after, rest.replace('"v":4', '"v":3'));
  }
});

test('reverse refuses a contradictory coordinator readback', t => {
  const f = fixture();
  f.ancestors.vice.thread.parentThreadId = 'stranger';
  transfer(t, 'reverse', f.record(), f.ancestors, /readback/);
});

test('reverse refuses a non-idle Vice Captain without an order', t => {
  const f = fixture();
  f.vice.state = 'returned';
  transfer(t, 'reverse', f.record(), {}, /Vice Captain/);
});

test('reverse refuses duplicate readback keys', t => {
  const read = JSON.stringify(native('command', 'vice'));
  transfer(t, 'reverse', fixture().record(), '{"command":' + read + ',"command":' + read + '}', /duplicate JSON key/);
});

test('reverse refuses an existing carryover for the same pull request', t => {
  const f = fixture();
  const { after } = transfer(t, 'reverse', f.record(), {});
  const carryover = /^- carryover:.+$/m.exec(after)[0].replace('round=2', 'round=1');
  transfer(t, 'reverse', f.record().replace('- none', carryover), {}, /duplicate carryover/);
});

test('reverse refuses oversize output after escaping a base name', t => {
  const f = fixture();
  f.commander.base = '/'.repeat(100000);
  transfer(t, 'reverse', f.record(), {}, /262144/);
});

test('migration refuses oversized input, invalid UTF-8 and missing paths', t => {
  const file = files(t);
  const input = file('input'), output = file('output'), receipt = file('receipt');
  const args = ['forward', input, 'vice', output, receipt];
  migrate(args, /unreadable/);
  writeFileSync(input, Buffer.from([255]));
  migrate(args, /UTF-8/);
  writeFileSync(input, fixture(3).record().padEnd(262145));
  migrate(args, /262144/);
  assert.equal(existsSync(output) || existsSync(receipt), false);
});

test('verify refuses changed digests, direction and extra receipt fields', t => {
  const before = fixture(3).record(), file = files(t);
  const { after, proof } = transfer(t, 'forward', before, 'vice');
  const args = ['verify', file('input', before), file('output', after)];
  for (const key of ['inputSha256', 'outputSha256', 'direction', 'extra']) {
    migrate([...args, file('receipt', { ...proof, [key]: 'other' })], /mismatch|invalid/);
  }
});

test('reverse refuses oversized input even when the output would fit', t => {
  const f = fixture();
  f.fields.Commanders = [];
  transfer(t, 'reverse', f.record().padEnd(262145), {}, /262144/);
});

test('reverse refuses an oversized history receipt', t => {
  const f = fixture(), id = 'x'.repeat(140000);
  f.commander.threadId = id;
  transfer(t, 'reverse', f.record(), { [id]: native(id, 'vice') }, /receipt exceeds/);
});

for (const status of ['preparing', 'queued', 'starting', 'running', 'waiting']) {
  for (const [id, parent] of [['command', 'captain'], ['command', 'vice'], ['vice', 'captain'], ['other', 'command']]) {
    test('reverse refuses busy ' + id + ' under ' + parent + ' while ' + status, t => {
      const f = fixture();
      if (id === 'command' && parent === 'captain') Object.assign(f.commander, { parent, state: 'draining' });
      const read = native(id, parent);
      Object.assign(read.thread, { status, settled: false });
      transfer(t, 'reverse', f.record(), { [id]: read }, new RegExp('busy.*' + id));
    });
  }
}

test('reverse accepts the running Captain maintenance turn', t => {
  const f = fixture();
  const back = transfer(t, 'reverse', f.record(), { captain: f.input.self });
  assert.deepEqual(back.proof.history, [f.commander]);
});

for (const archived of [false, true]) {
  test('closed Commander keeps its real parent through reverse and forward with archived ' + archived, t => {
    const f = fixture();
    f.commander.state = 'closed';
    f.fields.Commanders.push({ ...closed, parent: 'captain' });
    f.ancestors.old = native('old', 'captain');
    f.ancestors.command.thread.archived = archived;
    f.ancestors.old.thread.archived = archived;
    const before = f.record();
    const { after, proof } = transfer(t, 'reverse', before, f.ancestors);
    assert.deepEqual(rows(after), [closed]);
    assert.deepEqual(proof.history, [f.commander]);
    assert.equal(after.slice(after.indexOf('## Open holds')), before.slice(before.indexOf('## Open holds')));
    assert.deepEqual(transfer(t, 'forward', after, 'successor').proof.manifest, ['old']);
    const file = files(t);
    const args = ['verify', file('input', before), file('output', after)];
    for (const history of [[], [{ ...f.commander, round: 7 }], [f.commander, f.commander]]) {
      migrate([...args, file('proof', { ...proof, history })], /history mismatch/);
    }
  });
}

test('verify rejects a closed Vice Captain child reassigned to the Captain', t => {
  const f = fixture(), old = fixture(3), file = files(t);
  f.commander.state = old.commander.state = 'closed';
  const before = f.record(), after = old.record();
  const proof = { direction: 'reverse', inputSha256: digest(before), outputSha256: digest(after), archives: {}, history: [] };
  migrate(['verify', file('input', before), file('output', after), file('proof', proof)], /Commander count mismatch/);
});

test('reverse gives only open history rows a carryover hold', t => {
  const f = fixture();
  f.fields.Commanders.unshift({ ...closed, parent: 'former' });
  const { after, proof } = transfer(t, 'reverse', f.record().replace('- none', hold), {});
  assert.deepEqual(proof.history, f.fields.Commanders);
  assert.deepEqual(rows(after), []);
  const carries = after.split('\n').filter(line => line.startsWith('- carryover: '));
  assert.equal(carries.length, 1);
  assert.ok(carries[0].includes('pr=' + encodeURIComponent(pr) + ' '));
  assert.ok(after.includes(hold));
});

for (const id of ['vice', 'command']) {
  for (const defect of ['missing', 'no archive flag', 'no status', 'another project']) {
    test(id + ' inventory archive alone cannot replace a readback with ' + defect, t => {
      const f = fixture();
      const thread = f.ancestors[id].thread;
      thread.archived = true;
      if (defect === 'another project') {
        f.input.inventory.args = { allProjects: true, includeSubagents: true };
        delete f.input.inventory.value.projectId;
        thread.projectId = 'other';
      }
      if (defect === 'no status') delete thread.status;
      inventory(f, { ...thread });
      if (defect === 'missing') delete f.ancestors[id];
      if (defect === 'no archive flag') delete thread.archived;
      assert.deepEqual(check(t, f, missing).ownership.missing, [id]);
      inventory(f, { ...native('new', 'vice').thread, status: 'waiting' });
      assert.equal(check(t, f, { ownership: 'unknown', 'lane-idle': 'fail' })['lane-idle'].reason, 'busy lane members');
    });
  }

  for (const archivedAt of [null, prior]) {
    test(id + ' rejects conflicting archivedAt ' + archivedAt, t => {
      const f = fixture();
      const { archived, ...thread } = f.ancestors[id].thread;
      inventory(f, { ...thread, archivedAt });
      f.ancestors[id].thread.archived = archivedAt === null;
      assert.equal(check(t, f, missing).ownership.reason, 'missing or conflicting ancestor readback');
    });
  }
}

test('inventory cannot contradict its own archive timestamp', t => {
  const f = fixture();
  inventory(f, { ...f.ancestors.command.thread, archivedAt: prior });
  assert.equal(check(t, f, missing).ownership.reason, 'missing or conflicting ancestor readback');
});

for (const [section, prefix] of [
  ['Lane state', '  '], ['Open holds', ''], ['Watermarks', ''], ['Last pass', '## Extra\n'],
]) {
  test('stray Vice Captain declaration in ' + section + ' invalidates assignments', t => {
    const f = fixture();
    const heading = '## ' + section;
    changeRecord(f, text => text.replace(heading, heading + '\n' + prefix + '- Vice Captain: ' + JSON.stringify(f.vice)));
    assert.ok(check(t, f, invalid).continuity.errors.includes('Vice Captain'));
  });
}

test('an empty second Vice Captain declaration invalidates assignments', t => {
  const f = fixture();
  changeRecord(f, text => text.replace('## Lane state', '## Lane state\n- Vice Captain: '));
  assert.ok(check(t, f, invalid).continuity.errors.includes('Vice Captain'));
});

test('a child job cannot reuse another Commander task', t => {
  const f = fixture();
  f.fields.Commanders.push({ ...closed, parent: 'captain' });
  job(f, { threadId: 'worker', taskId: closed.taskId });
  f.ancestors.worker = native('worker', 'command');
  assert.deepEqual(check(t, f, invalid).continuity.errors, ['worker reuses a Commander task']);
});

function alteredRollback(t, before) {
  const { after, proof } = transfer(t, 'reverse', before, {});
  const file = files(t), input = file('input', before);
  const refuse = (text, reason = /migration refused/) => {
    const receipt = file('proof', { ...proof, outputSha256: digest(text) });
    migrate(['verify', input, file('output', text), receipt], reason);
  };
  return { after, refuse };
}

test('verify rejects a carryover moved under Watermarks even with a corrected digest', t => {
  const { after, refuse } = alteredRollback(t, fixture().record());
  const line = /^- carryover: .*\n/m.exec(after)[0];
  refuse(after.replace(line, '').replace('## Watermarks\n', '## Watermarks\n' + line), /invalid holds section/);
});

test('verify rejects a carryover shifted across a blank line inside Open holds', t => {
  const { after, refuse } = alteredRollback(t, fixture().record());
  refuse(after.replace(/(- carryover: .*\n)\n/, '\n$1'), /carryover position/);
});

test('verify refuses every nonidentical single-line move, duplication and deletion', t => {
  const { after, refuse } = alteredRollback(t, fixture().record() + '\nAnother summary.\n');
  const lines = after.split('\n').slice(0, -1);
  const accepted = [];
  function attempt(changed, action) {
    const text = changed.join('\n') + '\n';
    if (text === after) return;
    try { refuse(text); } catch (error) {
      if (error.actual !== 0 || error.expected !== 2) throw error;
      accepted.push(action);
    }
  }
  for (const [i, line] of lines.entries()) {
    const rest = lines.toSpliced(i, 1);
    attempt(rest, 'delete ' + i);
    attempt(lines.toSpliced(i, 0, line), 'duplicate ' + i);
    for (let j = 0; j < lines.length; j++) attempt(rest.toSpliced(j, 0, line), 'move ' + i + ' to ' + j);
  }
  assert.deepEqual(accepted, []);
});

test('verify validates version 3 grammar for both directions', t => {
  const file = files(t);
  for (const direction of ['forward', 'reverse']) {
    const up = direction === 'forward';
    const before = fixture(up ? 3 : 4).record();
    const { after, proof } = transfer(t, direction, before, up ? 'vice' : {});
    const broken = (up ? before : after).replace('Quiet gate: []', 'Quiet gate: null');
    proof[up ? 'inputSha256' : 'outputSha256'] = digest(broken);
    migrate(['verify', file('input', up ? broken : before), file('output', up ? after : broken),
      file('proof', proof)], /invalid continuity.*Quiet gate/);
  }
});

test('reverse and verify accept a rollback at the exact byte limit', t => {
  const f = fixture();
  f.commander.base = '/'.repeat(100);
  const before = f.record();
  const { after } = transfer(t, 'reverse', before, {});
  assert.ok(after.length > before.length);
  const padding = ' '.repeat(262144 - after.length);
  assert.equal(transfer(t, 'reverse', before + padding, {}).after, after + padding);
});

test('verify keeps the Lane and Commanders lines in place across adjacent blank lines', t => {
  const before = fixture().record().replace('- Lane:', '\n- Lane:').replace('- Commanders:', '\n- Commanders:');
  const { after, refuse } = alteredRollback(t, before);
  for (const key of ['Lane', 'Commanders']) {
    const line = after.split('\n').find(value => value.startsWith('- ' + key + ':'));
    refuse(after.replace('\n\n' + line, '\n' + line + '\n'), /unchanged bytes mismatch/);
  }
});

test('matching inventory timestamps leave the archive decision to the readback', t => {
  for (const archivedAt of [null, prior]) {
    const f = fixture();
    const { archived, ...thread } = f.ancestors.vice.thread;
    inventory(f, { ...thread, archivedAt });
    f.ancestors.vice.thread.archived = archivedAt !== null;
    if (archivedAt === null) check(t, f, {});
    else assert.deepEqual(check(t, f, { 'lane-idle': 'fail' })['lane-idle'].archived, ['vice']);
  }
});

test('verify validates version 4 grammar for both directions', t => {
  const file = files(t);
  for (const direction of ['forward', 'reverse']) {
    const up = direction === 'forward';
    const before = fixture(up ? 3 : 4).record();
    const { after, proof } = transfer(t, direction, before, up ? 'vice' : {});
    const broken = (up ? after : before).replace('Quiet gate: []', 'Quiet gate: null');
    proof[up ? 'outputSha256' : 'inputSha256'] = digest(broken);
    migrate(['verify', file('input', up ? before : broken), file('output', up ? broken : after),
      file('proof', proof)], /invalid continuity.*Quiet gate/);
  }
});

test('verify rejects extra valid rollback rows even when the grammar accepts them', t => {
  const { after, refuse } = alteredRollback(t, fixture().record());
  refuse(after.replace('- Commanders: []', '- Commanders: ' + JSON.stringify([closed])), /Commander count mismatch/);
});

test('verify rejects a missing holds heading and a completely empty holds section', t => {
  const { after, refuse } = alteredRollback(t, fixture().record());
  refuse(after.replace('## Open holds\n', ''), /invalid holds section/);
  refuse(after.replace(/^- carryover: .*\n/m, ''), /invalid holds section/);
});

test('reverse inserts holds after leading blanks and preserves existing holds', t => {
  const before = fixture().record().replace('- none', '\n' + hold);
  const { after } = transfer(t, 'reverse', before, {});
  assert.match(after, /## Open holds\n\n- carryover: .*\n- review:/);
});

test('a supplied ancestor requires an archive flag', t => {
  const f = fixture();
  f.ancestors.helper = native('helper', 'command');
  delete f.ancestors.helper.thread.archived;
  assert.deepEqual(check(t, f, missing).ownership.missing, ['helper']);
});

function nativeFixture(draining = false) {
  const f = fixture();
  const { self, inventory: list, schedules } = f.input;
  self.thread = { ...self.thread, latestRunId: 'current', runCount: 2, title: 'Review', link: 'thread' };
  self.recentRuns = self.recentRuns.map(run => ({ threadId: 'captain', startedAt: prior, completedAt: null, ...run }));
  Object.assign(list.value.threads[0], { archivedAt: null, settledAt: null });
  Object.assign(list.args, { cursor: 0, limit: 50, allProjects: false });
  Object.assign(schedules, { total: 1, hasMore: false, nextCursor: null });
  if (draining) {
    Object.assign(f.commander, { state: 'draining', parent: 'captain' });
    f.ancestors.command = native('command', 'captain');
  }
  return f;
}

function allProjects(f) {
  f.input.inventory.args = { allProjects: true, includeSubagents: true };
  delete f.input.inventory.value.projectId;
}

for (const draining of [false, true]) {
  test('Captain status is required ' + (draining ? 'with' : 'without') + ' a draining row', t => {
    const f = nativeFixture(draining);
    delete f.input.self.thread.status;
    assert.deepEqual(check(t, f, missing).ownership.missing, ['captain']);
  });
}

test('a job requires the closed Commander of its pull request', t => {
  const f = nativeFixture();
  f.commander.state = 'closed';
  job(f, { threadId: 'worker', taskId: 'task' });
  f.ancestors.worker = native('worker', 'command');
  const { thread } = f.ancestors.command;
  delete f.ancestors.command;
  assert.deepEqual(check(t, f, { ...missing, ...pending }).ownership.missing, ['command']);
  inventory(f, thread);
  assert.deepEqual(check(t, f, { ...missing, ...pending }).ownership.missing, ['command']);
  f.ancestors.command = { thread };
  check(t, f, pending);
});

for (const parent of [null, 'vice']) {
  for (const listed of [false, true]) {
    test('rejected busy Commander under ' + parent + (listed ? ' in inventory' : ' in readback'), t => {
      const f = nativeFixture();
      allProjects(f);
      const thread = f.ancestors.command.thread;
      Object.assign(thread, { projectId: 'other', parentThreadId: parent, status: 'running', settled: false });
      if (listed) inventory(f, { ...thread });
      assert.deepEqual(check(t, f, missing).ownership.missing, ['command']);
      inventory(f, { ...native('new', 'vice').thread, status: 'running' });
      const result = check(t, f, { ownership: 'unknown', 'lane-idle': 'fail' });
      assert.deepEqual(result['lane-idle'].active, ['new']);
    });
  }
}

function parentChain(f, id) {
  allProjects(f);
  if (id === 'captain') {
    f.input.self.thread.parentThreadId = 'parent';
    f.input.inventory.value.threads[0].parentThreadId = 'parent';
  } else {
    inventory(f, { ...native(id, 'parent').thread, projectId: 'other', status: 'running' });
  }
  f.ancestors.parent = native('parent', 'root');
  f.ancestors.root = native('root', null);
  for (const key of ['parent', 'root']) f.ancestors[key].thread.projectId = 'other';
}

for (const child of ['captain', 'unrelated']) {
  for (const id of ['parent', 'root']) {
    for (const field of ['status', 'archived']) {
      test(child + ' requires ' + id + ' readback with ' + field, t => {
        const f = nativeFixture();
        parentChain(f, child);
        check(t, f, {});
        delete f.ancestors[id].thread[field];
        assert.deepEqual(check(t, f, missing).ownership.missing, [id]);
      });
    }
  }
}

test('a busy read without archive state cannot join the graph', t => {
  const f = nativeFixture();
  f.ancestors.command.thread.status = 'waiting';
  delete f.ancestors.command.thread.archived;
  assert.deepEqual(check(t, f, missing).ownership.missing, ['command']);
});

test('a foreign inventory row cannot replace a missing Commander', t => {
  const f = nativeFixture();
  allProjects(f);
  inventory(f, { ...f.ancestors.command.thread, projectId: 'other', status: 'running' });
  delete f.ancestors.command;
  check(t, f, missing);
});

test('rejected parent evidence cannot attach an unrelated busy thread', t => {
  const f = nativeFixture();
  f.ancestors.helper = native('helper', 'vice');
  delete f.ancestors.helper.thread.archived;
  inventory(f, { ...native('child', 'helper').thread, status: 'waiting' });
  check(t, f, missing);
});

test('unread parent of a settled inventory thread holds ownership', t => {
  const f = nativeFixture();
  inventory(f, native('helper', 'unread').thread);
  check(t, f, missing);
});

test('a conflict cannot hide a separate busy lane child', t => {
  const f = nativeFixture();
  inventory(f, { ...f.ancestors.command.thread, archived: true });
  inventory(f, { ...native('new', 'vice').thread, status: 'running' });
  assert.deepEqual(check(t, f, { ownership: 'unknown', 'lane-idle': 'fail' })['lane-idle'].active, ['new']);
});

function recordedFixture() {
  const f = nativeFixture(true);
  f.commander.parent = 'former';
  f.ancestors.command.thread.parentThreadId = 'former';
  f.ancestors.former = native('former', 'captain');
  f.ancestors.worker = native('worker', 'command');
  job(f, { threadId: 'worker', taskId: 'task' });
  return f;
}

test('positional thread summaries cannot prove ownership', t => {
  const summary = threadId => ({ threadId, title: 'Review', link: 'thread' });
  for (const runs of [true, false]) {
    const f = nativeFixture();
    f.input.self.thread = summary('captain');
    if (!runs) delete f.input.self.recentRuns;
    check(t, f, { ...missing, identity: 'unknown', 'run-sequence': 'unknown', 'prior-pass': 'unknown' });
  }
  for (const id of Object.keys(recordedFixture().ancestors)) {
    const f = recordedFixture();
    f.ancestors[id].thread = summary(id);
    check(t, f, { ...missing, ...pending });
  }
});

test('native observations require each field that proves a quiet pass', async t => {
  const { quietFacts } = await import('../runtime/quiet/check.mjs');
  const file = files(t);
  function measure(input, f) {
    const report = quietFacts({ '--now': now, '--input': file('input', input), '--continuity': file('record', f.record()) });
    const jobs = f.fields['Active PR jobs and descendants'];
    assert.equal(report.terms.at(-1).status, jobs.length ? 'fail' : 'pass');
    return report.terms.slice(0, -1).filter(term => term.status !== 'pass');
  }
  const issues = [];
  let cases = 0;
  // Each exception lists the damage that preserves the observation and why.
  const absent = [undefined], nullable = [undefined, null], any = [...nullable, {}];
  function probe(f, prefix, names, allowed = [], reason) {
    assert.equal(Boolean(reason), allowed.length > 0);
    for (const field of names.split(' ')) {
      for (const value of any) {
        const input = structuredClone(f.input);
        const row = prefix ? prefix.split('.').reduce((obj, key) => obj[key], input) : input;
        row[field] = value && (field === 'args' || row[field] && typeof row[field] === 'object' &&
          !Array.isArray(row[field])) ? [] : value;
        const failed = measure(input, f);
        if (allowed.includes(value) !== (failed.length === 0)) {
          issues.push([prefix, field, String(value), reason, failed.map(term => term.id)]);
        }
        cases++;
      }
    }
  }
  const structured = structuredContent => ({ structuredContent });
  const text = value => ({ content: [{ type: 'text', text: JSON.stringify(value) }] });
  for (const wrap of [value => value, structured, text]) {
    for (const draining of [false, true]) {
      const f = nativeFixture(draining);
      const { input } = f;
      input.self = wrap(input.self);
      input.inventory.value = wrap(input.inventory.value);
      input.schedules = wrap(input.schedules);
      for (const id in f.ancestors) f.ancestors[id] = wrap(f.ancestors[id]);
      assert.equal(quietFacts({ '--now': now, '--input': file('input', input),
        '--continuity': file('record', f.record()) }).counts.pass, 12);
    }
  }
  const f = nativeFixture();
  probe(f, '', 'self inventory schedules ancestors');
  probe(f, 'self', 'thread recentRuns');
  probe(f, 'self', 'hasMore', any, 'message pagination is independent of recent runs');
  probe(f, 'self', 'limit runLimit', absent, 'request limits need not be echoed');
  probe(f, 'self.thread', 'threadId status projectId archived settled');
  probe(f, 'self.thread', 'parentThreadId', nullable, 'root');
  probe(f, 'self.thread', 'activeRunId', nullable, 'latest run identifies the invocation');
  probe(f, 'self.thread', 'latestRunId', any, 'active ID takes priority');
  probe(f, 'self.thread', 'runCount', absent, 'optional window count');
  for (const index of [0, 1]) {
    const run = 'self.recentRuns.' + index;
    probe(f, run, 'runId ordinal status ' + (index ? 'completedAt' : 'startedAt'));
    probe(f, run, 'threadId', absent, 'runs belong to the enclosing thread');
    probe(f, run, index ? 'startedAt' : 'completedAt', nullable, index ? 'terminal receipt suffices' : 'still active');
  }
  delete f.input.self.thread.activeRunId;
  probe(f, 'self.thread', 'latestRunId');
  probe(f, 'inventory', 'args value');
  probe(f, 'inventory.args', 'projectId includeSubagents');
  probe(f, 'inventory.args', 'cursor limit statuses allProjects', absent, 'default unfiltered first page of project');
  probe(f, 'inventory.value', 'currentThreadId threads total');
  probe(f, 'inventory.value', 'nextCursor', [null], 'end of inventory');
  probe(f, 'inventory.value', 'projectId', absent, 'scope explicit on request and rows');
  const current = 'inventory.value.threads.0';
  probe(f, current, 'threadId status');
  probe(f, current, 'projectId', nullable, 'project scope confirmed by response');
  probe(f, current, 'parentThreadId archivedAt settledAt', nullable, 'active root');
  probe(f, current, 'archived', absent, 'self supplies archive state');
  probe(f, current, 'settled', any, 'only explicit settlement contradicts self');
  allProjects(f);
  probe(f, 'inventory.args', 'allProjects');
  probe(f, 'inventory.args', 'projectId', nullable, 'global request');
  probe(f, 'inventory.value', 'projectId', nullable, 'global result');
  probe(f, current, 'projectId');
  inventory(f, native('child', 'vice').thread);
  const child = 'inventory.value.threads.1';
  probe(f, child, 'threadId projectId status');
  probe(f, child, 'parentThreadId', nullable, 'no asserted parent means root');
  probe(f, child, 'archived archivedAt settled settledAt', any, 'no coordinator or current invocation to reconcile');
  probe(f, 'schedules', 'tasks');
  probe(f, 'schedules', 'total', absent, 'optional list count');
  probe(f, 'schedules', 'nextCursor scheduledTaskId', nullable, 'no continuation or filter');
  probe(f, 'schedules', 'args', any, 'inspect only the task filter');
  f.input.schedules.args = {};
  probe(f, 'schedules.args', 'scheduledTaskId', nullable, 'unfiltered');
  const task = 'schedules.tasks.0';
  probe(f, task, 'scheduledTaskId projectId title enabled boundThreadId freshSession sendMode schedule');
  probe(f, task, 'prompt', nullable, 'list excludes prompts');
  probe(f, task + '.schedule', 'type everyMs');
  function markers(f, path) {
    probe(f, path, 'isError truncated trimmed clipped', nullable, 'optional error and truncation markers');
    probe(f, path, 'complete', any, 'only explicit false marks incomplete data');
  }
  const recorded = recordedFixture();
  assert.deepEqual(measure(recorded.input, recorded), []);
  for (const id of Object.keys(recorded.ancestors)) {
    markers(recorded, 'ancestors.' + id);
    markers(recorded, 'ancestors.' + id + '.thread');
    probe(recorded, 'ancestors', id);
    probe(recorded, 'ancestors.' + id, 'thread');
    probe(recorded, 'ancestors.' + id + '.thread', 'threadId projectId parentThreadId status archived');
  }
  parentChain(f, 'captain');
  for (const id of ['parent', 'root']) {
    probe(f, 'ancestors', id);
    probe(f, 'ancestors.' + id, 'thread');
    probe(f, 'ancestors.' + id + '.thread', 'threadId projectId status archived');
    probe(f, 'ancestors.' + id + '.thread', 'parentThreadId', nullable, 'no recorded parent constraint');
  }
  for (const prefix of ['inventory', 'inventory.value', 'schedules']) {
    probe(f, prefix, 'hasMore', nullable, 'only a continuation invalidates completeness');
  }
  for (const prefix of ['inventory', 'inventory.value', current, child, 'self', 'self.thread', 'self.recentRuns.0',
    'self.recentRuns.1', 'schedules', task]) markers(f, prefix);
  for (const [prefix, field] of [['', 'self'], ['', 'schedules'], ['inventory', 'value'], ['ancestors', 'command']]) {
    const row = prefix ? f.input[prefix] : f.input, raw = row[field];
    const path = prefix ? prefix + '.' + field : field;
    row[field] = structured(raw);
    markers(f, path);
    probe(f, path, 'structuredContent');
    row[field] = text(raw);
    probe(f, path, 'content');
    markers(f, path + '.content.0');
    probe(f, path + '.content.0', 'type text');
    row[field] = raw;
  }
  t.diagnostic(cases + ' individual field changes');
  assert.deepEqual(issues, []);
});

test('a rejected Captain parent cannot hide independent busy inventory', t => {
  const f = nativeFixture();
  f.input.self.thread.parentThreadId = 'other';
  delete f.input.self.thread.status;
  inventory(f, { ...native('new', 'captain').thread, status: 'waiting' });
  const result = check(t, f, { identity: 'unknown', ownership: 'unknown', 'lane-idle': 'fail' });
  assert.deepEqual(result['lane-idle'].active, ['new']);
});

test('each recorded thread requires the lane project in global inventory', t => {
  for (const id of Object.keys(recordedFixture().ancestors)) {
    const f = recordedFixture();
    allProjects(f);
    f.ancestors[id].thread.projectId = 'other';
    assert.deepEqual(check(t, f, { ...missing, ...pending }).ownership.missing, [id]);
  }
});

test('another Captain read cannot substitute for self', t => {
  const f = nativeFixture();
  f.ancestors.captain = structuredClone(f.input.self);
  delete f.input.self.thread.status;
  assert.deepEqual(check(t, f, missing).ownership.missing, ['captain']);
});

for (const [projectId, status] of [['other', 'completed'], ['other', 'running'], ['project', 'completed']]) {
  test('closed Commander listed in ' + projectId + ' while ' + status, t => {
    const f = nativeFixture();
    allProjects(f);
    f.commander.state = 'closed';
    delete f.ancestors.command;
    inventory(f, { ...native('command', 'vice').thread, projectId, status, settled: status === 'completed' });
    if (projectId === 'project') check(t, f, {});
    else assert.deepEqual(check(t, f, missing).ownership.missing, ['command']);
  });
}

test('Captain reads agree on an omitted or null parent', t => {
  const f = nativeFixture();
  f.ancestors.captain = structuredClone(f.input.self);
  delete f.input.self.thread.parentThreadId;
  check(t, f, {});
});

test('Captain reads disagree on a real parent', t => {
  const f = nativeFixture();
  f.ancestors.captain = native('captain', 'other');
  f.ancestors.parent = native('parent', null);
  f.ancestors.other = native('other', null);
  f.input.self.thread.parentThreadId = f.input.inventory.value.threads[0].parentThreadId = 'parent';
  assert.deepEqual(check(t, f, missing).ownership.missing, ['captain']);
});

test('a busy Vice Captain stays within strict ownership', t => {
  const f = fixture();
  Object.assign(f.ancestors.vice.thread, { status: 'running', settled: false });
  busy(t, f, 'vice', true);
});

test('a closed Commander still needs a recorded parent directly under the Captain', t => {
  const f = fixture();
  Object.assign(f.commander, { state: 'closed', parent: 'former' });
  delete f.ancestors.command;
  f.ancestors.former = native('former', 'vice');
  violation(t, f, 'former', 'coordinator is not a child of the Captain');
});

test('unusable ancestors names every required missing read', t => {
  const f = recordedFixture();
  inventory(f, native('child', 'parent').thread);
  for (const value of [undefined, null, []]) {
    f.input.ancestors = value;
    const evidence = check(t, f, { ...missing, ...pending }).ownership;
    assert.deepEqual(evidence.missing?.sort(), ['command', 'former', 'parent', 'vice', 'worker']);
  }
});
