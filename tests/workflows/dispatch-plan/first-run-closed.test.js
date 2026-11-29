// Review r3 F3: driver launch readback is closed-world against the T3 0.1.13 contract.
// recentRuns rows (OrchestratorMcpThreadRun) always carry runId, ordinal, status
// (OrchestrationV2RunStatus), providerInstanceId, model, requestedAt, startedAt|null, completedAt|null
// and optionally executedModel (string|null). The raw t3_thread_launch result is {threadId, link?,
// projectId, modelSelection, runId|null, status: OrchestrationV2RunStatus|null}. A missing, empty,
// unrecognized or contradictory required value holds; rolled_back and other failures fail.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { selectDriver } from '../../../skills/axstack/scripts/driver-select.js';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { NOW, catalog, facts } from '../driver-select-fixture.js';
import { driverFixture, reading } from '../fleet-route-driver-fixture.js';
import { NOW as FLEET_NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';

const neon = [{ id: 'thought_level', value: 'medium' }];
const selection = { instanceId: 'antigravity', model: 'gemini-4-neon', options: neon };
// Key set and values as in a saved T3 0.1.13 driver read (synthetic run ID).
const row = (runId, ordinal = 1, extra = {}) => ({ runId, ordinal, status: 'completed', providerInstanceId: 'antigravity',
  model: 'gemini-4-neon', executedModel: null, requestedAt: '2026-11-29T14:24:08.301Z',
  startedAt: '2026-11-29T14:24:08.330Z', completedAt: '2026-11-29T14:24:52.997Z', ...extra });
const raw = (threadId, runId, projectId, extra = {}) => ({ threadId, link: `t3-thread://x/${threadId}`, projectId,
  modelSelection: selection, runId, status: 'running', ...extra });
const clone = (v) => structuredClone(v);

function localVerify(readback) {
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const capabilities = `${s.dir}/local-catalog.json`;
  writeFileSync(capabilities, JSON.stringify(catalog()));
  const f = facts();
  const decision = selectDriver(f, readFileSync(capabilities, 'utf8'), NOW);
  return invoke(['--role', 'axstack-owner', '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--driver-facts', s.save('facts', f), '--decision', s.save('decision', decision),
    '--now', String(NOW), '--verify', s.save('readback', readback)]);
}
const localBase = () => ({
  request: { clientRequestId: 'run:driver:a1', environmentId: 'env-local', projectId: 'project-local', title: 'Driver',
    modelSelection: selection, runtimeMode: 'full-access' },
  launch: raw('new-driver', 'run-1', 'project-local'),
  thread: { threadId: 'new-driver', projectId: 'project-local', title: 'Driver', latestRunId: 'run-1',
    providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', options: neon },
  recentRuns: [row('run-1')],
});

function fleetVerify(f, readback, environmentId = 'env-worker-a') {
  const s = setup();
  const input = f.bind();
  const saved = planIntake(input, FLEET_NOW);
  writeFileSync(`${s.dir}/pinned-roles.json`, input.roleSnapshot.text);
  writeFileSync(`${s.dir}/catalog.json`, input.nativeDestinations[environmentId].capabilities.valueText);
  return { saved, input, verify: (v) => invoke(['--role', 'axstack-owner', '--roles', `${s.dir}/pinned-roles.json`,
    '--capabilities', `${s.dir}/catalog.json`, '--kind', 'launch', '--fleet-input', s.save('input', input),
    '--recommendation', s.save('plan', saved), '--now', String(FLEET_NOW), '--config-digest', input.configDigest,
    '--verify', s.save('readback', v(readback(input, saved)))]) };
}
const fleetBase = (withRaw) => (input, saved) => ({ environmentId: 'env-worker-a', projectId: 'project-worker-a',
  fleetBinding: { configDigest: input.configDigest, destinationSnapshotId: 'snapshot-worker-a',
    destinationCapabilitiesDigest: input.destinations[0].capabilitiesDigest },
  ...(withRaw ? { launch: raw('destination-driver', 'acceptance-run', 'project-worker-a') } : {}),
  thread: { threadId: 'destination-driver', projectId: 'project-worker-a', title: saved.launch.title,
    providerInstanceId: 'antigravity', model: 'gemini-4-neon', runtimeMode: 'full-access', options: neon,
    latestRunId: 'acceptance-run' },
  recentRuns: [row('acceptance-run')] });

// Entry shapes: local driver, fleet with its raw launch result, and fleet reply-loss (row only).
const shapes = {
  local: () => ({ run: (change) => localVerify(change(localBase())) }),
  'fleet raw': () => { const h = fleetVerify(driverFixture(), fleetBase(true)); return { run: (change) => h.verify(change) }; },
  'fleet reply-loss': () => { const h = fleetVerify(driverFixture(), fleetBase(false)); return { run: (change) => h.verify(change) }; },
};
const firstRow = (v, edit) => { const c = clone(v); edit(c.recentRuns[0]); return c; };
const rowCases = [
  ['deleted runId', (r) => { delete r.runId; }], ['empty runId', (r) => { r.runId = ''; }],
  ['deleted ordinal', (r) => { delete r.ordinal; }], ['second ordinal', (r) => { r.ordinal = 2; }],
  ['deleted status', (r) => { delete r.status; }], ['empty status', (r) => { r.status = ''; }],
  ['rolled_back status', (r) => { r.status = 'rolled_back'; }], ['unrecognized status', (r) => { r.status = 'done'; }],
  ['not-started status', (r) => { r.status = 'queued'; }], ['deleted startedAt', (r) => { delete r.startedAt; }],
  ['null startedAt', (r) => { r.startedAt = null; }],
  ['deleted instance', (r) => { delete r.providerInstanceId; }], ['empty instance', (r) => { r.providerInstanceId = ''; }],
  ['contradictory instance', (r) => { r.providerInstanceId = 'claudeAgent'; }],
  ['deleted model', (r) => { delete r.model; }], ['empty model', (r) => { r.model = ''; }],
  ['contradictory model', (r) => { r.model = 'claude-opus-5-5'; }],
  ['contradictory executed model', (r) => { r.executedModel = 'claude-opus-5-5'; }],
];

for (const [shape, make] of Object.entries(shapes)) {
  test(`${shape}: a complete native first run verifies, execution unknown`, () => {
    const r = make().run((v) => v);
    expect(r.status, r.output).toBe(0);
    expect(r.output).toMatch(/MATCH/);
    expect(r.output).toMatch(/execution: unknown/);
  });

  test(`${shape}: a later same-binding proceed run keeps the first-run join`, () => {
    const r = make().run((v) => ({ ...v, thread: { ...v.thread, latestRunId: 'proceed-run' },
      recentRuns: [row('proceed-run', 2, { status: 'running', completedAt: null }), ...v.recentRuns] }));
    expect(r.status, r.output).toBe(0);
  });

  test.each(rowCases)(`${shape}: first run with %s holds`, (_, edit) => {
    const r = make().run((v) => firstRow(v, edit));
    expect(r.status, r.output).toBe(2);
    expect(r.output).not.toMatch(/\nMATCH/);
  });

  test(`${shape}: duplicate ordinal-1 rows or duplicate run IDs hold`, () => {
    const h = make();
    for (const change of [(v) => ({ ...v, recentRuns: [...v.recentRuns, row('other-run')] }),
      (v) => ({ ...v, recentRuns: [...v.recentRuns, { ...v.recentRuns[0], ordinal: 2 }] })]) {
      const r = h.run(change);
      expect(r.status).toBe(2);
    }
  });

  test(`${shape}: a later run cannot rescue a bad first run, and a contradicting later run fails`, () => {
    const h = make();
    const rescued = h.run((v) => ({ ...v, recentRuns: [row('proceed-run', 2), { ...v.recentRuns[0], status: 'failed' }] }));
    expect(rescued.status).toBe(2);
    const later = h.run((v) => ({ ...v, recentRuns: [row('proceed-run', 2, { model: 'claude-opus-5-5' }), ...v.recentRuns] }));
    expect(later.status).toBe(2);
    expect(later.output).toMatch(/later: fail/);
  });
}

const rawCases = [
  ['deleted threadId', (l) => { delete l.threadId; }], ['empty threadId', (l) => { l.threadId = ''; }],
  ['contradictory threadId', (l) => { l.threadId = 'old-thread'; }],
  ['deleted runId', (l) => { delete l.runId; }], ['null runId', (l) => { l.runId = null; }],
  ['contradictory runId', (l) => { l.runId = 'other-run'; }],
  ['deleted status', (l) => { delete l.status; }], ['null status', (l) => { l.status = null; }],
  ['rolled_back status', (l) => { l.status = 'rolled_back'; }], ['failed status', (l) => { l.status = 'failed'; }],
  ['unrecognized status', (l) => { l.status = 'ok'; }],
  ['deleted project', (l) => { delete l.projectId; }], ['contradictory project', (l) => { l.projectId = 'project-other'; }],
  ['deleted modelSelection', (l) => { delete l.modelSelection; }],
  ['contradictory instance', (l) => { l.modelSelection = { ...l.modelSelection, instanceId: 'claudeAgent' }; }],
  ['contradictory model', (l) => { l.modelSelection = { ...l.modelSelection, model: 'claude-opus-5-5' }; }],
  ['contradictory options', (l) => { l.modelSelection = { ...l.modelSelection, options: [{ id: 'thought_level', value: 'high' }] }; }],
  ['partial reply', (l) => { for (const k of Object.keys(l)) if (k !== 'threadId') delete l[k]; }],
];
for (const shape of ['local', 'fleet raw']) {
  test.each(rawCases)(`${shape}: raw launch result with %s holds even with a correct thread and first row`, (_, edit) => {
    const r = shapes[shape]().run((v) => { const c = clone(v); edit(c.launch); return c; });
    expect(r.status, r.output).toBe(2);
    expect(r.output).not.toMatch(/\nMATCH/);
  });

  test(`${shape}: an early raw status and a later row stage both verify`, () => {
    for (const status of ['preparing', 'queued', 'starting', 'running']) {
      const r = shapes[shape]().run((v) => ({ ...v, launch: { ...v.launch, status } }));
      expect(r.status, `${status}: ${r.output}`).toBe(0);
    }
  });

  test(`${shape}: a raw result without options still joins its instance and model`, () => {
    const r = shapes[shape]().run((v) => ({ ...v, launch: { ...v.launch, modelSelection: { instanceId: 'antigravity',
      model: 'gemini-4-neon' } } }));
    expect(r.status, r.output).toBe(0);
  });
}

test('a selected-local stay verifies its new driver by the same closed first-run join', () => {
  const f = driverFixture();
  f.input.exclusions.hosts = {};
  f.only('personal-a');
  f.input.driverSelection.destinations['env-personal-a'] = reading('env-personal-a', [0.8, 0.8]);
  const s = setup();
  const input = f.bind();
  const saved = planIntake(input, FLEET_NOW);
  expect(saved.disposition).toBe('stay');
  writeFileSync(`${s.dir}/pinned-roles.json`, input.roleSnapshot.text);
  writeFileSync(`${s.dir}/catalog.json`, input.nativeDestinations['env-personal-a'].capabilities.valueText);
  const verify = (readback) => invoke(['--role', 'axstack-owner', '--roles', `${s.dir}/pinned-roles.json`,
    '--capabilities', `${s.dir}/catalog.json`, '--kind', 'launch', '--fleet-input', s.save('input', input),
    '--recommendation', s.save('plan', saved), '--now', String(FLEET_NOW), '--config-digest', input.configDigest,
    '--verify', s.save('readback', readback)]);
  const good = { ...localBase(), request: { ...localBase().request, environmentId: 'env-personal-a' } };
  expect(verify(good).status).toBe(0);
  expect(verify(firstRow(good, (r) => { r.status = 'rolled_back'; })).status).toBe(2);
  expect(verify(firstRow(good, (r) => { delete r.model; })).status).toBe(2);
});
