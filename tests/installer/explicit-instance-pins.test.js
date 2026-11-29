import { expect, test } from 'bun:test';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli } from './helpers.js';
import { driverFixture } from '../workflows/fleet-route-driver-fixture.js';
import { NOW } from '../workflows/fleet-route-intake-fixture.js';

// Producer → fleet plan → task payload. Role bytes come from the real installer
// (`install --bundle` with a destination preset carrying explicit providerInstanceId).
const REPO = join(import.meta.dir, '..', '..');
const CLI = join(REPO, 'bin', 'axstack.js');
const PLAN = join(REPO, 'skills/axstack/scripts/fleet-route.js');
const DISPATCH = join(REPO, 'skills/axstack/scripts/dispatch-plan.js');
const sha = (v) => new Bun.CryptoHasher('sha256').update(v).digest('hex');
const ioText = readFileSync(join(REPO, 'tests/workflows/fixtures/t3-0.1.13-io-capabilities.json'), 'utf8');

function install(root, name, pins = {}) {
  const bundle = join(root, `${name}-bundle`);
  const home = join(root, `${name}-home`);
  mkdirSync(bundle); mkdirSync(home);
  for (const part of ['skills', 'profiles', 'package.json']) cpSync(join(REPO, part), join(bundle, part), { recursive: true });
  const presetPath = join(bundle, 'profiles/presets/mixed.json');
  const preset = JSON.parse(readFileSync(presetPath, 'utf8'));
  for (const role of preset.roles) if (pins[role.id]) role.providerInstanceId = pins[role.id];
  writeFileSync(presetPath, `${JSON.stringify(preset, null, 2)}\n`);
  const skills = join(home, '.agents/skills');
  runCli(CLI, ['install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skills,
    '--instructions', join(home, 'AGENTS.md'), '--no-claude-settings', '--yes'], { env: { HOME: home } });
  const path = join(skills, 'axstack/roles.json');
  const text = readFileSync(path, 'utf8');
  return { path, snapshot: { text, digest: sha(text) } };
}

const level = (id, values) => ({ id, values });
const provider = (providerInstanceId, driverKind, models) => ({ providerInstanceId, driverKind,
  canRunChildTask: true, constraints: [], runtimeModes: ['full-access'], models });
const claude = (id) => provider(id, 'claudeAgent', [{ id: 'claude-opus-5-5', options: [level('effort', ['medium', 'high'])] }]);
const codex = (id) => provider(id, 'codex', [{ id: 'gpt-6.2-sol', options: [level('reasoningEffort', ['medium', 'high'])] },
  { id: 'gpt-6.2-astra', options: [level('reasoningEffort', ['medium', 'high'])] }]);
const neonB = provider('neon-b', 'antigravity', [{ id: 'gemini-4-neon', options: [level('thought_level', ['medium', 'high'])] }]);
const hostB = (...providers) => JSON.stringify({ runtimeMode: 'full-access', providers: [...providers, neonB] });
const PINS = { 'axstack-author': 'claudeAgent-b', 'axstack-reviewer-primary': 'codex-b', 'axstack-advisor-codex': 'codex-b' };

// Install once per file, at file scope so cleanup runs after every test:
// canonical (repo preset) and pinned (destination preset) role bytes.
const producerRoot = makeTempRoot('axstack-instance-producer-');
const shared = { canonical: install(producerRoot, 'canonical'), pinned: install(producerRoot, 'pinned', PINS) };
const installed = () => shared;

function setup({ b = hostB(claude('claudeAgent-b'), codex('codex-b')), bRoles = 'pinned', a = [0.9, 0.9], onlyB = false } = {}) {
  const root = makeTempRoot('axstack-instance-pins-');
  const { canonical, pinned } = installed();
  const f = driverFixture({ a, b: [0.9, 0.9] });
  for (const [env, text, version] of [['env-worker-a', ioText, '0.1.13'], ['env-worker-b', b, '0.1.5']]) {
    const o = f.input.nativeDestinations[env];
    o.capabilities.valueText = text; o.environment.value.serverVersion = version;
    f.input.destinations.find((d) => d.environmentId === env).capabilitiesDigest = sha(text);
  }
  const own = f.input.driverSelection.destinations['env-worker-b'];
  own.usage.capture.providerInstanceId = 'neon-b'; own.identity.providerInstanceId = 'neon-b';
  f.input.roleSnapshot = canonical.snapshot; // run-pinned requirements (origin)
  f.input.roleSnapshots = { ...(bRoles === 'pinned' ? { 'env-worker-b': pinned.snapshot } : {}) };
  f.input.staffing = { advisers: ['axstack-advisor-codex'] };
  if (onlyB) f.input.exclusions.hosts['worker-a'] = 'fixture: worker-b only';
  return { root, f, canonical, pinned, b };
}

