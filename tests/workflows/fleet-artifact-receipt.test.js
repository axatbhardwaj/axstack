import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { recommend } from '../../skills/axstack/scripts/fleet-route.js';
import { inspectFleetReceipt } from '../../skills/axstack/scripts/fleet-receipt.js';
import { NOW } from './fleet-route-fixture.js';
import { configuration } from './dispatch-plan/fixtures.js';
import { article, configuredArtifact } from './fleet-artifact-fixture.js';
import { configuredBrainstorm, seats } from './fleet-brainstorm-fixture.js';
import { reportSeats } from './fleet-report-matrix-fixture.js';

function artifactReceipt(f) {
  const { providerInstanceId, model, options } = f.input.request;
  const candidate = 'c'.repeat(64);
  const artifactPath = `${f.scope.artifactRoot}/article.html`;
  const report = f.scope.evidenceRoot + (['axstack-auditor', 'axstack-auditor-sol'].includes(f.scope.roleId)
    ? '/audit.md' : '/report.md');
  const marker = `AXSTACK-DONE key=article:review:a1 head=${candidate} report=${report}`;
  const attempt = { key: 'article:review:a1', title: 'Reviewer: article:review:a1',
    clientRequestId: 'article-review', candidate, base: null,
    origin: { environmentId: f.scope.environmentId, threadId: 'driver', taskId: 'task' } };
  const read = (tool, args, value) => ({ tool, args, value, environmentId: f.scope.environmentId,
    observedAt: NOW, evidence: 'saved://native' });
  const task = { taskId: 'task', childThreadId: 'child', childRunId: 'run', status: 'completed',
    latestTerminalStatus: 'completed', latestTerminalRunId: 'run', latestTerminalSummary: marker,
    workState: 'result_available', hasPendingChildRuns: false, hasPendingQuestion: false, pendingApproval: null,
    providerInstanceId, model, options: Object.entries(options).map(([id, value]) => ({ id, value })) };
  const recommendation = recommend(f.input, NOW);
  const recommendationJSON = JSON.stringify(recommendation);
  const receipt = { schemaVersion: 1, attempt, recommendationJSON, configDigest: f.input.configDigest,
    requested: { target: { environmentId: f.scope.environmentId, projectId: f.scope.projectId,
      providerInstanceId, model, options: task.options },
    runtimeMode: 'full-access', isolation: 'shared' }, submission: task,
    status: read('task_status', { taskId: 'task' }, task),
    thread: read('t3_thread_read', { threadId: 'child' }, { thread: { threadId: 'child', title: attempt.title,
      projectId: f.scope.projectId, latestRunId: 'run', activeRunId: null, status: 'completed',
      providerInstanceId, model, runtimeMode: 'full-access', pendingRequestCount: 0,
      worktreePath: null }, recentRuns: [{ runId: 'run', ordinal: 1, status: 'completed' }],
    items: [{ runId: 'run', createdBy: 'agent', text: marker }] }),
    terminal: read('t3_thread_wait', { threadId: 'child', runId: 'run' },
      { threadId: 'child', runId: 'run', status: 'completed', timedOut: false }),
    questions: read('t3_pending_request', { action: 'list', threadId: 'child' }, { requests: [] }),
    artifactScope: structuredClone(f.scope),
    artifact: { path: artifactPath, sha256: candidate,
      readback: { path: artifactPath, sha256: candidate, evidence: 'saved://artifact-hash-readback' } },
    evidence: { hostId: 'personal-a', environmentId: f.scope.environmentId, path: report } };
  return { receipt, expected: { attempt, recommendation, recommendationJSON, now: NOW } };
}

test('article review receipt binds SHA-256 bytes and owned paths without a fake Git candidate', () => {
  const f = article();
  f.scope.roleId = 'axstack-explainer-review';
  const { receipt, expected } = artifactReceipt(f);
  const terms = inspectFleetReceipt(receipt, expected);
  expect(terms.filter((t) => t.state !== 'pass')).toEqual([]);
});

