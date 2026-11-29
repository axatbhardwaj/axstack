import { expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { canonical } from '../../skills/axstack/scripts/fleet-config.js';
import { selectDriver } from '../../skills/axstack/scripts/driver-select.js';
import { invoke, setup } from './dispatch-plan/fixtures.js';
import { driverFixture, neon, opus, reading } from './fleet-route-driver-fixture.js';
import { intakeFixture, NOW } from './fleet-route-intake-fixture.js';

// Ordinary entry point: `fleet-route.js plan` over a saved facts directory.
function plan(f) {
  const s = setup();
  mkdirSync(`${s.dir}/facts`);
  s.save('facts/input', f.bind());
  const r = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/fleet-route.js', 'plan', '--facts', `${s.dir}/facts`,
    '--config', s.save('config', f.config), '--config-digest', f.input.configDigest, '--now', String(NOW), '--json'],
  { stdout: 'pipe', stderr: 'pipe' });
  return { ...s, status: r.exitCode, error: r.stderr.toString(), report: r.stdout.length ? JSON.parse(r.stdout.toString()) : null };
}

// Only the origin is eligible. Its request pin (gpt-6.1-sol) is absent from the
// mixed catalog, so staffing must use the origin's computed driver pin instead.
function local(origin = [0.8, 0.8]) {
  const f = driverFixture();
  f.input.exclusions.hosts = {};
  f.only('personal-a');
  f.input.driverSelection.destinations['env-personal-a'] = reading('env-personal-a', origin);
  return f;
}

test.each([
  ['Neon', [0.8, 0.8], neon],
  ['Opus', [0.2, 0.2], opus],
])('a selected local origin keeps its computed %s pin in staffing and the outcome', (_, origin, binding) => {
  const r = plan(local(origin));
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'selected-local', selected: null,
    localDriver: { decision: { environmentId: 'env-personal-a', disposition: 'bind', binding } } });
  expect(r.report).not.toHaveProperty('launch');
  expect(r.report.terms).toContainEqual(expect.objectContaining({ code: 'driver-model', state: 'pass', environmentId: 'env-personal-a' }));
});

test('the local outcome replays to the same decision and a local launch binding', () => {
  const r = plan(local());
  const { facts, decision } = r.report.localDriver;
  const f = local(); const catalogText = f.bind().nativeDestinations['env-personal-a'].capabilities.valueText;
  expect(canonical(selectDriver(facts, catalogText, NOW))).toBe(canonical(decision));
  const s = setup();
  s.roles.roles.push({ ...s.roles.roles[0], id: 'axstack-owner' });
  const capabilities = `${s.dir}/origin-catalog.json`;
  writeFileSync(capabilities, catalogText);
  const out = invoke(['--role', 'axstack-owner', '--roles', s.save('roles', s.roles), '--capabilities', capabilities,
    '--kind', 'launch', '--driver-facts', s.save('driver-facts', facts), '--decision', s.save('decision', decision), '--now', String(NOW)]);
  expect(out.status, out.error).toBe(0);
  expect(JSON.parse(out.output).modelSelection).toEqual({ instanceId: 'antigravity', model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: 'medium' }] });
});

test('an unpinned origin still stays on its unchanged request staffing', () => {
  const f = intakeFixture();
  for (const host of f.config.hosts) if (host.environmentId !== f.input.origin.environmentId) f.input.exclusions.hosts[host.id] = 'fixture';
  const r = plan(f);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'selected-local', selected: null });
  expect(r.report).not.toHaveProperty('localDriver');
});

// Single-provider presets keep legacy placement and staffing with or without driverSelection.
function single(preset) {
  const f = intakeFixture();
  if (preset === 'claude-only') {
    Object.assign(f.input.request, { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: {} });
    for (const d of f.input.destinations) Object.assign(d.execution, { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: {} });
    f.input.staffing = { author: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' },
      reviewer: { providerInstanceId: 'codex', model: 'gpt-6.1-sol' }, advisers: [] };
  }
  return f;
}

test.each(['codex-only', 'claude-only'])('%s intake plans identically with or without driverSelection', (preset) => {
  const old = plan(single(preset));
  expect(old.status, old.error).toBe(0);
  expect(old.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a' } });
  const f = single(preset);
  f.input.driverSelection = { preset, destinations: { 'env-worker-a': reading('env-worker-a', [0.9, 0.9]) } };
  const next = plan(f);
  expect(next.status, next.error).toBe(0);
  expect(canonical(next.report)).toBe(canonical(old.report));
});
