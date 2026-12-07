import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync } from 'node:fs';
import { intakeFixture, NOW } from './fleet-route-intake-fixture.js';
import { setup } from './dispatch-plan/fixtures.js';
import { bindIntakePlan, planIntake } from '../../skills/axstack/scripts/fleet-route-plan.js';

function run(f, extra = []) {
  const s = setup();
  const facts = `${s.dir}/facts`;
  mkdirSync(facts);
  s.save('facts/input', f.bind());
  const result = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/fleet-route.js', 'plan',
    '--facts', facts, '--config', s.save('config', f.config), '--config-digest', f.input.configDigest,
    '--now', String(NOW), '--json', ...extra], { stdout: 'pipe', stderr: 'pipe' });
  return { status: result.exitCode, error: result.stderr.toString(),
    report: result.stdout.length ? JSON.parse(result.stdout.toString()) : null };
}

test('intake plan selects and binds a whole-task driver using saved native destination reads', () => {
  const r = run(intakeFixture());
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { environmentId: 'env-worker-a', projectId: 'project-worker-a' },
    launch: { clientRequestId: 'run:driver:task:a1', delegatedFrom: { environmentId: 'env-personal-a',
      threadId: 'origin-thread', title: 'Implement task' } } });
  expect(r.report.terms.every((t) => ['pass', 'fail', 'unknown', 'n/a'].includes(t.state))).toBe(true);
});

test.each(['scheduled', 'status', 'follow-up'])('%s is not intake and stays local', (kind) => {
  const f = intakeFixture(); f.input.intake.kind = kind;
  const r = run(f);
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'not-intake' });
});

test.each([
  ['routed', (f) => { f.input.intake.routed = true; }, 'already-routed'],
  ['no dispatch', (f) => { f.input.intake.willDispatch = false; }, 'not-intake'],
  ['switch missing', (f) => { delete f.config.intakeRouting; }, 'routing-disabled'],
  ['switch false', (f) => { f.config.intakeRouting = false; }, 'routing-disabled'],
  ['here', (f) => { f.input.intake.namedHost = 'here'; }, 'named-local'],
  ['support missing', (f) => { delete f.config.intakeSupport; }, 'routing unsupported'],
  ['support false', (f) => { f.config.intakeSupport[0].supported = false; }, 'routing unsupported'],
  ['duplicate support', (f) => { f.config.intakeSupport.push({ ...f.config.intakeSupport[0], supported: false }); }, 'routing unsupported'],
  ['wrong launching host support', (f) => { f.config.intakeSupport[0].environmentId = 'env-worker-a'; }, 'routing unsupported'],
  ['support evidence missing', (f) => { delete f.config.intakeSupport[0].evidence; }, 'intake-support-schema', 1],
  ['wrong provider support', (f) => { f.config.intakeSupport[0].providerInstanceId = 'claudeAgent'; }, 'routing unsupported'],
  ['different launching provider', (f) => { f.input.origin.providerInstanceId = 'claudeAgent'; }, 'routing unsupported'],
  ['unknown launching provider', (f) => { delete f.input.origin.providerInstanceId; }, 'routing unsupported'],
])('%s cannot trigger automatic hand-off', (_, change, reason, status = 0) => {
  const f = intakeFixture(); change(f);
  const r = run(f); expect(r.status, r.error).toBe(status);
  if (status === 1) expect(JSON.parse(r.error).error.code).toBe(reason);
  else expect(r.report).toMatchObject({ disposition: 'stay', reason });
});

