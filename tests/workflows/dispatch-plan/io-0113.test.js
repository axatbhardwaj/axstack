import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { inspectDestination } from '../../../skills/axstack/scripts/fleet-destination.js';
import { planIntake } from '../../../skills/axstack/scripts/fleet-route-plan.js';
import { recommend } from '../../../skills/axstack/scripts/fleet-route.js';
import { intakeFixture, NOW } from '../fleet-route-intake-fixture.js';
import { invoke, setup } from './fixtures.js';
import { held, IO_CATALOG_SHA256, ioCatalogText, planned } from './io-fixture.js';

const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');

test('the io fixture is the verbatim live 0.1.13 capture', () => {
  expect(sha(ioCatalogText)).toBe(IO_CATALOG_SHA256);
  const native = JSON.parse(ioCatalogText).providers.filter((p) => ['codex', 'claudeAgent'].includes(p.driverKind));
  expect(native.map((p) => p.runtimeModes)).toEqual([undefined, undefined]);
});

// Destination execution over one host's saved reads, with the catalog text and server version varied.
function execution(version, change = () => {}, providerInstanceId = 'codex') {
  const f = intakeFixture();
  const input = f.bind();
  const o = input.nativeDestinations['env-worker-a'];
  const catalog = JSON.parse(o.capabilities.valueText);
  catalog.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity', canRunChildTask: true,
    constraints: [], runtimeModes: ['full-access'], models: [{ id: 'gemini-4-neon', options: [] }] });
  change(catalog);
  o.capabilities.valueText = JSON.stringify(catalog);
  if (version === undefined) delete o.environment.value.serverVersion;
  else o.environment.value.serverVersion = version;
  const rec = structuredClone(recommend(input, NOW));
  rec.request.providerInstanceId = providerInstanceId;
  return inspectDestination(o, rec, o.capabilities.valueText, NOW).find((t) => t.code === 'destination-execution').state;
}
const omit = (...ids) => (catalog) => catalog.providers.filter((p) => ids.includes(p.providerInstanceId))
  .forEach((p) => { delete p.runtimeModes; });

test.each(['0.1.5', '0.1.13', '0.1.14'])('observed T3 %s omitted native runtimeModes pass destination execution', (version) => {
  for (const id of ['codex', 'claudeAgent']) expect(execution(version, omit('codex', 'claudeAgent'), id), id).toBe('pass');
});

test.each([['0.2.0', '0.2.0'], ['missing', undefined]])('unobserved T3 %s omitted runtimeModes stay unknown', (_, version) => {
  expect(execution(version, omit('codex'))).toBe('unknown');
});

test('explicit runtimeModes win over the 0.1.13 omission fallback', () => {
  expect(execution('0.1.13', (c) => { c.providers[0].runtimeModes = ['approval-required']; })).toBe('fail');
});

test.each(['0.1.5', '0.1.13', '0.1.14'])('Antigravity requires explicit runtimeModes on %s', (version) => {
  expect(execution(version, () => {}, 'antigravity')).toBe('pass');
  expect(execution(version, omit('antigravity'), 'antigravity')).not.toBe('pass');
});

// Whole-task intake to a remote io 0.1.13 destination serving the verbatim live catalog.
function ioIntake(version = '0.1.13') {
  const s = setup();
  const f = intakeFixture();
  Object.assign(f.input.request, { model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } });
  f.input.staffing.author.model = 'gpt-6.2-sol';
  for (const d of f.input.destinations) d.execution.model = 'gpt-6.2-sol';
  const input = f.bind();
  for (const d of input.destinations) {
    const o = input.nativeDestinations[d.environmentId];
    o.capabilities.valueText = ioCatalogText;
    o.environment.value.serverVersion = version;
    d.capabilitiesDigest = IO_CATALOG_SHA256;
  }
  s.roles.roles.push({ id: 'axstack-driver', provider: 'codex', model: 'gpt-6.2-sol', modeId: 'full-access',
    thinkingOptionId: 'high' });
  const capabilities = `${s.dir}/io-capabilities.json`;
  writeFileSync(capabilities, ioCatalogText);
  const saved = planIntake(input, NOW);
  const run = (extra = []) => invoke(['--role', 'axstack-driver', '--roles', s.save('roles', s.roles),
    '--capabilities', capabilities, '--kind', 'launch', '--fleet-input', s.save('input', input),
    '--recommendation', s.save('recommendation', saved), '--now', String(NOW), '--config-digest', input.configDigest, ...extra]);
  return { saved, run, out: `${s.dir}/launch.json` };
}

test('io 0.1.13 planIntake launches on the live catalog and a driver caller binds it', () => {
  const { saved, run, out } = ioIntake();
  expect(saved).toMatchObject({ disposition: 'launch', selected: { environmentId: 'env-worker-a' } });
  const executionTerms = saved.terms.filter((t) => t.code === 'destination-execution');
  expect(executionTerms.length).toBeGreaterThan(0);
  expect(executionTerms.every((t) => t.state === 'pass')).toBe(true);
  planned(run(['--caller', 'driver', '--out', out]));
  const plan = JSON.parse(readFileSync(out, 'utf8'));
  expect(plan).toMatchObject({ environmentId: 'env-worker-a', clientRequestId: 'run:driver:task:a1',
    modelSelection: { instanceId: 'codex', model: 'gpt-6.2-sol', options: [{ id: 'reasoningEffort', value: 'high' }] } });
  held(run(['--caller', 'coordinator']), 'tier-coordinator-launch');
});

test('an unobserved T3 version on the same live catalog never launches', () => {
  const { saved } = ioIntake('0.2.0');
  expect(saved.disposition).not.toBe('launch');
  expect(saved.terms.some((t) => t.code === 'destination-execution' && t.state === 'unknown')).toBe(true);
});
