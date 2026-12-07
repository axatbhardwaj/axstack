import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { inspectDestination } from '../../../skills/axstack/scripts/fleet-destination.js';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { recommend } from '../../../skills/axstack/scripts/fleet-route.js';
import { intakeFixture, NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';
import { held, IO_CATALOG_SHA256, ioCatalogText, ioSetup, planned } from './io-fixture.js';

const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

test('the io fixture is the verbatim live 0.1.13 capture', () => {
  expect(sha(ioCatalogText)).toBe(IO_CATALOG_SHA256);
  const native = JSON.parse(ioCatalogText).providers.filter((p) => ['codex', 'claudeAgent'].includes(p.driverKind));
  expect(native.map((p) => p.runtimeModes)).toEqual([undefined, undefined]);
});

// Destination execution over one host's saved reads, with the catalog text and server version varied.
function execution(version, change = () => {}, providerInstanceId = 'codex') {
  const f = intakeFixture();
  const input = f.bind();
  const o = input.nativeDestinations['env-worker-a'];
  const catalog = JSON.parse(o.capabilities.valueText);
  catalog.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity', canRunChildTask: true,
    constraints: [], runtimeModes: ['full-access'], models: [{ id: 'gemini-4-neon', options: [] }] });
  change(catalog);
  o.capabilities.valueText = JSON.stringify(catalog);
  if (version === undefined) delete o.environment.value.serverVersion;
  else o.environment.value.serverVersion = version;
  const rec = structuredClone(recommend(input, NOW));
  rec.request.providerInstanceId = providerInstanceId;
  return inspectDestination(o, rec, o.capabilities.valueText, NOW).find((t) => t.code === 'destination-execution').state;
}
const omit = (...ids) => (catalog) => catalog.providers.filter((p) => ids.includes(p.providerInstanceId))
  .forEach((p) => { delete p.runtimeModes; });

test.each(['0.1.5', '0.1.13', '0.1.14'])('observed T3 %s omitted native runtimeModes pass destination execution', (version) => {
  for (const id of ['codex', 'claudeAgent']) expect(execution(version, omit('codex', 'claudeAgent'), id), id).toBe('pass');
});

test.each([['0.2.0', '0.2.0'], ['missing', undefined]])('unobserved T3 %s omitted runtimeModes stay unknown', (_, version) => {
  expect(execution(version, omit('codex'))).toBe('unknown');
});

test('explicit runtimeModes win over the 0.1.13 omission fallback', () => {
  expect(execution('0.1.13', (c) => { c.providers[0].runtimeModes = ['approval-required']; })).toBe('fail');
});

test.each(['0.1.5', '0.1.13', '0.1.14'])('Antigravity requires explicit runtimeModes on %s', (version) => {
  expect(execution(version, () => {}, 'antigravity')).toBe('pass');
  expect(execution(version, omit('antigravity'), 'antigravity')).not.toBe('pass');
});

// Whole-task intake to a remote io 0.1.13 destination serving the verbatim live catalog.
function ioIntake(version = '0.1.13') {
  const s = setup();
  const f = intakeFixture();
  Object.assign(f.input.request, { model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } });
  f.input.staffing.author.model = 'gpt-6.2-sol';
  for (const d of f.input.destinations) d.execution.model = 'gpt-6.2-sol';
  const input = f.bind();
  for (const d of input.destinations) {
    const o = input.nativeDestinations[d.environmentId];
    o.capabilities.valueText = ioCatalogText;
    o.environment.value.serverVersion = version;
    d.capabilitiesDigest = IO_CATALOG_SHA256;
  }
  s.roles.roles.push({ id: 'axstack-driver', provider: 'codex', model: 'gpt-6.2-sol', modeId: 'full-access',
    thinkingOptionId: 'high' });
  const capabilities = `${s.dir}/io-capabilities.json`;
  writeFileSync(capabilities, ioCatalogText);
  const saved = planIntake(input, NOW);
  const run = (extra = []) => invoke(['--role', 'axstack-driver', '--roles', s.save('roles', s.roles),
    '--capabilities', capabilities, '--kind', 'launch', '--fleet-input', s.save('input', input),
    '--recommendation', s.save('recommendation', saved), '--now', String(NOW), '--config-digest', input.configDigest, ...extra]);
  return { saved, run, out: `${s.dir}/launch.json` };
}