test('explicit named host (pilot) needs neither the automatic switch nor a support record', () => {
  const f = intakeFixture(); f.config.intakeRouting = false; f.input.intake.namedHost = 'worker-b';
  expect(run(f).report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
  delete f.config.intakeSupport;
  expect(run(f).report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
});

test.each([
  ['non-array', {}],
  ['malformed record', [{ supported: true }]],
])('explicit named host (pilot) ignores %s intakeSupport', (_, support) => {
  const f = intakeFixture(); f.config.intakeRouting = false; f.input.intake.namedHost = 'worker-b';
  f.config.intakeSupport = support;
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
  expect(r.report.terms.find((t) => t.code === 'launch-support')).toMatchObject({ state: 'n/a' });
});

test('an unknown named host is reported explicitly while staying local', () => {
  const f = intakeFixture(); f.input.intake.namedHost = 'worker-typo';
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'routing unknown host' });
  expect(r.report.terms).toContainEqual({ code: 'named-host', state: 'fail', evidence: 'worker-typo' });
});

test('malformed automatic support config has a named schema error', () => {
  const f = intakeFixture(); f.config.intakeSupport = {};
  const r = run(f); expect(r.status).toBe(1);
  expect(JSON.parse(r.error).error.code).toBe('intake-support-schema');
});

test('plan --help succeeds without facts and lists its flags', () => {
  const r = Bun.spawnSync([process.execPath, 'skills/axstack/scripts/fleet-route.js', 'plan', '--help'],
    { stdout: 'pipe', stderr: 'pipe' });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  for (const flag of ['--facts', '--now', '--config', '--config-digest', '--json', '--help']) {
    expect(r.stdout.toString()).toContain(flag);
  }
});

test.each([
  ['failed clone', (f) => { f.input.destinations[0].project = null; }],
  ['unreachable', (f) => { f.input.routeFacts[0].reachable = false; }],
  ['no isolation', (f) => { f.input.destinations[0].capabilities['worktree-isolation'].value = false; }],
  ['missing native reads', (f) => { delete f.input.nativeDestinations['env-worker-a']; }],
  ['missing project list', (f) => { delete f.input.nativeDestinations['env-worker-a'].projectList; }],
  ['incomplete project list', (f) => { f.input.nativeDestinations['env-worker-a'].projectList[0].value.nextCursor = 20; }],
  ['wrong catalog bytes', (f) => { f.input.nativeDestinations['env-worker-a'].capabilities.valueText += '\n'; }],
  ['no reviewer', (f) => { f.input.nativeDestinations['env-worker-a'].capabilities.valueText = '{}'; }],
])('%s excludes that host, selecting the next eligible host', (_, change) => {
  const f = intakeFixture(); change(f);
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
});

test('no remote route stays local, but missing local staffing holds', () => {
  const f = intakeFixture(); f.input.routeFacts.forEach((r) => { r.reachable = false; });
  expect(run(f).report).toMatchObject({ disposition: 'stay', reason: 'no-eligible-host' });
  f.input.staffing.reviewer.providerInstanceId = 'codex';
  const r = run(f); expect(r.status).toBe(2);
  expect(r.report).toMatchObject({ disposition: 'hold', reason: 'local-staffing-unproven' });
});

test('automatic switch off never waives local staffing', () => {
  const f = intakeFixture(); f.config.intakeRouting = false; delete f.input.staffing;
  expect(run(f).status).toBe(2);
});

test('missing runtime support is an unknown term with retained evidence', () => {
  const f = intakeFixture(); delete f.config.intakeSupport;
  const r = run(f);
  expect(r.report.terms).toContainEqual({ code: 'launch-support', state: 'unknown', evidence: null });
});

test('launch inputs require authority, scope content and origin identity', () => {
  for (const change of [
    (f) => { delete f.input.intake.grantCitation; },
    (f) => { delete f.input.intake.scope.content; },
    (f) => { delete f.input.origin.threadId; },
  ]) {
    const f = intakeFixture(); change(f);
    expect(run(f).status).toBe(2);
  }
});

