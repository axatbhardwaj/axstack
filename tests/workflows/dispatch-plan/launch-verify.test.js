import { expect, test } from 'bun:test';
import { mkdirSync, symlinkSync } from 'node:fs';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { intakeFixture, NOW } from '../fleet-route-intake-fixture.js';
import { held, ioSetup } from './io-fixture.js';

// TIR-3: Coordinator --verify of a same-host Stream Driver launch against native reads.
const BASE = 'a'.repeat(40);
const ACCEPT = 'AXSTACK-ACCEPT stream-a driver-a';

function harness(strategy = 'worktree') {
  const f = ioSetup();
  const paths = Object.fromEntries(['repo', 'wt-a', 'wt-b'].map((name) => {
    mkdirSync(`${f.dir}/${name}`);
    return [name, `${f.dir}/${name}`];
  }));
  symlinkSync(paths['wt-a'], `${f.dir}/wt-a-link`);
  const checkout = strategy === 'root' ? paths.repo : paths['wt-a'];
  const lc = { expectedEnvironmentId: 'env-io', expectedThreadId: 'driver-a', expectedProjectId: 'project-axstack',
    expectedWorkspaceStrategy: strategy, expectedTitle: 'Stream A driver', expectedStreamKey: 'stream-a',
    expectedFirstRunId: 'run-1',
    ...(strategy === 'worktree' ? { expectedRepoRoot: paths.repo, expectedWorktreePath: paths['wt-a'],
      expectedBranch: 'feat/stream-a', expectedBaseRef: 'main', expectedBaseCommit: BASE } : {}),
    ...(strategy === 'existing_worktree' ? { expectedWorktreePath: paths['wt-a'] } : {}),
    ...(strategy === 'root' ? { expectedRepoRoot: paths.repo } : {}) };
  const selection = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] };
  const reads = { environmentId: 'env-io',
    thread: { threadId: 'driver-a', projectId: 'project-axstack', title: 'Stream A driver', providerInstanceId: 'claudeAgent',
      model: 'claude-opus-5-5', runtimeMode: 'full-access', branch: strategy === 'worktree' ? 'feat/stream-a' : 'main',
      worktreePath: strategy === 'root' ? null : `${f.dir}/wt-a-link`, latestRunId: 'run-1' },
    threadConfig: { environmentId: 'env-io', result: { threadId: 'driver-a', modelSelection: selection,
      runtimeMode: 'full-access', interactionMode: 'default' } },
    checkoutHead: { environmentId: 'env-io', worktreePath: checkout, headSha: BASE,
      symbolicBranch: strategy === 'worktree' ? 'feat/stream-a' : 'main' },
    recentRuns: [{ runId: 'run-1', ordinal: 1, status: 'completed', providerInstanceId: 'claudeAgent',
      model: 'claude-opus-5-5', executedModel: 'claude-opus-5-5', startedAt: '2026-12-01T00:00:00Z' }],
    firstRun: { runId: 'run-1', status: 'completed', finalResponse: `Scope and staffing checked.\n${ACCEPT}\n` },
    ...(strategy === 'root' ? { projectWorkspaceRoot: paths.repo } : {}) };
  const verify = (r = reads, l = lc, extra = []) => f.run('axstack-stream-driver', 'launch', ['--caller', 'coordinator',
    '--verify', f.save('reads', r), ...(l === null ? [] : ['--launch-context', f.save('launch-context', l)]), ...extra]);
  return { ...f, paths, lc, reads, verify };
}

function matched(result) {
  expect(result.status, `${result.error}${result.output}`).toBe(0);
  expect(result.output).toContain('MATCH');
}

function holds(result, code, state) {
  expect(result.status, result.output).toBe(2);
  expect(result.output).toContain(`${code}: ${state}`);
  expect(result.output).not.toContain('MATCH');
}

test.each(['worktree', 'existing_worktree', 'root'])('a complete %s Stream Driver launch matches', (strategy) => {
  matched(harness(strategy).verify());
});