test('io 0.1.13 planIntake launches on the live catalog and a driver caller binds it', () => {
  const { saved, run, out } = ioIntake();
  expect(saved).toMatchObject({ disposition: 'launch', selected: { environmentId: 'env-worker-a' } });
  const executionTerms = saved.terms.filter((t) => t.code === 'destination-execution');
  expect(executionTerms.length).toBeGreaterThan(0);
  expect(executionTerms.every((t) => t.state === 'pass')).toBe(true);
  planned(run(['--caller', 'driver', '--out', out]));
  const plan = JSON.parse(readFileSync(out, 'utf8'));
  expect(plan).toMatchObject({ environmentId: 'env-worker-a', clientRequestId: 'run:driver:task:a1',
    modelSelection: { instanceId: 'codex', model: 'gpt-6.2-sol', options: [{ id: 'reasoningEffort', value: 'high' }] } });
  held(run(['--caller', 'coordinator']), 'tier-coordinator-launch');
});

test('an unobserved T3 version on the same live catalog never launches', () => {
  const { saved } = ioIntake('0.2.0');
  expect(saved.disposition).not.toBe('launch');
  expect(saved.terms.some((t) => t.code === 'destination-execution' && t.state === 'unknown')).toBe(true);
});

// PLC-1..3: a Coordinator stream-placement plan on the live io catalog feeds launch and remote --verify.
const STREAM_KEY = 'stream:coord-1:stream-a:g1';
const BASE = 'a'.repeat(40);
const REMOTE = '/axstack-c1-remote-fixture';
function streamIntake({ launchKey = STREAM_KEY, named } = {}) {
  const s = ioSetup();
  const f = intakeFixture();
  Object.assign(f.input.origin, { threadId: 'coord-1', title: 'Coordinator', providerInstanceId: 'claudeAgent' });
  f.config.intakeSupport[0].providerInstanceId = 'claudeAgent';
  const execution = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } };
  Object.assign(f.input.request, execution);
  for (const d of f.input.destinations) Object.assign(d.execution, execution);
  f.input.staffing = { author: { providerInstanceId: 'codex', model: 'gpt-6.2-sol' },
    reviewer: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' }, advisers: [] };
  Object.assign(f.input.intake, { purpose: 'stream-placement', coordinatorThreadId: 'coord-1', streamKey: 'stream-a',
    launchKey, ...(named ? { namedHost: named, existingHost: named } : {}) });
  const input = f.bind();
  for (const d of input.destinations) {
    const o = input.nativeDestinations[d.environmentId];
    o.capabilities.valueText = ioCatalogText;
    o.environment.value.serverVersion = '0.1.13';
    d.capabilitiesDigest = IO_CATALOG_SHA256;
  }
  const saved = planIntake(input, NOW);
  const fleetArgs = ['--fleet-input', s.save('input', input), '--recommendation', s.save('plan', saved),
    '--now', String(NOW), '--config-digest', input.configDigest];
  const run = (extra = [], caller = 'coordinator') => s.run('axstack-stream-driver', 'launch',
    [...(caller ? ['--caller', caller] : []), ...fleetArgs, ...extra]);
  const lc = { expectedEnvironmentId: 'env-worker-a', expectedThreadId: 'driver-a', expectedProjectId: 'project-worker-a',
    expectedTitle: 'Driver: stream-a', expectedStreamKey: 'stream-a', expectedFirstRunId: 'run-1',
    expectedOriginCoordinatorId: 'coord-1', expectedWorkspaceStrategy: 'worktree', expectedRepoRoot: `${REMOTE}/repo`,
    expectedWorktreePath: `${REMOTE}/wt-stream-a`, expectedBranch: 'feat/stream-a', expectedBaseRef: 'main',
    expectedBaseCommit: BASE };
  const selection = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] };
  const reads = { environmentId: 'env-worker-a',
    thread: { threadId: 'driver-a', projectId: 'project-worker-a', title: 'Driver: stream-a', providerInstanceId: 'claudeAgent',
      model: 'claude-opus-5-5', runtimeMode: 'full-access', branch: 'feat/stream-a', worktreePath: `${REMOTE}/wt-stream-a`,
      latestRunId: 'run-1' },
    threadConfig: { environmentId: 'env-worker-a', result: { threadId: 'driver-a', modelSelection: selection,
      runtimeMode: 'full-access' } },
    checkoutHead: { environmentId: 'env-worker-a', worktreePath: `${REMOTE}/wt-stream-a`, headSha: BASE,
      symbolicBranch: 'feat/stream-a' },
    recentRuns: [{ runId: 'run-1', ordinal: 1, status: 'completed', providerInstanceId: 'claudeAgent',
      model: 'claude-opus-5-5', executedModel: 'claude-opus-5-5', startedAt: '2026-12-01T00:00:00Z' }],
    firstRun: { runId: 'run-1', status: 'completed', finalResponse: 'Scope checked.\nAXSTACK-ACCEPT stream-a driver-a\n' },
    fleetBinding: { configDigest: input.configDigest, destinationSnapshotId: 'snapshot-worker-a',
      destinationCapabilitiesDigest: IO_CATALOG_SHA256 },
    launchReceipt: { submittedClientRequestId: launchKey, threadId: 'driver-a', firstRunId: 'run-1' } };
  const verify = (r = reads, l = lc) => run(['--verify', s.save('reads', r), '--launch-context', s.save('lc', l)]);
  return { ...s, input, saved, run, lc, reads, verify, fleetArgs };
}