test('observed native 0.1.5 mode omission retains supported driver staffing', () => {
  const f = intakeFixture();
  for (const [id, o] of Object.entries(f.input.nativeDestinations)) {
    const catalog = JSON.parse(o.capabilities.valueText);
    catalog.providers.forEach((p) => { delete p.runtimeModes; });
    o.capabilities.valueText = JSON.stringify(catalog);
    f.input.destinations.find((d) => d.environmentId === id).capabilitiesDigest =
      new Bun.CryptoHasher('sha256').update(o.capabilities.valueText).digest('hex');
  }
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report.disposition).toBe('launch');
});

test('malformed catalog excludes only that host and exposes its failing evidence', () => {
  const f = intakeFixture();
  f.input.nativeDestinations['env-worker-a'].capabilities.valueText = '{"providers":{}}';
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report.selected.hostId).toBe('worker-b');
  expect(r.report.terms.some((t) => t.environmentId === 'env-worker-a' && t.state !== 'pass')).toBe(true);
});

test('unknown reviewer provider cannot prove cross-provider local staffing', () => {
  const f = intakeFixture();
  const o = f.input.nativeDestinations['env-worker-a'];
  const catalog = JSON.parse(o.capabilities.valueText);
  delete catalog.providers[1].driverKind;
  o.capabilities.valueText = JSON.stringify(catalog);
  f.input.destinations[0].capabilitiesDigest = new Bun.CryptoHasher('sha256').update(o.capabilities.valueText).digest('hex');
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report.selected.hostId).toBe('worker-b');
});

test('valid same-provider author and reviewer cannot establish staffing', () => {
  const f = intakeFixture();
  f.input.staffing.reviewer = { ...f.input.staffing.author };
  const r = run(f);
  expect(r.status, r.error).toBe(2);
  expect(r.report).toMatchObject({ disposition: 'hold', reason: 'local-staffing-unproven' });
});

test('a required adviser model must exist in the local catalog', () => {
  const f = intakeFixture();
  f.input.staffing.advisers.push({ providerInstanceId: 'codex', model: 'missing-adviser' });
  const r = run(f);
  expect(r.status, r.error).toBe(2);
  expect(r.report).toMatchObject({ disposition: 'hold', reason: 'local-staffing-unproven' });
});

test('only driver requests can enter the intake planner', () => {
  const f = intakeFixture(); f.input.request.role = 'reader';
  const r = run(f);
  expect(r.status).toBe(1);
  expect(JSON.parse(r.error).error.code).toBe('driver-role-required');
});

test('selecting the origin stays local instead of emitting a driver launch', () => {
  const f = intakeFixture();
  for (const host of f.config.hosts) if (host.environmentId !== f.input.origin.environmentId) {
    f.input.exclusions.hosts[host.id] = 'fixture: only origin eligible';
  }
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'selected-local', selected: null });
  expect(r.report).not.toHaveProperty('launch');
});

test('explicit named host still respects routed and destination eligibility checks', () => {
  const f = intakeFixture(); f.input.intake.namedHost = 'worker-a';
  f.config.intakeRouting = false; delete f.config.intakeSupport;
  f.input.intake.routed = true;
  expect(run(f).report.reason).toBe('already-routed');
  f.input.intake.routed = false; f.input.routeFacts[0].reachable = false;
  expect(run(f).report).toMatchObject({ disposition: 'stay', reason: 'no-eligible-host' });
});

// Local staffing only: every remote route is unreachable, so the origin catalog decides stay or hold.
function localOnly(serverVersion, change = () => {}) {
  const f = intakeFixture(); f.input.routeFacts.forEach((r) => { r.reachable = false; });
  const o = f.input.nativeDestinations[f.input.origin.environmentId];
  if (serverVersion === undefined) delete o.environment.value.serverVersion;
  else o.environment.value.serverVersion = serverVersion;
  const catalog = JSON.parse(o.capabilities.valueText);
  catalog.providers.push({ providerInstanceId: 'antigravity', driverKind: 'antigravity', canRunChildTask: true,
    constraints: [], runtimeModes: ['full-access'], models: [{ id: 'gemini-4-neon' }, { id: 'claude-opus-5-5' }] },
  { providerInstanceId: 'opencode', driverKind: 'opencode', canRunChildTask: true, constraints: [],
    runtimeModes: ['full-access'], models: [{ id: 'opencode/big-pickle' }] });
  change(catalog, f.input.staffing, f.input.request);
  o.capabilities.valueText = JSON.stringify(catalog);
  return f;
}
const omitModes = (...ids) => (catalog) => catalog.providers
  .filter((p) => ids.includes(p.providerInstanceId)).forEach((p) => { delete p.runtimeModes; });
