import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/launch-check.js`;
const TERMS = ['thread', 'environment', 'project', 'provider', 'model', 'effort', 'runtime-mode', 'isolation', 'reviewer-lab'];
// Synthetic ids in the captured T3 formats: task "node:<suffix>", thread "thread:<suffix>", run "run:thread:<id>:ordinal:<n>".
const SUFFIX = 'delegated-task:command%3Amcp%3Aparent-0001%3Adelegate-task%3Achild-0001';
const TASK = `node:${SUFFIX}`;
const THREAD = `thread:${SUFFIX}`;
const ENV = '00000000-0000-4000-8000-000000000001';
const OTHER_ENV = '00000000-0000-4000-8000-000000000002';
const RUN = (n) => `run:thread:${encodeURIComponent(THREAD)}:ordinal:${n}`;
const link = (env = ENV) => `[Synthetic child](t3-thread://v2/${env}/${THREAD})`;
const TERMINAL = ['completed', 'failed', 'cancelled', 'interrupted', 'rolled_back'];
const STOPPED = ['cancelled', 'interrupted'];

// Real-shaped baselines: dispatch delegateArgs, a task_status read and a wrapped t3_thread_read with two runs.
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
  requestedAt: `2026-12-18T0${n}:00:00.000Z`, startedAt: `2026-12-18T0${n}:00:01.000Z`,
  completedAt: TERMINAL.includes(status) ? `2026-12-18T0${n}:30:00.000Z` : null,
});
const taskRead = () => ({
  taskId: TASK, childThreadId: THREAD, link: link(), title: 'Synthetic child', status: 'running', workState: 'working',
  latestTerminalStatus: null, providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high',
  options: [{ id: 'thought_level', value: 'high' }, { id: 'fastMode', value: false }],
});
const threadRead = () => ({
  thread: {
    threadId: THREAD, projectId: 'project-0001', title: 'Synthetic child', link: link(), createdBy: 'agent', status: 'running',
    latestRunId: RUN(2), activeRunId: RUN(2), providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access',
    interactionMode: 'default', branch: 'feat/synthetic', worktreePath: '/fixture/child', parentThreadId: 'thread:parent-0001',
    runCount: 2, settled: false,
  },
  recentRuns: [runRow(2, 'running'), runRow(1, 'completed')],
  items: [], hasMore: false,
});
const wrap = (value) => ({ structuredContent: value, content: [], isError: false });
const projection = () => ({ task: taskRead(), thread: wrap(threadRead()) });
const read = (p) => p.thread.structuredContent;
const th = (p) => read(p).thread;
const latest = (p) => read(p).recentRuns[0];
// The same child after task_cancel: every source shows it stopped.
const stopped = () => {
  const p = projection();
  Object.assign(p.task, { status: 'cancelled', workState: 'result_available', latestTerminalStatus: 'cancelled' });
  Object.assign(th(p), { status: 'cancelled', activeRunId: null, settled: true });
  Object.assign(latest(p), { status: 'cancelled', completedAt: '2026-12-18T02:10:00.000Z' });
  return p;
};
const reviewer = (r, p) => {
  r.delegateArgs = { role: 'review', isolation: 'shared',
    target: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } } };
  th(p).worktreePath = '/fixture/parent';
  Object.assign(p.task, { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', executedModel: 'claude-opus-5-5',
    options: [{ id: 'effort', value: 'high' }, { id: 'fastMode', value: false }] });
  Object.assign(th(p), { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' });
  for (const row of read(p).recentRuns) Object.assign(row, { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', executedModel: 'claude-opus-5-5' });
};

function cli(args, files = {}) {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-launch-check-`);
  const paths = {};
  for (const [name, value] of Object.entries(files)) {
    paths[name] = `${dir}/${name}.json`;
    writeFileSync(paths[name], typeof value === 'string' ? value : JSON.stringify(value) ?? '');
  }
  const argv = args.map((arg) => arg.startsWith('@') ? paths[arg.slice(1)] : arg);
  const result = Bun.spawnSync(['bun', script, ...argv], { stdout: 'pipe', stderr: 'pipe' });
  const output = result.stdout.toString();
  let report = null;
  try { report = JSON.parse(output); } catch { /* non-JSON output stays null */ }
  return { code: result.exitCode, output, error: result.stderr.toString(), report };
}
const COMPARE_ARGS = ['compare', '--request', '@request', '--projection', '@projection', '--json'];
const CANCEL_ARGS = ['verify-cancel', '--projection', '@projection', '--task', TASK, '--json'];
const compare = (change = () => {}, extra = []) => {
  const r = request();
  const p = projection();
  change(r, p);
  return cli([...COMPARE_ARGS, ...extra], { request: r, projection: p });
};
const cancel = (change = () => {}, task = TASK) => {
  const p = stopped();
  change(p);
  return cli(['verify-cancel', '--projection', '@projection', '--task', task, '--json'], { projection: p });
};
const state = (report, term) => report.terms.find((row) => row.term === term)?.state;

test('a matching binding from the task and thread reads passes in fixed term order', () => {
  const { code, report } = compare();
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'launch-check', mode: 'compare', grantsAuthority: false, cancel: null });
  expect(report.terms.map((row) => row.term)).toEqual(TERMS);
  expect(report.terms.map((row) => row.state)).toEqual([...Array(8).fill('pass'), 'n/a']);
});

test.each(['gemini-helium', 'gemini-4-hydrogen'])('matches %s medium execution evidence', (model) => {
  const { code } = compare((r, p) => {
    r.delegateArgs.target.model = th(p).model = model;
    r.delegateArgs.target.options.thought_level = p.task.options[0].value = 'medium';
    for (const row of [p.task, latest(p)]) Object.assign(row, { model, executedModel: `${model}-medium` });
  });
  expect(code).toBe(0);
});

for (const [name, change, term] of [
  ['environment', (_, p) => { p.task.link = th(p).link = link(OTHER_ENV); }, 'environment'],
  ['task link environment', (_, p) => { p.task.link = link(OTHER_ENV); }, 'environment'],
  ['project', (_, p) => { th(p).projectId = 'project-0002'; }, 'project'],
  ['provider', (_, p) => { latest(p).providerInstanceId = 'codex'; }, 'provider'],
  ['model', (_, p) => { latest(p).executedModel = p.task.executedModel = 'gemini-4-hydrogen-high'; }, 'model'],
  ['effort swap in the executed model', (_, p) => { latest(p).executedModel = p.task.executedModel = 'gemini-4-neon-medium'; }, 'effort'],
  ['effort swap in the task options', (_, p) => { p.task.options[0].value = 'medium'; }, 'effort'],
  ['runtime mode', (_, p) => { th(p).runtimeMode = 'approval-required'; }, 'runtime-mode'],
  ['worktree on the parent checkout', (_, p) => { th(p).worktreePath = '/fixture/parent'; }, 'isolation'],
  ['null worktree for a worktree request', (_, p) => { th(p).worktreePath = null; }, 'isolation'],
  ['own worktree for a shared request', (r) => { r.delegateArgs.isolation = 'shared'; }, 'isolation'],
]) test(`a ${name} mismatch exits 2 with the exact task to cancel`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, term)).toBe('fail');
  expect(report.cancel).toEqual({ taskId: TASK, threadId: THREAD });
  expect(report.grantsAuthority).toBe(false);
});

for (const [name, change] of [
  ['a null executed model on the latest run even when the task copy is set', (_, p) => { latest(p).executedModel = null; }],
  ['an omitted executed model on the latest run', (_, p) => { delete latest(p).executedModel; }],
]) test(`${name} is unknown`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, 'model')).toBe('unknown');
  expect(report.cancel).toBeNull();
});

for (const [name, change] of [
  ['a newer run without an ordinal', (_, p) => { delete latest(p).ordinal; }],
  ['two runs sharing the latest ordinal', (_, p) => { read(p).recentRuns[1].ordinal = 2; }],
]) test(`${name} makes the run terms unknown`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, 'provider')).toBe('unknown');
  expect(state(report, 'model')).toBe('unknown');
});

test('the request file echoed as the projection cannot pass any term', () => {
  const r = request();
  const { code, report } = cli(['compare', '--request', '@request', '--projection', '@request', '--json'], { request: r });
  expect(code).toBe(2);
  expect(report.terms.some((row) => row.state === 'pass')).toBe(false);
});

test('a projection that carries requested fields fails the thread term', () => {
  const { code, report } = compare((r, p) => { p.task.delegateArgs = r.delegateArgs; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
});

for (const [name, change] of [
  ['a thread read of another thread', (_, p) => { th(p).threadId = 'thread:other-0001'; }],
  ['a task status for another child', (_, p) => { p.task.childThreadId = 'thread:other-0001'; }],
  ['a task status for another task', (_, p) => { p.task.taskId = 'node:other-0001'; }],
]) test(`${name} fails and leaves every binding term unknown`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
  for (const term of TERMS.slice(1, 8)) expect(state(report, term)).toBe('unknown');
});

for (const [writer, expected] of [['claude', 'fail'], ['claude-fable-5-2', 'fail'], ['openai', 'pass'], ['gpt-6.3-astra', 'pass']]) {
  test(`a Claude reviewer against writer lab ${writer} is ${expected}`, () => {
    const { code, report } = compare(reviewer, ['--writer-lab', writer]);
    expect(state(report, 'reviewer-lab')).toBe(expected);
    expect(code).toBe(expected === 'pass' ? 0 : 2);
  });
}

for (const [name, change, expected] of [
  ['an omitted child worktree for a shared request', (r, p) => { r.delegateArgs.isolation = 'shared'; delete th(p).worktreePath; }, 'unknown'],
  ['an omitted child worktree for a worktree request', (_, p) => { delete th(p).worktreePath; }, 'unknown'],
  ['an explicit null parent path with a distinct child worktree', (r) => { r.parentWorktreePath = null; }, 'pass'],
  ['an explicit null parent path and null child for a shared request', (r, p) => {
    r.delegateArgs.isolation = 'shared'; r.parentWorktreePath = null; th(p).worktreePath = null;
  }, 'pass'],
]) test(`isolation with ${name} is ${expected}`, () => {
  const { code, report } = compare(change);
  expect(state(report, 'isolation')).toBe(expected);
  expect(code).toBe(expected === 'pass' ? 0 : 2);
  expect(report.cancel).toBeNull();
});

test('verify-cancel passes when every source shows the task stopped', () => {
  const { code, report } = cancel();
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'launch-check', mode: 'verify-cancel', grantsAuthority: false });
  expect(report.terms.map((row) => [row.term, row.state])).toEqual([['thread', 'pass'], ['cancelled', 'pass']]);
});
test('verify-cancel passes when every source shows the task interrupted', () => {
  const { code } = cancel((p) => {
    p.task.status = p.task.latestTerminalStatus = th(p).status = latest(p).status = 'interrupted';
  });
  expect(code).toBe(0);
});
test('verify-cancel fails when the task status names another task', () => {
  const { code, report } = cancel(() => {}, 'node:other-0001');
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('fail');
});
test('verify-cancel fails when the thread read is of another child', () => {
  const { code, report } = cancel((p) => { th(p).threadId = 'thread:other-0001'; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
});
test('verify-cancel is unknown without a task status read', () => {
  const { code, report } = cancel((p) => { delete p.task; });
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).not.toBe('pass');
});

test('help documents flags and effects; invalid input exits 1', () => {
  const help = cli(['--help']);
  expect(help.code).toBe(0);
  for (const text of ['compare', 'verify-cancel', '--request', '--projection', '--writer-lab', '--task', '--json',
    'task_status', 't3_thread_read', 't3-thread://v2/', 'executedModel', 'latestRunId', 'activeRunId', 'runCount',
    'isError', 'No writes', 'never grants authority']) {
    expect(help.output).toContain(text);
  }
  expect(cli(['compare', '--request']).code).toBe(1);
  expect(cli(['bogus']).code).toBe(1);
  const nullTarget = request();
  nullTarget.delegateArgs.target = null;
  expect(cli(COMPARE_ARGS, { request: nullTarget, projection: projection() }).code).toBe(1);
  expect(cli(COMPARE_ARGS, { request: '{', projection: projection() }).code).toBe(1);
});

// ---- Round-2 findings and the recovery design, each pinned at the CLI.
test('verify-cancel fails with an interrupted older run and a newer active run', () => {
  const { code, report } = cancel((p) => {
    read(p).recentRuns[1].status = 'interrupted';
    Object.assign(latest(p), { status: 'running', completedAt: null });
    Object.assign(th(p), { status: 'running', activeRunId: RUN(2) });
  });
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('fail');
});
for (const [name, change] of [
  ['the task status running', (p) => { p.task.status = 'running'; }],
  ['no latest terminal status', (p) => { p.task.latestTerminalStatus = null; }],
  ['the work state working', (p) => { p.task.workState = 'working'; }],
  ['the work state waiting for children', (p) => { p.task.workState = 'waiting_for_children'; }],
  ['an active run pointer', (p) => { th(p).activeRunId = RUN(2); }],
  ['the latest run running', (p) => { latest(p).status = 'running'; }],
  ['the thread status running', (p) => { th(p).status = 'running'; }],
  ['an older run running', (p) => { read(p).recentRuns[1].status = 'running'; }],
  ['a completed task', (p) => {
    p.task.status = p.task.latestTerminalStatus = th(p).status = latest(p).status = 'completed';
  }],
]) test(`verify-cancel fails with ${name}`, () => {
  const { code, report } = cancel(change);
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('fail');
});

for (const [name, change] of [
  ['the thread pointing at a run missing from the window', (_, p) => { th(p).latestRunId = th(p).activeRunId = RUN(3); th(p).runCount = 3; }],
  ['a null active pointer beside a running latest run', (_, p) => { th(p).activeRunId = null; }],
  ['an active pointer at an older run', (_, p) => { th(p).activeRunId = RUN(1); }],
  ['a run count above the latest ordinal', (_, p) => { th(p).runCount = 3; }],
  ['a thread status that disagrees with the latest run', (_, p) => { th(p).status = 'completed'; }],
  ['a work state that disagrees with the latest run', (_, p) => { p.task.workState = 'result_available'; }],
  ['an older run that is still running', (_, p) => { read(p).recentRuns[1].status = 'running'; }],
]) test(`compare holds run terms unknown with ${name}`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, 'provider')).toBe('unknown');
  expect(state(report, 'model')).toBe('unknown');
  expect(report.cancel).toBeNull();
});

test('two effort aliases in the task options are malformed', () => {
  const { code, report } = compare((_, p) => { p.task.options.push({ id: 'reasoningEffort', value: 'medium' }); });
  expect(code).toBe(2);
  expect(state(report, 'effort')).toBe('unknown');
});
test('two effort aliases in the request options are malformed', () => {
  const { code, report } = compare((r) => { r.delegateArgs.target.options.effort = 'high'; });
  expect(code).toBe(2);
  expect(state(report, 'effort')).toBe('unknown');
});
const noEffort = (r, p) => {
  r.delegateArgs.target.options = {};
  p.task.options = [{ id: 'fastMode', value: false }];
  p.task.executedModel = 'gemini-4-neon';
  for (const row of read(p).recentRuns) row.executedModel = 'gemini-4-neon';
};
test('no requested and no observed effort is n/a', () => {
  const { code, report } = compare(noEffort);
  expect(state(report, 'effort')).toBe('n/a');
  expect(code).toBe(0);
});
test('an observed effort without a requested one cannot pass', () => {
  const { code, report } = compare((r) => { r.delegateArgs.target.options = {}; });
  expect(code).toBe(2);
  expect(state(report, 'effort')).toBe('unknown');
});
test('a model suffix effort mismatch fails with the cancel instruction when the task option is missing', () => {
  const { code, report } = compare((_, p) => {
    p.task.options = [{ id: 'fastMode', value: false }];
    p.task.executedModel = latest(p).executedModel = 'gemini-4-neon-medium';
  });
  expect(code).toBe(2);
  expect(state(report, 'effort')).toBe('fail');
  expect(report.cancel).toEqual({ taskId: TASK, threadId: THREAD });
});

test('an MCP error wrapper with matching content cannot pass', () => {
  for (const run of [compare, cancel]) {
    const { code, report } = run === compare
      ? compare((_, p) => { p.thread.isError = true; p.thread.content = [{ type: 'text', text: JSON.stringify(read(p)) }]; })
      : cancel((p) => { p.thread.isError = true; p.thread.content = [{ type: 'text', text: JSON.stringify(read(p)) }]; });
    expect(code).toBe(2);
    expect(report.terms.some((row) => row.state === 'pass' && row.term !== 'reviewer-lab')).toBe(false);
  }
});
test('text content that disagrees with structuredContent is unknown', () => {
  const { code, report } = compare((_, p) => {
    const other = threadRead();
    other.thread.projectId = 'project-0002';
    p.thread.content = [{ type: 'text', text: JSON.stringify(other) }];
  });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('unknown');
});
test('raw, structuredContent and text-content reads give identical output', () => {
  const base = compare();
  expect(base.code).toBe(0);
  const variants = [
    (_, p) => { p.thread = read(p); },
    (_, p) => { p.thread = { content: [{ type: 'text', text: JSON.stringify(read(p)) }] }; },
    (_, p) => { p.task = wrap(p.task); },
    (_, p) => { p.thread.content = [{ type: 'text', text: JSON.stringify(read(p)) }]; },
  ];
  for (const change of variants) expect(compare(change).output).toBe(base.output);
});

for (const [name, change] of [
  ['an undeclared key', (r) => { r.note = 'x'; }],
  ['an omitted parent worktree path', (r) => { delete r.parentWorktreePath; }],
  ['an undeclared delegateArgs key', (r) => { r.delegateArgs.title = 'x'; }],
]) test(`a request with ${name} is invalid input`, () => {
  expect(compare(change).code).toBe(1);
});

// ---- Round-3 findings.
const titled = (title, env) => `[${title}](t3-thread://v2/${env}/${THREAD})`;
test('a title mention of another environment cannot flip a correct link destination', () => {
  const { code, report } = compare((_, p) => {
    p.task.link = th(p).link = titled(`see t3-thread://v2/${OTHER_ENV}/${THREAD}`, ENV);
  });
  expect(state(report, 'environment')).toBe('pass');
  expect(code).toBe(0);
});
for (const source of ['task', 'thread']) {
  test(`a ${source} title mention of the requested environment cannot hide another destination`, () => {
    const { code, report } = compare((_, p) => {
      const spoof = titled(`see t3-thread://v2/${ENV}/${THREAD}`, OTHER_ENV);
      if (source === 'task') p.task.link = spoof;
      else th(p).link = spoof;
    });
    expect(code).toBe(2);
    expect(state(report, 'environment')).toBe('fail');
  });
}
for (const [name, value] of [
  ['a destination naming another thread', `[Synthetic child](t3-thread://v2/${ENV}/thread:other-0001)`],
  ['a trailing slash with no thread', `[Synthetic child](t3-thread://v2/${ENV}/)`],
  ['text after the destination', `[Synthetic child](t3-thread://v2/${ENV}/${THREAD}) extra`],
]) test(`a thread link with ${name} is unknown`, () => {
  const { code, report } = compare((_, p) => { th(p).link = value; });
  expect(code).toBe(2);
  expect(state(report, 'environment')).toBe('unknown');
});
test('a bare t3-thread link is read as its own destination', () => {
  const { code, report } = compare((_, p) => { p.task.link = `t3-thread://v2/${ENV}/${THREAD}`; });
  expect(state(report, 'environment')).toBe('pass');
  expect(code).toBe(0);
});

// A child whose latest run completed: the run, thread and task all show it.
const done = (_, p) => {
  Object.assign(latest(p), { status: 'completed', completedAt: '2026-12-18T02:30:00.000Z' });
  Object.assign(th(p), { status: 'completed', activeRunId: null });
  Object.assign(p.task, { status: 'completed', workState: 'result_available', latestTerminalStatus: 'completed' });
};
test('a completed child binding passes compare', () => {
  expect(compare(done).code).toBe(0);
});
test('a completed child still waiting for its children tolerates an active task status', () => {
  const { code } = compare((r, p) => { done(r, p); Object.assign(p.task, { workState: 'waiting_for_children', status: 'running' }); });
  expect(code).toBe(0);
});
for (const [name, change] of [
  ['a missing task status', (_, p) => { delete p.task.status; }],
  ['a malformed task status', (_, p) => { p.task.status = 'nonsense'; }],
  ['a terminal task status beside an active latest run', (_, p) => { p.task.status = 'completed'; }],
  ['an active task status beside a result-available work state', (r, p) => { done(r, p); p.task.status = 'running'; }],
]) test(`compare holds run terms unknown with ${name}`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, 'provider')).toBe('unknown');
  expect(state(report, 'model')).toBe('unknown');
});

for (const lab of ['toString', '__proto__', 'constructor', 'hasOwnProperty']) {
  test(`an inherited object key ${lab} is not a writer lab`, () => {
    const { code, error } = compare(reviewer, ['--writer-lab', lab]);
    expect(code).toBe(1);
    expect(error).toContain('unknown writer lab');
  });
}
test('help lists every allowed runtime mode and delegate role', () => {
  const help = cli(['--help']).output;
  for (const value of ['approval-required', 'auto-accept-edits', 'auto', 'full-access',
    'implementation', 'review', 'research', 'test', 'general', 'design']) expect(help).toMatch(new RegExp(`\\b${value}\\b`));
  expect(help).toContain('runtimeMode approval-required|auto-accept-edits|auto|full-access');
  expect(help).toContain('role implementation|review|research|test|general|design');
  expect(help).toContain('verify-cancel only');
});

// ---- Generic sweep: mutate every JSON path of the real-shaped baselines and judge each result by a declared domain table.
// Roles: compared (any change must be detected), checked (an invalid value must not exit 0), ignored (stdout stays identical),
// closed/open records (an undeclared key is invalid / ignored) and set lists (order is ignored; ids must stay unique).
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v) => typeof v === 'string' && v.length > 0;
const strOrNull = (v) => v === null || str(v);
const oneOf = (...values) => (v) => values.includes(v);
const never = () => false;
const C = { role: 'compared' };
const I = { role: 'ignored' };
const K = (valid) => ({ role: 'checked', valid });
const CLOSED = { role: 'closed', valid: never };
const OPEN = { role: 'open', valid: never };
const SET = (valid, ids = []) => ({ role: 'set', valid, ids });
const optionMember = (v) => record(v) && str(v.id) && (str(v.value) || typeof v.value === 'boolean');
const optionList = (v) => Array.isArray(v) && v.every(optionMember) && new Set(v.map((o) => o.id)).size === v.length;

const REQUEST_DOMAIN = {
  request: CLOSED, 'request.taskId': C, 'request.childThreadId': C, 'request.parentWorktreePath': K(strOrNull),
  'request.environmentId': C, 'request.projectId': C, 'request.runtimeMode': C, 'request.delegateArgs': CLOSED,
  'request.delegateArgs.role': K(oneOf('implementation', 'review', 'research', 'test', 'general', 'design')),
  'request.delegateArgs.isolation': C, 'request.delegateArgs.target': CLOSED,
  'request.delegateArgs.target.providerInstanceId': C, 'request.delegateArgs.target.model': C,
  'request.delegateArgs.target.options': { role: 'open', valid: (v) => record(v) && Object.values(v).every((x) => str(x) || typeof x === 'boolean') },
  'request.delegateArgs.target.options.thought_level': C,
};
const T = 'projection.thread';
const SC = `${T}.structuredContent`;
const wrapperDomain = {
  projection: CLOSED, [T]: OPEN, [`${T}.isError`]: K((v) => v === undefined || v === false),
  [`${T}.content`]: SET((v) => Array.isArray(v) && v.length === 0), [SC]: OPEN, [`${SC}.thread`]: OPEN,
  // A run window is valid while it still holds the latest run; older runs may fall out of it.
  [`${SC}.recentRuns`]: SET((v) => Array.isArray(v) && v.some((r) => record(r) && r.runId === RUN(2) && r.ordinal === 2), ['runId', 'ordinal']), [`${SC}.recentRuns[0]`]: OPEN, [`${SC}.recentRuns[1]`]: OPEN,
  [`${SC}.items`]: I, [`${SC}.hasMore`]: I, 'projection.task': OPEN,
};
const fieldsOf = (prefix, fields) => Object.fromEntries(Object.entries(fields).map(([key, entry]) => [`${prefix}.${key}`, entry]));
const COMPARE_DOMAIN = {
  ...REQUEST_DOMAIN, ...wrapperDomain,
  ...fieldsOf('projection.task', { taskId: C, childThreadId: C, link: C, title: I, status: C, workState: C, latestTerminalStatus: I,
    providerInstanceId: C, model: C, executedModel: C, options: SET(optionList, ['id']), 'options[0]': OPEN, 'options[0].id': K(str),
    'options[0].value': C, 'options[1]': OPEN, 'options[1].id': K(str), 'options[1].value': K((v) => str(v) || typeof v === 'boolean') }),
  ...fieldsOf(`${SC}.thread`, { threadId: C, projectId: C, title: I, link: C, createdBy: I, status: C, latestRunId: C, activeRunId: C,
    providerInstanceId: C, model: C, runtimeMode: C, interactionMode: I, branch: I, worktreePath: K(str), parentThreadId: I,
    runCount: C, settled: I }),
  ...fieldsOf(`${SC}.recentRuns[0]`, { runId: C, ordinal: C, status: C, providerInstanceId: C, model: C, executedModel: C,
    requestedAt: I, startedAt: I, completedAt: I }),
  ...fieldsOf(`${SC}.recentRuns[1]`, { runId: K(str), ordinal: K(oneOf(1)), status: K(oneOf(...TERMINAL)), providerInstanceId: I,
    model: I, executedModel: I, requestedAt: I, startedAt: I, completedAt: I }),
};
const CANCEL_DOMAIN = {
  ...wrapperDomain,
  ...fieldsOf('projection.task', { taskId: C, childThreadId: C, link: I, title: I, status: K(oneOf(...STOPPED)),
    workState: K(oneOf('result_available')), latestTerminalStatus: K(oneOf(...STOPPED)), providerInstanceId: I, model: I,
    executedModel: I, options: I }),
  ...fieldsOf(`${SC}.thread`, { threadId: C, projectId: I, title: I, link: I, createdBy: I, status: K(oneOf(...STOPPED)), latestRunId: C,
    activeRunId: K((v) => v === null), providerInstanceId: I, model: I, runtimeMode: I, interactionMode: I, branch: I, worktreePath: I,
    parentThreadId: I, runCount: C, settled: I }),
  ...fieldsOf(`${SC}.recentRuns[0]`, { runId: C, ordinal: C, status: K(oneOf(...STOPPED)), providerInstanceId: I, model: I,
    executedModel: I, requestedAt: I, startedAt: I, completedAt: I }),
  ...fieldsOf(`${SC}.recentRuns[1]`, { runId: K(str), ordinal: K(oneOf(1)), status: K(oneOf(...TERMINAL)), providerInstanceId: I,
    model: I, executedModel: I, requestedAt: I, startedAt: I, completedAt: I }),
};

const canonical = (v) => JSON.stringify(v, (_, x) => record(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x);
const label = (keys) => keys.reduce((out, key) => typeof key === 'number' ? `${out}[${key}]` : out ? `${out}.${key}` : key, '');
// Every path of the documents, stopping below ignored subtrees.
function* walk(value, keys, domain) {
  yield keys;
  if (domain[label(keys)]?.role === 'ignored') return;
  if (Array.isArray(value)) for (const [i, item] of value.entries()) yield* walk(item, [...keys, i], domain);
  else if (record(value)) for (const [key, item] of Object.entries(value)) yield* walk(item, [...keys, key], domain);
}
const getAt = (doc, keys) => keys.reduce((value, key) => value?.[key], doc);
function setAt(doc, keys, value) {
  const copy = structuredClone(doc);
  const parent = getAt(copy, keys.slice(0, -1));
  const last = keys.at(-1);
  if (value === undefined && Array.isArray(parent)) parent.splice(last, 1);
  else if (value === undefined) delete parent[last];
  else parent[last] = value;
  return copy;
}
// Each mutation: [name, mutated docs, path whose domain judges it, the value it now holds, kind].
function* mutationsAt(docs, keys) {
  const value = getAt(docs, keys);
  const replacements = [['delete', undefined], ['null', null], ['zero', 0], ['true', true], ['empty string', ''],
    ['nonsense string', 'nonsense-zz'], ['empty list', []], ['empty object', {}]];
  if (typeof value === 'boolean') replacements.push(['flip', !value]);
  const inList = Array.isArray(getAt(docs, keys.slice(0, -1)));
  for (const [name, next] of replacements) {
    const mutated = setAt(docs, keys, next);
    // Removing a list member is judged by the list's own domain.
    if (inList && next === undefined) yield [name, mutated, keys.slice(0, -1), getAt(mutated, keys.slice(0, -1)), 'replace'];
    else yield [name, mutated, keys, next, 'replace'];
  }
  if (record(value)) {
    yield ['shuffle keys', setAt(docs, keys, Object.fromEntries(Object.entries(value).reverse())), keys, value, 'shuffle'];
    yield ['inject key', setAt(docs, keys, { ...value, zzUndeclared: 'x' }), keys, value, 'inject key'];
  }
  if (Array.isArray(value)) {
    yield ['reverse', setAt(docs, keys, [...value].reverse()), keys, value, 'reverse'];
    yield ['inject empty member', setAt(docs, keys, [...value, {}]), keys, value, 'inject member'];
    yield ['inject junk member', setAt(docs, keys, [...value, 'junk']), keys, value, 'inject member'];
    if (record(value[0]) && record(value[1])) {
      for (const [key, scalar] of Object.entries(value[0])) {
        if (record(scalar) || Array.isArray(scalar)) continue;
        yield [`copy ${key} from [0] to [1]`, setAt(docs, [...keys, 1, key], scalar), [...keys, 1, key], scalar, `copy ${key}`];
      }
    }
  }
}
function expectation(domain, docs, mutated, judged, next, kind) {
  if (canonical(mutated) === canonical(docs)) return 'identical';
  const list = domain[label(judged.slice(0, -2))];
  if (kind.startsWith('copy ') && list?.ids?.includes(judged.at(-1))) return 'nonzero';
  // A path at or below an ignored subtree never changes the output.
  if (judged.some((_, i) => domain[label(judged.slice(0, i + 1))]?.role === 'ignored')) return 'identical';
  const entry = domain[label(judged)];
  if (kind === 'shuffle' || kind === 'reverse' && entry.role === 'set') return 'identical';
  if (kind === 'inject key') return entry.role === 'open' ? 'identical' : 'nonzero';
  if (kind === 'inject member' || entry.role === 'compared') return 'nonzero';
  return entry.valid(next) ? 'any' : 'nonzero';
}
const files = (docs, names) => Object.fromEntries(names.map((name) => [name, docs[name] === undefined ? '' : docs[name]]));

for (const [mode, args, base, domain] of [
  ['compare', COMPARE_ARGS, () => ({ request: request(), projection: projection() }), COMPARE_DOMAIN],
  ['verify-cancel', CANCEL_ARGS, () => ({ projection: stopped() }), CANCEL_DOMAIN],
]) {
  const docs = base();
  const names = Object.keys(docs);
  const baseline = cli(args, files(docs, names));
  test(`${mode} sweep baseline passes and every path is declared`, () => {
    expect(baseline.code).toBe(0);
    const paths = Object.keys(docs).flatMap((name) => [...walk(docs[name], [name], domain)].map(label));
    expect(paths.filter((path) => !domain[path])).toEqual([]);
    expect(Object.keys(domain).filter((path) => !paths.includes(path))).toEqual([]);
  });
  for (const keys of Object.keys(docs).flatMap((name) => [...walk(docs[name], [name], domain)])) {
    if (!domain[label(keys)]) continue;
    test(`${mode} sweep: ${label(keys)}`, () => {
      const wrong = [];
      for (const [name, mutated, judged, next, kind] of mutationsAt(docs, keys)) {
        const want = expectation(domain, docs, mutated, judged, next, kind);
        const got = cli(args, files(mutated, names));
        if (want === 'identical' && (got.code !== baseline.code || got.output !== baseline.output)) wrong.push(`${name}: stdout changed`);
        if (want === 'nonzero' && got.code === 0) wrong.push(`${name}: exited 0`);
        if (![0, 1, 2].includes(got.code)) wrong.push(`${name}: exit ${got.code}`);
      }
      expect(wrong).toEqual([]);
    }, 60000);
  }
}

test('packaged help documents read-only remote receipt modes', () => {
  const { code, output } = cli(['--help']);
  expect(code).toBe(0);
  for (const mode of ['compare-initial', 'compare-final',
    'verify-remote-cancel']) expect(output).toContain(mode);
  expect(output).toContain('No writes, network, T3 calls,');
  expect(output).toContain('subprocesses or scratch files.');
});
