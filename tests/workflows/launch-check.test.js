import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/launch-check.js`;
const TERMS = ['thread', 'environment', 'project', 'provider', 'model', 'effort', 'runtime-mode', 'isolation', 'reviewer-lab'];
// Synthetic ids in the captured T3 formats: task "node:<suffix>", thread "thread:<suffix>".
const SUFFIX = 'delegated-task:command%3Amcp%3Aparent-0001%3Adelegate-task%3Achild-0001';
const TASK = `node:${SUFFIX}`;
const THREAD = `thread:${SUFFIX}`;
const ENV = '00000000-0000-4000-8000-000000000001';
const link = (env = ENV, thread = THREAD) => `[Synthetic child](t3-thread://v2/${env}/${thread})`;

const request = () => ({
  taskId: TASK, childThreadId: THREAD, parentWorktreePath: '/fixture/parent',
  environmentId: ENV, projectId: 'project-0001', runtimeMode: 'full-access',
  delegateArgs: {
    role: 'implementation', isolation: 'worktree',
    target: { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'high' } },
  },
});
// The parent saves task_status(taskId) as task and t3_thread_read(childThreadId) as thread.
const projection = () => ({
  task: {
    taskId: TASK, childThreadId: THREAD, link: link(), status: 'running', workState: 'working', latestTerminalStatus: null,
    providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high',
    options: [{ id: 'thought_level', value: 'high' }],
  },
  thread: {
    thread: {
      threadId: THREAD, projectId: 'project-0001', link: link(), providerInstanceId: 'antigravity', model: 'gemini-4-neon',
      runtimeMode: 'full-access', interactionMode: 'default', branch: 'feat/synthetic',
      worktreePath: '/fixture/child', parentThreadId: 'thread:parent-0001',
    },
    recentRuns: [{ runId: `run:${THREAD}:ordinal:1`, ordinal: 1, status: 'running',
      providerInstanceId: 'antigravity', model: 'gemini-4-neon', executedModel: 'gemini-4-neon-high' }],
  },
});
const latest = (p) => p.thread.recentRuns[0];
const reviewer = (req, proj) => {
  req.delegateArgs = { role: 'review', isolation: 'shared',
    target: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } } };
  proj.thread.thread.worktreePath = '/fixture/parent';
  proj.task.options = [{ id: 'effort', value: 'high' }, { id: 'fastMode', value: false }];
  Object.assign(latest(proj), { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', executedModel: 'claude-opus-5-5' });
};

function run(args, files = {}) {
  const dir = makeTempDir(`${process.env.AXSTACK_TEST_TMP_ROOT ?? process.env.TMPDIR ?? '/tmp'}/axstack-launch-check-`);
  const paths = {};
  for (const [name, value] of Object.entries(files)) {
    paths[name] = `${dir}/${name}.json`;
    writeFileSync(paths[name], typeof value === 'string' ? value : JSON.stringify(value));
  }
  const argv = args.map((arg) => arg.startsWith('@') ? paths[arg.slice(1)] : arg);
  const result = Bun.spawnSync(['bun', script, ...argv], { stdout: 'pipe', stderr: 'pipe' });
  const output = result.stdout.toString();
  let report = null;
  try { report = JSON.parse(output); } catch { /* non-JSON output stays null */ }
  return { code: result.exitCode, output, error: result.stderr.toString(), report };
}
const compare = (change = () => {}, extra = []) => {
  const req = request();
  const proj = projection();
  change(req, proj);
  return run(['compare', '--request', '@request', '--projection', '@projection', ...extra, '--json'],
    { request: req, projection: proj });
};
const state = (report, term) => report.terms.find((row) => row.term === term)?.state;

test('a matching binding from the task and thread reads passes in fixed term order', () => {
  const { code, report } = compare();
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'launch-check', mode: 'compare', grantsAuthority: false, cancel: null });
  expect(report.terms.map((row) => row.term)).toEqual(TERMS);
  expect(report.terms.map((row) => row.state)).toEqual([...Array(8).fill('pass'), 'n/a']);
});

test('MCP structuredContent wrappers around both reads are unwrapped', () => {
  const proj = projection();
  const { code } = run(['compare', '--request', '@request', '--projection', '@projection', '--json'],
    { request: request(), projection: { task: { structuredContent: proj.task }, thread: { structuredContent: proj.thread } } });
  expect(code).toBe(0);
});