const staffingState = (r, code) => r.report.terms.find((t) => t.code === code
  && t.environmentId === 'env-personal-a').state;

test.each(['0.1.5', '0.1.13', '0.1.14'])('observed T3 %s omitted native runtimeModes keep local staffing', (version) => {
  const r = run(localOnly(version, omitModes('codex', 'claudeAgent')));
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ disposition: 'stay', reason: 'no-eligible-host' });
});

test.each([['0.2.0', '0.2.0'], ['missing', undefined]])('unobserved T3 %s omitted runtimeModes are unknown and hold', (_, version) => {
  const r = run(localOnly(version, omitModes('codex', 'claudeAgent')));
  expect(r.status, r.error).toBe(2);
  expect(r.report).toMatchObject({ disposition: 'hold', reason: 'local-staffing-unproven' });
  expect(staffingState(r, 'driver-model')).toBe('unknown');
  expect(staffingState(r, 'local-staffing')).toBe('unknown');
});

test('explicit runtimeModes win over the observed 0.1.13 omission fallback', () => {
  const r = run(localOnly('0.1.13', (catalog) => {
    catalog.providers.find((p) => p.providerInstanceId === 'claudeAgent').runtimeModes = ['approval-required'];
  }));
  expect(r.status, r.error).toBe(2);
  expect(staffingState(r, 'local-staffing')).toBe('fail');
});

test.each(['0.1.5', '0.1.13', '0.1.14'])('Antigravity never gets the %s omitted-runtimeModes fallback', (version) => {
  const reviewer = (_catalog, staffing) => {
    staffing.author = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' };
    staffing.reviewer = { providerInstanceId: 'antigravity', model: 'gemini-4-neon' };
  };
  expect(run(localOnly(version, reviewer)).status).toBe(0);
  const r = run(localOnly(version, (catalog, staffing) => { reviewer(catalog, staffing); omitModes('antigravity')(catalog); }));
  expect(r.status, r.error).toBe(2);
  expect(staffingState(r, 'local-staffing')).toBe('fail');
});

