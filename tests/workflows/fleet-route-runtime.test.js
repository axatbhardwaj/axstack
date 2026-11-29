import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { invoke, setup } from './dispatch-plan/fixtures.js';
import { driverFixture, neon, opus, sha } from './fleet-route-driver-fixture.js';
import { NOW } from './fleet-route-intake-fixture.js';

// worker-a: genuine saved io catalog bytes from T3 0.1.13 (Claude/Codex omit runtimeModes).
// worker-b: a distinct fixture catalog with explicit modes. Staffing uses the installed
// mixed bindings: Opus High author and Sol High reviewer.
const ioText = readFileSync(`${import.meta.dir}/fixtures/t3-0.1.13-io-capabilities.json`, 'utf8');
const author = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' } };
const reviewer = { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } };

function runtime({ a, b, version = '0.1.13' } = {}) {
  const f = driverFixture({ a, b });
  const wa = f.input.nativeDestinations['env-worker-a'];
  wa.capabilities.valueText = ioText;
  wa.environment.value.serverVersion = version;
  f.input.destinations[0].capabilitiesDigest = sha(ioText);
  f.input.staffing = { author: { ...author }, reviewer: { ...reviewer }, advisers: [] };
  return f;
}

function plan(f) {
  const s = setup();
  mkdirSync(`${s.dir}/facts`);
  s.save('facts/input', f.bind());
  const r = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/fleet-route.js', 'plan', '--facts', `${s.dir}/facts`,
    '--config', s.save('config', f.config), '--config-digest', f.input.configDigest, '--now', String(NOW), '--json'],
  { stdout: 'pipe', stderr: 'pipe' });
  return { ...s, input: f.input, status: r.exitCode, error: r.stderr.toString(), report: r.stdout.length ? JSON.parse(r.stdout.toString()) : null };
}

test('the genuine 0.1.13 catalog places Neon with Opus/Sol High staffing on worker-a', () => {
  const r = plan(runtime());
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a', driver: { binding: neon } } });
  expect(r.report.terms).toContainEqual(expect.objectContaining({ code: 'local-staffing', state: 'pass', environmentId: 'env-worker-a' }));
});

test('swapped pins keep worker-a and bind Opus through its omitted runtime modes', () => {
  const r = plan(runtime({ a: [0.2, 0.2], b: [0.8, 0.8] }));
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-a', driver: { binding: opus } } });
  const out = `${r.dir}/launch.json`;
  writeFileSync(`${r.dir}/catalog.json`, ioText);
  // A mixed plan launches only with its run-pinned role snapshot bytes.
  writeFileSync(`${r.dir}/pinned-roles.json`, r.input.roleSnapshot.text);
  const launch = invoke(['--role', 'axstack-owner', '--roles', `${r.dir}/pinned-roles.json`, '--capabilities', `${r.dir}/catalog.json`,
    '--kind', 'launch', '--fleet-input', r.save('input', r.input), '--recommendation', r.save('plan', r.report),
    '--now', String(NOW), '--config-digest', r.input.configDigest, '--out', out]);
  expect(launch.status, launch.error).toBe(0);
  expect(JSON.parse(readFileSync(out, 'utf8')).modelSelection).toEqual({ instanceId: 'claudeAgent', model: 'claude-opus-5-5',
    options: [{ id: 'effort', value: 'high' }] });
});

test('an unverified server version leaves omission unproven and moves placement to worker-b', () => {
  const r = plan(runtime({ version: '0.1.12' }));
  expect(r.status, r.error).toBe(0);
  expect(r.report.selected.hostId).toBe('worker-b');
  expect(r.report.terms).toContainEqual(expect.objectContaining({ code: 'local-staffing', state: 'fail', environmentId: 'env-worker-a' }));
});

test.each([
  ['author', (s) => { s.author.options = { effort: 'ultra' }; }],
  ['reviewer', (s) => { s.reviewer.options = { reasoningEffort: 'ultrathink' }; }],
  ['adviser', (s) => { s.advisers.push({ providerInstanceId: 'claudeAgent', model: 'claude-fable-5-2', options: { effort: 'ultra' } }); }],
  ['author without an effort pin', (s) => { delete s.author.options; }],
])('an unavailable %s effort fails staffing on every host and launches nothing', (_, change) => {
  const f = runtime(); change(f.input.staffing);
  const r = plan(f);
  expect(r.report).not.toHaveProperty('launch');
  expect(r.report.terms).toContainEqual(expect.objectContaining({ code: 'local-staffing', state: 'fail', environmentId: 'env-worker-a' }));
  expect(r.report.terms).toContainEqual(expect.objectContaining({ code: 'local-staffing', state: 'fail', environmentId: 'env-worker-b' }));
});
