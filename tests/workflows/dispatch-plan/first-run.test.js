// Review r2 F3: a driver launch verifies its actual first native run (ordinal 1), started and not
// failed, whose provider instance, model and any executed model agree with the binding; later runs
// may follow on the same binding. T3 0.1.13 run rows: {runId, ordinal, status, providerInstanceId,
// model, executedModel, requestedAt, startedAt, completedAt}. A null executedModel leaves execution
// unknown and never rejects an otherwise verified settings match.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { selectDriver } from '../../../skills/axstack/scripts/driver-select.js';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { NOW, catalog, facts } from '../driver-select-fixture.js';
import { driverFixture } from '../fleet-route-driver-fixture.js';
import { NOW as FLEET_NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';

const neon = [{ id: 'thought_level', value: 'medium' }];
const selection = { instanceId: 'antigravity', model: 'gemini-4-neon', options: neon };
const row = (runId, ordinal, extra = {}) => ({ runId, ordinal, status: 'running', providerInstanceId: 'antigravity',
  model: 'gemini-4-neon', executedModel: null, requestedAt: '2026-11-29T13:40:04Z', startedAt: '2026-11-29T13:40:05Z', ...extra });

function local(change = (v) => v) {
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const capabilities = `${s.dir}/local-catalog.json`;
  writeFileSync(capabilities, JSON.stringify(catalog()));
  const f = facts();
  const decision = selectDriver(f, readFileSync(capabilities, 'utf8'), NOW);
  const readback = change({
    request: { clientRequestId: 'run:driver:a1', environmentId: 'env-local', projectId: 'project-local', title: 'Driver',
      modelSelection: selection, runtimeMode: 'full-access' },
    launch: { projectId: 'project-local', threadId: 'new-driver', runId: 'run-1', status: 'running', modelSelection: selection },
    thread: { threadId: 'new-driver', projectId: 'project-local', title: 'Driver', latestRunId: 'run-1',
      providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', options: neon },
    recentRuns: [row('run-1', 1)],
  });
  return invoke(['--role', 'axstack-owner', '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--driver-facts', s.save('facts', f), '--decision', s.save('decision', decision),
    '--now', String(NOW), '--verify', s.save('readback', readback)]);
}

function fleet(change = (v) => v) {
  const s = setup(); const f = driverFixture();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const input = f.bind();
  const capabilities = `${s.dir}/catalog.json`;
  writeFileSync(capabilities, input.nativeDestinations['env-worker-a'].capabilities.valueText);
  const saved = planIntake(input, FLEET_NOW);
  // Acceptance handshake: the launch's first run is acceptance-only; a proceed run may follow.
  const readback = change({ environmentId: 'env-worker-a', projectId: 'project-worker-a',
    fleetBinding: { configDigest: input.configDigest, destinationSnapshotId: 'snapshot-worker-a',
      destinationCapabilitiesDigest: input.destinations[0].capabilitiesDigest },
    thread: { threadId: 'destination-driver', projectId: 'project-worker-a', title: saved.launch.title,
      providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', options: neon,
      latestRunId: 'acceptance-run' },
    recentRuns: [row('acceptance-run', 1, { status: 'completed' })] });
  writeFileSync(`${s.dir}/pinned-roles.json`, input.roleSnapshot.text);
  return invoke(['--role', 'axstack-owner', '--roles', `${s.dir}/pinned-roles.json`, '--capabilities', capabilities,
    '--kind', 'launch', '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', saved),
    '--now', String(FLEET_NOW), '--config-digest', input.configDigest, '--verify', s.save('readback', readback)]);
}

const later = (v, extra = {}) => ({ ...v, thread: { ...v.thread, latestRunId: 'run-2' },
  recentRuns: [row('run-2', 2, extra), ...v.recentRuns.map((r) => ({ ...r, runId: r.runId }))] });

test('a started local first run with no reported executed model verifies, execution unknown', () => {
  const r = local();
  expect(r.status, r.output).toBe(0);
  expect(r.output).toMatch(/MATCH/);
  expect(r.output).toMatch(/execution: unknown/);
});

test('a reported executed model on the binding verifies execution', () => {
  const r = local((v) => ({ ...v, recentRuns: [row('run-1', 1, { executedModel: 'gemini-4-neon' })] }));
  expect(r.status, r.output).toBe(0);
  expect(r.output).not.toMatch(/execution: unknown/);
});

test('a later run on the same binding keeps the local first run verified', () => {
  const r = local((v) => ({ ...later(v), launch: v.launch }));
  expect(r.status, r.output).toBe(0);
});

test.each([
  ['a failed launch', (v) => ({ ...v, launch: { ...v.launch, status: 'failed' } }), /launch-status: fail/],
  ['a failed first run', (v) => ({ ...v, recentRuns: [row('run-1', 1, { status: 'failed' })] }), /launch-run-status: fail/],
  ['a second run presented as the first', (v) => ({ ...v, recentRuns: [row('run-1', 2)] }), /launch-run: fail/],
  ['a first run recorded on another model', (v) => ({ ...v, recentRuns: [row('run-1', 1, { model: 'claude-opus-5-5' })] }),
    /launch-run-model: fail/],
  ['a first run on another instance', (v) => ({ ...v, recentRuns: [row('run-1', 1, { providerInstanceId: 'claudeAgent' })] }),
    /launch-run-instance: fail/],
  ['a contradicting executed model', (v) => ({ ...v, recentRuns: [row('run-1', 1, { executedModel: 'claude-opus-5-5' })] }),
    /launch-run-executed-model: fail/],
  ['a later run on another binding', (v) => ({ ...later(v, { model: 'claude-opus-5-5', providerInstanceId: 'claudeAgent' }),
    launch: v.launch }), /launch-run-later: fail/],
  ['an approval-required request', (v) => ({ ...v, request: { ...v.request, runtimeMode: 'approval-required' } }),
    /launch-request-mode: fail/],
  ['a request without its mode', (v) => { const { runtimeMode: _m, ...request } = v.request; return { ...v, request }; },
    /launch-request-mode: unknown/],
])('local %s holds', (_, change, reason) => {
  const r = local(change);
  expect(r.status).toBe(2);
  expect(r.output).toMatch(reason);
});

test('a fleet acceptance first run verifies, and a later proceed run on the binding keeps it', () => {
  expect(fleet().status).toBe(0);
  const proceeded = fleet((v) => ({ ...v, thread: { ...v.thread, latestRunId: 'proceed-run' },
    recentRuns: [row('proceed-run', 2), ...v.recentRuns] }));
  expect(proceeded.status, proceeded.output).toBe(0);
});

test.each([
  ['a failed acceptance run', (v) => ({ ...v, recentRuns: [row('acceptance-run', 1, { status: 'failed' })] }), /run-started-status: fail/],
  ['no ordinal-1 run', (v) => ({ ...v, recentRuns: [row('acceptance-run', 2)] }), /run-started: unknown/],
  ['an acceptance run on another model', (v) => ({ ...v, recentRuns: [row('acceptance-run', 1, { model: 'claude-opus-5-5' })] }),
    /run-started-model: fail/],
  ['a later run on another binding', (v) => ({ ...v, thread: { ...v.thread, latestRunId: 'proceed-run' },
    recentRuns: [row('proceed-run', 2, { model: 'claude-opus-5-5' }), ...v.recentRuns] }), /run-started-later: fail/],
  ['a raw launch result naming another run', (v) => ({ ...v, launch: { threadId: 'destination-driver', runId: 'other',
    projectId: 'project-worker-a', status: 'running' } }), /run-started: (fail|unknown)/],
])('fleet %s holds', (_, change, reason) => {
  const r = fleet(change);
  expect(r.status).toBe(2);
  expect(r.output).toMatch(reason);
});