test.each([
  ['same-family Antigravity Claude reviewer', 'local-staffing', (_catalog, staffing) => Object.assign(staffing, {
    author: { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' },
    reviewer: { providerInstanceId: 'antigravity', model: 'claude-opus-5-5' } })],
  ['one driverKind serving both seats', 'local-staffing', (catalog, staffing) => {
    catalog.providers.find((p) => p.providerInstanceId === 'codex').models.push({ id: 'claude-opus-5-5' });
    staffing.reviewer = { providerInstanceId: 'codex', model: 'claude-opus-5-5' };
  }],
  ['null advisers', 'local-staffing', (_catalog, staffing) => { staffing.advisers = null; }],
  ['unadvertised driver option', 'driver-model', (_catalog, _staffing, request) => {
    request.options.reasoningEffort = 'unadvertised';
  }],
])('a confirmed denial (%s) fails despite unobserved 0.2.0 mode omission', (_, code, change) => {
  const r = run(localOnly('0.2.0', (catalog, staffing, request) => {
    omitModes('codex', 'claudeAgent')(catalog); change(catalog, staffing, request);
  }));
  expect(r.status, r.error).toBe(2);
  expect(staffingState(r, code)).toBe('fail');
});

test.each([
  ['same-family Antigravity Claude reviewer for a claudeAgent author',
    { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5' }, { providerInstanceId: 'antigravity', model: 'claude-opus-5-5' }, 2],
  ['same driverKind across families', { providerInstanceId: 'antigravity', model: 'gemini-4-neon' },
    { providerInstanceId: 'antigravity', model: 'claude-opus-5-5' }, 2],
  ['unknown reviewer family', { providerInstanceId: 'codex', model: 'gpt-6.1-sol' },
    { providerInstanceId: 'opencode', model: 'opencode/big-pickle' }, 2],
  ['Neon reviewer for a Codex author', { providerInstanceId: 'codex', model: 'gpt-6.1-sol' },
    { providerInstanceId: 'antigravity', model: 'gemini-4-neon' }, 0],
])('family staffing: %s', (_, author, reviewer, status) => {
  const r = run(localOnly('0.1.5', (_catalog, staffing) => Object.assign(staffing, { author, reviewer })));
  expect(r.status, r.error).toBe(status);
  expect(r.report.disposition).toBe(status === 0 ? 'stay' : 'hold');
});

test.each([['mixed', 0], ['codex-only', 2], ['claude-only', 2]])('%s preset author and primary reviewer staffing', (preset, status) => {
  const { roles } = JSON.parse(readFileSync(`profiles/presets/${preset}.json`, 'utf8'));
  const models = { opus: 'claude-opus-5-5', sonnet: 'claude-sonnet-5-5', sol: 'gpt-6.1-sol', terra: 'gpt-6.1-terra' };
  const pin = (id) => {
    const role = roles.find((v) => v.id === id);
    return { providerInstanceId: role.provider === 'claude' ? 'claudeAgent' : 'codex',
      model: role.model ?? models[role.modelClass], modelClass: role.modelClass };
  };
  const r = run(localOnly('0.1.13', (catalog, staffing) => {
    omitModes('codex', 'claudeAgent')(catalog);
    catalog.providers.find((p) => p.providerInstanceId === 'claudeAgent').models.push({ id: 'claude-sonnet-5-5' });
    catalog.providers.find((p) => p.providerInstanceId === 'codex').models.push({ id: 'gpt-6.1-terra' });
    Object.assign(staffing, { author: pin('axstack-author'), reviewer: pin('axstack-reviewer-primary') });
  }));
  expect(r.status, r.error).toBe(status);
});

test('launch acceptance asks for a different-family reviewer', () => {
  const r = run(intakeFixture());
  expect(JSON.parse(r.report.launch.message).acceptanceOnly).toContain('different-family reviewer');
});

// PLC-1: Coordinator stream placement of a new or rotated Stream Driver over ordinary remote routes.
const STREAM_KEY = 'stream:origin-thread:stream-a:g1';
const ROTATE_KEY = 'rotate:origin-thread:stream-a:g2:r3';
function streamFixture(launchKey = STREAM_KEY, extra = {}) {
  const f = intakeFixture();
  Object.assign(f.input.intake, { purpose: 'stream-placement', coordinatorThreadId: 'origin-thread',
    streamKey: 'stream-a', launchKey, ...extra });
  return f;
}

test('stream-placement launches a remote Stream Driver with its stream title, key and acceptance brief', () => {
  const r = run(streamFixture());
  expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ purpose: 'stream-placement', disposition: 'launch',
    selected: { environmentId: 'env-worker-a' },
    launch: { clientRequestId: STREAM_KEY, title: 'Driver: stream-a', environmentId: 'env-worker-a' } });
  const message = JSON.parse(r.report.launch.message);
  expect(message).toMatchObject({ routed: true, launchKey: STREAM_KEY, grantCitation: 'user-message://standing-intake-grant' });
  expect(message.acceptanceOnly).toContain('AXSTACK-ACCEPT stream-a <driverThreadId>');
  expect(message.acceptanceOnly).toContain('AXSTACK-HANDBACK <reason>');
});

test('stream-placement skips the already-routed and not-intake gates and stays routed', () => {
  const f = streamFixture(); Object.assign(f.input.intake, { routed: true, kind: 'stream', willDispatch: false });
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ purpose: 'stream-placement', disposition: 'launch' });
  expect(JSON.parse(r.report.launch.message).routed).toBe(true);
});

