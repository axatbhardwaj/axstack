import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { setup } from './dispatch-plan/fixtures.js';
import { driverFixture, neon, opus, roleSnapshot, sha } from './fleet-route-driver-fixture.js';
import { NOW } from './fleet-route-intake-fixture.js';

// worker-a: genuine io 0.1.13 catalog (instances codex/claudeAgent/antigravity).
// worker-b: a distinct catalog with disjoint instance IDs (codex-b/claude-b/neon-b).
// Staffing comes only from digest-bound mixed role snapshots, resolved per host.
const ioText = readFileSync(`${import.meta.dir}/fixtures/t3-0.1.13-io-capabilities.json`, 'utf8');
const level = (id, values) => ({ id, values });
const disjoint = JSON.stringify({ runtimeMode: 'full-access', providers: [
  { providerInstanceId: 'claude-b', driverKind: 'claudeAgent', canRunChildTask: true, constraints: [], runtimeModes: ['full-access'],
    models: [{ id: 'claude-opus-5-5', options: [level('effort', ['medium', 'high'])] }] },
  { providerInstanceId: 'codex-b', driverKind: 'codex', canRunChildTask: true, constraints: [], runtimeModes: ['full-access'],
    models: [{ id: 'gpt-6.2-sol', options: [level('reasoningEffort', ['medium', 'high'])] }] },
  { providerInstanceId: 'neon-b', driverKind: 'antigravity', canRunChildTask: true, constraints: [], runtimeModes: ['full-access'],
    models: [{ id: 'gemini-4-neon', options: [level('thought_level', ['medium', 'high'])] }] }] });

function hosts({ a, b } = {}) {
  const f = driverFixture({ a, b });
  for (const [env, text, version] of [['env-worker-a', ioText, '0.1.13'], ['env-worker-b', disjoint, '0.1.5']]) {
    const o = f.input.nativeDestinations[env];
    o.capabilities.valueText = text;
    o.environment.value.serverVersion = version;
    f.input.destinations.find((d) => d.environmentId === env).capabilitiesDigest = sha(text);
  }
  // Each destination's quota identity names its own Antigravity instance.
  for (const [env, id] of [['env-worker-a', 'antigravity'], ['env-worker-b', 'neon-b']]) {
    const own = f.input.driverSelection.destinations[env];
    own.usage.capture.providerInstanceId = id;
    own.identity.providerInstanceId = id;
  }
  // worker-b's own selected role snapshot pins its host-local instances explicitly;
  // they are never inferred from its catalog.
  const pins = { 'axstack-author': 'claude-b', 'axstack-reviewer-primary': 'codex-b', 'axstack-advisor-codex': 'codex-b' };
  f.input.roleSnapshots = { 'env-worker-b': roleSnapshot((roles) => roles.map((r) => pins[r.id] ? { ...r, providerInstanceId: pins[r.id] } : r)) };
  return f;
}

function plan(f) {
  const s = setup();
  mkdirSync(`${s.dir}/facts`);
  s.save('facts/input', f.bind());
  const r = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/fleet-route.js', 'plan', '--facts', `${s.dir}/facts`,
    '--config', s.save('config', f.config), '--config-digest', f.input.configDigest, '--now', String(NOW), '--json'],
  { stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, error: r.stderr.toString(), report: r.stdout.length ? JSON.parse(r.stdout.toString()) : null };
}
// Historical global pins; on worker-a they are exactly the advertised instance IDs.
const globalPins = (author = 'high', reviewer = 'high') => ({
  author: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: author } },
  reviewer: { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: reviewer } }, advisers: [] });
const staffing = (r, env) => r.report.terms.find((t) => t.code === 'local-staffing' && t.environmentId === env);

test('each host binds the snapshot roles to its own instances; one destination is selected', () => {
  const r = plan(hosts());
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a', driver: { binding: neon } } });
  expect(staffing(r, 'env-worker-a')).toMatchObject({ state: 'pass', evidence: { pins: {
    author: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } },
    reviewer: { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } } } } });
  expect(staffing(r, 'env-worker-b')).toMatchObject({ state: 'pass', evidence: { pins: {
    author: { providerInstanceId: 'claude-b' }, reviewer: { providerInstanceId: 'codex-b' } } } });
});

