import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { invoke } from './dispatch-plan/fixtures.js';
import { recommend } from '../../skills/axstack/scripts/fleet-route.js';
import { inspectFleetReceipt } from '../../skills/axstack/scripts/fleet-receipt.js';
import { NOW } from './fleet-route-fixture.js';
import { configuredArtifact } from './fleet-artifact-fixture.js';

// Pre-upgrade pinned role records, copied from the mixed preset at e3ba617f.
// The current installed presets no longer need to carry them.
// The legacy digest binds the exact roles bytes the fixture saves for dispatch-plan.
const oldRoles = [
  { id: 'axstack-research-x', name: 'Axstack research X', provider: 'grok', model: null,
    modeId: 'full-access', thinkingOptionId: 'high' },
  { id: 'axstack-arena-candidate-grok', name: 'Axstack arena candidate Grok', provider: 'grok', model: null,
    modeId: 'full-access', thinkingOptionId: 'high' },
];
const digest = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const cases = [['axstack-research-x', 'research'], ['axstack-research-x', 'explain'],
  ['axstack-research-x', 'publish'], ['axstack-arena-candidate-grok', 'brainstorm']];

// A fresh request supplies the old snapshot but carries no original-run record.
function fresh(role, workflow) {
  const f = configuredArtifact([role, 'grok', 'grok-4.7', 'reasoningEffort', 'high'], workflow);
  f.roles.roles = structuredClone(oldRoles);
  return f;
}

// The original run resumes its own pending dispatch inside its own private run root, which holds
// its run record, pinned snapshot, saved capabilities and, as v0.89.0 saved them, the dispatch-plan
// report and the requested native arguments. dispatch-plan joins those facts.
function resume(role, workflow, { pending = true, requestedRole = role, requestedChange = (r) => r,
  reportChange = (r) => r, progress = null } = {}) {
  const f = fresh(role, workflow);
  const workspaceRoot = realpathSync(makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-workspace-`));
  f.scope.workspaceRoot = workspaceRoot;
  for (const d of f.input.destinations) d.project.workspaceRoot = workspaceRoot;
  f.input.nativeDestination.project.value.workspaceRoot = workspaceRoot;
  f.input.nativeDestination.projectList[0].value.projects[0].workspaceRoot = workspaceRoot;
  const runId = '20261120-grok-pending';
  const runRoot = `${workspaceRoot}/${runId}`;
  const clientRequestId = `${runId}:${role}:a1`;
  mkdirSync(`${runRoot}/evidence/a1`, { recursive: true });
  const requested = `${runRoot}/evidence/a1/requested.json`;
  const report = `${runRoot}/evidence/a1/plan.json`;
  writeFileSync(`${runRoot}/progress.md`, progress?.({ runId, clientRequestId })
    ?? `# Run ${runId}\n\nRuntime: io + T3 0.1.5 + Axstack 0.89.0/2026-11-20T10:00Z\n`
    + `Pending: launch ${pending ? clientRequestId : 'none'}\n`);
  Object.assign(f.scope, { artifactRoot: `${runRoot}/artifacts/a1`, evidenceRoot: `${runRoot}/evidence/a1`,
    legacy: { runId, runRoot, axstackVersion: '0.89.0', workflow, roleId: role,
      rolesSnapshotDigest: digest(JSON.stringify(f.roles)), clientRequestId,
      binding: { providerInstanceId: 'grok', model: 'grok-4.7', options: { reasoningEffort: 'high' } } } });
  // The original v0.89.0 plan report and requested arguments, fixed at the original dispatch.
  const { selected } = recommend(f.input, NOW);
  const { legacy: _added, ...originalScope } = f.scope;
  const target = { providerInstanceId: 'grok', model: 'grok-4.7', options: [{ id: 'reasoningEffort', value: 'high' }],
    environmentId: selected.environmentId, projectId: selected.projectId };
  writeFileSync(report, JSON.stringify(reportChange({ inputs: { role, roles: `${runRoot}/roles.json`,
    capabilities: `${runRoot}/capabilities.json`, kind: 'task' }, target, runtimeMode: 'full-access',
  artifactScope: originalScope, isolation: 'shared' })));
  writeFileSync(requested, JSON.stringify(requestedChange({ title: `${requestedRole}: ${runId} a1`, clientRequestId,
    target, runtimeMode: 'full-access', isolation: 'shared' })));
  // Each call saves the current snapshot and catalog inside the run root, as the original run did.
  Object.assign(f, { runRoot, report, requested });
  f.run = (r = role, kind = 'task', readback, saved = recommend(f.input, NOW), legacy = true, paths = {}) => {
    writeFileSync(`${runRoot}/roles.json`, JSON.stringify(f.roles));
    writeFileSync(`${runRoot}/capabilities.json`, JSON.stringify(f.capabilities));
    const args = ['--role', r, '--roles', paths.roles ?? `${runRoot}/roles.json`, '--kind', kind,
      '--capabilities', paths.capabilities ?? `${runRoot}/capabilities.json`, '--fleet-input', f.save('input', f.input),
      '--recommendation', f.save('recommendation', saved), '--now', String(NOW), '--config-digest', f.input.configDigest];
    if (legacy) {
      args.push('--legacy-run', runRoot, '--legacy-plan', paths.report ?? report, '--legacy-dispatch', paths.requested ?? requested);
    }
    if (readback) args.push('--verify', f.save('readback', readback));
    return invoke(args);
  };
  return f;
}

