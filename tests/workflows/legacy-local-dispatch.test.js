// Retired Grok seats on the ordinary local dispatch path (no --recommendation), r4 §3.
// A copied pre-upgrade snapshot alone never activates them. Only the original run resumes, joined
// through v0.89.0 evidence: its Pending line names the saved requested native arguments
// (role-labelled title, stable clientRequestId, exact target) by ID or by path pointer.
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
const RETIRED = [['axstack-research-x', 'research'], ['axstack-arena-candidate-grok', 'brainstorm']];
const KINDS = ['task', 'launch'];
const RUN_ID = '20261120-grok-pending';
const grokTarget = { providerInstanceId: 'grok', model: 'grok-4.7', options: [{ id: 'reasoningEffort', value: 'high' }] };
const progress = (pending, version = '0.89.0') => `# Run ${RUN_ID}\n\nIntent: approved spec r1\nRouting: mixed + installed + roles.json\n`
  + `Runtime: io + T3 0.1.13 + Axstack ce26cce0 + Axstack ${version}/2026-11-20T10:00Z + capabilities.json\n`
  + `Pending: launch ${pending} + deadline none\n`;

// The original run keeps its record, pinned snapshot, saved catalog and each dispatch's
// requested native arguments in its own run root.
function run({ runId = RUN_ID, record, requested = {} } = {}) {
  const runRoot = `${makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-local-`)}/${runId}`;
  mkdirSync(`${runRoot}/evidence/a1`, { recursive: true });
  const roles = `${runRoot}/roles.json`;
  const capabilities = `${runRoot}/capabilities.json`;
  writeFileSync(roles, JSON.stringify(oldRoles));
  writeFileSync(capabilities, catalog);
  const dispatch = (role) => `${runRoot}/evidence/a1/${role}-requested.json`;
  for (const [role] of RETIRED) {
    writeFileSync(dispatch(role), JSON.stringify({ title: `${role}: ${runId} a1`, clientRequestId: `${runId}:${role}:a1`,
      target: grokTarget, runtimeMode: 'full-access', isolation: 'shared', ...requested[role] }));
  }
  writeFileSync(`${runRoot}/progress.md`, record ?? progress(RETIRED.map(([role]) => `${runId}:${role}:a1`).join(' ')));
  const legacy = (role, workflow, file = dispatch(role)) =>
    ['--legacy-run', runRoot, '--legacy-workflow', workflow, '--legacy-dispatch', file];
  const plan = (role, kind, extra = [], paths = { roles, capabilities }) => invoke(['--role', role,
    '--roles', paths.roles, '--capabilities', paths.capabilities, '--kind', kind, ...extra]);
  return { runRoot, roles, capabilities, dispatch, legacy, plan };
}

const held = (r) => {
  expect(r.status, `${r.output}${r.error}`).toBe(2);
  expect(r.output).toBe('');
};

for (const kind of KINDS) {
  test.each(RETIRED)(`fresh ${kind} with a copied old snapshot never activates %s`, (role) => {
    const r = run().plan(role, kind);
    held(r);
    expect(r.error).toMatch(/retired/i);
  });

  test.each(RETIRED)(`the original pre-upgrade run resumes pending %s in %s (${kind})`, (role, workflow) => {
    const f = run();
    const r = f.plan(role, kind, f.legacy(role, workflow));
    expect(r.status, r.error).toBe(0);
    const plan = JSON.parse(r.output);
    expect(plan[kind === 'task' ? 'target' : 'modelSelection'])
      .toMatchObject({ model: 'grok-4.7', options: [{ id: 'reasoningEffort', value: 'high' }] });
    // The resumed native call reuses the original request identity, not new evidence metadata.
    expect(plan).toMatchObject({ clientRequestId: `${RUN_ID}:${role}:a1`, title: `${role}: ${RUN_ID} a1` });
  });
}

test('a Pending path pointer to the saved request also joins the original dispatch', () => {
  const f = run({ record: progress('evidence/a1/axstack-research-x-requested.json') });
  const r = f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'research'));
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.output).clientRequestId).toBe(`${RUN_ID}:axstack-research-x:a1`);
});

// One changed fact per control; each denies the resumed dispatch with no plan.
test.each([
  ['a new run started at the retirement release', { record: progress(`${RUN_ID}:axstack-research-x:a1`, '0.90.0') }],
  ['a run record with conflicting Axstack versions',
    { record: progress(`${RUN_ID}:axstack-research-x:a1`).replace('Axstack ce26cce0', 'Axstack 0.88.0') }],
  ['a run record without its installed version', { record: `# Run\nPending: ${RUN_ID}:axstack-research-x:a1\n` }],
  ['a different pending item', { record: progress(`${RUN_ID}:axstack-research-x:a2`) }],
  ['an ambiguous Pending line naming the request twice',
    { record: progress(`${RUN_ID}:axstack-research-x:a1 evidence/a1/axstack-research-x-requested.json`) }],
  ['a run root not named in run-id form', { runId: 'copied-run' }],
  ['a request labelled for another role',
    { requested: { 'axstack-research-x': { title: `axstack-arena-candidate-grok: ${RUN_ID} a1` } } }],
  ['a request labelled for two retired roles',
    { requested: { 'axstack-research-x': { title: 'axstack-research-x + axstack-arena-candidate-grok: a1' } } }],
  ['a requested target unlike the pinned binding',
    { requested: { 'axstack-research-x': { target: { ...grokTarget, model: 'grok-4.6' } } } }],
  ['a request without its clientRequestId', { requested: { 'axstack-research-x': { clientRequestId: null } } }],
])('%s holds', (_, options) => {
  const f = run(options);
  held(f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'research')));
});

test('another role cannot resume through a sibling pending request', () => {
  const f = run();
  held(f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'research', f.dispatch('axstack-arena-candidate-grok'))));
});

test('a workflow outside the original ones holds', () => {
  const f = run();
  held(f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'align')));
  held(f.plan('axstack-arena-candidate-grok', 'task', f.legacy('axstack-arena-candidate-grok', 'research')));
});

test('a snapshot, catalog or request outside the original run root cannot claim it', () => {
  const f = run();
  const elsewhere = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-copy-`);
  writeFileSync(`${elsewhere}/roles.json`, JSON.stringify(oldRoles));
  writeFileSync(`${elsewhere}/capabilities.json`, catalog);
  writeFileSync(`${elsewhere}/requested.json`, readFileSync(f.dispatch('axstack-research-x')));
  const args = f.legacy('axstack-research-x', 'research');
  held(f.plan('axstack-research-x', 'task', args, { roles: `${elsewhere}/roles.json`, capabilities: f.capabilities }));
  held(f.plan('axstack-research-x', 'task', args, { roles: f.roles, capabilities: `${elsewhere}/capabilities.json` }));
  held(f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'research', `${elsewhere}/requested.json`)));
});

test('active roles dispatch unchanged and reject a legacy record', () => {
  const f = run();
  expect(f.plan('axstack-research-web', 'task').status).toBe(0);
  held(f.plan('axstack-research-web', 'task', f.legacy('axstack-research-web', 'research')));
});
