import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { recommend } from '../../../skills/axstack/scripts/fleet-route.js';
import { fixture, NOW } from '../fleet-route-fixture.js';
import { invoke, setup } from './fixtures.js';
import { held, ioSetup, mixedRoleIds, planned, STREAM_DRIVER_IDS } from './io-fixture.js';

// TIR-2 closed triage set, expanded independently of the implementation.
const expand = (prefix, suffixes) => suffixes.map((s) => `${prefix}${s}`);
const TRIAGE = ['axstack-research-requirements',
  ...['code', 'web'].flatMap((k) => expand(`axstack-research-${k}`, ['', '-sol', '-neon', '-neon-high'])),
  ...expand('axstack-explore-codebase', ['', '-terra', '-neon', '-neon-high']),
  ...expand('axstack-advisor-', ['codex', 'claude', 'neon']), 'axstack-escalation-fable'];

function expected(caller, role, kind) {
  if (STREAM_DRIVER_IDS.includes(role)) {
    if (kind === 'task') return 'tier-launch-only';
    return caller === 'coordinator' ? null : 'tier-coordinator-only';
  }
  if (caller === 'coordinator') {
    if (kind === 'launch') return 'tier-coordinator-launch';
    return TRIAGE.includes(role) ? null : 'tier-coordinator-report-only';
  }
  if (caller === 'driver' && kind === 'launch' && role !== 'axstack-author') return 'tier-driver-launch';
  return null;
}

test('every closed triage ID ships in mixed.json (0 missing)', () => {
  expect(TRIAGE).toHaveLength(17);
  expect(TRIAGE.filter((id) => !mixedRoleIds().includes(id))).toEqual([]);
});

const roles = [...STREAM_DRIVER_IDS, 'axstack-author', 'axstack-research-code', 'axstack-explore-codebase-neon',
  'axstack-advisor-codex', 'axstack-explore-execution', 'axstack-diligence', 'axstack-reviewer-primary',
  'axstack-owner', 'axstack-explainer'];
const matrix = [undefined, 'coordinator', 'driver'].flatMap((caller) => roles.flatMap((role) =>
  ['task', 'launch'].map((kind) => [caller ?? 'omitted', role, kind, expected(caller, role, kind)])));

test.each(matrix)('caller %s x %s x %s', (caller, role, kind, code) => {
  const f = ioSetup();
  const result = f.run(role, kind, caller === 'omitted' ? [] : ['--caller', caller]);
  if (code) return held(result, code);
  const plan = planned(result);
  expect(plan[kind === 'launch' ? 'modelSelection' : 'target']).toBeDefined();
  expect(plan.runtimeMode).toBe('full-access');
});

test.each(mixedRoleIds())('coordinator report-only triage is closed over mixed role %s', (role) => {
  const result = ioSetup().run(role, 'task', ['--caller', 'coordinator']);
  if (TRIAGE.includes(role)) planned(result);
  else held(result, 'tier-coordinator-report-only');
});

test('coordinator rejects unknown roles as report-only before resolving them', () => {
  const f = ioSetup();
  f.roles.roles.push({ ...f.role('axstack-research-code'), id: 'axstack-unknown-seat' });
  held(f.run('axstack-unknown-seat', 'task', ['--caller', 'coordinator']), 'tier-coordinator-report-only');
});

test.each([
  ['unknown caller', ['--caller', 'orchestrator']],
  ['empty caller', ['--caller', '']],
  ['project id without coordinator', ['--caller-project-id', 'project-a']],
  ['project id for a driver', ['--caller', 'driver', '--caller-project-id', 'project-a']],
])('%s is a usage error', (_, extra) => {
  const result = ioSetup().run('axstack-research-code', 'task', extra);
  expect(result.status, result.error).toBe(1);
  expect(result.output).toBe('');
});

test('--help documents the coordinator sentence and every caller flag', () => {
  const { output, status } = invoke(['--help']);
  expect(status).toBe(0);
  expect(output).toContain('--caller coordinator checks Tier-0 Stream Driver launches (same host, or remote only '
    + 'through a stream-placement intake plan) and report-only triage; --kind task stays local-only. '
    + 'A plan grants no launch authority.');
  expect(output).not.toContain('Remote coordinator routes remain unsupported here');
  for (const field of ['expectedOriginCoordinatorId', 'reads.fleetBinding', 'reads.launchReceipt',
    'submittedClientRequestId', 'firstRunId']) expect(output).toContain(field);
  for (const flag of ['--caller', '--caller-project-id', '--launch-context']) expect(output).toMatch(new RegExp(`^${flag} `, 'm'));
});

