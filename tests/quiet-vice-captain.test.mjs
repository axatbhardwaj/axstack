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

function fixture() {
  const lane = { v: 3, schedule: 'schedule', captain: 'captain', project: 'project', everyMs: 1800000, retired: null };
  const thread = { ...native('captain', null).thread, status: 'running', settled: false, activeRunId: 'current' };
  const commander = { pr, threadId: 'command', taskId: 'launch', head, base: 'main', round: 2, state: 'idle' };
  const ancestors = { command: native('command', 'captain') };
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
  return { input, ancestors, commander, fields, record };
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
  return Object.fromEntries(report.terms.map(term => [term.id, term.evidence]));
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
  check(t, f, wrong);
});

for (const [field, value] of [['head', 'b'.repeat(40)], ['taskId', 'other']]) {
  test('job on Commander thread with another ' + field + ' invalidates assignments', t => {
    const f = fixture();
    job(f, { [field]: value });
    check(t, f, invalid);
  });
}

test('job outside the Commander children fails ownership', t => {
  const f = fixture();
  job(f, { threadId: 'worker', taskId: 'new' });
  f.ancestors.worker = native('worker', 'captain');
  check(t, f, { ...wrong, ...pending });
});

test('archived idle Commander requires a full pass', t => {
  const f = fixture();
  f.ancestors.command.thread.archived = true;
  check(t, f, { 'lane-idle': 'fail' });
});

test('missing Commander readback leaves ownership unknown', t => {
  const f = fixture();
  delete f.ancestors.command;
  check(t, f, missing);
});

test('Commander readback in another project leaves ownership unknown', t => {
  const f = fixture();
  f.input.inventory.args = { allProjects: true, includeSubagents: true };
  delete f.input.inventory.value.projectId;
  f.ancestors.command.thread.projectId = 'elsewhere';
  check(t, f, missing);
});