// Fresh installed snapshots lack retired IDs: the ordinary missing-role hold.
test.each(cases)('fresh %s in %s with the installed snapshot is the ordinary exit-2 hold', (role, workflow) => {
  const f = fresh(role, workflow);
  f.roles.roles = f.roles.roles.filter((r) => !oldRoles.some((o) => o.id === r.id));
  const result = f.run(role, 'task', undefined, {});
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toContain(`role ${role} unavailable`);
});

// A copied old snapshot and replayed legacy recommendation cannot activate a fresh run.
test.each(cases)('fresh %s in %s with a copied old snapshot holds with no plan', (role, workflow) => {
  const f = resume(role, workflow);
  const saved = recommend(f.input, NOW);
  delete f.scope.legacy;
  expect(() => recommend(f.input, NOW)).toThrow('request-schema');
  const result = f.run(role, 'task', undefined, saved);
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toContain('request-schema');
});

test.each(cases)('original pre-upgrade run resumes pending %s in %s', (role, workflow) => {
  const f = resume(role, workflow);
  const result = f.run();
  expect(result.status, result.error).toBe(0);
  const plan = JSON.parse(result.output);
  expect(plan.isolation).toBe('shared');
  expect(plan.artifactScope).toEqual(f.scope);
  expect(plan.target).toMatchObject({ providerInstanceId: 'grok', model: 'grok-4.7' });
  expect(plan.clientRequestId).toBe(f.scope.legacy.clientRequestId);
});

// The No-project route carries scope.legacy, but dispatch still converts the actual run record.
test.each(cases)('legacy %s in %s holds without the original run record', (role, workflow) => {
  const result = resume(role, workflow).run(role, 'task', undefined, undefined, false);
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toMatch(/retired/);
});

test.each(cases)('legacy %s in %s resumes through a Pending path pointer to its saved request', (role, workflow) => {
  const f = resume(role, workflow, { progress: ({ runId }) => `# Run ${runId}\nRuntime: io + Axstack 0.89.0/t\n`
    + 'Pending: launch evidence/a1/requested.json\n' });
  const result = f.run();
  expect(result.status, result.error).toBe(0);
  expect(JSON.parse(result.output).clientRequestId).toBe(f.scope.legacy.clientRequestId);
});