test.each([
  ['fake Git base', (r) => { r.attempt.base = 'a'.repeat(40); }],
  ['changed bytes', (r) => { r.artifact.sha256 = 'd'.repeat(64); }],
  ['consistent but unreviewed bytes', (r) => { r.artifact.sha256 = 'd'.repeat(64); r.artifact.readback.sha256 = r.artifact.sha256; }],
  ['missing byte readback', (r) => { delete r.artifact.readback; }],
  ['different readback', (r) => { r.artifact.readback.sha256 = 'd'.repeat(64); }],
  ['unowned artifact', (r) => { r.artifact.path = '/root/.t3/scratch/other/article.html'; }],
  ['unowned report', (r) => { r.evidence.path = '/root/.t3/scratch/other/report.md'; }],
  ['changed ownership', (r) => { r.artifactScope.artifactRoot += '/different'; }],
  ['worktree request', (r) => { r.requested.isolation = 'worktree'; }],
  ['unrelated checkout', (r) => { r.thread.value.thread.worktreePath = '/repo'; }],
])('article review receipt holds on %s after a valid control', (_, change) => {
  const f = article();
  const { receipt, expected } = artifactReceipt(f);
  expect(inspectFleetReceipt(receipt, expected).every((t) => t.state === 'pass')).toBe(true);
  change(receipt);
  expect(inspectFleetReceipt(receipt, expected).some((t) => t.state !== 'pass')).toBe(true);
});

test('dispatch-plan verifies an article native receipt and holds changed bytes', () => {
  const f = article();
  const planResult = f.run();
  expect(planResult.status, planResult.error).toBe(0);
  const plan = JSON.parse(planResult.output);
  const { receipt, expected } = artifactReceipt(f);
  const readback = { ...configuration(), environmentId: f.scope.environmentId, projectId: f.scope.projectId,
    fleetBinding: plan.fleetBinding, artifactScope: f.scope, isolation: 'shared',
    fleetAttempt: expected.attempt, fleetReceipt: receipt };
  expect(f.run(f.scope.roleId, 'task', readback).output).toContain('MATCH');
  receipt.artifact.sha256 = 'd'.repeat(64);
  const held = f.run(f.scope.roleId, 'task', readback);
  expect(held.status).toBe(2);
  expect(held.output).toContain('receipt-artifact-bytes: fail');
});


test('article report ownership holds even when both terminal markers match its path', () => {
  const { receipt, expected } = artifactReceipt(article());
  expect(inspectFleetReceipt(receipt, expected).every((t) => t.state === 'pass')).toBe(true);
  const old = receipt.evidence.path;
  receipt.evidence.path = '/other/report.md';
  receipt.status.value.latestTerminalSummary = receipt.status.value.latestTerminalSummary.replace(old, receipt.evidence.path);
  receipt.thread.value.items[0].text = receipt.thread.value.items[0].text.replace(old, receipt.evidence.path);
  const terms = inspectFleetReceipt(receipt, expected);
  expect(terms.filter((t) => t.state !== 'pass').map((t) => t.code)).toEqual(['receipt-artifact-scope']);
});

test('article receipt rejects checkout metadata independently of shared worktreePath', () => {
  const { receipt, expected } = artifactReceipt(article());
  expect(inspectFleetReceipt(receipt, expected).every((t) => t.state === 'pass')).toBe(true);
  receipt.checkout = { path: '/repo' };
  expect(inspectFleetReceipt(receipt, expected).filter((t) => t.state !== 'pass').map((t) => t.code))
    .toEqual(['receipt-isolation']);
});

function inheritedArtifactReceipt() {
  const pair = artifactReceipt(article());
  const { receipt: r, expected: e } = pair;
  e.recommendation.selected.versions = { t3: '0.1.5' };
  const parent = { threadId: e.attempt.origin.threadId, projectId: r.thread.value.thread.projectId,
    worktreePath: `${r.artifactScope.workspaceRoot}/parent-scratch` };
  r.parent = { tool: 't3_thread_read', environmentId: e.attempt.origin.environmentId,
    args: { threadId: parent.threadId }, observedAt: NOW, evidence: 'saved://parent', value: { thread: parent } };
  Object.assign(r.thread.value.thread, { parentThreadId: parent.threadId,
    relationshipToParent: 'subagent', worktreePath: parent.worktreePath });
  r.status.value.summary = r.status.value.latestTerminalSummary;
  r.status.value.latestTerminalSummary = null;
  return pair;
}

