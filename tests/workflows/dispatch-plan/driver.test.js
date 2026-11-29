import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { selectDriver } from '../../../skills/axstack/scripts/driver-select.js';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { NOW as LOCAL_NOW, OTHER_ACCOUNT, catalog, facts as localFacts } from '../driver-select-fixture.js';
import { driverFixture } from '../fleet-route-driver-fixture.js';
import { NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';

const neon = [{ id: 'thought_level', value: 'medium' }];
const opus = [{ id: 'effort', value: 'high' }];

// The owner role pins Sol; a plan-carried driver binding must replace it.
function fleet(options) {
  const s = setup(); const f = driverFixture(options);
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const input = f.bind();
  const capabilities = `${s.dir}/catalog.json`;
  writeFileSync(capabilities, input.nativeDestinations['env-worker-a'].capabilities.valueText);
  const saved = planIntake(input, NOW);
  // A mixed plan launches only with its run-pinned role snapshot bytes.
  writeFileSync(`${s.dir}/pinned-roles.json`, input.roleSnapshot.text);
  const args = () => ['--role', 'axstack-owner', '--roles', `${s.dir}/pinned-roles.json`, '--capabilities', capabilities,
    '--kind', 'launch', '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', saved),
    '--now', String(NOW), '--config-digest', input.configDigest];
  const readback = (instance, model, options) => ({ environmentId: 'env-worker-a', projectId: 'project-worker-a',
    fleetBinding: { configDigest: input.configDigest, destinationSnapshotId: 'snapshot-worker-a',
      destinationCapabilitiesDigest: input.destinations[0].capabilitiesDigest },
    thread: { threadId: 'destination-driver', projectId: 'project-worker-a', title: saved.launch.title,
      providerInstanceId: instance, model, runtimeMode: 'full-access', options, latestRunId: 'acceptance-run' },
    recentRuns: [{ runId: 'acceptance-run', ordinal: 1, status: 'completed', startedAt: '2026-11-29T13:40:00Z',
      providerInstanceId: instance, model }] });
  return { ...s, input, saved, args, readback };
}

const launch = (f) => {
  const out = `${f.dir}/launch.json`;
  const r = invoke([...f.args(), '--out', out]);
  return { ...r, payload: r.status === 0 ? JSON.parse(readFileSync(out, 'utf8')) : null };
};

test('fleet launch binds the plan-carried Neon binding of the selected host, not the owner role model', () => {
  const r = launch(fleet());
  expect(r.status, r.error).toBe(0);
  expect(r.payload).toMatchObject({ environmentId: 'env-worker-a', runtimeMode: 'full-access',
    modelSelection: { instanceId: 'antigravity', model: 'gemini-4-neon', options: neon } });
  expect(r.payload.clientRequestId).toBe('run:driver:task:a1');
});

test('swapped readings bind Opus High on the same host through one launch payload', () => {
  const r = launch(fleet({ a: [0.2, 0.2], b: [0.8, 0.8] }));
  expect(r.status, r.error).toBe(0);
  expect(r.payload.modelSelection).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: opus });
});

test('a changed account identity before launch invalidates the frozen plan', () => {
  const f = fleet();
  f.input.driverSelection.destinations['env-worker-a'].identity.dispatch.accountRef = OTHER_ACCOUNT;
  const r = invoke(f.args());
  expect(r.status).toBe(2);
  expect(r.error).toBe('dispatch-plan hold: intake-plan-mismatch\n');
});

test('effective settings must match the plan-carried binding', () => {
  const f = fleet();
  const ok = invoke([...f.args(), '--verify', f.save('readback', f.readback('antigravity', 'gemini-4-neon', neon))]);
  expect(ok.status, ok.error).toBe(0);
  expect(ok.output).toContain('MATCH');
  const high = invoke([...f.args(), '--verify', f.save('readback', f.readback('antigravity', 'gemini-4-neon',
    [{ id: 'thought_level', value: 'high' }]))]);
  expect(high.status).toBe(2);
  expect(high.output).toContain('options: fail');
  const sol = invoke([...f.args(), '--verify', f.save('readback', f.readback('codex', 'gpt-6.2-sol',
    [{ id: 'reasoningEffort', value: 'high' }]))]);
  expect(sol.status).toBe(2);
  expect(sol.output).toContain('model: fail');
});

