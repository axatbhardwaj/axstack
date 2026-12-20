import { expect, test } from 'bun:test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

// The launch re-check sync: t3-runtime.md step 4 tells a parent to run these, in this order, on every return.
const root = `${import.meta.dir}/../..`;
const scripts = `${root}/skills/axstack/scripts`;
const runtimePath = `${root}/skills/axstack/references/t3-runtime.md`;
const MAIN_RUNTIME_BYTES = 5395; // t3-runtime.md on main 81daec77c; the sync adds no net prose.
// Read-only placement activation adds one pointer line to worker-placement.md.
const ACTIVATION_RUNTIME_BYTES = MAIN_RUNTIME_BYTES + 80;
const placementPath = `${root}/skills/axstack/references/worker-placement.md`;
const ACTIVE_PLACEMENT =
  "keep writers on their driver's host, because remote writers lack transfer proof.";
const SYNC = [['launch-check.js', 'compare'], ['launch-check.js', 'verify-cancel'], ['decision-record.js', 'record']];

// Synthetic ids in the captured T3 formats (see launch-check.test.js).
const SUFFIX = 'delegated-task:command%3Amcp%3Aparent-0001%3Adelegate-task%3Achild-0001';
const TASK = `node:${SUFFIX}`;
const THREAD = `thread:${SUFFIX}`;
const ENV = '00000000-0000-4000-8000-000000000001';
const LINK = `t3-thread://v2/${ENV}/${THREAD}`;
const RUN = (n) => `run:thread:${encodeURIComponent(THREAD)}:ordinal:${n}`;

const request = () => ({
  taskId: TASK, childThreadId: THREAD, parentWorktreePath: '/fixture/parent',
  environmentId: ENV, projectId: 'project-0001', runtimeMode: 'full-access',
  delegateArgs: {
    role: 'implementation', isolation: 'worktree',
    target: { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'high' } },
  },
});
const runRow = (n, status) => ({
  runId: RUN(n), ordinal: n, status, providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high',
});
const projection = () => ({
  task: {
    taskId: TASK, childThreadId: THREAD, link: LINK, status: 'running', workState: 'working', latestTerminalStatus: null,
    providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high',
    options: [{ id: 'thought_level', value: 'high' }],
  },
  thread: {
    thread: {
      threadId: THREAD, projectId: 'project-0001', link: LINK, status: 'running', latestRunId: RUN(2), activeRunId: RUN(2),
      runCount: 2, providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', worktreePath: '/fixture/child',
    },
    recentRuns: [runRow(2, 'running'), runRow(1, 'completed')],
  },
});
// The child launched into the wrong project.
const mismatched = () => {
  const p = projection();
  p.thread.thread.projectId = 'project-0002';
  return p;
};
// The read after task_cancel: every source shows the child stopped.
const stopped = () => {
  const p = mismatched();
  Object.assign(p.task, { status: 'cancelled', workState: 'result_available', latestTerminalStatus: 'cancelled' });
  Object.assign(p.thread.thread, { status: 'cancelled', activeRunId: null });
  p.thread.recentRuns[0].status = 'cancelled';
  return p;
};

function run(script, args) {
  const result = Bun.spawnSync([process.execPath, `${scripts}/${script}`, ...args], { stdout: 'pipe', stderr: 'pipe' });
  const output = result.stdout.toString();
  let report = null;
  try { report = JSON.parse(output); } catch { /* non-JSON output stays null */ }
  return { code: result.exitCode, report, error: result.stderr.toString() };
}

// Step 4 of the preflight list, up to the next section.
const stepFour = () => readFileSync(runtimePath, 'utf8').split('\n4. ')[1].split('\n## ')[0];

