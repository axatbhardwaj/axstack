// Retired Grok seats on the ordinary local dispatch path (no --recommendation), r4 §3.
// A copied pre-upgrade snapshot alone never activates them. Only the original run resumes, and
// every fact comes from what v0.89.0 saved: progress.md (version, Pending), the dispatch-plan
// report (role, kind, snapshot/catalog pointers, scope) and the requested native arguments
// (clientRequestId, title, exact target). Missing or mismatched evidence holds.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { invoke } from './dispatch-plan/fixtures.js';

const catalog = readFileSync(`${import.meta.dir}/fixtures/t3-capabilities.json`, 'utf8');
const oldRoles = { version: 1, preset: 'mixed', roles: [
  { id: 'axstack-research-x', name: 'Axstack research X', provider: 'grok', model: null,
    modeId: 'full-access', thinkingOptionId: 'high' },
  { id: 'axstack-arena-candidate-grok', name: 'Axstack arena candidate Grok', provider: 'grok', model: null,
    modeId: 'full-access', thinkingOptionId: 'high' },
  { id: 'axstack-research-web', name: 'Axstack research web', provider: 'claude', modelClass: 'sonnet',
    modeId: 'bypassPermissions', thinkingOptionId: 'high' },
] };
const RETIRED = ['axstack-research-x', 'axstack-arena-candidate-grok'];
const RUN_ID = '20261120-grok-pending';
const grokTarget = { providerInstanceId: 'grok', model: 'grok-4.7', options: [{ id: 'reasoningEffort', value: 'high' }] };
const progress = (pending, version = '0.89.0') => `# Run ${RUN_ID}\n\nIntent: approved spec r1\nRouting: mixed + installed + roles.json\n`
  + `Runtime: io + T3 0.1.13 + Axstack ce26cce0 + Axstack ${version}/2026-11-20T10:00Z + capabilities.json\n`
  + `Pending: launch ${pending} + deadline none\n`;

// The original run root holds its record, pinned snapshot, saved catalog and, per dispatch,
// the saved dispatch-plan report and the requested native arguments.
function run({ runId = RUN_ID, record, report = {}, requested = {} } = {}) {
  const runRoot = `${makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-local-`)}/${runId}`;
  mkdirSync(`${runRoot}/evidence/a1`, { recursive: true });
  const roles = `${runRoot}/roles.json`;
  const capabilities = `${runRoot}/capabilities.json`;
  writeFileSync(roles, JSON.stringify(oldRoles));
  writeFileSync(capabilities, catalog);
  const plan = (role) => `${runRoot}/evidence/a1/${role}-plan.json`;
  const dispatch = (role) => `${runRoot}/evidence/a1/${role}-requested.json`;
  for (const role of RETIRED) {
    writeFileSync(plan(role), JSON.stringify({ inputs: { role, roles, capabilities, kind: 'task' },
      target: grokTarget, runtimeMode: 'full-access', ...report[role] }));
    writeFileSync(dispatch(role), JSON.stringify({ title: `${role}: ${runId} a1`, clientRequestId: `${runId}:${role}:a1`,
      target: grokTarget, runtimeMode: 'full-access', task: 'Answer the bounded brief.', ...requested[role] }));
  }
  writeFileSync(`${runRoot}/progress.md`, record ?? progress(RETIRED.map((role) => `${runId}:${role}:a1`).join(' ')));
  const legacy = (role, files = { plan: plan(role), dispatch: dispatch(role) }) =>
    ['--legacy-run', runRoot, '--legacy-plan', files.plan, '--legacy-dispatch', files.dispatch];
  const dispatchPlan = (role, kind, extra = [], paths = { roles, capabilities }) => invoke(['--role', role,
    '--roles', paths.roles, '--capabilities', paths.capabilities, '--kind', kind, ...extra]);
  return { runRoot, roles, capabilities, plan, dispatch, legacy, dispatchPlan };
}

const held = (r) => {
  expect(r.status, `${r.output}${r.error}`).toBe(2);
  expect(r.output).toBe('');
};

test.each(['task', 'launch'])('fresh %s plans from a copied old snapshot never activate a retired seat', (kind) => {
  for (const role of RETIRED) {
    const r = run().dispatchPlan(role, kind);
    held(r);
    expect(r.error).toMatch(/retired/i);
  }
});

test.each(RETIRED)('the original pre-upgrade run resumes pending %s as its saved task', (role) => {
  const f = run();
  const r = f.dispatchPlan(role, 'task', f.legacy(role));
  expect(r.status, r.error).toBe(0);
  const plan = JSON.parse(r.output);
  // The resumed native call reproduces the saved request: same target and identity.
  expect(plan.target).toEqual(grokTarget);
  expect(plan).toMatchObject({ runtimeMode: 'full-access', clientRequestId: `${RUN_ID}:${role}:a1`,
    title: `${role}: ${RUN_ID} a1` });
  expect(plan.legacyRun).toMatchObject({ runId: RUN_ID, roleId: role, workflow: null, kind: 'task' });
});

test('a Pending path pointer to the saved request also joins the original dispatch', () => {
  const f = run({ record: progress('evidence/a1/axstack-research-x-requested.json') });
  const r = f.dispatchPlan('axstack-research-x', 'task', f.legacy('axstack-research-x'));
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.output).clientRequestId).toBe(`${RUN_ID}:axstack-research-x:a1`);
});

const X = 'axstack-research-x';
// One changed fact per control; each denies the resumed dispatch with no plan.
test.each([
  ['a new run started at the retirement release', { record: progress(`${RUN_ID}:${X}:a1`, '0.90.0') }],
  ['a run record with conflicting Axstack versions',
    { record: progress(`${RUN_ID}:${X}:a1`).replace('Axstack ce26cce0', 'Axstack 0.88.0') }],
  ['a run record without its installed version', { record: `# Run\nPending: ${RUN_ID}:${X}:a1\n` }],
  ['a different pending item', { record: progress(`${RUN_ID}:${X}:a2`) }],
  ['an ambiguous Pending line naming the request twice',
    { record: progress(`${RUN_ID}:${X}:a1 evidence/a1/${X}-requested.json`) }],
  ['a run root not named in run-id form', { runId: 'copied-run' }],
  ['a request labelled for another role', { requested: { [X]: { title: `axstack-arena-candidate-grok: ${RUN_ID} a1` } } }],
  ['a request labelled for two retired roles', { requested: { [X]: { title: `${X} + axstack-arena-candidate-grok: a1` } } }],
  ['a requested target unlike the saved plan', { requested: { [X]: { target: { ...grokTarget, model: 'grok-4.6' } } } }],
  ['a request without its clientRequestId', { requested: { [X]: { clientRequestId: null } } }],
  ['a saved request bound to a destination project',
    { requested: { [X]: { target: { ...grokTarget, environmentId: 'env-a', projectId: 'project-a' } } },
      report: { [X]: { target: { ...grokTarget, environmentId: 'env-a', projectId: 'project-a' } } } }],
  ['a saved request with a different isolation', { requested: { [X]: { isolation: 'shared' } } }],
  ['a saved launch parent', { requested: { [X]: { delegatedFrom: { environmentId: 'env-a', threadId: 't1' } } } }],
  ['a saved plan for another role', { report: { [X]: { inputs: { role: 'axstack-research-web', kind: 'task' } } } }],
  ['a saved plan without its kind', { report: { [X]: { inputs: { role: X } } } }],
  ['a saved No-project scope replayed locally', { report: { [X]: { artifactScope: { workflow: 'research', roleId: X } } } }],
])('%s holds', (_, options) => {
  const f = run(options);
  if (options.report?.[X]?.inputs) {
    const saved = JSON.parse(readFileSync(f.plan(X), 'utf8'));
    Object.assign(saved.inputs, { roles: f.roles, capabilities: f.capabilities, ...options.report[X].inputs });
    if (!options.report[X].inputs.kind) delete saved.inputs.kind;
    writeFileSync(f.plan(X), JSON.stringify(saved));
  }
  held(f.dispatchPlan(X, 'task', f.legacy(X)));
});