function matched(result) {
  expect(result.status, `${result.error}${result.output}`).toBe(0);
  expect(result.output).toContain('MATCH');
}

function holds(result, code, state) {
  expect(result.status, `${result.error}${result.output}`).toBe(2);
  expect(result.output).toContain(`${code}: ${state}`);
  expect(result.output).not.toContain('MATCH');
}

test('io 0.1.13 stream-placement plan binds only a Coordinator Stream Driver launch', () => {
  const h = streamIntake();
  expect(h.saved).toMatchObject({ purpose: 'stream-placement', disposition: 'launch', selected: { environmentId: 'env-worker-a' } });
  planned(h.run(['--out', `${h.dir}/launch.json`]));
  const plan = JSON.parse(readFileSync(`${h.dir}/launch.json`, 'utf8'));
  expect(plan).toMatchObject({ environmentId: 'env-worker-a', projectId: 'project-worker-a', clientRequestId: STREAM_KEY,
    title: 'Driver: stream-a', delegatedFrom: { environmentId: 'env-personal-a', threadId: 'coord-1' },
    modelSelection: { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] } });
  expect(JSON.parse(plan.message).acceptanceOnly).toContain('AXSTACK-ACCEPT stream-a <driverThreadId>');
  held(h.run([], 'driver'), 'tier-coordinator-only');
  held(h.run([], null), 'tier-coordinator-only');
});

test('a remote Stream Driver launch verifies with remote paths absent on this host', () => {
  const h = streamIntake();
  const result = h.verify();
  matched(result);
});

test('remote paths compare lexically even when the same strings resolve locally', () => {
  const h = streamIntake();
  mkdirSync(`${h.dir}/target`);
  symlinkSync(`${h.dir}/target`, `${h.dir}/link`);
  // Locally the link resolves onto the repo root; on the remote host these are distinct paths.
  const lc = { ...h.lc, expectedRepoRoot: `${h.dir}/target`, expectedWorktreePath: `${h.dir}/link` };
  const reads = structuredClone(h.reads);
  reads.thread.worktreePath = `${h.dir}/link`;
  reads.checkoutHead.worktreePath = `${h.dir}/link`;
  matched(h.verify(reads, lc));
  reads.thread.worktreePath = `${h.dir}/target`;
  holds(h.verify(reads, { ...lc, expectedRepoRoot: `${REMOTE}/repo` }), 'workspace', 'fail');
});

test.each([
  ['relative', 'axstack-c1-remote-fixture/wt-stream-a'],
  ['parent segment', `${REMOTE}/x/../wt-stream-a`],
  ['current segment', `${REMOTE}/./wt-stream-a`],
  ['double slash', `${REMOTE}//wt-stream-a`],
  ['trailing slash', `${REMOTE}/wt-stream-a/`],
])('a present %s remote path fails rather than staying unknown', (_, path) => {
  const h = streamIntake();
  const reads = structuredClone(h.reads);
  reads.thread.worktreePath = path;
  holds(h.verify(reads), 'workspace', 'fail');
  const head = structuredClone(h.reads);
  head.checkoutHead.worktreePath = path;
  holds(h.verify(head), 'checkout-head', 'fail');
  holds(h.verify(h.reads, { ...h.lc, expectedWorktreePath: path }), 'workspace', 'fail');
});

test('an omitted remote path stays unknown', () => {
  const h = streamIntake();
  const reads = structuredClone(h.reads);
  delete reads.thread.worktreePath;
  holds(h.verify(reads), 'workspace', 'unknown');
});

test.each([
  ['an r2 receipt key', (r) => { r.launchReceipt.submittedClientRequestId = 'rotate:coord-1:stream-a:g1:r2'; }, 'fail'],
  ['an r2 thread', (r) => { r.launchReceipt.threadId = 'driver-r2'; }, 'fail'],
  ['an r2 first run', (r) => { r.launchReceipt.firstRunId = 'run-r2'; }, 'fail'],
  ['no launch receipt', (r) => { delete r.launchReceipt; }, 'unknown'],
])('a current r3 plan with %s holds', (_, change, state) => {
  const h = streamIntake({ launchKey: 'rotate:coord-1:stream-a:g1:r3', named: 'worker-a' });
  expect(h.saved).toMatchObject({ disposition: 'launch', launch: { clientRequestId: 'rotate:coord-1:stream-a:g1:r3' } });
  matched(h.verify());
  const reads = structuredClone(h.reads);
  change(reads);
  holds(h.verify(reads), 'launch-receipt', state);
});

