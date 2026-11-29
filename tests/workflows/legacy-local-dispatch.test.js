// Retired Grok seats on the ordinary local (repository) dispatch path, r4 §3.
// A copied pre-upgrade snapshot alone never activates them. A resume must match the original
// workflow, and v0.89.0 recorded none for a repository dispatch: not in progress.md, the
// dispatch key (<run>:<role>:<task>:a<n>), the plan report or the requested arguments. So even
// complete saved evidence holds here. The No-project route, whose saved artifactScope names the
// workflow, resumes and carries the evidence-mismatch controls (fleet-scope-legacy.test.js).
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

test.each(RETIRED)('complete v0.89 repository evidence for pending %s still holds: no recorded workflow', (role) => {
  const f = run();
  const r = f.dispatchPlan(role, 'task', f.legacy(role));
  held(r);
  expect(r.error).toMatch(/workflow/i);
});

test('a saved No-project scope replayed on the local route holds', () => {
  const f = run({ report: { 'axstack-research-x': { artifactScope: { workflow: 'research', roleId: 'axstack-research-x' } } } });
  held(f.dispatchPlan('axstack-research-x', 'task', f.legacy('axstack-research-x')));
});

test('active roles dispatch unchanged and reject a legacy record', () => {
  const f = run();
  expect(f.dispatchPlan('axstack-research-web', 'task').status).toBe(0);
  held(f.dispatchPlan('axstack-research-web', 'task', f.legacy('axstack-research-x')));
});