test('a Stream Driver --verify without --launch-context holds', () => {
  const h = harness();
  held(h.verify(h.reads, null), 'launch-context-required');
});

test.each([
  ['a driver caller', (h) => h.run('axstack-stream-driver', 'launch', ['--caller', 'driver', '--verify', h.save('r', h.reads),
    '--launch-context', h.save('l', h.lc)])],
  ['a task kind', (h) => h.run('axstack-research-code', 'task', ['--caller', 'coordinator', '--verify', h.save('r', h.reads),
    '--launch-context', h.save('l', h.lc)])],
  ['a plan without --verify', (h) => h.run('axstack-stream-driver', 'launch', ['--caller', 'coordinator',
    '--launch-context', h.save('l', h.lc)])],
  ['a worktree context whose branch is its base ref', (h) => h.verify(h.reads, { ...h.lc, expectedBaseRef: 'feat/stream-a' })],
  ['a worktree context with a short base commit', (h) => h.verify(h.reads, { ...h.lc, expectedBaseCommit: 'abc123' })],
  ['an unknown workspace strategy', (h) => h.verify(h.reads, { ...h.lc, expectedWorkspaceStrategy: 'clone' })],
  ['an array workspace strategy', (h) => h.verify(h.reads, { ...h.lc, expectedWorkspaceStrategy: ['worktree'] })],
  ['a context missing its stream key', (h) => h.verify(h.reads, { ...h.lc, expectedStreamKey: undefined })],
])('--launch-context with %s is a usage error', (_, call) => {
  const result = call(harness());
  expect(result.status, `${result.error}${result.output}`).toBe(1);
  expect(result.output).toBe('');
});