function plan(s) {
  const facts = join(s.root, `facts-${crypto.randomUUID()}`);
  mkdirSync(facts);
  writeFileSync(join(facts, 'input.json'), JSON.stringify(s.f.bind()));
  writeFileSync(join(s.root, 'config.json'), JSON.stringify(s.f.config));
  const r = Bun.spawnSync([process.execPath, PLAN, 'plan', '--facts', facts, '--config', join(s.root, 'config.json'),
    '--config-digest', s.f.input.configDigest, '--now', String(NOW), '--json'], { stdout: 'pipe', stderr: 'pipe' });
  const report = r.stdout.length ? JSON.parse(r.stdout.toString()) : null;
  const staffing = (env) => report?.terms.find((t) => t.code === 'local-staffing' && t.environmentId === env);
  return { status: r.exitCode, error: r.stderr.toString(), report, staffing };
}

function seat(s, rolesPath, catalogText, role) {
  const caps = join(s.root, `caps-${crypto.randomUUID()}.json`);
  writeFileSync(caps, catalogText);
  const r = Bun.spawnSync([process.execPath, DISPATCH, '--role', role, '--roles', rolesPath, '--capabilities', caps,
    '--kind', 'task'], { stdout: 'pipe', stderr: 'pipe' });
  return r.exitCode === 0 ? JSON.parse(r.stdout.toString()).target : { held: r.exitCode, error: r.stderr.toString() };
}
const asTarget = (pin) => ({ providerInstanceId: pin.providerInstanceId, model: pin.model,
  options: Object.entries(pin.options).map(([id, value]) => ({ id, value })) });
const roles = [['author', 'axstack-author'], ['reviewer', 'axstack-reviewer-primary']];

test('installer round-trips explicit destination pins into the generated role bytes', () => {
  const s = setup();
  const installed = JSON.parse(s.pinned.snapshot.text);
  expect(installed.preset).toBe('mixed');
  for (const [id, instance] of Object.entries(PINS)) {
    expect(installed.roles.find((r) => r.id === id).providerInstanceId).toBe(instance);
  }
  expect(JSON.parse(s.canonical.snapshot.text).roles.some((r) => r.providerInstanceId)).toBe(false);
});

test('canonical and pinned destinations: plan pins equal each host\'s task payloads', () => {
  const s = setup();
  const r = plan(s);
  expect(r.status, r.error).toBe(0);
  for (const [env, rolesPath, catalogText, author] of [
    ['env-worker-a', s.canonical.path, ioText, 'claudeAgent'], ['env-worker-b', s.pinned.path, s.b, 'claudeAgent-b']]) {
    const t = r.staffing(env);
    expect(t.state, env).toBe('pass');
    expect(t.evidence.pins.author.providerInstanceId).toBe(author);
    for (const [name, role] of roles) expect(seat(s, rolesPath, catalogText, role)).toEqual(asTarget(t.evidence.pins[name]));
    expect(seat(s, rolesPath, catalogText, 'axstack-advisor-codex')).toEqual(asTarget(t.evidence.pins.advisers[0]));
  }
});

test('an explicit sibling pin wins over an available canonical instance through both entry points', () => {
  const s = setup({ b: hostB(claude('claudeAgent'), claude('claudeAgent-b'), codex('codex'), codex('codex-b')), onlyB: true });
  const r = plan(s);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
  expect(r.staffing('env-worker-b').evidence.pins.author.providerInstanceId).toBe('claudeAgent-b');
  expect(seat(s, s.pinned.path, s.b, 'axstack-author')).toEqual(asTarget(r.staffing('env-worker-b').evidence.pins.author));
  expect(JSON.parse(r.report.launch.message).roleSnapshotDigest).toBe(s.pinned.snapshot.digest);
});