function local(change = (v) => v) {
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const capabilities = `${s.dir}/local-catalog.json`;
  writeFileSync(capabilities, JSON.stringify(catalog()));
  const f = change(localFacts());
  const decision = selectDriver(f, readFileSync(capabilities, 'utf8'), LOCAL_NOW);
  const args = (saved = decision) => ['--role', 'axstack-owner', '--roles', s.save('roles', s.roles),
    '--capabilities', capabilities, '--kind', 'launch', '--driver-facts', s.save('driver-facts', f),
    '--decision', s.save('decision', saved), '--now', String(LOCAL_NOW)];
  return { ...s, decision, args };
}

test('a local authorized start emits the replayed decision binding', () => {
  const f = local();
  const r = invoke(f.args());
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.output)).toMatchObject({ runtimeMode: 'full-access',
    modelSelection: { instanceId: 'antigravity', model: 'gemini-4-neon', options: neon },
    driver: { driver: 'neon-medium', reason: 'automatic-neon', activation: 'active' } });
});

test('a tampered saved decision holds before any launch payload', () => {
  const f = local();
  const r = invoke(f.args({ ...f.decision, driver: 'neon-high' }));
  expect(r.status).toBe(2);
  expect(r.error).toBe('dispatch-plan hold: driver-decision-mismatch\n');
  expect(r.output).toBe('');
});

test.each([
  ['hold', (v) => ({ ...v, explicit: { model: 'neon', effort: 'low' } }), 'disallowed-google-binding'],
  ['manual', (v) => ({ ...v, entry: 'manual', manual: { current: { providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' } } }), 'manual-automatic-mismatch'],
])('a %s decision produces zero launch payloads', (_, change, reason) => {
  const f = local(change);
  const r = invoke(f.args());
  expect(r.status).toBe(2);
  expect(r.error).toContain(reason);
  expect(r.output).toBe('');
});

test('local verification compares the effective thread with the decision binding', () => {
  const f = local();
  // The launch identity (submitted request, raw launch result, first run) joins the new thread.
  const selection = { instanceId: 'antigravity', model: 'gemini-4-neon', options: neon };
  const thread = (options) => ({ thread: { threadId: 'new-driver', projectId: 'project-local', title: 'Driver',
    latestRunId: 'run-1', providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', options },
  request: { clientRequestId: 'run:driver:a1', environmentId: 'env-local', projectId: 'project-local', title: 'Driver',
    modelSelection: selection, runtimeMode: 'full-access' },
  launch: { projectId: 'project-local', threadId: 'new-driver', runId: 'run-1', status: 'running', modelSelection: selection },
  recentRuns: [{ runId: 'run-1', ordinal: 1, status: 'running', startedAt: '2026-11-29T13:40:05Z', providerInstanceId: 'antigravity', model: 'gemini-4-neon', }] });
  expect(invoke([...f.args(), '--verify', f.save('readback', thread(neon))]).status).toBe(0);
  const r = invoke([...f.args(), '--verify', f.save('readback', thread([{ id: 'thought_level', value: 'low' }]))]);
  expect(r.status).toBe(2);
  expect(r.output).toContain('options: fail');
});

test.each([
  ['task kind', (a) => { a[a.indexOf('launch')] = 'task'; }],
  ['mixed fleet and driver flags', (a) => { a.push('--recommendation', a[a.indexOf('--decision') + 1]); }],
  ['missing --now', (a) => { a.splice(a.indexOf('--now'), 2); }],
])('%s is rejected as an argument error', (_, change) => {
  const f = local(); const a = f.args(); change(a);
  expect(invoke(a).status).toBe(1);
});
