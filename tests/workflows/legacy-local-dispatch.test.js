// Retired Grok seats on the ordinary local dispatch path (no --recommendation), r4 §3.
// A copied pre-upgrade snapshot alone never activates them. Only the original run, converted
// from its own saved record, snapshot and capabilities, resumes its pending request.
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
const progress = (runId, version = '0.89.0', pending = `${runId}:axstack-research-x:a1 ${runId}:axstack-arena-candidate-grok:a1`) =>
  `# Run ${runId}\n\nIntent: approved spec r1\nRouting: mixed + installed + roles.json\n`
  + `Runtime: io + T3 0.1.13 + Axstack ce26cce0 + Axstack ${version}/2026-11-20T10:00Z + capabilities.json\n`
  + `Pending: launch ${pending} + deadline none\n`;

// The original run keeps its record, pinned snapshot and saved capabilities in its own run root.
function run({ runId = '20261120-grok-pending', record } = {}) {
  const runRoot = `${makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-local-`)}/${runId}`;
  mkdirSync(runRoot);
  const roles = `${runRoot}/roles.json`;
  const capabilities = `${runRoot}/capabilities.json`;
  writeFileSync(roles, JSON.stringify(oldRoles));
  writeFileSync(capabilities, catalog);
  writeFileSync(`${runRoot}/progress.md`, record ?? progress(runId));
  const legacy = (role, workflow, id = `${runId}:${role}:a1`) =>
    ['--legacy-run', runRoot, '--legacy-workflow', workflow, '--client-request-id', id];
  const plan = (role, kind, extra = [], paths = { roles, capabilities }) => invoke(['--role', role,
    '--roles', paths.roles, '--capabilities', paths.capabilities, '--kind', kind, ...extra]);
  return { runId, runRoot, roles, capabilities, legacy, plan };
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
    expect(JSON.parse(r.output)[kind === 'task' ? 'target' : 'modelSelection'])
      .toMatchObject({ model: 'grok-4.7', options: [{ id: 'reasoningEffort', value: 'high' }] });
  });
}

// One changed fact per control; each denies the resumed dispatch with no plan.
test.each([
  ['a new run started at the retirement release', { record: progress('20261120-grok-pending', '0.90.0') }],
  ['a run record with conflicting Axstack versions',
    { record: progress('20261120-grok-pending').replace('Axstack ce26cce0', 'Axstack 0.88.0') }],
  ['a run record without its installed version', { record: '# Run\nPending: 20261120-grok-pending:axstack-research-x:a1\n' }],
  ['a request that is not pending', { record: progress('20261120-grok-pending', '0.89.0', 'none') }],
  ['a run root not named in run-id form', { runId: 'copied-run' }],
])('%s holds', (_, options) => {
  const f = run(options);
  held(f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'research')));
});

test('a workflow outside the original ones holds', () => {
  const f = run();
  held(f.plan('axstack-research-x', 'task', f.legacy('axstack-research-x', 'align')));
  held(f.plan('axstack-arena-candidate-grok', 'task', f.legacy('axstack-arena-candidate-grok', 'research')));
});

test('a snapshot or catalog outside the original run root cannot claim it', () => {
  const f = run();
  const elsewhere = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-copy-`);
  writeFileSync(`${elsewhere}/roles.json`, JSON.stringify(oldRoles));
  writeFileSync(`${elsewhere}/capabilities.json`, catalog);
  const args = f.legacy('axstack-research-x', 'research');
  held(f.plan('axstack-research-x', 'task', args, { roles: `${elsewhere}/roles.json`, capabilities: f.capabilities }));
  held(f.plan('axstack-research-x', 'task', args, { roles: f.roles, capabilities: `${elsewhere}/capabilities.json` }));
});

test('active roles dispatch unchanged and reject a legacy record', () => {
  const f = run();
  expect(f.plan('axstack-research-web', 'task').status).toBe(0);
  held(f.plan('axstack-research-web', 'task', f.legacy('axstack-research-web', 'research')));
});