test.each([
  ['unknown purpose', (f) => { f.input.intake.purpose = 'stream'; }, 'placement-purpose'],
  ['null purpose', (f) => { f.input.intake.purpose = null; }, 'placement-purpose'],
  ['foreign coordinator', (f) => { f.input.intake.coordinatorThreadId = 'other-thread'; }, 'placement-key'],
  ['missing coordinator', (f) => { delete f.input.intake.coordinatorThreadId; }, 'placement-key'],
  ['uppercase stream key', (f) => { f.input.intake.streamKey = 'Stream-A'; }, 'placement-key'],
  ['23-character stream key', (f) => { f.input.intake.streamKey = 'a'.repeat(23); }, 'placement-key'],
  ['missing grant citation', (f) => { delete f.input.intake.grantCitation; }, 'placement-key'],
  ['task launch key', (f) => { f.input.intake.launchKey = 'run:driver:task:a1'; }, 'placement-key'],
  ['zero generation', (f) => { f.input.intake.launchKey = 'stream:origin-thread:stream-a:g0'; }, 'placement-key'],
  ['another stream key', (f) => { f.input.intake.launchKey = 'stream:origin-thread:stream-b:g1'; }, 'placement-key'],
  ['another coordinator key', (f) => { f.input.intake.launchKey = 'stream:other-thread:stream-a:g1'; }, 'placement-key'],
  ['trailing key text', (f) => { f.input.intake.launchKey = `${STREAM_KEY}:x`; }, 'placement-key'],
  ['rotation without a named host', (f) => { f.input.intake.launchKey = ROTATE_KEY; delete f.input.intake.namedHost; },
    'placement-key'],
  ['rotation to another host', (f) => { Object.assign(f.input.intake, { launchKey: ROTATE_KEY, existingHost: 'worker-b' }); },
    'placement-key'],
  ['rotation attempt zero', (f) => { Object.assign(f.input.intake, { launchKey: 'rotate:origin-thread:stream-a:g2:r0',
    existingHost: 'here' }); }, 'placement-key'],
])('%s holds before named-local', (_, change, reason) => {
  const f = streamFixture(); f.input.intake.namedHost = 'here'; change(f);
  const r = run(f); expect(r.status, r.error).toBe(2);
  expect(r.report).toMatchObject({ disposition: 'hold', reason });
  expect(r.report.terms.find((t) => t.code === reason)).toMatchObject({ state: 'fail' });
});

test('a named-local stream placement stays for the local launch path', () => {
  const f = streamFixture(); f.input.intake.namedHost = 'here';
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ purpose: 'stream-placement', disposition: 'stay', reason: 'named-local' });
  expect(r.report).not.toHaveProperty('launch');
});

test('a stream placement that selects the origin stays local', () => {
  const f = streamFixture();
  for (const host of f.config.hosts) if (host.environmentId !== f.input.origin.environmentId) {
    f.input.exclusions.hosts[host.id] = 'fixture: only origin eligible';
  }
  expect(run(f).report).toMatchObject({ purpose: 'stream-placement', disposition: 'stay', reason: 'selected-local' });
});

test.each([
  ['switch off', (f) => { f.config.intakeRouting = false; }, 'routing-disabled'],
  ['support missing', (f) => { delete f.config.intakeSupport; }, 'routing unsupported'],
])('unnamed stream placement respects config (%s)', (_, change, reason) => {
  const f = streamFixture(); change(f);
  expect(run(f).report).toMatchObject({ disposition: 'stay', reason });
});

