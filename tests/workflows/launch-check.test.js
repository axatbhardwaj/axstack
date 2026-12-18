import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/launch-check.js`;
const TERMS = ['thread', 'environment', 'project', 'provider', 'model', 'effort', 'runtime-mode', 'isolation', 'reviewer-lab'];
const TASK = 'command:mcp:task-0001:delegate-task:child-0001';

const request = () => ({
  taskId: TASK, childThreadId: 'child-thread-0001', parentWorktreePath: '/fixture/parent',
  environmentId: 'env-io', projectId: 'project-1', runtimeMode: 'full-access',
  delegateArgs: {
    role: 'implementation', isolation: 'worktree',
    target: { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'high' } },
  },
});
const projection = () => ({
  thread: {
    threadId: 'child-thread-0001', environmentId: 'env-io', projectId: 'project-1', parentThreadId: 'parent-thread-0001',
    runtimeMode: 'full-access', worktreePath: '/fixture/child', latestRunId: 'run-1',
    modelSelection: { instanceId: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'high' }] },
  },
  recentRuns: [{ runId: 'run-1', status: 'running', executedModel: 'gemini-4-neon-high' }],
});
const reviewer = (req, proj) => {
  req.delegateArgs = { role: 'review', isolation: 'shared',
    target: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } } };
  proj.thread.worktreePath = null;
  proj.thread.modelSelection = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] };
  proj.recentRuns[0].executedModel = 'claude-opus-5-5';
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

test('a matching binding from the child projection passes in fixed term order', () => {
  const { code, report } = compare();
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'launch-check', mode: 'compare', grantsAuthority: false, cancel: null });
  expect(report.terms.map((row) => row.term)).toEqual(TERMS);
  expect(report.terms.map((row) => row.state)).toEqual([...Array(8).fill('pass'), 'n/a']);
  expect(state(report, 'thread')).toBe('pass');
});

test('an MCP structuredContent wrapper is read as the projection', () => {
  const req = request();
  const { code } = run(['compare', '--request', '@request', '--projection', '@projection', '--json'],
    { request: req, projection: { structuredContent: projection() } });
  expect(code).toBe(0);
});

for (const [name, change, term] of [
  ['environment', (_, p) => { p.thread.environmentId = 'env-iobox'; }, 'environment'],
  ['project', (_, p) => { p.thread.projectId = 'project-2'; }, 'project'],
  ['provider', (_, p) => { p.recentRuns[0].providerInstanceId = 'codex'; }, 'provider'],
  ['model', (_, p) => { p.recentRuns[0].executedModel = 'gemini-4-hydrogen-high'; }, 'model'],
  ['effort swap', (_, p) => { p.recentRuns[0].executedModel = 'gemini-4-neon-medium'; }, 'effort'],
  ['runtime mode', (_, p) => { p.thread.runtimeMode = 'approval-required'; }, 'runtime-mode'],
  ['worktree on the parent checkout', (_, p) => { p.thread.worktreePath = '/fixture/parent'; }, 'isolation'],
  ['null worktree for a worktree request', (_, p) => { p.thread.worktreePath = null; }, 'isolation'],
  ['own worktree for a shared request', (r) => { r.delegateArgs.isolation = 'shared'; }, 'isolation'],
]) test(`a ${name} mismatch exits 2 with the exact task to cancel`, () => {
  const { code, report } = compare(change);
  expect(code).toBe(2);
  expect(state(report, term)).toBe('fail');
  expect(report.cancel).toEqual({ taskId: TASK, threadId: 'child-thread-0001' });
  expect(report.grantsAuthority).toBe(false);
});

test('the requested model echoed in thread selection without an executed model is unknown', () => {
  const { code, report } = compare((_, p) => { delete p.recentRuns[0].executedModel; });
  expect(code).toBe(2);
  expect(state(report, 'model')).toBe('unknown');
  expect(report.cancel).toBeNull();
});

test('a null executed model on the run is unknown, never a pass', () => {
  const { code, report } = compare((_, p) => { p.recentRuns[0].executedModel = null; });
  expect(code).toBe(2);
  expect(state(report, 'model')).toBe('unknown');
});

test('the request file echoed as the projection cannot pass any term', () => {
  const req = request();
  const { code, report } = run(['compare', '--request', '@request', '--projection', '@request', '--json'], { request: req });
  expect(code).toBe(2);
  expect(report.terms.some((row) => row.state === 'pass')).toBe(false);
});

test('a projection that carries requested fields fails the thread term', () => {
  const { code, report } = compare((r, p) => { p.delegateArgs = r.delegateArgs; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
});

test('a projection of another thread fails and leaves every binding term unknown', () => {
  const { code, report } = compare((_, p) => { p.thread.threadId = 'other-thread'; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('fail');
  for (const term of TERMS.slice(1, 8)) expect(state(report, term)).toBe('unknown');
});

test('a projection missing its own thread id is unknown', () => {
  const { code, report } = compare((_, p) => { delete p.thread.threadId; });
  expect(code).toBe(2);
  expect(state(report, 'thread')).toBe('unknown');
  expect(state(report, 'model')).toBe('unknown');
});

test('a projection missing the environment is unknown', () => {
  const { code, report } = compare((_, p) => { delete p.thread.environmentId; });
  expect(code).toBe(2);
  expect(state(report, 'environment')).toBe('unknown');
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
    p.recentRuns[0].executedModel = 'gpt-6.3-astra';
  }, ['--writer-lab', 'openai', '--writer-lab', 'google']);
  expect(code).toBe(2);
  expect(state(report, 'reviewer-lab')).toBe('fail');
});

const cancelled = (status, link = (p) => { p.recentRuns[0].taskId = TASK; }) => {
  const proj = projection();
  proj.recentRuns[0].status = status;
  link(proj);
  return run(['verify-cancel', '--projection', '@projection', '--task', TASK, '--json'], { projection: proj });
};
for (const status of ['cancelled', 'interrupted']) test(`verify-cancel passes on a ${status} run`, () => {
  const { code, report } = cancelled(status);
  expect(code).toBe(0);
  expect(report).toMatchObject({ schemaVersion: 1, tool: 'launch-check', mode: 'verify-cancel', grantsAuthority: false });
  expect(report.terms.map((row) => [row.term, row.state])).toEqual([['thread', 'pass'], ['cancelled', 'pass']]);
});
for (const status of ['running', 'completed']) test(`verify-cancel fails on a ${status} run`, () => {
  const { code, report } = cancelled(status);
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('fail');
});
test('verify-cancel links the task through the delegated thread id', () => {
  const { code } = cancelled('cancelled', (p) => { p.thread.threadId = `delegated-task:${encodeURIComponent(TASK)}`; });
  expect(code).toBe(0);
});
test('verify-cancel is unknown when the projection does not name the task', () => {
  const { code, report } = cancelled('cancelled', () => {});
  expect(code).toBe(2);
  expect(state(report, 'cancelled')).toBe('unknown');
});

test('help documents flags and effects; invalid input exits 1', () => {
  const help = run(['--help']);
  expect(help.code).toBe(0);
  for (const text of ['compare', 'verify-cancel', '--request', '--projection', '--writer-lab', '--task', '--json',
    'executedModel', 'No writes', 'never grants authority']) expect(help.output).toContain(text);
  expect(run(['compare', '--request']).code).toBe(1);
  expect(run(['bogus']).code).toBe(1);
  const nullTarget = request();
  nullTarget.delegateArgs.target = null;
  expect(run(['compare', '--request', '@request', '--projection', '@projection'], { request: nullTarget, projection: projection() }).code).toBe(1);
  expect(run(['compare', '--request', '@request', '--projection', '@projection'], { request: '{', projection: projection() }).code).toBe(1);
});