const cases = [
  ['worktree', 'wrong environment', (r) => { r.environmentId = 'env-other'; }, 'environment', 'fail'],
  ['worktree', 'missing thread title', (r) => { delete r.thread.title; }, 'thread-title', 'unknown'],
  ['worktree', 'swapped Driver', (r) => {
    Object.assign(r.thread, { threadId: 'driver-b', title: 'Stream B driver' });
    r.threadConfig.result.threadId = 'driver-b';
    r.firstRun.finalResponse = 'AXSTACK-ACCEPT stream-b driver-b';
  }, 'thread-id', 'fail'],
  ['worktree', 'thread on another branch', (r) => { r.thread.branch = 'main'; }, 'workspace', 'fail'],
  ['worktree', 'thread in the repo root', (r, h) => { r.thread.worktreePath = h.paths.repo; }, 'workspace', 'fail'],
  ['worktree', 'unresolvable thread worktreePath', (r, h) => { r.thread.worktreePath = `${h.dir}/missing`; },
    'workspace', 'unknown'],
  ['worktree', 'unresolvable checkoutHead path', (r, h) => { r.checkoutHead.worktreePath = `${h.dir}/missing`; },
    'checkout-head', 'unknown'],
  ['worktree', 'swapped checkoutHead from a second worktree', (r, h) => { r.checkoutHead.worktreePath = h.paths['wt-b']; },
    'checkout-head', 'fail'],
  ['worktree', 'same-SHA branch switch', (r) => { r.checkoutHead.symbolicBranch = 'feat/other'; }, 'checkout-head', 'fail'],
  ['worktree', 'detached checkoutHead', (r) => { r.checkoutHead.symbolicBranch = null; }, 'checkout-head', 'fail'],
  ['worktree', 'moved HEAD', (r) => { r.checkoutHead.headSha = 'b'.repeat(40); }, 'checkout-head', 'fail'],
  ['worktree', 'checkoutHead from another host', (r) => { r.checkoutHead.environmentId = 'env-other'; }, 'checkout-head', 'fail'],
  ['worktree', 'missing checkoutHead', (r) => { delete r.checkoutHead; }, 'checkout-head', 'unknown'],
  ['existing_worktree', 'thread in another worktree', (r, h) => { r.thread.worktreePath = h.paths['wt-b']; }, 'workspace', 'fail'],
  ['root', 'null worktreePath with a bad projectWorkspaceRoot', (r, h) => { r.projectWorkspaceRoot = h.paths['wt-b']; },
    'workspace', 'fail'],
  ['root', 'missing projectWorkspaceRoot', (r) => { delete r.projectWorkspaceRoot; }, 'workspace', 'unknown'],
  ['root', 'a root thread with a worktree path', (r, h) => { r.thread.worktreePath = h.paths['wt-a']; }, 'workspace', 'fail'],
  ['worktree', 'configure read from another host', (r) => { r.threadConfig.environmentId = 'env-other'; }, 'thread-config', 'fail'],
  ['worktree', 'configure read of another thread', (r) => { r.threadConfig.result.threadId = 'driver-b'; }, 'thread-config', 'fail'],
  ['worktree', 'configured effort mismatch', (r) => { r.threadConfig.result.modelSelection.options[0].value = 'medium'; },
    'thread-config', 'fail'],
  ['worktree', 'missing configure read', (r) => { delete r.threadConfig; }, 'thread-config', 'unknown'],
  ['worktree', 'configured runtimeMode conflict', (r) => { r.threadConfig.result.runtimeMode = 'approval-required'; },
    'thread-config', 'fail'],
  ['worktree', 'executedModel conflict with matching threadConfig and ACCEPT',
    (r) => { r.recentRuns[0].executedModel = 'claude-sonnet-5-5'; }, 'run-binding', 'fail'],
  ['worktree', 'second-ordinal first run', (r) => { r.recentRuns[0].ordinal = 2; }, 'first-run', 'fail'],
  ['worktree', 'running first run', (r) => { r.recentRuns[0].status = 'running'; }, 'first-run', 'fail'],
  ['worktree', 'missing recentRuns', (r) => { delete r.recentRuns; }, 'first-run', 'unknown'],
  ['worktree', 'ACCEPT plus HANDBACK', (r) => { r.firstRun.finalResponse += 'AXSTACK-HANDBACK staffing'; }, 'accept', 'fail'],
  ['worktree', 'HANDBACK only', (r) => { r.firstRun.finalResponse = 'AXSTACK-HANDBACK staffing'; }, 'accept', 'fail'],
  ['worktree', 'two ACCEPT lines', (r) => { r.firstRun.finalResponse += `${ACCEPT}\n`; }, 'accept', 'fail'],
  ['worktree', 'inline ACCEPT', (r) => { r.firstRun.finalResponse = `I will ${ACCEPT} later.`; }, 'accept', 'fail'],
  ['worktree', 'ACCEPT for another stream', (r) => { r.firstRun.finalResponse = 'AXSTACK-ACCEPT stream-b driver-a'; },
    'accept', 'fail'],
  ['worktree', 'no decision yet', (r) => { r.firstRun.finalResponse = 'Checking scope.'; }, 'accept', 'unknown'],
  ['worktree', 'truncated firstRun', (r) => { r.firstRun.textTruncated = true; }, 'first-response', 'unknown'],
  ['worktree', 'firstRun of another run', (r) => { r.firstRun.runId = 'run-2'; }, 'first-response', 'fail'],
  ['worktree', 'missing first response', (r) => { delete r.firstRun; }, 'first-response', 'unknown'],
];

test.each(cases)('%s launch with %s holds', (strategy, _, change, code, state) => {
  const h = harness(strategy);
  const reads = structuredClone(h.reads);
  change(reads, h);
  holds(h.verify(reads), code, state);
});