// The [script, mode] commands step 4 names in order; a bare mode belongs to the last named script.
function namedSync(text) {
  const steps = [];
  let script = null;
  for (const [, code] of text.matchAll(/`([^`]+)`/g)) {
    const [name, mode, ...rest] = code.split(' ');
    if (rest.length) continue;
    if (name.endsWith('.js')) {
      script = name;
      if (mode) steps.push([script, mode]);
    } else if (script && !mode && /^[a-z]+(-[a-z]+)+$/.test(name)) steps.push([script, name]);
  }
  return steps;
}

// Step 4 must order compare, then task_cancel, then verify-cancel, and record an open decision
// naming the task ID, so that a wrong launch never keeps running unnoticed.
function cancelsAndNamesTask(text) {
  const at = (needle) => text.indexOf(needle);
  const order = ['`launch-check.js compare`', '`task_cancel`', '`verify-cancel`', '`decision-record.js record`'].map(at);
  return order.every((i) => i >= 0) && order.every((i, k) => k === 0 || i > order[k - 1])
    && /`decision-record\.js record`[^.]*open[^.]*task ID/.test(text);
}

// The parent's side of the sync, run through the real CLIs: compare, and on a fail
// verify the cancellation the parent made and record an open decision naming the task.
function launchSync(dir, launched, afterCancel) {
  const file = (name, value) => {
    writeFileSync(`${dir}/${name}.json`, JSON.stringify(value));
    return `${dir}/${name}.json`;
  };
  const store = `${dir}/decisions.json`;
  const compared = run('launch-check.js', ['compare', '--request', file('request', request()),
    '--projection', file('launched', launched), '--json']);
  if (compared.code === 0) return { store, compared };
  const taskId = compared.report?.cancel?.taskId;
  const cancelled = run('launch-check.js', ['verify-cancel', '--projection', file('stopped', afterCancel),
    '--task', taskId, '--json']);
  const decision = {
    id: 'launch-mismatch-child-0001', state: 'open', summary: `Cancelled ${taskId} after a launch mismatch`,
    source: LINK, scope: 'launch-recheck', revision: 'first',
  };
  const recorded = run('decision-record.js', ['record', '--file', store,
    '--input', file('decision', { decisions: [decision] }), '--json']);
  return { store, compared, cancelled, recorded };
}

const tempDir = () => makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-launch-sync-`);

test('t3-runtime.md step 4 names compare, verify-cancel and record in order', () => {
  expect(namedSync(stepFour())).toEqual(SYNC);
  expect(stepFour()).toMatch(/`decision-record\.js record`[^.]*open[^.]*,\s+because\s+[^,.]+\./);
});

test('step 4 cancels a failed launch and names the task ID in the open decision', () => {
  const text = stepFour();
  expect(cancelsAndNamesTask(text)).toBe(true);
  // Regression evidence: each single deletion must make the check fail.
  for (const cut of ['`task_cancel`', 'task ID', '`verify-cancel`', '`launch-check.js compare`']) {
    expect([cut, cancelsAndNamesTask(text.replace(cut, ''))]).toEqual([cut, false]);
  }
});

test('the sync adds no net prose to t3-runtime.md', () => {
  expect(readFileSync(runtimePath).byteLength).toBeLessThanOrEqual(ACTIVATION_RUNTIME_BYTES);
});

test('runtime guidance activates read-only placement and keeps the driver checks', () => {
  const runtime = readFileSync(runtimePath, 'utf8');
  expect(runtime).toContain('read-only workers by [worker placement](worker-placement.md)');
  expect(runtime).toContain(ACTIVE_PLACEMENT);
  expect(runtime).not.toContain('pending rollout');
  expect(runtime).toContain('`axstack load --json`');
  expect(runtime).toContain('project availability');
  expect(runtime).toContain('Follow delegate `next` without polling.');
  expect(cancelsAndNamesTask(stepFour())).toBe(true);
});

const section = (text, heading) => text.split(`\n## ${heading}\n`)[1]?.split('\n## ')[0] ?? '';

