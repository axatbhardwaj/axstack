// Review F3: a mixed driver decision binds only the driver role, and a local new-driver launch is
// verified against its own submitted request, the raw t3_thread_launch result and that new thread.
// T3 returns {projectId,threadId,runId,status,modelSelection,link?}; the request carries
// {clientRequestId,environmentId,projectId,title,modelSelection,...}. Each fact is read from its source.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { selectDriver } from '../../../skills/axstack/scripts/driver-select.js';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { NOW, catalog, facts } from '../driver-select-fixture.js';
import { driverFixture } from '../fleet-route-driver-fixture.js';
import { NOW as FLEET_NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';

const selection = { instanceId: 'antigravity', model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'medium' }] };

function local(role = 'axstack-owner') {
  const s = setup();
  for (const id of ['axstack-owner', 'axstack-planner-opus']) s.roles.roles.push({ ...s.roles.roles[0], id });
  const capabilities = `${s.dir}/local-catalog.json`;
  writeFileSync(capabilities, JSON.stringify(catalog()));
  const f = facts();
  const decision = selectDriver(f, readFileSync(capabilities, 'utf8'), NOW);
  const args = (extra = []) => ['--role', role, '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--driver-facts', s.save('facts', f), '--decision', s.save('decision', decision),
    '--now', String(NOW), ...extra];
  return { ...s, args };
}

// One consistent local launch: submitted request, raw native result and the new thread's reads.
function launched(change = (v) => v) {
  return change({
    request: { clientRequestId: 'run:driver:local:a1', environmentId: 'env-local', projectId: 'project-local',
      title: 'Driver · mixed task', modelSelection: selection, runtimeMode: 'full-access' },
    launch: { projectId: 'project-local', threadId: 'new-driver', runId: 'run-1', status: 'running', modelSelection: selection },
    thread: { threadId: 'new-driver', projectId: 'project-local', title: 'Driver · mixed task', latestRunId: 'run-1',
      providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access' },
    recentRuns: [{ runId: 'run-1', ordinal: 1, status: 'running', startedAt: '2026-11-29T13:40:05Z', providerInstanceId: 'antigravity', model: 'gemini-4-neon' }],
    configure: { threadId: 'new-driver', modelSelection: selection, runtimeMode: 'full-access', interactionMode: 'default' },
  });
}

const verify = (readback) => { const f = local(); return invoke(f.args(['--verify', f.save('readback', readback)])); };

test('a mixed driver decision never replaces a purpose-bound role binding', () => {
  const r = invoke(local('axstack-planner-opus').args());
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
  expect(r.error).toMatch(/driver role/);
});

test('a fleet driver plan never binds a non-driver role', () => {
  const s = setup(); const f = driverFixture();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-planner-opus' });
  const input = f.bind();
  const capabilities = `${s.dir}/catalog.json`;
  writeFileSync(capabilities, input.nativeDestinations['env-worker-a'].capabilities.valueText);
  writeFileSync(`${s.dir}/pinned-roles.json`, input.roleSnapshot.text);
  const r = invoke(['--role', 'axstack-planner-opus', '--roles', `${s.dir}/pinned-roles.json`, '--capabilities', capabilities,
    '--kind', 'launch', '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', planIntake(input, FLEET_NOW)),
    '--now', String(FLEET_NOW), '--config-digest', input.configDigest]);
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
  expect(r.error).toMatch(/driver role/);
});

test('the launched thread, its first run and the submitted request verify the local driver', () => {
  const r = verify(launched());
  expect(r.status, r.output).toBe(0);
  expect(r.output).toMatch(/MATCH/);
});

test.each([
  ['an unrelated pre-existing thread with the same settings', (v) => ({ ...v,
    thread: { ...v.thread, threadId: 'old-thread' }, configure: { ...v.configure, threadId: 'old-thread' } }), /launch-thread: fail/],
  ['a run other than the launch run', (v) => ({ ...v, thread: { ...v.thread, latestRunId: 'run-0' },
    recentRuns: [{ runId: 'run-0', ordinal: 1, status: 'completed', startedAt: '2026-11-29T13:00:00Z' }] }), /launch-run: unknown/],
  ['a request to another environment than the observed one', (v) => ({ ...v, request: { ...v.request, environmentId: 'env-other' } }),
    /launch-environment: fail/],
  ['a launch into another project', (v) => ({ ...v, launch: { ...v.launch, projectId: 'project-other' } }), /launch-result-project: fail/],
  ['another title on the thread', (v) => ({ ...v, thread: { ...v.thread, title: 'Other' } }), /launch-title: fail/],
  ['a request for another binding', (v) => ({ ...v, request: { ...v.request, modelSelection: { ...selection,
    options: [{ id: 'thought_level', value: 'high' }] } } }), /launch-request-selection: fail/],
  ['no raw launch result', (v) => { const { launch: _l, ...rest } = v; return rest; }, /launch-thread: unknown/],
  ['no submitted request', (v) => { const { request: _r, ...rest } = v; return rest; }, /launch-request: unknown/],
])('%s holds', (_, change, reason) => {
  const r = verify(launched(change));
  expect(r.status).toBe(2);
  expect(r.output).toMatch(reason);
});