test('a host with disjoint instance IDs is placeable on its own observations', () => {
  const f = hosts({ a: [0.9, 0.9], b: [0.9, 0.9] });
  f.input.exclusions.hosts['worker-a'] = 'fixture: second host only';
  const r = plan(f);
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b',
    driver: { binding: { ...neon, providerInstanceId: 'neon-b' } } } });
});

test('swapped readings rebind each host independently and still select one destination', () => {
  const r = plan(hosts({ a: [0.2, 0.2], b: [0.9, 0.9] }));
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a', driver: { binding: opus } } });
  expect(r.report.terms.filter((t) => t.code === 'driver-selection').map((t) => [t.environmentId, t.evidence.driver]))
    .toEqual(expect.arrayContaining([['env-worker-a', 'opus-high'], ['env-worker-b', 'neon-medium']]));
});

test.each([
  ['a global advertised Medium author', (f) => { f.input.staffing = globalPins('medium'); }],
  ['a global advertised Medium reviewer', (f) => { f.input.staffing = globalPins('high', 'medium'); }],
  ['a snapshot author weakened to Medium', (f) => { f.input.roleSnapshot = roleSnapshot((roles) => roles.map((r) => r.id === 'axstack-author' ? { ...r, thinkingOptionId: 'medium' } : r)); }],
  ['a snapshot reviewer on the author provider', (f) => { f.input.roleSnapshot = roleSnapshot((roles) => roles.map((r) => r.id === 'axstack-reviewer-primary' ? { ...r, provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-5' } : r)); }],
  ['a missing role snapshot', (f) => { delete f.input.roleSnapshot; }],
  ['an object adviser instead of a snapshot role', (f) => { f.input.staffing.advisers = [{ providerInstanceId: 'codex', model: 'gpt-6.2-astra', options: { reasoningEffort: 'high' } }]; }],
  ['a non-adviser role as adviser', (f) => { f.input.staffing.advisers = ['axstack-author']; }],
])('%s can never satisfy mixed staffing and launches nothing', (_, change) => {
  const f = hosts(); change(f);
  const r = plan(f);
  expect(r.report).not.toHaveProperty('launch');
  expect(staffing(r, 'env-worker-a')?.state).not.toBe('pass');
  expect(staffing(r, 'env-worker-b')?.state).not.toBe('pass');
});

test('a scoped Astra High adviser resolves only where that host offers it', () => {
  const f = hosts(); f.input.staffing.advisers = ['axstack-advisor-codex'];
  const r = plan(f);
  expect(r.report.selected.hostId).toBe('worker-a');
  expect(staffing(r, 'env-worker-a').evidence.pins.advisers).toEqual([{ providerInstanceId: 'codex', model: 'gpt-6.2-astra',
    options: { reasoningEffort: 'high' }, runtimeMode: 'full-access' }]);
  expect(staffing(r, 'env-worker-b').state).toBe('fail');
});

test('matching global pins are accepted as historical input', () => {
  const f = hosts();
  f.input.staffing = globalPins();
  expect(plan(f).report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a' } });
});

test('a role snapshot whose bytes do not match its digest is an input error', () => {
  const f = hosts(); f.input.roleSnapshot.text = f.input.roleSnapshot.text.replace('"high"', '"medium"');
  const r = plan(f);
  expect(r.status).toBe(1);
  expect(JSON.parse(r.error).error.code).toBe('role-snapshot-digest');
});

test('single-provider plans ignore a supplied role snapshot', () => {
  const f = driverFixture(); delete f.input.driverSelection; f.input.roleSnapshot = roleSnapshot();
  f.input.staffing = { author: { providerInstanceId: 'codex', model: 'gpt-6.2-sol' }, reviewer: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' }, advisers: [] };
  const withSnapshot = plan(f);
  delete f.input.roleSnapshot;
  expect(withSnapshot.report).toEqual(plan(f).report);
});