test('native local shared artifact inherits parent scratch and deduplicated terminal summary', () => {
  const { receipt, expected } = inheritedArtifactReceipt();
  expect(inspectFleetReceipt(receipt, expected).filter((t) => t.state !== 'pass')).toEqual([]);
});

test.each([
  ['missing parent', (r) => { delete r.parent; }],
  ['wrong parent tool', (r) => { r.parent.tool = 't3_project_read'; }],
  ['wrong parent arguments', (r) => { r.parent.args.threadId = 'other'; }],
  ['wrong parent environment', (r) => { r.parent.environmentId = 'other'; }],
  ['wrong parent identity', (r) => { r.parent.value.thread.threadId = 'other'; }],
  ['wrong parent project', (r) => { r.parent.value.thread.projectId = 'other'; }],
  ['wrong child parent', (r) => { r.thread.value.thread.parentThreadId = 'other'; }],
  ['wrong child relationship', (r) => { r.thread.value.thread.relationshipToParent = 'fork'; }],
  ['wrong shared path', (r) => { r.thread.value.thread.worktreePath += '/other'; }],
  ['path outside workspace', (r) => { r.thread.value.thread.worktreePath = r.parent.value.thread.worktreePath = '/other'; }],
  ['future parent read', (r) => { r.parent.observedAt = NOW + 1; }],
  ['missing parent evidence', (r) => { delete r.parent.evidence; }],
  ['stale summary run', (r) => { r.status.value.childRunId = 'older'; }],
  ['stale terminal run', (r) => { r.status.value.latestTerminalRunId = 'older'; }],
  ['conflicting terminal summary', (r) => { r.status.value.latestTerminalSummary = 'conflict'; }],
  ['different summary bytes', (r) => { r.status.value.summary = `different\n${r.status.value.summary}`; }],
  ['missing summary', (r) => { delete r.status.value.summary; }],
  ['unverified T3 version', (_r, e) => { e.recommendation.selected.versions.t3 = '0.1.6'; }],
])('native artifact receipt holds on %s', (name, change) => {
  const { receipt, expected } = inheritedArtifactReceipt();
  expect(inspectFleetReceipt(receipt, expected).every((t) => t.state === 'pass')).toBe(true);
  change(receipt, expected);
  const failed = inspectFleetReceipt(receipt, expected).filter((t) => t.state !== 'pass').map((t) => t.code);
  const summary = ['receipt-marker', 'receipt-host-path'];
  const codes = name === 'unverified T3 version' ? [...summary, 'receipt-isolation']
    : name === 'stale terminal run' ? ['receipt-run', ...summary]
    : ['stale summary run', 'conflicting terminal summary', 'different summary bytes', 'missing summary'].includes(name)
      ? summary : ['receipt-isolation'];
  expect(failed).toEqual(codes);
});

const failedCodes = (r, e) => inspectFleetReceipt(r, e).filter((t) => t.state !== 'pass').map((t) => t.code);

test('engineering receipts cannot borrow the artifact summary fallback', () => {
  const { receipt: r, expected: e } = inheritedArtifactReceipt();
  delete e.recommendation.request.scope;
  e.recommendation.request.repositoryId = 'github.com/example/repo';
  r.thread.value.thread.worktreePath = null;
  r.attempt.title = r.thread.value.thread.title = 'Worker: engineering';
  const old = r.attempt.candidate;
  r.attempt.candidate = 'c'.repeat(40);
  r.status.value.summary = r.status.value.summary.replace(old, r.attempt.candidate);
  r.thread.value.items[0].text = r.status.value.summary;
  r.status.value.latestTerminalSummary = r.status.value.summary;
  expect(failedCodes(r, e)).toEqual([]);
  r.status.value.latestTerminalSummary = null;
  expect(failedCodes(r, e)).toEqual(['receipt-marker', 'receipt-host-path']);
});

