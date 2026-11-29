// A mixed intake plan staffs from the run-pinned role snapshot (fleet-input roleSnapshot, exact
// text + SHA-256). dispatch-plan launches it only when its --roles file is exactly those bytes,
// for a destination launch and for a selected-local origin stay alike. Legacy plans are unchanged.
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { driverFixture, reading, roleSnapshot } from '../fleet-route-driver-fixture.js';
import { intakeFixture, NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';

const weakened = (roles) => roles.map((r) => (r.id === 'axstack-author' ? { ...r, thinkingOptionId: 'medium' } : r));

function launch(f, { roles, environmentId = 'env-worker-a', plan, catalog = (c) => c } = {}) {
  const s = setup();
  const input = f.bind();
  const saved = plan ?? planIntake(input, NOW);
  const rolesPath = `${s.dir}/roles.json`;
  Bun.write(rolesPath, roles ?? input.roleSnapshot?.text ?? JSON.stringify(s.roles));
  const capabilities = s.save('catalog', catalog(JSON.parse(input.nativeDestinations[environmentId].capabilities.valueText)));
  const r = invoke(['--role', 'axstack-owner', '--roles', rolesPath, '--capabilities', capabilities, '--kind', 'launch',
    '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', saved), '--now', String(NOW),
    '--config-digest', input.configDigest, '--out', `${s.dir}/launch.json`]);
  // Launch payloads exceed the inline limit; the saved report is the plan output.
  const output = r.status === 0 && existsSync(`${s.dir}/launch.json`) ? readFileSync(`${s.dir}/launch.json`, 'utf8') : '';
  return { ...r, output, saved, input };
}

const local = () => {
  const f = driverFixture();
  f.input.exclusions.hosts = {};
  f.only('personal-a');
  f.input.driverSelection.destinations['env-personal-a'] = reading('env-personal-a', [0.8, 0.8]);
  return f;
};

test('a mixed destination launch binds with the exact run-pinned roles bytes', () => {
  const r = launch(driverFixture());
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.output).modelSelection).toMatchObject({ instanceId: 'antigravity', model: 'gemini-4-neon' });
});

test('a mixed destination launch holds when --roles differs from the pinned snapshot', () => {
  const r = launch(driverFixture(), { roles: roleSnapshot(weakened).text });
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
  expect(r.error).toMatch(/role-snapshot/);
});

test('a saved mixed plan does not replay against an altered role snapshot input', () => {
  const f = driverFixture();
  const saved = planIntake(f.bind(), NOW);
  f.input.roleSnapshot = roleSnapshot(weakened);
  const r = launch(f, { plan: saved, roles: f.input.roleSnapshot.text });
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
});

test('a legacy intake plan without driver selection keeps its roles handling', () => {
  const f = intakeFixture();
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-driver', provider: 'codex', model: 'gpt-6.1-sol' });
  const input = f.bind();
  const plan = planIntake(input, NOW);
  mkdirSync(`${s.dir}/x`, { recursive: true });
  const capabilities = s.save('catalog', JSON.parse(input.nativeDestinations[plan.selected.environmentId].capabilities.valueText));
  const r = invoke(['--role', 'axstack-driver', '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', plan),
    '--now', String(NOW), '--config-digest', input.configDigest, '--out', `${s.dir}/launch.json`]);
  expect(r.status, r.error).toBe(0);
});

test('a selected-local origin stay launches its plan-carried local driver with the pinned roles', () => {
  const f = local();
  const r = launch(f, { environmentId: 'env-personal-a' });
  expect(r.saved).toMatchObject({ disposition: 'stay', reason: 'selected-local' });
  expect(r.status, r.error).toBe(0);
  const plan = JSON.parse(r.output);
  expect(plan.modelSelection).toEqual({ instanceId: 'antigravity', model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: 'medium' }] });
  expect(plan).not.toHaveProperty('environmentId');
});

test.each([
  ['altered roles bytes', { roles: roleSnapshot(weakened).text }, /role-snapshot/],
  ['a catalog other than the origin bytes', { catalog: (c) => ({ ...c, providers: c.providers.slice(1) }) }, /capabilities/],
])('a selected-local origin stay holds with %s', (_, options, reason) => {
  const r = launch(local(), { environmentId: 'env-personal-a', ...options });
  expect(r.status).toBe(2);
  expect(r.output).toBe('');
  expect(r.error).toMatch(reason);
});

// The selector ignores driverSelection for non-mixed presets, so such a plan is not mixed and
// carries no role snapshot: an inert driverSelection must not hold the ordinary launch.
test.each([
  ['without driverSelection', () => {}],
  ['with an inert non-mixed driverSelection', (input) => { input.driverSelection = { preset: 'codex-only', destinations: {} }; }],
])('a non-mixed intake plan %s launches with ordinary roles and no roleSnapshot', (_, change) => {
  const f = intakeFixture();
  change(f.input);
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-driver', provider: 'codex', model: 'gpt-6.1-sol' });
  const input = f.bind();
  expect(input.roleSnapshot).toBeUndefined();
  const plan = planIntake(input, NOW);
  expect(plan.disposition).toBe('launch');
  const capabilities = s.save('catalog', JSON.parse(input.nativeDestinations[plan.selected.environmentId].capabilities.valueText));
  const r = invoke(['--role', 'axstack-driver', '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', plan),
    '--now', String(NOW), '--config-digest', input.configDigest, '--out', `${s.dir}/launch.json`]);
  expect(r.status, r.error).toBe(0);
});
