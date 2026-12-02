import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { recommend } from '../../../skills/axstack/scripts/fleet-route.js';
import { fixture, NOW } from '../fleet-route-fixture.js';
import { configuration } from './fixtures.js';
import { held, ioSetup, planned } from './io-fixture.js';

// TIR-1 (1): role rows mirror the bundle allowlist before planning and before verification.
const agClaude = (model = 'claude-sonnet-5-5', extra = { failover: 'claude' }) => ({ provider: 'antigravity', model,
  modeId: 'full-access', thinkingOptionId: 'high', ...extra });
const neon = (extra = {}) => ({ provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access',
  thinkingOptionId: 'medium', ...extra });
const driver = (extra = {}) => ({ provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-5',
  modeId: 'bypassPermissions', thinkingOptionId: 'high', ...extra });

test.each([
  ['AG Claude outside the allowlisted roles', 'axstack-author', 'task', agClaude('claude-opus-5-5')],
  ['allowlisted AG Claude without failover', 'axstack-research-code', 'task', agClaude(undefined, {})],
  ['AG Claude with a non-Claude failover', 'axstack-research-web', 'task', agClaude(undefined, { failover: 'codex' })],
  ['AG Claude with failover before model', 'axstack-research-requirements', 'task',
    { provider: 'antigravity', failover: 'claude', model: 'claude-sonnet-5-5', modeId: 'full-access', thinkingOptionId: 'high' }],
  ['AG with a modelClass', 'axstack-research-code-neon', 'task', neon({ modelClass: 'opus' })],
  ['Neon with failover', 'axstack-research-code-neon', 'task', neon({ failover: 'claude' })],
  ['failover on a non-Antigravity role', 'axstack-research-code', 'task',
    { provider: 'claude', modelClass: 'sonnet', modeId: 'bypassPermissions', thinkingOptionId: 'high', failover: 'claude' }],
  ['Stream Driver at medium', 'axstack-stream-driver', 'launch', driver({ thinkingOptionId: 'medium' })],
  ['medium Stream Driver at high', 'axstack-stream-driver-medium', 'launch', driver()],
  ['Stream Driver on Sonnet', 'axstack-stream-driver', 'launch', driver({ modelClass: 'sonnet', model: 'claude-sonnet-5-5' })],
  ['Stream Driver without a model pin', 'axstack-stream-driver', 'launch', driver({ model: undefined })],
  ['Stream Driver in full-access mode', 'axstack-stream-driver', 'launch', driver({ modeId: 'full-access' })],
  ['Stream Driver on Codex', 'axstack-stream-driver', 'launch',
    { provider: 'codex', modelClass: 'sol', modeId: 'full-access', thinkingOptionId: 'high' }],
])('%s holds before planning and before verification', (_, id, kind, row) => {
  const f = ioSetup();
  f.replace(id, JSON.parse(JSON.stringify(row)));
  const caller = id.startsWith('axstack-stream-driver') ? ['--caller', 'coordinator'] : [];
  held(f.run(id, kind, caller), 'role-binding');
  held(f.run(id, kind, [...caller, '--verify', f.save('configuration', configuration())]), 'role-binding');
});

test.each([
  ['axstack-research-code', agClaude()], ['axstack-research-web', agClaude('claude-opus-5-5')],
  ['axstack-research-requirements', agClaude()], ['axstack-explainer', agClaude('claude-opus-5-5')],
])('allowlisted AG Claude seat %s plans against the io catalog', (id, row) => {
  const f = ioSetup();
  f.replace(id, row);
  expect(planned(f.run(id, 'task')).target).toEqual({ providerInstanceId: 'antigravity', model: row.model,
    options: [{ id: 'thought_level', value: 'high' }] });
});

test.each(['high', 'medium'])('Stream Driver rows plan claude-opus-5-5 at their own effort (%s)', (effort) => {
  const id = effort === 'high' ? 'axstack-stream-driver' : 'axstack-stream-driver-medium';
  expect(planned(ioSetup().run(id, 'launch', ['--caller', 'coordinator'])).modelSelection).toEqual({
    instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: effort }] });
});