test.each(['version', 'remote'])('artifact summary independently rejects %s', (boundary) => {
  const { receipt: r, expected: e } = inheritedArtifactReceipt();
  r.thread.value.thread.worktreePath = null;
  expect(failedCodes(r, e)).toEqual([]);
  if (boundary === 'version') e.recommendation.selected.versions.t3 = '0.1.6';
  else e.recommendation.originEnvironmentId = 'other-origin';
  // Remote receipt identity also holds; check this guard's own terms independently.
  expect(inspectFleetReceipt(r, e).filter((t) => ['receipt-marker', 'receipt-host-path'].includes(t.code))
    .map((t) => t.state)).toEqual(['fail', 'fail']);
});

test.each(['version', 'remote', 'forged parent pair'])('inherited artifact path independently rejects %s', (boundary) => {
  const { receipt: r, expected: e } = inheritedArtifactReceipt();
  r.status.value.latestTerminalSummary = r.status.value.summary;
  expect(failedCodes(r, e)).toEqual([]);
  if (boundary === 'version') e.recommendation.selected.versions.t3 = '0.1.6';
  else if (boundary === 'remote') e.recommendation.originEnvironmentId = 'other-origin';
  else r.parent.value.thread.threadId = r.thread.value.thread.parentThreadId = 'other';
  expect(inspectFleetReceipt(r, e).find((t) => t.code === 'receipt-isolation').state).toBe('fail');
});

// Candidate and applicable judge outputs are report bytes, never Git candidates.
test.each(seats)(
  'No-project brainstorm selector/plan/receipt round trip: %s', (...seat) => {
    const f = configuredBrainstorm(seat);
    const role = seat[0];
    const result = f.run();
    expect(result.status, result.error).toBe(0);
    const plan = JSON.parse(result.output);
    const { receipt, expected } = artifactReceipt(f);
    const readback = { thread: { threadId: 'child', providerInstanceId: seat[1], model: seat[2], options: plan.target.options, runtimeMode: 'full-access' },
      environmentId: f.scope.environmentId, projectId: f.scope.projectId,
      fleetBinding: plan.fleetBinding, artifactScope: f.scope, isolation: 'shared',
      fleetAttempt: expected.attempt, fleetReceipt: receipt };
    expect(f.run(role, 'task', readback).output).toContain('MATCH');
    receipt.artifact.sha256 = 'd'.repeat(64);
    const held = f.run(role, 'task', readback);
    expect(held.status).toBe(2);
    expect(held.output).toContain('receipt-artifact-bytes: fail');
  });

test.each(reportSeats)('report-only %s configured selector/plan/receipt: %s', (workflow, seat) => {
  const f = configuredArtifact(seat, workflow);
  const result = f.run();
  expect(result.status, result.error).toBe(0);
  const plan = JSON.parse(result.output);
  expect(plan.target.model).toBe(seat[2]);
  expect(plan.target.providerInstanceId).toBe(seat[1]);
  expect(plan.target.options).toEqual([{ id: seat[3], value: seat[4] }]);
  const { receipt, expected } = artifactReceipt(f);
  const readback = { thread: { threadId: 'child', providerInstanceId: seat[1], model: seat[2], options: plan.target.options, runtimeMode: 'full-access' },
    environmentId: f.scope.environmentId, projectId: f.scope.projectId,
    fleetBinding: plan.fleetBinding, artifactScope: f.scope, isolation: 'shared',
    fleetAttempt: expected.attempt, fleetReceipt: receipt };
  expect(f.run(seat[0], 'task', readback).output).toContain('MATCH');
  receipt.artifact.sha256 = 'd'.repeat(64);
  const held = f.run(seat[0], 'task', readback);
  expect(held.status).toBe(2);
  expect(held.output).toContain('receipt-artifact-bytes: fail');
});

// T3 v0.1.5 subagentThreadTitle clips persisted child titles, not task identity.
function titleReceipt(title) {
  const pair = artifactReceipt(article());
  pair.expected.recommendation.selected.versions = { t3: '0.1.5' };
  pair.receipt.attempt.title = title;
  pair.receipt.thread.value.thread.title = title;
  return pair;
}
const titleState = (r, e) => inspectFleetReceipt(r, e).find((t) => t.code === 'receipt-title').state;