for (const [name, change, term] of [
  ['environment', (_, p) => { p.thread.thread.link = link('00000000-0000-4000-8000-000000000002'); p.task.link = p.thread.thread.link; }, 'environment'],
  ['task and thread link environment', (_, p) => { p.task.link = link('00000000-0000-4000-8000-000000000002'); }, 'environment'],
  ['project', (_, p) => { p.thread.thread.projectId = 'project-0002'; }, 'project'],
  ['provider', (_, p) => { latest(p).providerInstanceId = 'codex'; }, 'provider'],
  ['model', (_, p) => { latest(p).executedModel = 'gemini-4-hydrogen-high'; }, 'model'],
  ['effort swap in the executed model', (_, p) => { latest(p).executedModel = 'gemini-4-neon-medium'; }, 'effort'],
  ['effort swap in the task options', (_, p) => { p.task.options = [{ id: 'thought_level', value: 'medium' }]; latest(p).executedModel = 'gemini-4-neon'; }, 'effort'],
  ['runtime mode', (_, p) => { p.thread.thread.runtimeMode = 'approval-required'; }, 'runtime-mode'],
  ['worktree on the parent checkout', (_, p) => { p.thread.thread.worktreePath = '/fixture/parent'; }, 'isolation'],
  ['null worktree for a worktree request', (_, p) => { p.thread.thread.worktreePath = null; }, 'isolation'],
  ['own worktree for a shared request', (r) => { r.delegateArgs.isolation = 'shared'; }, 'isolation'],
]) test(`a ${name} mismatch exits 2 with the exact task to cancel`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, term)).toBe('fail');
  expect(report.cancel).toEqual({ taskId: TASK, threadId: THREAD });
  expect(report.grantsAuthority).toBe(false);
});

test('a null executed model at launch time is unknown, never a pass', () => {
  const { code, report } = compare((_, p) => { latest(p).executedModel = null; p.task.executedModel = null; });
  expect(code).toBe(2);
  expect(state(report, 'model')).toBe('unknown');
  expect(report.cancel).toBeNull();
});

test('a null executed model on the latest run is unknown even when the task copy is set', () => {
  const { code, report } = compare((_, p) => { latest(p).executedModel = null; });
  expect(code).toBe(2);
  expect(state(report, 'model')).toBe('unknown');
});

test('an omitted executed model on the latest run is unknown', () => {
  const { code, report } = compare((_, p) => { delete latest(p).executedModel; });
  expect(code).toBe(2);
  expect(state(report, 'model')).toBe('unknown');
});

for (const [name, extra] of [
  ['a newer run without an ordinal', { runId: 'run:newer', status: 'running', providerInstanceId: 'codex', executedModel: 'gpt-6.3-astra' }],
  ['two runs sharing the latest ordinal', { runId: 'run:twin', ordinal: 1, status: 'running', providerInstanceId: 'codex', executedModel: 'gpt-6.3-astra' }],
]) test(`${name} makes the latest run ambiguous and its terms unknown`, () => {
  const { code, report } = compare((_, p) => { p.thread.recentRuns.unshift(extra); });
  expect(code).toBe(2);
  expect(state(report, 'provider')).toBe('unknown');
  expect(state(report, 'model')).toBe('unknown');
});

for (const [name, change, expected] of [
  ['omitted child worktree for a shared request', (r, p) => { r.delegateArgs.isolation = 'shared'; delete p.thread.thread.worktreePath; }, 'unknown'],
  ['omitted child worktree for a worktree request', (_, p) => { delete p.thread.thread.worktreePath; }, 'unknown'],
  ['omitted parent path for a shared request', (r, p) => { r.delegateArgs.isolation = 'shared'; delete r.parentWorktreePath; p.thread.thread.worktreePath = null; }, 'unknown'],
  ['explicit null parent path with a distinct child worktree', (r) => { r.parentWorktreePath = null; }, 'pass'],
  ['explicit null parent path and null child for a shared request', (r, p) => { r.delegateArgs.isolation = 'shared'; r.parentWorktreePath = null; p.thread.thread.worktreePath = null; }, 'pass'],
]) test(`isolation with an ${name} is ${expected}`, () => {
  const { code, report } = compare(change);
  expect(state(report, 'isolation')).toBe(expected);
  expect(code).toBe(expected === 'pass' ? 0 : 2);
  expect(report.cancel).toBeNull();
});

test('effort comes from the task options, never from the request', () => {
  const { code, report } = compare((_, p) => { p.task.options = []; latest(p).executedModel = 'gemini-4-neon'; });
  expect(code).toBe(2);
  expect(state(report, 'effort')).toBe('unknown');
});

test('a thread link without a v2 environment segment is unknown', () => {
  const { code, report } = compare((_, p) => { p.thread.thread.link = '[Synthetic child](not-a-link)'; });
  expect(code).toBe(2);
  expect(state(report, 'environment')).toBe('unknown');
});

