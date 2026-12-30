import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

function busy(t, f, id, strict, extra = {}) {
  const report = check(t, f, { 'lane-idle': 'fail', ...extra });
  assert.equal(report['lane-idle'].reason, 'busy lane members');
  assert.deepEqual(report['lane-idle'].active, [id]);
  assert.equal(report.ownership.strict, strict);
}

for (const [listed, read] of [['running', 'completed'], ['completed', 'waiting'], ['waiting', 'running']]) {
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