test.each([
  ['environment', (lc, r) => { lc.expectedEnvironmentId = 'env-worker-b'; r.environmentId = 'env-worker-b';
    r.threadConfig.environmentId = 'env-worker-b'; r.checkoutHead.environmentId = 'env-worker-b'; }, 'plan-environment', 'fail'],
  ['project', (lc, r) => { lc.expectedProjectId = 'project-other'; r.thread.projectId = 'project-other'; }, 'plan-project', 'fail'],
  ['title', (lc, r) => { lc.expectedTitle = 'Driver: stream-b'; r.thread.title = 'Driver: stream-b'; }, 'plan-title', 'fail'],
  ['stream key', (lc, r) => { lc.expectedStreamKey = 'stream-b';
    r.firstRun.finalResponse = 'AXSTACK-ACCEPT stream-b driver-a'; }, 'plan-stream-key', 'fail'],
  ['coordinator', (lc) => { lc.expectedOriginCoordinatorId = 'coord-2'; }, 'plan-coordinator', 'fail'],
  ['fleet binding', (_lc, r) => { r.fleetBinding.destinationSnapshotId = 'snapshot-other'; }, 'fleet-binding', 'fail'],
  ['missing fleet binding', (_lc, r) => { delete r.fleetBinding; }, 'fleet-binding', 'unknown'],
])('a remote launch with a mismatched plan %s holds', (_, change, code, state) => {
  const h = streamIntake();
  const lc = structuredClone(h.lc);
  const reads = structuredClone(h.reads);
  change(lc, reads);
  holds(h.verify(reads, lc), code, state);
});

test('a stream-placement launch context must name its origin Coordinator', () => {
  const h = streamIntake();
  const { expectedOriginCoordinatorId: _, ...lc } = h.lc;
  const result = h.verify(h.reads, lc);
  expect(result.status, `${result.error}${result.output}`).toBe(1);
  expect(result.error).toContain('expectedOriginCoordinatorId');
  expect(result.output).toBe('');
});

// Every supplied remote path is checked before the strategy comparison; only an omitted one is unknown.
test.each([
  ['a NUL byte in matching paths', (lc, r) => { for (const o of [lc, r.thread, r.checkoutHead]) {
    o[o === lc ? 'expectedWorktreePath' : 'worktreePath'] = `${REMOTE}/wt\u0000a`; } }],
  ['a control character in matching paths', (lc, r) => { for (const o of [lc, r.thread, r.checkoutHead]) {
    o[o === lc ? 'expectedWorktreePath' : 'worktreePath'] = `${REMOTE}/wt\ta`; } }],
  ['an empty observed thread path', (_lc, r) => { r.thread.worktreePath = ''; }],
  ['an empty observed checkoutHead path', (_lc, r) => { r.checkoutHead.worktreePath = ''; }],
  ['a malformed projectWorkspaceRoot outside the worktree strategy', (_lc, r) => { r.projectWorkspaceRoot = `${REMOTE}/repo/`; }],
  ['a relative expectedRepoRoot outside the existing_worktree strategy', (lc) => {
    lc.expectedWorkspaceStrategy = 'existing_worktree'; delete lc.expectedBranch; delete lc.expectedBaseRef;
    delete lc.expectedBaseCommit; lc.expectedRepoRoot = 'relative/repo'; }],
])('a remote launch with %s fails remote-path', (_, change) => {
  const h = streamIntake();
  const lc = structuredClone(h.lc);
  const reads = structuredClone(h.reads);
  change(lc, reads);
  holds(h.verify(reads, lc), 'remote-path', 'fail');
});

test('an omitted remote path is unknown, never a remote-path fail', () => {
  const h = streamIntake();
  const reads = structuredClone(h.reads);
  delete reads.checkoutHead.worktreePath;
  const result = h.verify(reads);
  holds(result, 'checkout-head', 'unknown');
  expect(result.output).not.toContain('remote-path: fail');
});