test('placement guide drives activation with shipped scripts and existing T3 tools', () => {
  const guide = readFileSync(placementPath, 'utf8');
  expect(guide).toMatch(/^\*\*Active for eligible read-only workers\.\*\*/);
  expect(guide).not.toMatch(/inactive until rollout|keep unlinked/i);
  const procedure = section(guide, 'Driver procedure');
  const steps = ['orchestrator_capabilities', 'axstack dispatch', 't3_environment_links',
    't3_project_list', 't3_thread_list', 't3_thread_read', 'axstack fleet view --max-age 120',
    'axstack host check --json', 'axstack quota status --no-cache --json', 'oldestCheckedAt',
    'placement-session.js', '--cli', '"op":"rank"', '"op":"prepare"', '"op":"consume"',
    '`delegate_task`', 'launch-check.js compare-initial', 'launch-check.js compare-final'];
  const missing = [];
  let at = -1;
  for (const step of steps) {
    const next = procedure.indexOf(step, at + 1);
    if (next < 0) missing.push(step);
    else at = next;
  }
  expect(missing).toEqual([]);
  for (const phrase of ['remoteWriters: false', 'zero new submissions', 'exits',
    'mixed', 'Rollback', 'no new telemetry']) expect(guide).toContain(phrase);
  const named = [...guide.matchAll(/scripts\/([a-z-]+\.js)/g)].map(([, file]) => file);
  expect(named).toContain('placement-session.js');
  for (const file of new Set(named)) expect([file, existsSync(`${scripts}/${file}`)]).toEqual([file, true]);
  expect(guide).not.toMatch(/\/root\/|~\/\.local\/state|activation-driver|\.claude/);
});

test('week-one evidence example is compact aggregate counts without identities', () => {
  const week = section(readFileSync(placementPath, 'utf8'), 'Week-one measurement');
  const example = JSON.parse(week.split('```json\n')[1].split('\n```')[0]);
  expect(example.schema).toBe('axstack-placement-week/1');
  for (const key of ['window', 'eligible', 'placed', 'held', 'outcomes', 'duplicates',
    'clock', 'overlap', 'overheadSeconds', 'remoteWriters']) expect(example).toHaveProperty(key);
  expect(example.remoteWriters).toBe(0);
  const keys = [];
  const strings = [];
  const walk = (value) => {
    if (typeof value === 'string') strings.push(value);
    else if (value && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) { keys.push(key); walk(child); }
    }
  };
  walk(example);
  expect(keys.filter((key) => /environment|thread|project|host|account|email|path|link|url|task|model|repo/i.test(key))).toEqual([]);
  expect(strings.filter((text) => /:\/\/|^[~/]|\/[\w.-]+\/|@|[0-9a-f]{8}-[0-9a-f]{4}|^[0-9a-f]{40}$/i.test(text))).toEqual([]);
  for (const phrase of ['t3_thread_read', 'strict', 'unproven', 'no speedup']) expect(week).toContain(phrase);
});

test('a mismatched launch is cancelled, verified and left as an open decision naming the task', () => {
  expect(namedSync(stepFour())).toEqual(SYNC);
  const dir = tempDir();
  const { store, compared, cancelled, recorded } = launchSync(dir, mismatched(), stopped());

  expect(compared.code, compared.error).toBe(2);
  expect(compared.report.terms.find((row) => row.term === 'project')?.state).toBe('fail');
  expect(compared.report.cancel).toEqual({ taskId: TASK, threadId: THREAD });

  expect(cancelled.code, cancelled.error).toBe(0);
  expect(cancelled.report.terms.map((row) => row.state)).toEqual(['pass', 'pass']);

  expect(recorded.code, recorded.error).toBe(0);
  expect(recorded.report.added).toEqual(['launch-mismatch-child-0001']);

  const resumed = run('decision-record.js', ['resume', '--file', store, '--previous', `${dir}/previous.json`, '--json']);
  expect(resumed.code, resumed.error).toBe(0);
  expect(resumed.report.pending).toEqual([
    { id: 'launch-mismatch-child-0001', state: 'open', summary: `Cancelled ${TASK} after a launch mismatch` },
  ]);
  expect([compared, cancelled, recorded, resumed].map((step) => step.report.grantsAuthority)).toEqual([false, false, false, false]);
});

test('a matching launch records nothing', () => {
  expect(namedSync(stepFour())).toEqual(SYNC);
  const dir = tempDir();
  const result = launchSync(dir, projection(), null);
  expect(result.compared.code, result.compared.error).toBe(0);
  expect(result.compared.report.cancel).toBeNull();
  expect(result.cancelled).toBeUndefined();
  expect(existsSync(result.store)).toBe(false);
});
