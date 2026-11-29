// Retired Grok seats on the ordinary local dispatch path (no --recommendation), r4 §3.
// A copied pre-upgrade snapshot alone never activates them; only the original run's
// record, bound to its exact snapshot bytes, binding and pending request, resumes them.
import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { invoke } from './dispatch-plan/fixtures.js';

const capabilities = `${import.meta.dir}/fixtures/t3-capabilities.json`;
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
const digest = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

// The original run keeps its pinned snapshot inside its own run root.
function run() {
  const runId = '20261120-grok-pending';
  const runRoot = `${makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-local-`)}/${runId}`;
  mkdirSync(runRoot);
  const text = JSON.stringify(oldRoles);
  const roles = `${runRoot}/roles.json`;
  writeFileSync(roles, text);
  const record = (roleId, workflow) => ({ runId, runRoot, axstackVersion: '0.89.0', workflow, roleId,
    rolesSnapshotDigest: digest(text), clientRequestId: `${runId}:${roleId}:a1`,
    binding: { providerInstanceId: 'grok', model: 'grok-4.7', options: { reasoningEffort: 'high' } } });
  const save = (name, value) => {
    const path = `${runRoot}/${name}.json`;
    writeFileSync(path, JSON.stringify(value));
    return path;
  };
  const plan = (role, kind, extra = []) => invoke(['--role', role, '--roles', roles,
    '--capabilities', capabilities, '--kind', kind, ...extra]);
  return { runRoot, roles, record, save, plan };
}

for (const kind of KINDS) {
  test.each(RETIRED)(`fresh ${kind} with a copied old snapshot never activates %s`, (role) => {
    const r = run().plan(role, kind);
    expect(r.status, r.output).toBe(2);
    expect(r.output).toBe('');
    expect(r.error).toMatch(/retired/i);
  });

  test.each(RETIRED)(`the original pre-upgrade run resumes pending %s in %s (${kind})`, (role, workflow) => {
    const f = run();
    const r = f.plan(role, kind, ['--legacy-run', f.save('legacy', f.record(role, workflow))]);
    expect(r.status, r.error).toBe(0);
    expect(JSON.parse(r.output)[kind === 'task' ? 'target' : 'modelSelection'])
      .toMatchObject({ model: 'grok-4.7', options: [{ id: 'reasoningEffort', value: 'high' }] });
  });
}

const MUTATIONS = [
  ['copied snapshot bytes differ', (l) => { l.rolesSnapshotDigest = digest('other'); }],
  ['run pinned at the retirement release', (l) => { l.axstackVersion = '0.90.0'; }],
  ['malformed version', (l) => { l.axstackVersion = 'v0.89'; }],
  ['record names another role', (l) => { l.roleId = 'axstack-research-web'; }],
  ['workflow outside the original ones', (l) => { l.workflow = 'align'; }],
  ['run ID differs from its root', (l) => { l.runId = '20261121-other'; }],
  ['binding differs from the pin', (l) => { l.binding.model = 'grok-4.6'; }],
  ['pending request missing', (l) => { delete l.clientRequestId; }],
];
test.each(MUTATIONS)('a legacy record with %s holds with no plan', (_, change) => {
  const f = run();
  const record = f.record('axstack-research-x', 'research');
  change(record);
  const r = f.plan('axstack-research-x', 'task', ['--legacy-run', f.save('legacy', record)]);
  expect(r.status, r.output).toBe(2);
  expect(r.output).toBe('');
});

test('a snapshot outside the original run root cannot claim its record', () => {
  const f = run();
  const elsewhere = `${makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/legacy-copy-`)}/roles.json`;
  writeFileSync(elsewhere, JSON.stringify(oldRoles));
  const r = invoke(['--role', 'axstack-research-x', '--roles', elsewhere, '--capabilities', capabilities,
    '--kind', 'task', '--legacy-run', f.save('legacy', f.record('axstack-research-x', 'research'))]);
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
});

test('active roles dispatch unchanged and reject a legacy record', () => {
  const f = run();
  expect(f.plan('axstack-research-web', 'task').status).toBe(0);
  const legacy = f.save('legacy', f.record('axstack-research-web', 'research'));
  const r = f.plan('axstack-research-web', 'task', ['--legacy-run', legacy]);
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
});