test.each(['existing_worktree', 'root'])('SHA-only %s context needs an attached checkout at the pinned commit', (strategy) => {
  const h = harness(strategy);
  const lc = { ...h.lc, expectedBaseCommit: BASE };
  const reads = structuredClone(h.reads);
  matched(h.verify(reads, lc));
  reads.checkoutHead.symbolicBranch = null;
  holds(h.verify(reads, lc), 'checkout-head', 'fail');
  reads.checkoutHead.symbolicBranch = 'main';
  reads.checkoutHead.headSha = 'c'.repeat(40);
  holds(h.verify(reads, lc), 'checkout-head', 'fail');
  delete reads.checkoutHead;
  holds(h.verify(reads, lc), 'checkout-head', 'unknown');
});

test('a worktree context with an unresolvable repo root holds unknown, never MATCH', () => {
  const h = harness();
  holds(h.verify(h.reads, { ...h.lc, expectedRepoRoot: `${h.dir}/missing-repo` }), 'workspace', 'unknown');
});

test.each(['worktree', 'existing_worktree', 'root'])('an unresolvable expected %s path holds unknown', (strategy) => {
  const h = harness(strategy);
  const field = strategy === 'root' ? 'expectedRepoRoot' : 'expectedWorktreePath';
  holds(h.verify(h.reads, { ...h.lc, [field]: `${h.dir}/missing` }), 'workspace', 'unknown');
});

test('a branch-bound existing worktree fails a same-SHA branch switch', () => {
  const h = harness('existing_worktree');
  const reads = structuredClone(h.reads);
  reads.checkoutHead.symbolicBranch = 'feat/other';
  holds(h.verify(reads, { ...h.lc, expectedBranch: 'main' }), 'checkout-head', 'fail');
});

test('absent run bindings fall back to the thread and configure reads', () => {
  const h = harness();
  const reads = structuredClone(h.reads);
  for (const key of ['providerInstanceId', 'model', 'executedModel']) delete reads.recentRuns[0][key];
  const result = h.verify(reads);
  matched(result);
  expect(result.output).toContain('"absent":["providerInstanceId","model","executedModel"]');
  reads.threadConfig.result.modelSelection.model = 'claude-sonnet-5-5';
  holds(h.verify(reads), 'thread-config', 'fail');
});

// Full t3_thread_read items instead of a firstRun summary.
const item = (position, type, text, extra = {}) => ({ position, runId: 'run-1', type, status: 'completed',
  visibility: 'local', sourceThreadId: 'driver-a', createdBy: type === 'user_message' ? 'user' : 'agent', text,
  textTruncated: false, nextTextOffset: null, ...extra });
const checkpoint = (position) => item(position, 'checkpoint', null, { createdBy: null, creationSource: null });
const withItems = (h, items, hasMore = false) => {
  const reads = structuredClone(h.reads);
  delete reads.firstRun;
  return Object.assign(reads, { items, hasMore });
};

test('a complete final assistant_message item carries the ACCEPT', () => {
  const h = harness();
  matched(h.verify(withItems(h, [item(1, 'user_message', 'brief'), item(2, 'assistant_message', 'Reading scope.'),
    item(3, 'assistant_message', ACCEPT), item(4, 'assistant_message', 'other run', { runId: 'run-2' })])));
});

test('a native terminal checkpoint after the final outbound message still matches', () => {
  const h = harness();
  matched(h.verify(withItems(h, [item(10, 'assistant_message', ACCEPT), checkpoint(11)])));
  matched(h.verify(withItems(h, [item(10, 'assistant_message', ACCEPT, { senderThreadId: 'driver-a' })])));
});