test('the request file echoed as the projection cannot pass any term', () => {
  const req = request();
  const { code, report } = run(['compare', '--request', '@request', '--projection', '@request', '--json'], { request: req });
  expect(code).toBe(2);
  expect(report.terms.some((row) => row.state === 'pass')).toBe(false);
});

test('a projection that carries requested fields fails the thread term', () => {
  const { code, report } = compare((r, p) => { p.task.delegateArgs = r.delegateArgs; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
});

for (const [name, change] of [
  ['a thread read of another thread', (_, p) => { p.thread.thread.threadId = 'thread:other-0001'; }],
  ['a task status for another child', (_, p) => { p.task.childThreadId = 'thread:other-0001'; }],
  ['a task status for another task', (_, p) => { p.task.taskId = 'node:other-0001'; }],
]) test(`${name} fails and leaves every binding term unknown`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
  for (const term of TERMS.slice(1, 8)) expect(state(report, term)).toBe('unknown');
});

test('a thread read missing its own thread id is unknown', () => {
  const { code, report } = compare((_, p) => { delete p.thread.thread.threadId; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('unknown');
  expect(state(report, 'model')).toBe('unknown');
});

for (const [writer, expected] of [['claude', 'fail'], ['claude-fable-5-2', 'fail'], ['openai', 'pass'], ['gpt-6.3-astra', 'pass']]) {
  test(`a Claude reviewer against writer lab ${writer} is ${expected}`, () => {
    const { code, report } = compare(reviewer, ['--writer-lab', writer]);
    expect(state(report, 'reviewer-lab')).toBe(expected);
    expect(code).toBe(expected === 'pass' ? 0 : 2);
  });
}

test('the reviewer lab uses the executed model, not the requested one', () => {
  const { code, report } = compare((r, p) => {
    reviewer(r, p);
    latest(p).executedModel = 'gpt-6.3-astra';
  }, ['--writer-lab', 'openai', '--writer-lab', 'google']);
  expect(code).toBe(2);
  expect(state(report, 'reviewer-lab')).toBe('fail');
});

const cancel = (change = () => {}, task = TASK) => {
  const proj = projection();
  change(proj);
  return run(['verify-cancel', '--projection', '@projection', '--task', task, '--json'], { projection: proj });
};
for (const [name, change] of [
  ['task status cancelled', (p) => { p.task.status = 'cancelled'; }],
  ['latest terminal status interrupted', (p) => { p.task.latestTerminalStatus = 'interrupted'; }],
  ['latest run cancelled', (p) => { latest(p).status = 'cancelled'; }],
]) test(`verify-cancel passes on ${name}`, () => {
  const { code, report } = cancel(change);
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'launch-check', mode: 'verify-cancel', grantsAuthority: false });
  expect(report.terms.map((row) => [row.term, row.state])).toEqual([['thread', 'pass'], ['cancelled', 'pass']]);
});
for (const status of ['running', 'completed']) test(`verify-cancel fails on a ${status} task`, () => {
  const { code, report } = cancel((p) => { p.task.status = latest(p).status = status; p.task.latestTerminalStatus = status === 'completed' ? status : null; });
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('fail');
});
test('verify-cancel fails when the task status names another task', () => {
  const { code, report } = cancel((p) => { p.task.status = 'cancelled'; }, 'node:other-0001');
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('fail');
});
test('verify-cancel fails when the thread read is of another child', () => {
  const { code, report } = cancel((p) => { p.task.status = 'cancelled'; p.thread.thread.threadId = 'thread:other-0001'; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
});
test('verify-cancel is unknown without a task status read', () => {
  const { code, report } = cancel((p) => { latest(p).status = 'cancelled'; delete p.task; });
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('unknown');
});

test('help documents flags and effects; invalid input exits 1', () => {
  const help = run(['--help']);
  expect(help.code).toBe(0);
  for (const text of ['compare', 'verify-cancel', '--request', '--projection', '--writer-lab', '--task', '--json',
    'task_status', 't3_thread_read', 't3-thread://v2/', 'executedModel', 'No writes', 'never grants authority']) {
    expect(help.output).toContain(text);
  }
  expect(run(['compare', '--request']).code).toBe(1);
  expect(run(['bogus']).code).toBe(1);
  const nullTarget = request();
  nullTarget.delegateArgs.target = null;
  expect(run(['compare', '--request', '@request', '--projection', '@projection'], { request: nullTarget, projection: projection() }).code).toBe(1);
  expect(run(['compare', '--request', '@request', '--projection', '@projection'], { request: '{', projection: projection() }).code).toBe(1);
});