test.each([
  ['boundary72', 'x'.repeat(72), 'x'.repeat(72)],
  ['boundary73', 'x'.repeat(73), `${'x'.repeat(69)}...`],
  ['native auditor', 'Subagent: brainstorm-canary-389680b4:axstack-auditor-sol:inherited-audit:a1',
    'Subagent: brainstorm-canary-389680b4:axstack-auditor-sol:inherited-au...'],
  ['UTF16', `${'x'.repeat(67)}😀${'y'.repeat(5)}`, `${'x'.repeat(67)}😀...`],
])('local artifact title follows exact native projection: %s', (_, requested, native) => {
  const { receipt: r, expected: e } = titleReceipt(requested);
  expect(failedCodes(r, e)).toEqual([]);
  r.thread.value.thread.title = native;
  expect(failedCodes(r, e)).toEqual([]);
  r.thread.value.thread.title = `${native.slice(0, -1)}!`;
  expect(failedCodes(r, e)).toEqual(['receipt-title']);
});

test.each(['version', 'remote', 'engineering', 'prefix', 'ellipsis', 'short title', 'whitespace'])(
  'native title compatibility rejects %s independently', (boundary) => {
    const { receipt: r, expected: e } = titleReceipt('x'.repeat(73));
    expect(failedCodes(r, e)).toEqual([]);
    r.thread.value.thread.title = `${'x'.repeat(69)}...`;
    expect(failedCodes(r, e)).toEqual([]);
    if (boundary === 'version') e.recommendation.selected.versions.t3 = '0.1.6';
    if (boundary === 'remote') e.recommendation.originEnvironmentId = 'other';
    if (boundary === 'engineering') delete e.recommendation.request.scope;
    if (boundary === 'prefix') r.thread.value.thread.title = `${'x'.repeat(68)}...`;
    if (boundary === 'ellipsis') r.thread.value.thread.title = `${'x'.repeat(69)}…`;
    if (boundary === 'short title') r.attempt.title = 'x'.repeat(72);
    if (boundary === 'whitespace') r.attempt.title += ' ';
    expect(titleState(r, e)).toBe('fail');
  });

test('projected title never substitutes for exact child identity', () => {
  const { receipt: r, expected: e } = titleReceipt('x'.repeat(73));
  r.thread.value.thread.title = `${'x'.repeat(69)}...`;
  expect(failedCodes(r, e)).toEqual([]);
  r.thread.value.thread.threadId = 'other';
  expect(failedCodes(r, e)).toEqual(['receipt-destination']);
});

// FLV-1.2: failover verification binds the selected T3 version to the native destination and pool.
const parity = (r, e) => inspectFleetReceipt(r, e).find((t) => t.code === 'receipt-version-parity')?.state;
function failoverTitleReceipt(change = {}) {
  const pair = titleReceipt('x'.repeat(73));
  pair.receipt.thread.value.thread.title = `${'x'.repeat(69)}...`;
  Object.assign(pair.expected, { serverVersion: '0.1.5', poolServerVersion: '0.1.5', evaluatedAt: NOW }, change);
  return pair;
}

test('a failover receipt on matching destination and pool versions keeps the 0.1.5 projection', () => {
  const { receipt: r, expected: e } = failoverTitleReceipt();
  expect(parity(r, e)).toBe('pass');
  expect(failedCodes(r, e)).toEqual([]);
});

test.each([
  ['native destination', { serverVersion: '0.1.13' }],
  ['pool', { poolServerVersion: '0.1.13' }],
])('a failover receipt whose %s version differs fails parity and loses the projection', (_, change) => {
  const { receipt: r, expected: e } = failoverTitleReceipt(change);
  expect(parity(r, e)).toBe('fail');
  expect(failedCodes(r, e)).toEqual(['receipt-title', 'receipt-version-parity']);
});

test('a failover receipt without a selected T3 version holds unknown', () => {
  const { receipt: r, expected: e } = failoverTitleReceipt();
  delete e.recommendation.selected.versions.t3;
  expect(parity(r, e)).toBe('unknown');
});