// Fleet task inputs: the coordinator may only bind its own host and project.
function fleet() {
  const f = setup();
  const data = fixture();
  const execution = { providerInstanceId: 'codex', model: 'gpt-6.1-sol', options: { reasoningEffort: 'high' },
    runtimeMode: 'full-access' };
  Object.assign(data.input.request, execution);
  for (const d of data.input.destinations) d.execution = { available: true, ...execution };
  f.roles.roles.push({ ...f.roles.roles[0], id: 'axstack-research-code-sol' });
  const input = data.bind();
  const capabilities = f.save('capabilities', f.capabilities);
  const digest = new Bun.CryptoHasher('sha256').update(readFileSync(capabilities)).digest('hex');
  for (const d of input.destinations) d.capabilitiesDigest = digest;
  return (local, extra = [], kind = 'task') => {
    const value = structuredClone(input);
    if (local) value.exclusions.hosts = { 'worker-a': 'test', 'worker-b': 'test', 'worker-c': 'test' };
    const saved = recommend(value, NOW);
    expect(saved.selected.environmentId).toBe(local ? 'env-personal-a' : 'env-worker-a');
    return invoke(['--role', 'axstack-research-code-sol', '--roles', f.save('roles', f.roles), '--capabilities', capabilities,
      '--kind', kind, '--fleet-input', f.save('fleet-input', value), '--recommendation', f.save('recommendation', saved),
      '--now', String(NOW), '--config-digest', value.configDigest, ...extra]);
  };
}

test.each([
  ['remote destination', false, ['--caller-project-id', 'project-worker-a']],
  ['same host, different project', true, ['--caller-project-id', 'project-other']],
  ['missing --caller-project-id', true, []],
])('coordinator triage with fleet inputs holds for %s', (_, local, extra) => {
  held(fleet()(local, ['--caller', 'coordinator', ...extra]), 'tier-coordinator-local-only');
});

test('coordinator triage binds a same-host, same-project fleet destination', () => {
  const plan = planned(fleet()(true, ['--caller', 'coordinator', '--caller-project-id', 'project-personal-a']));
  expect(plan.target).toMatchObject({ environmentId: 'env-personal-a', projectId: 'project-personal-a' });
});

test.each([['omitted', []], ['driver', ['--caller', 'driver']]])('a %s caller keeps remote fleet task plans', (_, extra) => {
  const plan = planned(fleet()(false, extra));
  expect(plan.target).toMatchObject({ environmentId: 'env-worker-a', projectId: 'project-worker-a' });
});

test('a driver launch needs an intake plan, not a placement recommendation', () => {
  held(fleet()(false, ['--caller', 'driver'], 'launch'), 'tier-driver-launch');
  expect(planned(fleet()(false, [], 'launch')).modelSelection.model).toBe('gpt-6.1-sol');
});

// PLC-2: only a Coordinator Stream Driver launch may bind a stream-placement intake plan. Tier gates run
// before any binding, so the saved plan's kind and purpose alone decide these holds.
function placementRun(role, kind, caller, plan = { kind: 'intake-plan', purpose: 'stream-placement' }) {
  const f = ioSetup();
  return f.run(role, kind, [...(caller ? ['--caller', caller] : []), '--recommendation', f.save('plan', plan),
    '--fleet-input', f.save('input', {}), '--now', String(NOW), '--config-digest', 'a'.repeat(64)]);
}

test.each([
  ['driver', 'axstack-stream-driver', 'launch', 'tier-coordinator-only'],
  ['omitted', 'axstack-stream-driver', 'launch', 'tier-coordinator-only'],
  ['driver', 'axstack-author', 'launch', 'tier-stream-placement'],
  ['omitted', 'axstack-author', 'launch', 'tier-stream-placement'],
  ['driver', 'axstack-author', 'task', 'tier-stream-placement'],
  ['omitted', 'axstack-research-code', 'task', 'tier-stream-placement'],
  ['coordinator', 'axstack-research-code', 'task', 'tier-stream-placement'],
  ['coordinator', 'axstack-author', 'launch', 'tier-coordinator-launch'],
  ['coordinator', 'axstack-stream-driver', 'task', 'tier-launch-only'],
])('a stream-placement plan from caller %s for %s --kind %s holds', (caller, role, kind, code) => {
  held(placementRun(role, kind, caller === 'omitted' ? null : caller), code);
});

test.each([
  ['an ordinary intake plan', { kind: 'intake-plan' }],
  ['a placement recommendation', { schemaVersion: 1, selected: null }],
  ['a stream-placement purpose on a non-intake plan', { purpose: 'stream-placement' }],
])('a Coordinator Stream Driver launch over %s holds tier-coordinator-launch', (_, plan) => {
  held(placementRun('axstack-stream-driver', 'launch', 'coordinator', plan), 'tier-coordinator-launch');
});

test('a Coordinator Stream Driver launch with a stream-placement plan passes the tier gate', () => {
  const result = placementRun('axstack-stream-driver', 'launch', 'coordinator');
  expect(result.error).not.toContain('tier-');
});

test('a coordinator fleet launch with a stream-placement plan never takes the task-only local gate', () => {
  const result = placementRun('axstack-stream-driver-medium', 'launch', 'coordinator');
  expect(result.error).not.toContain('tier-coordinator-local-only');
});