// Moved from the local route, where v0.89.0 recorded no workflow: each evidence gap holds here.
const X = ['axstack-research-x', 'research'];
const pending = ({ runId, clientRequestId }) => `# Run ${runId}\nRuntime: io + Axstack 0.89.0/t\nPending: launch ${clientRequestId}\n`;
test.each([
  ['conflicting installed versions', { progress: (v) => pending(v).replace('Axstack 0.89.0', 'Axstack 0.89.0 + Axstack 0.88.0') }],
  ['no installed version', { progress: (v) => pending(v).replace(/Runtime:.*\n/, '') }],
  ['an ambiguous Pending line', { progress: (v) => pending(v).replace(/\n$/, ' evidence/a1/requested.json\n') }],
  ['a request labelled for two retired roles',
    { requestedChange: (r) => ({ ...r, title: 'axstack-research-x + axstack-arena-candidate-grok: a1' }) }],
  ['a requested target unlike the saved plan', { requestedChange: (r) => ({ ...r, target: { ...r.target, model: 'grok-4.6' } }) }],
  ['a request without its clientRequestId', { requestedChange: (r) => ({ ...r, clientRequestId: null }) }],
  ['a saved plan for another role', { reportChange: (r) => ({ ...r, inputs: { ...r.inputs, role: 'axstack-research-web' } }) }],
  ['a saved plan without its kind', { reportChange: (r) => ({ ...r, inputs: { ...r.inputs, kind: undefined } }) }],
  ['a saved plan without its scope', { reportChange: ({ artifactScope: _s, ...r }) => r }],
])('legacy resume holds on %s', (_, options) => {
  const result = resume(...X, options).run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test('an alternate snapshot or catalog inside the same run root is not the recorded pin', () => {
  const f = resume(...X);
  writeFileSync(`${f.runRoot}/roles-alt.json`, JSON.stringify(f.roles));
  writeFileSync(`${f.runRoot}/capabilities-alt.json`, JSON.stringify(f.capabilities));
  for (const paths of [{ roles: `${f.runRoot}/roles-alt.json` }, { capabilities: `${f.runRoot}/capabilities-alt.json` }]) {
    const result = f.run(undefined, 'task', undefined, undefined, true, paths);
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
  }
});

test('saved evidence outside the run root or missing evidence cannot claim the run', () => {
  const f = resume(...X);
  const elsewhere = realpathSync(makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-copy-`));
  writeFileSync(`${elsewhere}/requested.json`, readFileSync(f.requested));
  writeFileSync(`${elsewhere}/plan.json`, readFileSync(f.report));
  for (const paths of [{ requested: `${elsewhere}/requested.json` }, { report: `${elsewhere}/plan.json` },
    { report: `${f.runRoot}/missing.json` }]) {
    const result = f.run(undefined, 'task', undefined, undefined, true, paths);
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
  }
});

// Attempt roots need not sit under the record (v0.89.0 private host state), but must stay the saved ones.
test.each(cases)('legacy %s in %s holds when its attempt roots differ from the saved plan', (role, workflow) => {
  const f = resume(role, workflow);
  f.scope.artifactRoot = `${f.scope.workspaceRoot}/fresh/artifacts`;
  expect(recommend(f.input, NOW).selected).not.toBeNull();
  const result = f.run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toMatch(/request scope differs/);
});

test('a saved Research request cannot resume under another allowed workflow', () => {
  const f = resume('axstack-research-x', 'research');
  f.scope.workflow = 'publish';
  f.scope.legacy.workflow = 'publish';
  expect(recommend(f.input, NOW).selected).not.toBeNull();
  const result = f.run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test.each(cases)('legacy %s in %s holds when its saved request names another project', (role, workflow) => {
  const result = resume(role, workflow, { requestedChange: (r) => ({ ...r, target: { ...r.target, projectId: 'other' } }) }).run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test.each(cases)('legacy %s in %s holds when its saved task is replayed as a launch', (role, workflow) => {
  const result = resume(role, workflow).run(role, 'launch');
  expect(result.status).not.toBe(0);
  expect(result.output).toBe('');
});

test.each(cases)('legacy %s in %s holds when its saved request is labelled for another role', (role, workflow) => {
  const other = role === 'axstack-research-x' ? 'axstack-arena-candidate-grok' : 'axstack-research-x';
  const result = resume(role, workflow, { requestedRole: other }).run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test.each(cases)('legacy %s in %s holds when its run no longer has the request pending', (role, workflow) => {
  const result = resume(role, workflow, { pending: false }).run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test.each(cases)('legacy %s in %s holds when the supplied roles bytes differ from the pinned snapshot', (role, workflow) => {
  const f = resume(role, workflow);
  expect(f.run().status).toBe(0);
  f.roles.roles.push({ ...oldRoles[0], id: 'axstack-extra' });
  const result = f.run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
});

test.each(cases)('legacy %s in %s keeps its original absence hold without substitution', (role, workflow) => {
  const f = resume(role, workflow);
  f.capabilities.providers.find((p) => p.providerInstanceId === 'grok').models = [];
  f.refreshCatalog();
  const result = f.run();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toMatch(/missing first listed model/);
});

// One changed fact per control: each must independently deny the resumed dispatch.
test.each([
  ['other run root', (l) => { l.runRoot = l.runRoot.replace('pending', 'other'); }],
  ['run id unbound to root', (l) => { l.runId = '20261121-grok-pending'; }],
  ['malformed run id', (l) => { l.runId = '../x'; }],
  ['a record inside an attempt root', (l, s) => { l.runRoot = `${s.evidenceRoot}/${l.runId}`; }],
  ['retirement version', (l) => { l.axstackVersion = '0.90.0'; }],
  ['later version', (l) => { l.axstackVersion = '1.0.0'; }],
  ['malformed version', (l) => { l.axstackVersion = '0.89'; }],
  ['workflow mismatch', (l) => { l.workflow = l.workflow === 'brainstorm' ? 'research' : 'brainstorm'; }],
  ['role mismatch', (l) => { l.roleId = 'axstack-research-web'; }],
  ['model binding', (l) => { l.binding.model = 'grok-4.6'; }],
  ['effort binding', (l) => { l.binding.options = { reasoningEffort: 'low' }; }],
  ['missing snapshot digest', (l) => { delete l.rolesSnapshotDigest; }],
  ['missing original request', (l) => { delete l.clientRequestId; }],
  ['array record', (l, s) => { s.legacy = [l]; }],
])('legacy resume rejects %s', (_, change) => {
  for (const [role, workflow] of cases) {
    const f = resume(role, workflow);
    const saved = recommend(f.input, NOW);
    expect(saved.selected, role).not.toBeNull();
    change(f.scope.legacy, f.scope);
    expect(() => recommend(f.input, NOW), `${role} ${workflow}`).toThrow('request-schema');
    const result = f.run(role, 'task', undefined, saved);
    expect(result.status).toBe(2);
    expect(result.output).toBe('');
  }
});

test('a legacy record cannot carry a retired seat into an unrelated workflow', () => {
  for (const [role, workflow] of [['axstack-research-x', 'brainstorm'], ['axstack-arena-candidate-grok', 'research'],
    ['axstack-research-x', 'align'], ['axstack-research-x', 'improve'], ['axstack-arena-candidate-grok', 'advice']]) {
    const f = resume(role, cases.find(([r]) => r === role)[1]);
    Object.assign(f.scope, { workflow });
    f.scope.legacy.workflow = workflow;
    expect(() => recommend(f.input, NOW), `${role} ${workflow}`).toThrow('request-schema');
  }
});

test('a legacy record never widens authority for an active or arbitrary role', () => {
  for (const role of ['axstack-research-web', 'axstack-arena-candidate-neon', 'axstack-owner', 'axstack-grok-custom']) {
    const f = resume('axstack-research-x', 'research');
    f.scope.roleId = role;
    f.scope.legacy.roleId = role;
    expect(() => recommend(f.input, NOW), role).toThrow('request-schema');
  }
});

test('legacy receipt binds the original pending request identity', () => {
  const f = resume('axstack-research-x', 'research');
  const recommendation = recommend(f.input, NOW);
  const attempt = { clientRequestId: f.scope.legacy.clientRequestId };
  const state = (a) => inspectFleetReceipt({ attempt: a }, { attempt: a, recommendation, now: NOW })
    .find((t) => t.code === 'receipt-legacy')?.state;
  expect(state(attempt)).toBe('pass');
  expect(state({ clientRequestId: 'fresh-run:axstack-research-x:a1' })).toBe('fail');
  expect(state({})).toBe('unknown');
  delete f.scope.legacy;
  f.scope.roleId = 'axstack-research-web';
  const freshRecommendation = recommend(f.input, NOW);
  expect(inspectFleetReceipt({ attempt }, { attempt, recommendation: freshRecommendation, now: NOW })
    .some((t) => t.code === 'receipt-legacy')).toBe(false);
});