test('receipts without an expected server version keep their terms unchanged', () => {
  const { receipt: r, expected: e } = titleReceipt('x'.repeat(73));
  expect(parity(r, e)).toBeUndefined();
});

test('failover receipt reads must follow the recommendation evaluation', () => {
  const { receipt: r, expected: e } = failoverTitleReceipt({ evaluatedAt: NOW + 1 });
  expect(failedCodes(r, e)).toEqual(['receipt-observation', 'receipt-observation', 'receipt-observation',
    'receipt-question']);
});

// Round-2 repair (H2): the receipt's current run row never carries disagreeing clock aliases.
test.each([
  ['requestedAt and requestedAtMs disagree', { requestedAt: '1970-01-01T00:01:40.000Z', requestedAtMs: NOW + 1 }, 'fail'],
  ['startedAt and startedAtMs disagree', { startedAt: '1970-01-01T00:01:40.000Z', startedAtMs: NOW + 1 }, 'fail'],
  ['an unparseable requestedAt', { requestedAt: 'not-a-time' }, 'fail'],
  ['agreeing aliases', { requestedAt: '1970-01-01T00:01:40.000Z', requestedAtMs: NOW, startedAt: NOW }, 'pass'],
])('receipt-run when the current run row has %s', (_, clocks, expected) => {
  const { receipt: r, expected: e } = artifactReceipt(article());
  Object.assign(r.thread.value.recentRuns[0], clocks);
  expect(inspectFleetReceipt(r, e).find((t) => t.code === 'receipt-run').state).toBe(expected);
});

// Live io T3 0.1.13 U5(a-d): local children clip titles, deduplicate summaries and inherit scratch.
// Requested titles are the runner brief's exact inputs, independent of the persisted child titles.
const U5_TITLES = Object.freeze({
  u5b: 'U5(b) spike: antigravity/claude-opus-5-5 medium read-only explainer check',
  u5c: 'U5(c) local-artifact primary probe: antigravity claude-sonnet-5-5 high on T3 0.1.13',
  u5d: 'U5(d) local-artifact claudeAgent probe: claudeAgent claude-sonnet-5-5 high on T3 0.1.13',
});
const clip = (title) => `${title.slice(0, 69)}...`;
const at0113 = (pair) => { pair.expected.recommendation.selected.versions.t3 = '0.1.13'; return pair; };
function local0113Artifact() {
  const pair = at0113(inheritedArtifactReceipt());
  pair.receipt.attempt.title = 'x'.repeat(83);
  pair.receipt.thread.value.thread.title = clip('x'.repeat(83));
  return pair;
}
const versionBoundaries = [
  ['0.1.6', (_r, e) => { e.recommendation.selected.versions.t3 = '0.1.6'; }],
  ['0.1.14', (_r, e) => { e.recommendation.selected.versions.t3 = '0.1.14'; }],
  ['remote', (_r, e) => { e.recommendation.originEnvironmentId = 'other-origin'; }],
  ['native destination', (_r, e) => { Object.assign(e, { serverVersion: '0.1.5', poolServerVersion: '0.1.13' }); }],
  ['pool', (_r, e) => { Object.assign(e, { serverVersion: '0.1.13', poolServerVersion: '0.1.5' }); }],
];
const stateOf = (r, e, code) => inspectFleetReceipt(r, e).filter((t) => t.code === code).map((t) => t.state);

test('a 0.1.13 local artifact keeps the projected title, deduplicated summary and inherited scratch', () => {
  const { receipt: r, expected: e } = local0113Artifact();
  expect(failedCodes(r, e)).toEqual([]);
  Object.assign(e, { serverVersion: '0.1.13', poolServerVersion: '0.1.13', evaluatedAt: NOW });
  expect(failedCodes(r, e)).toEqual([]);
  r.thread.value.thread.title = `${'x'.repeat(68)}...`;
  expect(failedCodes(r, e)).toEqual(['receipt-title']);
});