test.each([
  ['a pinned instance missing from the host', () => ({ b: hostB(claude('claudeAgent'), codex('codex-b')) })],
  ['an ambiguous pinned instance', () => ({ b: hostB(claude('claudeAgent-b'), claude('claudeAgent-b'), codex('codex-b')) })],
])('%s holds at both entry points', (_, options) => {
  const s = setup({ ...options(), onlyB: true });
  const r = plan(s);
  expect(r.staffing('env-worker-b').state).toBe('fail');
  expect(r.report).not.toHaveProperty('launch');
  expect(seat(s, s.pinned.path, s.b, 'axstack-author')).toMatchObject({ held: 2 });
});

test('a changed destination pin after planning invalidates the frozen plan at launch', () => {
  const s = setup({ onlyB: true });
  const r = plan(s);
  expect(r.report.disposition).toBe('launch');
  const changed = install(s.root, 'changed', { ...PINS, 'axstack-author': 'claude-c' });
  s.f.input.roleSnapshots['env-worker-b'] = changed.snapshot;
  writeFileSync(join(s.root, 'fleet-input.json'), JSON.stringify(s.f.input));
  writeFileSync(join(s.root, 'plan.json'), JSON.stringify(r.report));
  writeFileSync(join(s.root, 'catalog-b.json'), s.b);
  const launch = Bun.spawnSync([process.execPath, DISPATCH, '--role', 'axstack-owner', '--roles', s.pinned.path,
    '--capabilities', join(s.root, 'catalog-b.json'), '--kind', 'launch', '--fleet-input', join(s.root, 'fleet-input.json'),
    '--recommendation', join(s.root, 'plan.json'), '--now', String(NOW), '--config-digest', s.f.input.configDigest],
  { stdout: 'pipe', stderr: 'pipe' });
  expect(launch.exitCode).toBe(2);
  expect(launch.stderr.toString()).toContain('intake-plan-mismatch');
});

test.each([
  ['destination roles that weaken a requirement', (s) => {
    const weak = JSON.parse(s.pinned.snapshot.text);
    weak.roles.find((r) => r.id === 'axstack-author').thinkingOptionId = 'medium';
    const text = JSON.stringify(weak);
    s.f.input.roleSnapshots['env-worker-b'] = { text, digest: sha(text) };
  }],
  ['no destination roles on a host without canonical instances', (s) => { delete s.f.input.roleSnapshots['env-worker-b']; }],
])('%s fail staffing', (_, change) => {
  const s = setup({ onlyB: true }); change(s);
  const r = plan(s);
  expect(r.staffing('env-worker-b').state).toBe('fail');
  expect(r.report).not.toHaveProperty('launch');
});

test('a caller staffing pin cannot switch the destination pin', () => {
  const s = setup({ b: hostB(claude('claudeAgent'), claude('claudeAgent-b'), codex('codex-b')), onlyB: true });
  s.f.input.staffing.author = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } };
  const r = plan(s);
  expect(r.staffing('env-worker-b').evidence.pins.author.providerInstanceId).toBe('claudeAgent-b');
});

test('pinned run roles never stand in for a remote: it needs its own installed snapshot before ranking', () => {
  const s = setup();
  s.f.input.roleSnapshot = s.pinned.snapshot; // origin roles carry pins; worker-a has none of its own
  const r = plan(s);
  expect(r.staffing('env-worker-a')).toMatchObject({ state: 'unknown', evidence: { reason: 'destination-role-snapshot-required' } });
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
  expect(JSON.parse(r.report.launch.message).roleSnapshotDigest).toBe(s.pinned.snapshot.digest);
});

test('canonical-only: a lone sibling is never inferred and the canonical case still emits', () => {
  const s = setup();
  const sibling = JSON.stringify({ runtimeMode: 'full-access', providers: [claude('claudeAgent-b'), codex('codex')] });
  expect(seat(s, s.canonical.path, sibling, 'axstack-author')).toMatchObject({ held: 2 });
  expect(seat(s, s.canonical.path, ioText, 'axstack-author')).toEqual({ providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] });
});
