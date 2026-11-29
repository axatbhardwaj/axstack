import { expect, test } from 'bun:test';
import { mkdirSync } from 'node:fs';
import { snapshotAdmission } from '../../skills/axstack/scripts/mixed-staffing.js';
import { setup } from './dispatch-plan/fixtures.js';
import { driverFixture, reading, roleSnapshot } from './fleet-route-driver-fixture.js';
import { NOW } from './fleet-route-intake-fixture.js';

// One admission rule before ranking: when run roles carry any explicit instance pin,
// a remote destination needs its own validated snapshot. Ordinary `fleet-route.js plan`.
const pinned = (id, instance) => (roles) => roles.map((r) => r.id === id ? { ...r, providerInstanceId: instance } : r);
const originPin = () => roleSnapshot(pinned('axstack-author', 'claudeAgent'));

function fixture({ pins = true, bOwn = true, named } = {}) {
  const f = driverFixture({ a: [0.9, 0.9], b: [0.9, 0.9] });
  if (pins) f.input.roleSnapshot = originPin();
  f.input.roleSnapshots = bOwn ? { 'env-worker-b': originPin() } : {};
  if (named) { f.input.intake.namedHost = named; f.input.exclusions.hosts = {}; f.only(named); }
  return f;
}

function plan(f) {
  const s = setup();
  mkdirSync(`${s.dir}/facts`);
  s.save('facts/input', f.bind());
  const r = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/fleet-route.js', 'plan', '--facts', `${s.dir}/facts`,
    '--config', s.save('config', f.config), '--config-digest', f.input.configDigest, '--now', String(NOW), '--json'],
  { stdout: 'pipe', stderr: 'pipe' });
  const report = r.stdout.length ? JSON.parse(r.stdout.toString()) : null;
  return { status: r.exitCode, error: r.stderr.toString(), report,
    staffing: (env) => report?.terms.find((t) => t.code === 'local-staffing' && t.environmentId === env) };
}

test('preferred A without its own snapshot is unbindable; valid B is chosen with no supplied exclusion', () => {
  const f = fixture();
  expect(Object.keys(f.input.exclusions.hosts)).not.toContain('worker-a');
  const r = plan(f);
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
  expect(r.staffing('env-worker-a')).toMatchObject({ state: 'unknown', evidence: { reason: 'destination-role-snapshot-required' } });
  expect(JSON.parse(r.report.launch.message).roleSnapshotDigest).toBe(f.input.roleSnapshots['env-worker-b'].digest);
});

// The established no-eligible-host rule: stay with proven local staffing, else hold.
// This fixture's unpinned origin request is absent from the mixed catalog, so it holds.
test('no remote with its own snapshot under an origin pin: no launch, established stay/hold', () => {
  const r = plan(fixture({ bOwn: false }));
  expect(r.status, r.error).toBe(2);
  expect(r.report).toMatchObject({ disposition: 'hold', reason: 'local-staffing-unproven' });
  expect(r.report).not.toHaveProperty('launch');
  for (const env of ['env-worker-a', 'env-worker-b']) {
    expect(r.staffing(env)).toMatchObject({ state: 'unknown', evidence: { reason: 'destination-role-snapshot-required' } });
  }
});

test('a named remote without its own snapshot under an origin pin never launches', () => {
  const r = plan(fixture({ bOwn: false, named: 'worker-a' }));
  expect(r.report).not.toHaveProperty('launch');
  expect(r.staffing('env-worker-a').state).toBe('unknown');
});

test('a genuinely unpinned run keeps the canonical remote fallback', () => {
  const r = plan(fixture({ pins: false, bOwn: false }));
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a' } });
  expect(r.staffing('env-worker-a').state).toBe('pass');
});

test('a selected-local origin keeps its own pinned run snapshot', () => {
  const f = fixture({ bOwn: false });
  f.input.exclusions.hosts = {}; f.only('personal-a');
  f.input.driverSelection.destinations['env-personal-a'] = reading('env-personal-a', [0.8, 0.8]);
  const r = plan(f);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'selected-local' });
  expect(r.staffing('env-personal-a')).toMatchObject({ state: 'pass', evidence: { destinationRoleSnapshotDigest: f.input.roleSnapshot.digest } });
});

test('non-mixed plans ignore the admission rule', () => {
  const f = fixture({ bOwn: false }); delete f.input.driverSelection;
  const pinnedPlan = plan(f).report;
  delete f.input.roleSnapshot; delete f.input.roleSnapshots;
  expect(pinnedPlan).toEqual(plan(f).report);
});

test.each([
  ['a tampered own snapshot', (f) => { f.input.roleSnapshots['env-worker-b'].text += ' '; }, 1],
  ['a malformed snapshot map', (f) => { f.input.roleSnapshots = []; }, 1],
])('%s is an input error', (_, change, status) => {
  const f = fixture(); change(f);
  const r = plan(f);
  expect(r.status).toBe(status);
});

test('an own snapshot that differs in requirements cannot admit B, and A stays unbindable', () => {
  const f = fixture();
  f.input.roleSnapshots['env-worker-b'] = roleSnapshot((roles) => pinned('axstack-author', 'claudeAgent')(roles)
    .map((r) => r.id === 'axstack-author' ? { ...r, thinkingOptionId: 'medium' } : r));
  const r = plan(f);
  expect(r.report).not.toHaveProperty('launch');
  expect(r.staffing('env-worker-b').state).toBe('fail');
});

// Class invariant: every launch plan selects a host the shared admission rule admits.
const matrix = [];
for (const pins of [false, true]) for (const bOwn of [false, true]) for (const named of [undefined, 'worker-a', 'worker-b']) matrix.push([pins, bOwn, named]);
test.each(matrix)('admission invariant: pins=%p bOwn=%p named=%p', (pins, bOwn, named) => {
  const f = fixture({ pins, bOwn, named });
  const r = plan(f);
  expect([0, 2], r.error).toContain(r.status);
  if (r.report.disposition !== 'launch') return;
  const env = r.report.selected.environmentId;
  const runRoles = JSON.parse(f.input.roleSnapshot.text).roles;
  expect(snapshotAdmission(runRoles, Object.hasOwn(f.input.roleSnapshots, env)).admitted).toBe(true);
  expect(r.staffing(env).state).toBe('pass');
});

test.each([
  ['unpinned run roles without own bytes', JSON.parse(roleSnapshot().text).roles, false, true, null],
  ['pinned run roles with own bytes', JSON.parse(originPin().text).roles, true, true, null],
  ['pinned run roles without own bytes', JSON.parse(originPin().text).roles, false, false, 'destination-role-snapshot-required'],
  ['malformed run roles', null, false, false, 'role-snapshot-schema'],
])('snapshotAdmission: %s', (_, roles, own, admitted, reason) => {
  expect(snapshotAdmission(roles, own)).toEqual({ admitted, reason });
});