test.each(versionBoundaries)('0.1.13 local artifact compatibility rejects %s', (_, change) => {
  const { receipt: r, expected: e } = local0113Artifact();
  change(r, e);
  for (const code of ['receipt-title', 'receipt-marker', 'receipt-host-path', 'receipt-isolation']) {
    expect(stateOf(r, e, code)).toEqual(['fail']);
  }
});

// A local repo-scoped engineering child on the given T3 version.
function engineering(version) {
  const { receipt: r, expected: e } = inheritedArtifactReceipt();
  e.recommendation.selected.versions.t3 = version;
  delete e.recommendation.request.scope;
  e.recommendation.request.repositoryId = 'github.com/example/repo';
  r.thread.value.thread.worktreePath = null;
  const old = r.attempt.candidate;
  r.attempt.candidate = 'c'.repeat(40);
  r.status.value.summary = r.status.value.summary.replace(old, r.attempt.candidate);
  r.thread.value.items[0].text = r.status.value.summary;
  // U5(b) observed a 73-unit repo title persisted as its first 69 units plus '...'.
  r.attempt.title = U5_TITLES.u5b;
  r.thread.value.thread.title = 'U5(b) spike: antigravity/claude-opus-5-5 medium read-only explainer c...';
  return { r, e };
}

test('a 0.1.13 local repo child keeps the projected title and deduplicated summary', () => {
  const { r, e } = engineering('0.1.13');
  expect(failedCodes(r, e)).toEqual([]);
  Object.assign(e, { serverVersion: '0.1.13', poolServerVersion: '0.1.13', evaluatedAt: NOW });
  expect(failedCodes(r, e)).toEqual([]);
  r.status.value.summary = `different\n${r.status.value.summary}`;
  expect(failedCodes(r, e)).toEqual(['receipt-marker', 'receipt-host-path']);
});

test.each([['0.1.5'], ['0.1.6']])('a %s local repo child keeps exact titles and summaries', (version) => {
  const { r, e } = engineering(version);
  expect(failedCodes(r, e)).toEqual(['receipt-title', 'receipt-marker', 'receipt-host-path']);
});

test.each(versionBoundaries)('0.1.13 local repo compatibility rejects %s', (_, change) => {
  const { r, e } = engineering('0.1.13');
  change(r, e);
  for (const code of ['receipt-title', 'receipt-marker', 'receipt-host-path']) expect(stateOf(r, e, code)).toEqual(['fail']);
});

// Exact U5(c) antigravity and U5(d) claudeAgent receipt shapes against their independent requested titles.
const U5 = JSON.parse(readFileSync(`${import.meta.dir}/fleet-u5-0113.json`, 'utf8'));
function u5Receipt(id, seat, live = U5[id]) {
  const f = configuredArtifact(['axstack-research-code', ...seat], 'research');
  const ws = '/home/xzat/.t3/scratch';
  const projectId = live.thread.thread.projectId;
  const root = `${ws}/axstack-u5-la-20261201/${id}`;
  Object.assign(f.scope, { projectId, workspaceRoot: ws, artifactRoot: `${root}-artifact`, evidenceRoot: `${root}-evidence` });
  for (const d of f.input.destinations) d.project = { id: projectId, repositoryId: null, workspaceRoot: ws };
  f.input.origin.versions.t3 = '0.1.13';
  const { receipt: r, expected: e } = artifactReceipt(f);
  const marker = live.status.summary.trim();
  const [, key, candidate, report] = marker.match(/^AXSTACK-DONE key=(\S+) head=(\S+) report=(\S+)$/);
  const { childThreadId: child, latestTerminalRunId: run, taskId } = live.status;
  const parent = U5.parent.thread;
  const title = U5_TITLES[id];
  const attempt = { key, title, clientRequestId: key, candidate, base: null,
    origin: { environmentId: f.scope.environmentId, threadId: parent.threadId, taskId } };
  const read = (tool, args, value) => ({ tool, args, value, environmentId: f.scope.environmentId,
    observedAt: NOW, evidence: 'saved://u5-io-0113' });
  Object.assign(r, { attempt, submission: live.submission,
    status: read('task_status', { taskId }, live.status),
    thread: read('t3_thread_read', { threadId: child }, live.thread),
    terminal: read('t3_thread_wait', { threadId: child, runId: run }, live.wait),
    // The driver extracts requests from the observed raw requestIds list.
    questions: read('t3_pending_request', { action: 'list', threadId: child }, { requests: live.questions.requestIds }),
    parent: read('t3_thread_read', { threadId: parent.threadId }, U5.parent),
    artifact: { path: `${f.scope.artifactRoot}/artifact.txt`, sha256: candidate,
      readback: { path: `${f.scope.artifactRoot}/artifact.txt`, sha256: candidate, evidence: 'saved://u5-readback' } },
    evidence: { ...r.evidence, path: report } });
  r.requested.target.options = live.status.options;
  Object.assign(e, { attempt, serverVersion: '0.1.13', poolServerVersion: '0.1.13' });
  return { r, e };
}

