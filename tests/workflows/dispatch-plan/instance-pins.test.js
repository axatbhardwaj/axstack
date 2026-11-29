// Integration of explicit providerInstanceId pins with the role-snapshot join. A launch binds the
// effective host snapshot: the destination's own roleSnapshots[env] when present (the acceptance
// message's roleSnapshotDigest), else the run snapshot. Origin bytes that carry pins never stand in
// for a remote host's canonical staffing. Only mixed snapshots authorize a role's instance pin.
import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { driverFixture, reading, roleSnapshot } from '../fleet-route-driver-fixture.js';
import { NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';

const pin = (id, instance) => (roles) => roles.map((r) => (r.id === id ? { ...r, providerInstanceId: instance } : r));

function launch(f, rolesText, environmentId = 'env-worker-a') {
  const s = setup();
  const input = f.bind();
  const saved = planIntake(input, NOW);
  const rolesPath = `${s.dir}/roles.json`;
  Bun.write(rolesPath, rolesText);
  const capabilities = s.save('catalog', JSON.parse(input.nativeDestinations[environmentId].capabilities.valueText));
  const r = invoke(['--role', 'axstack-owner', '--roles', rolesPath, '--capabilities', capabilities, '--kind', 'launch',
    '--fleet-input', s.save('input', input), '--recommendation', s.save('plan', saved), '--now', String(NOW),
    '--config-digest', input.configDigest, '--out', `${s.dir}/launch.json`]);
  const out = r.status === 0 && existsSync(`${s.dir}/launch.json`) ? JSON.parse(readFileSync(`${s.dir}/launch.json`, 'utf8')) : null;
  return { ...r, saved, out };
}

// worker-a keeps its own installed snapshot, which pins the author on its canonical instance.
const ownHost = () => {
  const f = driverFixture();
  f.input.roleSnapshots = { 'env-worker-a': roleSnapshot(pin('axstack-author', 'claudeAgent')) };
  return f;
};

test('a destination launch binds the destination host own snapshot bytes', () => {
  const f = ownHost();
  const r = launch(f, f.input.roleSnapshots['env-worker-a'].text);
  expect(r.saved.disposition).toBe('launch');
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.out.message).roleSnapshotDigest).toBe(f.input.roleSnapshots['env-worker-a'].digest);
});

test('origin bytes cannot stand in for a destination that has its own snapshot', () => {
  const f = ownHost();
  const r = launch(f, f.input.roleSnapshot.text);
  expect(r.status).toBe(2);
  expect(r.error).toMatch(/role-snapshot/);
});

// Review r3 F2: eligibility shares the launch precondition. With origin instance pins, a remote
// without its own snapshot is not placeable, so the plan never selects a host the adapter rejects.
const effective = (f, environmentId) => (f.input.roleSnapshots?.[environmentId] ?? f.input.roleSnapshot).text;

test('with origin pins, a ranked remote lacking its own snapshot yields to the valid host, one plan one payload', () => {
  const f = driverFixture();
  f.input.roleSnapshot = roleSnapshot(pin('axstack-author', 'claudeAgent'));
  f.input.roleSnapshots = { 'env-worker-b': roleSnapshot(pin('axstack-author', 'claudeAgent')) };
  const plan = planIntake(f.bind(), NOW);
  expect(plan.terms.find((t) => t.code === 'local-staffing' && t.environmentId === 'env-worker-a')?.state).not.toBe('pass');
  expect(plan).toMatchObject({ disposition: 'launch', selected: { environmentId: 'env-worker-b' } });
  const r = launch(f, effective(f, 'env-worker-b'), 'env-worker-b');
  expect(r.status, r.error).toBe(0);
  expect(r.out).toMatchObject({ environmentId: 'env-worker-b', clientRequestId: f.input.intake.launchKey });
  expect(JSON.parse(r.out.message).roleSnapshotDigest).toBe(f.input.roleSnapshots['env-worker-b'].digest);
});

test.each([null, 'worker-a'])('with origin pins and no remote own snapshot, no remote launches (named host %p)', (named) => {
  const f = driverFixture();
  f.input.roleSnapshot = roleSnapshot(pin('axstack-author', 'claudeAgent'));
  if (named) f.input.intake.namedHost = named;
  const plan = planIntake(f.bind(), NOW);
  expect(plan.disposition).not.toBe('launch');
  const r = launch(f, f.input.roleSnapshot.text);
  expect(r.status).toBe(2);
  expect(r.out).toBeNull();
});

// Class invariant: every launch the planner emits binds, on the same frozen facts, with its
// selected host's effective bytes. Deleting the eligibility condition turns this red.
const matrix = [false, true].flatMap((originPins) => [false, true].flatMap((own) =>
  [null, 'worker-a'].map((named) => [originPins, own, named])));
test.each(matrix)('origin pins %p, worker-a own snapshot %p, named %p: each launch binds from the same facts',
  (originPins, own, named) => {
    const f = driverFixture();
    f.only('worker-a');
    if (originPins) f.input.roleSnapshot = roleSnapshot(pin('axstack-author', 'claudeAgent'));
    if (own) f.input.roleSnapshots = { 'env-worker-a': roleSnapshot(pin('axstack-author', 'claudeAgent')) };
    if (named) f.input.intake.namedHost = named;
    const plan = planIntake(f.bind(), NOW);
    if (plan.disposition !== 'launch') {
      expect(originPins && !own).toBe(true);
      return;
    }
    const r = launch(f, effective(f, plan.selected.environmentId), plan.selected.environmentId);
    expect(r.status, r.error).toBe(0);
  });

test('a selected-local origin stay keeps its own pinned origin snapshot', () => {
  const f = driverFixture();
  f.input.roleSnapshot = roleSnapshot(pin('axstack-author', 'claudeAgent'));
  f.input.exclusions.hosts = {};
  f.only('personal-a');
  f.input.driverSelection.destinations['env-personal-a'] = reading('env-personal-a', [0.8, 0.8]);
  const r = launch(f, f.input.roleSnapshot.text, 'env-personal-a');
  expect(r.saved.disposition).toBe('stay');
  expect(r.status, r.error).toBe(0);
});

// Ordinary --kind task over saved capabilities that list a second Codex instance, codexAlt.
const task = (snapshot, role) => {
  const s = setup();
  return invoke(['--role', role, '--roles', s.save('roles', snapshot), '--capabilities', s.save('caps', s.capabilities),
    '--kind', 'task']);
};
const withPin = (preset, role, instance) => {
  const s = setup();
  return { version: 1, preset, roles: s.roles.roles.map((r) => (r.id === role ? { ...r, providerInstanceId: instance } : r)) };
};

test('a non-mixed snapshot keeps the canonical instance despite a pin field', () => {
  for (const preset of ['codex-only', 'claude-only', undefined]) {
    const r = task(withPin(preset, 'axstack-author', 'codexAlt'), 'axstack-author');
    expect(r.status, r.error).toBe(0);
    expect(JSON.parse(r.output).target.providerInstanceId, String(preset)).toBe('codex');
  }
});

test('a mixed snapshot pin binds its exact instance through ordinary --kind task', () => {
  const r = task(withPin('mixed', 'axstack-author', 'codexAlt'), 'axstack-author');
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.output).target.providerInstanceId).toBe('codexAlt');
});