// TIR-1 (1): repo task plans check the base catalog's Antigravity execution facts.
test.each([
  ['missing canRunChildTask', (_c, ag) => { delete ag.canRunChildTask; }],
  ['canRunChildTask false', (_c, ag) => { ag.canRunChildTask = false; }],
  ['a constraint', (_c, ag) => { ag.constraints = ['Provider instance is disabled.']; }],
  ['missing constraints', (_c, ag) => { delete ag.constraints; }],
  ['catalog runtimeMode auto', (c) => { c.runtimeMode = 'auto'; }],
  ['missing catalog runtimeMode', (c) => { delete c.runtimeMode; }],
  ['omitted runtimeModes', (_c, ag) => { delete ag.runtimeModes; }],
  ['runtimeModes without full-access', (_c, ag) => { ag.runtimeModes = ['approval-required', 'auto']; }],
])('AG Claude task plans hold with %s and emit no target', (_, change) => {
  const f = ioSetup();
  f.replace('axstack-research-code', agClaude());
  planned(f.run('axstack-research-code', 'task'));
  f.catalog(change);
  held(f.run('axstack-research-code', 'task'), 'antigravity-catalog');
});

test.each([
  ['canRunChildTask false', (_c, ag) => { ag.canRunChildTask = false; }],
  ['a constraint', (_c, ag) => { ag.constraints = ['Provider instance is disabled.']; }],
  ['runtimeModes without full-access', (_c, ag) => { ag.runtimeModes = ['auto']; }],
])('Neon task plans reject an explicit denial: %s', (_, change) => {
  const f = ioSetup();
  f.catalog(change);
  held(f.run('axstack-research-code-neon', 'task'), 'antigravity-catalog');
});

test('Neon task plans keep catalogs that omit execution facts (resolve-models-neon shape)', () => {
  const f = ioSetup();
  f.catalog((c, ag) => {
    delete c.runtimeMode;
    for (const key of ['canRunChildTask', 'constraints', 'runtimeModes', 'canRunCrossProviderChildTask']) delete ag[key];
  });
  expect(planned(f.run('axstack-research-code-neon', 'task')).target).toEqual({ providerInstanceId: 'antigravity',
    model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'medium' }] });
});

// The base-catalog check is repo-only: fleet task plans keep binding-only destination catalogs.
function fleetTask(f, id, model) {
  const data = fixture();
  const binding = { providerInstanceId: 'antigravity', model, options: { thought_level: 'high' }, runtimeMode: 'full-access' };
  Object.assign(data.input.request, binding);
  for (const d of data.input.destinations) d.execution = { available: true, ...binding };
  const input = data.bind();
  const digest = new Bun.CryptoHasher('sha256').update(readFileSync(f.capabilitiesPath)).digest('hex');
  for (const d of input.destinations) d.capabilitiesDigest = digest;
  return f.run(id, 'task', ['--fleet-input', f.save('fleet-input', input), '--recommendation',
    f.save('recommendation', recommend(input, NOW)), '--now', String(NOW), '--config-digest', input.configDigest]);
}
const bindingOnly = (c, ag) => {
  delete c.runtimeMode;
  for (const key of ['canRunChildTask', 'constraints', 'runtimeModes']) delete ag[key];
};

test.each([
  ['AG Claude', 'axstack-research-code', agClaude(undefined, { failover: 'claude' }), 'claude-sonnet-5-5'],
  ['Neon', 'axstack-research-code-neon-high', neon({ thinkingOptionId: 'high' }), 'gemini-4-neon'],
])('%s fleet task plans bind full and binding-only destination catalogs', (_, id, row, model) => {
  for (const change of [() => {}, bindingOnly]) {
    const f = ioSetup();
    f.replace(id, row);
    f.catalog(change);
    expect(planned(fleetTask(f, id, model)).target).toEqual({ providerInstanceId: 'antigravity', model,
      options: [{ id: 'thought_level', value: 'high' }], environmentId: 'env-worker-a', projectId: 'project-worker-a' });
  }
  const repo = ioSetup();
  repo.replace(id, row);
  repo.catalog(bindingOnly);
  if (model === 'gemini-4-neon') planned(repo.run(id, 'task'));
  else held(repo.run(id, 'task'), 'antigravity-catalog');
});
