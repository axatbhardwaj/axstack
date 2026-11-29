import { expect, test } from 'bun:test';
import { planIntake } from '../../skills/axstack/scripts/fleet-route-plan.js';
import { catalog } from './driver-select-fixture.js';
import { driverFixture, neon, opus, sha } from './fleet-route-driver-fixture.js';
import { intakeFixture, NOW } from './fleet-route-intake-fixture.js';

const plan = (f) => planIntake(f.bind(), NOW);

test('two hosts with opposite readings: placement unchanged, binding from the selected host only', () => {
  const r = plan(driverFixture());
  expect(r).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a', driver: { driver: 'neon-medium', binding: neon } } });
  expect(JSON.parse(r.launch.message).driverBinding).toEqual(neon);
  expect(r.launch.environmentId).toBe('env-worker-a');
});

test('swapped readings keep the same placement and repin the selected host to Opus', () => {
  const r = plan(driverFixture({ a: [0.2, 0.2], b: [0.8, 0.8] }));
  expect(r).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a', driver: { driver: 'opus-high', binding: opus } } });
  expect(JSON.parse(r.launch.message).driverBinding).toEqual(opus);
});

test('a missing observation selects Opus there; another host never supplies it', () => {
  const f = driverFixture({ b: [0.9, 0.9] });
  delete f.input.driverSelection.destinations['env-worker-a'];
  const r = plan(f);
  expect(r.selected).toMatchObject({ hostId: 'worker-a', driver: { driver: 'opus-high', reason: 'quota-unknown' } });
});

test('a destination catalog without its selected driver excludes only that host', () => {
  const f = driverFixture({ a: [0.2, 0.2] });
  const text = JSON.stringify(catalog({ opus: false }));
  f.input.nativeDestinations['env-worker-a'].capabilities.valueText = text;
  f.input.destinations[0].capabilitiesDigest = sha(text);
  f.input.staffing.reviewer = { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'medium' } };
  const r = plan(f);
  expect(r.selected).toMatchObject({ hostId: 'worker-b', driver: { driver: 'opus-high' } });
  expect(r.terms).toContainEqual(expect.objectContaining({ code: 'driver-selection', state: 'fail', environmentId: 'env-worker-a' }));
});

test('explicit Neon High overrides the reserve on the selected host', () => {
  const f = driverFixture({ a: [0.1, 0.1] });
  f.input.driverSelection.explicit = { model: 'neon', effort: 'high' };
  expect(plan(f).selected.driver).toMatchObject({ driver: 'neon-high', reason: 'explicit-neon' });
});

test('confirmed exhaustion of an explicit driver everywhere holds instead of switching', () => {
  const f = driverFixture();
  f.input.driverSelection.explicit = { model: 'neon' };
  for (const o of Object.values(f.input.driverSelection.destinations)) {
    o.exhaustion = [{ providerInstanceId: 'antigravity', evidence: 'native://launch-error/quota' }];
  }
  const r = plan(f);
  expect(r).toMatchObject({ disposition: 'hold', reason: 'driver-selection-hold' });
  expect(r).not.toHaveProperty('launch');
});

test('automatic Neon stays held without reviewed activation, reporting the recommendation', () => {
  const r = plan(driverFixture({ automaticNeon: null }));
  expect(r.selected.driver).toMatchObject({ driver: 'opus-high', recommended: 'neon-medium', activation: 'held' });
});

test('a scoped pilot grant lets one automatic start bind Neon for the activation proof', () => {
  const f = driverFixture({ automaticNeon: false });
  f.input.driverSelection.pilot = { grantCitation: 'user-message://neon-driver-pilot' };
  expect(plan(f).selected.driver).toMatchObject({ driver: 'neon-medium', activation: 'pilot' });
});

test('without driverSelection the plan keeps the request pin and carries no driver decision', () => {
  const f = intakeFixture();
  const r = plan(f);
  expect(r.disposition).toBe('launch');
  expect(r.selected).not.toHaveProperty('driver');
  expect(JSON.parse(r.launch.message)).not.toHaveProperty('driverBinding');
});

test('a supplied pinned marker cannot bypass the execution check for unpinned plans', () => {
  const f = intakeFixture();
  f.input.driverPins = { 'env-worker-a': neon };
  for (const d of f.input.destinations) d.execution.model = 'other-model';
  expect(plan(f).reason).toBe('no-eligible-host');
});

test('malformed driverSelection activation config is a named input error', () => {
  const f = driverFixture();
  f.config.driverSelection = { automaticNeon: 'yes' };
  expect(() => plan(f)).toThrow('driver-selection-schema');
});