test('a saved task never resumes as a launch', () => {
  const f = run();
  held(f.dispatchPlan(X, 'launch', f.legacy(X)));
});

test('another role cannot resume through a sibling pending request or plan', () => {
  const f = run();
  const sibling = 'axstack-arena-candidate-grok';
  held(f.dispatchPlan(X, 'task', f.legacy(X, { plan: f.plan(X), dispatch: f.dispatch(sibling) })));
  held(f.dispatchPlan(X, 'task', f.legacy(X, { plan: f.plan(sibling), dispatch: f.dispatch(X) })));
});

test('an alternate snapshot or catalog inside the same run root is not the recorded pin', () => {
  const f = run();
  writeFileSync(`${f.runRoot}/roles-alt.json`, JSON.stringify({ ...oldRoles, preset: 'mixed-alt' }));
  writeFileSync(`${f.runRoot}/capabilities-alt.json`, catalog);
  held(f.dispatchPlan(X, 'task', f.legacy(X), { roles: `${f.runRoot}/roles-alt.json`, capabilities: f.capabilities }));
  held(f.dispatchPlan(X, 'task', f.legacy(X), { roles: f.roles, capabilities: `${f.runRoot}/capabilities-alt.json` }));
});

test('evidence outside the original run root or missing evidence cannot claim it', () => {
  const f = run();
  const elsewhere = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-copy-`);
  writeFileSync(`${elsewhere}/requested.json`, readFileSync(f.dispatch(X)));
  writeFileSync(`${elsewhere}/plan.json`, readFileSync(f.plan(X)));
  held(f.dispatchPlan(X, 'task', f.legacy(X, { plan: f.plan(X), dispatch: `${elsewhere}/requested.json` })));
  held(f.dispatchPlan(X, 'task', f.legacy(X, { plan: `${elsewhere}/plan.json`, dispatch: f.dispatch(X) })));
  held(f.dispatchPlan(X, 'task', f.legacy(X, { plan: `${f.runRoot}/missing.json`, dispatch: f.dispatch(X) })));
});

test('active roles dispatch unchanged and reject a legacy record', () => {
  const f = run();
  expect(f.dispatchPlan('axstack-research-web', 'task').status).toBe(0);
  held(f.dispatchPlan('axstack-research-web', 'task', f.legacy(X)));
});