test('a named stream placement (pilot) bypasses intakeSupport', () => {
  const f = streamFixture(STREAM_KEY, { namedHost: 'worker-b' });
  f.config.intakeRouting = false; delete f.config.intakeSupport;
  expect(run(f).report).toMatchObject({ disposition: 'launch', selected: { hostId: 'worker-b' } });
});

test('a remote rotation launches on its existing host under the rotation key', () => {
  const f = streamFixture(ROTATE_KEY, { namedHost: 'worker-b', existingHost: 'worker-b' });
  f.config.intakeRouting = false;
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ purpose: 'stream-placement', disposition: 'launch', selected: { hostId: 'worker-b' },
    launch: { clientRequestId: ROTATE_KEY, title: 'Driver: stream-a' } });
});

test('a same-host rotation stays for the local launch path', () => {
  const f = streamFixture(ROTATE_KEY, { namedHost: 'personal-a', existingHost: 'personal-a' });
  expect(run(f).report).toMatchObject({ purpose: 'stream-placement', disposition: 'stay', reason: 'named-local' });
});

test.each([
  ['unknown', (f) => Object.assign(f.input.intake, { namedHost: 'worker-typo', existingHost: 'worker-typo' })],
  ['excluded', (f) => { f.input.exclusions.hosts['worker-b'] = 'busy'; }],
  ['ineligible', (f) => { f.input.routeFacts[1].reachable = false; }],
])('a rotation whose named host is %s holds, never stays', (_, change) => {
  const f = streamFixture(ROTATE_KEY, { namedHost: 'worker-b', existingHost: 'worker-b' }); change(f);
  const r = run(f); expect(r.status, r.error).toBe(2);
  expect(r.report.disposition).toBe('hold');
});

test('bindIntakePlan returns the origin environment and stream intake alongside the destination', () => {
  const input = streamFixture().bind();
  const saved = planIntake(input, NOW);
  const capabilities = input.nativeDestinations['env-worker-a'].capabilities.valueText;
  const bound = bindIntakePlan(input, saved, input.configDigest, NOW, capabilities,
    { providerInstanceId: 'codex', model: 'gpt-6.1-sol', effortOption: { id: 'reasoningEffort', value: 'high' } }, 'launch');
  expect(bound).toMatchObject({ originEnvironmentId: 'env-personal-a',
    destination: { environmentId: 'env-worker-a', projectId: 'project-worker-a' },
    launch: { clientRequestId: STREAM_KEY, title: 'Driver: stream-a' },
    intake: { purpose: 'stream-placement', coordinatorThreadId: 'origin-thread', streamKey: 'stream-a' },
    fleetBinding: { configDigest: input.configDigest, destinationSnapshotId: 'snapshot-worker-a' } });
});

test.each([
  ['host-excluded', 'personal-a', (f) => { f.input.exclusions.hosts['personal-a'] = 'busy'; }],
  ['route-excluded', 'personal-a', (f) => { f.input.exclusions.routes['route-personal-a'] = 'busy'; }],
  ['offline', 'personal-a', (f) => { f.input.routeFacts.find((r) => r.routeId === 'route-personal-a').reachable = false; }],
  ['host-excluded (here)', 'here', (f) => { f.input.exclusions.hosts['personal-a'] = 'busy'; }],
])('a named local rotation whose host is %s holds, never stays', (_, named, change) => {
  const f = streamFixture(ROTATE_KEY, { namedHost: named, existingHost: named }); change(f);
  const r = run(f); expect(r.status, r.error).toBe(2);
  expect(r.report.disposition).toBe('hold');
  expect(r.report).not.toHaveProperty('launch');
});

test('an eligible named local rotation (here) stays for the local launch path', () => {
  const f = streamFixture(ROTATE_KEY, { namedHost: 'here', existingHost: 'here' });
  const r = run(f); expect(r.status, r.error).toBe(0);
  expect(r.report).toMatchObject({ purpose: 'stream-placement', disposition: 'stay', reason: 'named-local' });
});