test.each([
  ['u5c', ['antigravity', 'claude-sonnet-5-5', 'thought_level', 'high']],
  ['u5d', ['claudeAgent', 'claude-sonnet-5-5', 'effort', 'high']],
])('live %s 0.1.13 local-artifact receipt replays every term', (id, seat) => {
  const { r, e } = u5Receipt(id, seat);
  expect(r.attempt.title.length).toBe(id === 'u5c' ? 83 : 87);
  expect(r.thread.value.thread.title.length).toBe(72);
  expect(r.status.value.latestTerminalSummary).toBeNull();
  expect(r.thread.value.thread.worktreePath).toBe(U5.parent.thread.worktreePath);
  expect(inspectFleetReceipt(r, e).filter((t) => t.state !== 'pass')).toEqual([]);
  e.recommendation.selected.versions.t3 = '0.1.14';
  expect(failedCodes(r, e)).toEqual(['receipt-title', 'receipt-version-parity', 'receipt-marker',
    'receipt-host-path', 'receipt-isolation']);
});

test.each([
  ['u5c', ['antigravity', 'claude-sonnet-5-5', 'thought_level', 'high']],
  ['u5d', ['claudeAgent', 'claude-sonnet-5-5', 'effort', 'high']],
])('live %s replay rejects a captured title with a changed first unit', (id, seat) => {
  const live = structuredClone(U5[id]);
  const { title } = live.thread.thread;
  live.thread.thread.title = `${title[0] === 'X' ? 'Y' : 'X'}${title.slice(1)}`;
  const { r, e } = u5Receipt(id, seat, live);
  expect(failedCodes(r, e)).toEqual(['receipt-title']);
});

// A populated native remoteChild is remote evidence even when a local recommendation and child ID match.
const remotePointers = [
  ['status', (r) => { r.submission = structuredClone(r.submission); r.status.value.remoteChild = r.remote; }],
  ['submission', (r) => { r.submission = { ...structuredClone(r.submission), remoteChild: r.remote }; }],
  ['status and submission', (r) => { r.status.value.remoteChild = r.submission.remoteChild = r.remote; }],
];
const pointerTo = (r, environmentId) => { r.remote = { environmentId, threadId: r.status.value.childThreadId }; };
const local0113Cases = [['artifact', () => { const { receipt: r, expected: e } = local0113Artifact(); return { r, e }; },
  ['receipt-destination', 'receipt-title', 'receipt-marker', 'receipt-host-path', 'receipt-isolation']],
['repo', () => engineering('0.1.13'), ['receipt-destination', 'receipt-title', 'receipt-marker', 'receipt-host-path']]];

test.each(local0113Cases.flatMap(([kind, make, codes]) => remotePointers.flatMap(([where, set]) =>
  ['other-env', 'origin'].map((target) => [kind, where, target, make, set, codes]))))(
  'a local 0.1.13 %s receipt with a %s remoteChild to %s holds', (_kind, _where, target, make, set, codes) => {
    const { r, e } = make();
    expect(failedCodes(r, e)).toEqual([]);
    pointerTo(r, target === 'origin' ? e.recommendation.originEnvironmentId : 'other-env');
    set(r);
    delete r.remote;
    expect(failedCodes(r, e)).toEqual(codes);
  });