// PLC-2: one snapshot of --recommendation feeds both the tier gate and the binder. A FIFO yields its
// bytes to exactly one read; a second read would block until the timeout.
test('the stream-placement recommendation is read once', () => {
  const h = streamIntake();
  const fifo = `${h.dir}/plan.fifo`;
  expect(Bun.spawnSync(['mkfifo', fifo]).exitCode).toBe(0);
  const index = h.fleetArgs.indexOf('--recommendation') + 1;
  const source = h.fleetArgs[index];
  const writer = Bun.spawn(['sh', '-c', 'cat "$1" > "$2"', 'sh', source, fifo]);
  const args = [...h.fleetArgs]; args[index] = fifo;
  const result = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../../skills/axstack/scripts/dispatch-plan.js`,
    '--role', 'axstack-stream-driver', '--roles', h.save('roles', h.roles), '--capabilities', h.capabilitiesPath,
    '--kind', 'launch', '--caller', 'coordinator', ...args, '--out', `${h.dir}/launch.json`],
  { stdout: 'pipe', stderr: 'pipe', timeout: 3000 });
  writer.kill();
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(readFileSync(`${h.dir}/launch.json`, 'utf8')).clientRequestId).toBe(STREAM_KEY);
});

// r3: remote context and observed paths share one classification: a supplied malformed path fails
// remote-path (exit 2), missing path evidence (omitted or null) is unknown.
const rootContext = (h) => {
  const { expectedWorktreePath: _w, expectedBranch: _b, expectedBaseRef: _r, expectedBaseCommit: _c, ...lc } = h.lc;
  const reads = structuredClone(h.reads);
  Object.assign(reads.thread, { worktreePath: null, branch: 'main' });
  reads.projectWorkspaceRoot = `${REMOTE}/repo`;
  return { lc: { ...lc, expectedWorkspaceStrategy: 'root' }, reads };
};

test.each(['expectedWorktreePath', 'expectedRepoRoot'])('an empty remote %s fails remote-path, not parsing', (field) => {
  const h = streamIntake();
  const result = h.verify(h.reads, { ...h.lc, [field]: '' });
  holds(result, 'remote-path', 'fail');
  expect(result.output).toContain(`"malformed":["${field}"]`);
});

test.each([
  ['omitted', 'expectedWorktreePath', undefined], ['null', 'expectedWorktreePath', null],
  ['omitted', 'expectedRepoRoot', undefined], ['null', 'expectedRepoRoot', null],
])('an %s remote %s is unknown path evidence', (_, field, value) => {
  const h = streamIntake();
  const lc = { ...h.lc, [field]: value };
  if (value === undefined) delete lc[field];
  const result = h.verify(h.reads, lc);
  holds(result, 'workspace', 'unknown');
  expect(result.output).not.toContain('remote-path: fail');
});

test.each([
  ['thread.worktreePath', 'workspace', (r) => { r.thread.worktreePath = null; }],
  ['checkoutHead.worktreePath', 'checkout-head', (r) => { r.checkoutHead.worktreePath = null; }],
])('a null remote %s is unknown like an omitted one', (_, code, change) => {
  const h = streamIntake();
  const reads = structuredClone(h.reads);
  change(reads);
  const result = h.verify(reads);
  holds(result, code, 'unknown');
  expect(result.output).not.toContain(`${code}: fail`);
});

test('a remote root launch keeps native null thread.worktreePath and a null projectWorkspaceRoot is unknown', () => {
  const h = streamIntake();
  const { lc, reads } = rootContext(h);
  matched(h.verify(reads, lc));
  reads.projectWorkspaceRoot = null;
  const result = h.verify(reads, lc);
  holds(result, 'workspace', 'unknown');
  expect(result.output).not.toContain('workspace: fail');
});

test.each([
  ['expectedWorktreePath', (lc) => { lc.expectedWorktreePath = `${REMOTE}/wt\u0085a`; }],
  ['expectedRepoRoot', (lc) => { lc.expectedRepoRoot = `${REMOTE}/repo\u0085`; }],
  ['thread.worktreePath', (_lc, r) => { r.thread.worktreePath = `${REMOTE}/wt\u009fa`; }],
  ['projectWorkspaceRoot', (_lc, r) => { r.projectWorkspaceRoot = `${REMOTE}/repo\u0080`; }],
  ['checkoutHead.worktreePath', (_lc, r) => { r.checkoutHead.worktreePath = `${REMOTE}/wt\u0085a`; }],
])('a C1 control character in remote %s fails remote-path', (field, change) => {
  const h = streamIntake();
  const lc = structuredClone(h.lc);
  const reads = structuredClone(h.reads);
  change(lc, reads);
  const result = h.verify(reads, lc);
  holds(result, 'remote-path', 'fail');
  expect(result.output).toContain(`"malformed":["${field}"]`);
});