test.each([
  ['a final user_message', [item(1, 'assistant_message', ACCEPT), item(2, 'user_message', ACCEPT)], false, 'fail'],
  ['an intermediate ACCEPT before a tool item', [item(1, 'assistant_message', ACCEPT), item(2, 'tool_call', 'git status')],
    false, 'fail'],
  ['a truncated final message', [item(1, 'assistant_message', ACCEPT, { textTruncated: true, nextTextOffset: 500 })],
    false, 'unknown'],
  ['a final message with unread text', [item(1, 'assistant_message', ACCEPT, { nextTextOffset: 10 })], false, 'unknown'],
  ['unread items', [item(1, 'assistant_message', ACCEPT)], true, 'unknown'],
  ['no item of the first run', [item(1, 'assistant_message', ACCEPT, { runId: 'run-2' })], false, 'unknown'],
  ['an inherited ACCEPT from another thread', [item(1, 'assistant_message', ACCEPT,
    { visibility: 'inherited', sourceThreadId: 'other-thread', senderThreadId: 'other-thread' })], false, 'fail'],
  ['an ACCEPT sourced from another thread', [item(1, 'assistant_message', ACCEPT, { sourceThreadId: 'other-thread' })],
    false, 'fail'],
  ['a non-local ACCEPT', [item(1, 'assistant_message', ACCEPT, { visibility: 'inherited' })], false, 'fail'],
  ['a user-authored assistant item', [item(1, 'assistant_message', ACCEPT, { createdBy: 'user' })], false, 'fail'],
  ['an omitted sourceThreadId', [item(1, 'assistant_message', ACCEPT, { sourceThreadId: undefined })], false, 'unknown'],
  ['an omitted visibility', [item(1, 'assistant_message', ACCEPT, { visibility: undefined })], false, 'unknown'],
  ['an omitted createdBy', [item(1, 'assistant_message', ACCEPT, { createdBy: undefined })], false, 'unknown'],
  ['all provenance omitted', [item(1, 'assistant_message', ACCEPT,
    { sourceThreadId: undefined, visibility: undefined, createdBy: undefined })], false, 'unknown'],
  ['an incomplete item with a foreign senderThreadId', [item(1, 'assistant_message', ACCEPT,
    { sourceThreadId: undefined, senderThreadId: 'other-thread' })], false, 'fail'],
  ['a complete item with a foreign senderThreadId', [item(1, 'assistant_message', ACCEPT,
    { senderThreadId: 'other-thread' })], false, 'fail'],
  ['a provisional ACCEPT followed by work and a checkpoint', [item(1, 'assistant_message', ACCEPT),
    item(2, 'tool_call', 'git status'), checkpoint(3)], false, 'fail'],
  ['an ACCEPT followed by a checkpoint and more work', [item(1, 'assistant_message', ACCEPT), checkpoint(2),
    item(3, 'tool_call', 'git status')], false, 'fail'],
])('items with %s hold first-response', (_, items, hasMore, state) => {
  const h = harness();
  holds(h.verify(withItems(h, items, hasMore)), 'first-response', state);
});

// PLC-1/PLC-3: same-host stream placement stays on the local launch path (no --recommendation).
test('a local launch context may carry an optional origin Coordinator', () => {
  const h = harness();
  matched(h.verify(h.reads, { ...h.lc, expectedOriginCoordinatorId: 'coord-1' }));
  const result = h.verify(h.reads, { ...h.lc, expectedOriginCoordinatorId: '' });
  expect(result.status, `${result.error}${result.output}`).toBe(1);
  expect(result.output).toBe('');
});

function stayPlan(launchKey, named) {
  const f = intakeFixture();
  Object.assign(f.input.intake, { purpose: 'stream-placement', coordinatorThreadId: 'origin-thread', streamKey: 'stream-a',
    launchKey, namedHost: named, ...(launchKey.startsWith('rotate:') ? { existingHost: named } : {}) });
  return planIntake(f.bind(), NOW);
}

test.each([
  ['named-local', 'stream:origin-thread:stream-a:g1', 'here', 'existing_worktree'],
  ['same-host root rotation', 'rotate:origin-thread:stream-a:g1:r2', 'personal-a', 'root'],
  ['same-host existing_worktree rotation', 'rotate:origin-thread:stream-a:g1:r2', 'personal-a', 'existing_worktree'],
])('a %s stream placement stays and its local launch verifies', (_, launchKey, named, strategy) => {
  expect(stayPlan(launchKey, named)).toMatchObject({ purpose: 'stream-placement', disposition: 'stay',
    reason: 'named-local' });
  matched(harness(strategy).verify());
});
