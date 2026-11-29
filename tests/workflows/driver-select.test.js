import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { readUsage, selectDriver } from '../../skills/axstack/scripts/driver-select.js';
import { makeTempDir } from '../temp-dir.js';
import { ACCOUNT, NOW, OTHER_ACCOUNT, catalog, config, facts, observation } from './driver-select-fixture.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/driver-select.js`;
const catalogText = (options) => JSON.stringify(catalog(options));
const decide = (f, options) => selectDriver(f, catalogText(options), NOW);
const withQuota = (fiveHour, weekly, extra = {}) => facts({ ...observation({ fiveHour, weekly }), ...extra });
const neon = (level) => ({ providerInstanceId: 'antigravity', model: 'gemini-4-neon',
  options: { thought_level: level }, runtimeMode: 'full-access' });
const opus = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' };

test.each([
  ['50/50 selects Neon Medium', 0.5, 0.5, 'neon-medium', 'automatic-neon'],
  ['68/55 selects Neon Medium', 0.68, 0.55, 'neon-medium', 'automatic-neon'],
  ['68/49 selects Opus', 0.68, 0.49, 'opus-high', 'quota-below-reserve'],
  ['49/80 selects Opus', 0.49, 0.8, 'opus-high', 'quota-below-reserve'],
  ['80/49 selects Opus', 0.8, 0.49, 'opus-high', 'quota-below-reserve'],
  ['fraction just below 50 is never rounded up', 0.49999, 0.9, 'opus-high', 'quota-below-reserve'],
])('%s', (_, fiveHour, weekly, driver, reason) => {
  const d = decide(withQuota(fiveHour, weekly));
  expect(d).toMatchObject({ disposition: 'bind', driver, reason, binding: driver === 'opus-high' ? opus : neon('medium') });
  expect(d.windows.fiveHour).toMatchObject({ state: 'pass', remainingFraction: fiveHour, remainingPercent: fiveHour * 100 });
  expect(d.windows.weekly).toMatchObject({ state: 'pass', remainingFraction: weekly });
});

const mutate = (change) => { const f = facts(); change(f); return f; };
const buckets = (f) => f.usage.payload.command.data.groups[0].buckets;
test.each([
  ['missing five-hour window', (f) => { buckets(f).splice(1, 1); }, 'fiveHour', 'unknown'],
  ['missing weekly window', (f) => { buckets(f).splice(0, 1); }, 'weekly', 'unknown'],
  ['duplicate bucket', (f) => { buckets(f).push({ ...buckets(f)[1] }); }, 'fiveHour', 'unknown'],
  ['unrelated bucket shape', (f) => { buckets(f).push({ id: 'gemini-monthly', window: 'monthly', remaining_fraction: 1, reset_time: '2026-12-20T00:00:00Z' }); }, 'weekly', 'unknown'],
  ['stale capture', (f) => { f.usage.capture.capturedAt = NOW - 600000; }, 'weekly', 'unknown'],
  ['future capture', (f) => { f.usage.capture.capturedAt = NOW + 1; }, 'weekly', 'fail'],
  ['cached source', (f) => { f.usage.capture.method = 't3-cache'; }, 'weekly', 'unknown'],
  ['missing capture stamp', (f) => { delete f.usage.capture.capturedAt; }, 'weekly', 'fail'],
  ['failed command', (f) => { f.usage.capture.exitCode = 2; }, 'weekly', 'unknown'],
  ['not SUCCESS', (f) => { f.usage.payload.status = 'ERROR'; }, 'weekly', 'unknown'],
  ['wrong destination capture', (f) => { f.usage.capture.environmentId = 'env-other'; }, 'weekly', 'fail'],
  ['Neon group missing', (f) => { f.usage.payload.command.data.groups.shift(); }, 'weekly', 'unknown'],
  ['Neon in two groups', (f) => { const g = f.usage.payload.command.data.groups; g[1].description += ', Gemini 4 Neon'; }, 'weekly', 'unknown'],
  ['malformed fraction', (f) => { buckets(f)[0].remaining_fraction = '0.9'; }, 'weekly', 'fail'],
  ['out-of-range fraction', (f) => { buckets(f)[0].remaining_fraction = 1.2; }, 'weekly', 'fail'],
  ['NaN fraction', (f) => { buckets(f)[1].remaining_fraction = Number.NaN; }, 'fiveHour', 'fail'],
  ['epoch sentinel reset', (f) => { buckets(f)[1].reset_time = '1970-01-01T00:00:00Z'; }, 'fiveHour', 'unknown'],
  ['past reset', (f) => { buckets(f)[1].reset_time = '2026-11-29T13:00:00Z'; }, 'fiveHour', 'fail'],
  ['reset beyond its window', (f) => { buckets(f)[1].reset_time = '2026-11-30T13:00:00Z'; }, 'fiveHour', 'fail'],
  ['malformed reset', (f) => { buckets(f)[0].reset_time = 'soon'; }, 'weekly', 'fail'],
  ['missing usage', (f) => { delete f.usage; }, 'weekly', 'unknown'],
])('%s is unusable and selects Opus with the window reported', (_, change, window, state) => {
  const d = decide(mutate(change));
  expect(d).toMatchObject({ disposition: 'bind', driver: 'opus-high', binding: opus, recommended: 'opus-high' });
  expect(d.windows[window].state).toBe(state);
  expect(d.windows[window].remainingFraction).toBeNull();
  expect(d.reason).toBe('quota-unknown');
});

test('a window from the third-party group never stands in for a missing Neon window', () => {
  const f = mutate((v) => { buckets(v).splice(1, 1); });
  const d = decide(f);
  expect(d.windows.fiveHour.state).toBe('unknown');
  expect(d.windows.weekly).toMatchObject({ state: 'pass', remainingFraction: 0.55 });
  expect(d.driver).toBe('opus-high');
});

test.each([
  ['missing identity', (f) => { delete f.identity; }, 'unknown'],
  ['only the quota account', (f) => { delete f.identity.dispatch; }, 'unknown'],
  ['host, binary and auth method are not an account', (f) => {
    f.identity = { environmentId: 'env-local', providerInstanceId: 'antigravity',
      basis: { host: 'io', binaryPath: '/usr/bin/agy', authMethod: 'oauth-personal', label: 'Google account' } };
  }, 'unknown'],
  ['caller label instead of a sanitized ref', (f) => { f.identity.dispatch.accountRef = 'me@example.com'; }, 'unknown'],
  ['quota identity from a different read', (f) => { f.identity.quota.capturedAt = NOW - 1000; }, 'fail'],
  ['different serving account', (f) => { f.identity.dispatch.accountRef = OTHER_ACCOUNT; }, 'fail'],
  ['wrong provider instance', (f) => { f.identity.providerInstanceId = 'antigravity-2'; }, 'fail'],
])('%s leaves the account unverified; percentages stay informational', (_, change, state) => {
  const d = decide(mutate(change));
  expect(d).toMatchObject({ disposition: 'bind', driver: 'opus-high', reason: 'account-unverified' });
  expect(d.identity.state).toBe(state);
  expect(d.windows.fiveHour).toMatchObject({ state: 'pass', remainingFraction: 0.68 });
  expect(JSON.stringify(d)).not.toContain('@');
});

test('activation is held without reviewed config: recommendation reported, Opus bound', () => {
  for (const f of [mutate((v) => { delete v.configText; delete v.configDigest; }), facts(config(false))]) {
    const d = decide(f);
    expect(d).toMatchObject({ disposition: 'bind', driver: 'opus-high', recommended: 'neon-medium',
      activation: 'held', reason: 'automatic-neon-held', binding: opus });
  }
});

test('a scoped authorized pilot can produce the first automatic Neon proof', () => {
  const f = facts({ ...config(false), pilot: { grantCitation: 'user-message://neon-driver-pilot' } });
  expect(decide(f)).toMatchObject({ driver: 'neon-medium', activation: 'pilot', reason: 'automatic-neon-pilot' });
  const below = { ...f, ...observation({ weekly: 0.4 }) };
  expect(decide(below)).toMatchObject({ driver: 'opus-high', activation: 'pilot', reason: 'quota-below-reserve' });
});

test('tampered config bytes are an input error, not an activation', () => {
  expect(() => decide(facts({ configText: config().configText.replace('true', 'false') }))).toThrow('config-digest-mismatch');
});

test.each([
  ['Medium below reserve', { model: 'neon', effort: 'medium' }, 0.2, 'neon-medium'],
  ['High below reserve', { model: 'neon', effort: 'high' }, 0.2, 'neon-high'],
  ['default Medium', { model: 'neon' }, 0.2, 'neon-medium'],
  ['explicit Opus above reserve', { model: 'opus' }, 0.9, 'opus-high'],
])('explicit %s overrides the reserve', (_, explicit, weekly, driver) => {
  const d = decide(facts({ ...observation({ weekly }), explicit, ...config(false) }));
  expect(d).toMatchObject({ disposition: 'bind', driver, reason: `explicit-${driver.split('-')[0]}` });
});

test('explicit Neon proceeds with unknown quota and no verified account', () => {
  const f = facts({ explicit: { model: 'neon', effort: 'high' } }); delete f.usage; delete f.identity;
  expect(decide(f)).toMatchObject({ disposition: 'bind', driver: 'neon-high', binding: neon('high') });
});

test.each([
  ['low thought level', { model: 'neon', effort: 'low' }],
  ['xhigh thought level', { model: 'neon', effort: 'xhigh' }],
  ['orchestrator model', { model: 'gemini-pro-orchestrator-neon' }],
])('explicit disallowed Google binding (%s) holds with zero bindings', (_, explicit) => {
  const d = decide(facts({ explicit }));
  expect(d).toMatchObject({ disposition: 'hold', reason: 'disallowed-google-binding', binding: null });
});

test.each([
  ['confirmed Antigravity exhaustion holds explicit Neon', { model: 'neon' }, 'antigravity'],
  ['confirmed Claude exhaustion holds Opus', undefined, 'claudeAgent'],
])('%s instead of switching models', (_, explicit, providerInstanceId) => {
  const d = decide(facts({ ...observation({ weekly: 0.2 }), ...(explicit ? { explicit } : {}),
    exhaustion: [{ providerInstanceId, evidence: 'native://launch-error/quota' }] }));
  expect(d).toMatchObject({ disposition: 'hold', reason: 'driver-exhausted', binding: null });
});

test('an account-verified zero reading confirms exhaustion for explicit Neon', () => {
  const d = decide(facts({ ...observation({ fiveHour: 0 }), explicit: { model: 'neon' } }));
  expect(d).toMatchObject({ disposition: 'hold', reason: 'driver-exhausted' });
});

test.each([
  ['Neon', { neon: false }, facts()],
  ['Opus', { opus: false }, withQuota(0.2, 0.2)],
])('unavailable %s in the destination catalog holds and names the cause', (_, options, f) => {
  const d = decide(f, options);
  expect(d).toMatchObject({ disposition: 'hold', reason: 'driver-unavailable', binding: null });
  expect(d.terms.find((t) => t.code === 'driver-catalog')).toMatchObject({ state: 'fail' });
});

test.each(['codex-only', 'claude-only'])('%s preset keeps its owner role unchanged', (preset) => {
  expect(decide(facts({ preset }))).toMatchObject({ disposition: 'legacy', reason: 'preset-not-mixed', binding: null });
});

const manual = (current, extra = {}) => facts({ entry: 'manual', manual: { current }, ...extra });
test('manual matching binding proceeds with zero launches', () => {
  expect(decide(manual(neon('medium')))).toMatchObject({ disposition: 'proceed', reason: 'manual-match', binding: neon('medium') });
});

test('manual automatic mismatch continues on an allowed binding and discloses it', () => {
  const astra = { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' }, runtimeMode: 'full-access' };
  const d = decide(manual(astra));
  expect(d).toMatchObject({ disposition: 'proceed', reason: 'manual-automatic-mismatch', binding: astra,
    disclosure: { current: astra, recommended: neon('medium') } });
});

test('an Opus-bound manual thread explicitly asked for Neon High holds with the picker change', () => {
  const d = decide(manual(opus, { explicit: { model: 'neon', effort: 'high' } }));
  expect(d).toMatchObject({ disposition: 'hold', reason: 'manual-explicit-mismatch', binding: null,
    pickerChange: { from: opus, to: neon('high') } });
});

test.each([
  ['orchestrator', { providerInstanceId: 'antigravity', model: 'gemini-pro-orchestrator-neon', options: {}, runtimeMode: 'full-access' }],
  ['Neon low', neon('low')],
])('manual disallowed Google binding (%s) holds', (_, current) => {
  const d = decide(manual(current));
  expect(d).toMatchObject({ disposition: 'hold', reason: 'disallowed-google-binding', binding: null,
    pickerChange: { from: current, to: neon('medium') } });
});

const run = (extra = {}) => facts({ entry: 'resume', ...observation({ weekly: 0.1 }), run: { runId: 'run-1', binding: neon('medium'),
  children: [{ threadId: 'child-1', state: 'completed' }, { threadId: 'child-2', state: 'running' }], ...extra } });
test('a threshold crossing leaves the run pinned', () => {
  expect(decide(run())).toMatchObject({ disposition: 'resume', reason: 'pinned-driver', binding: neon('medium'),
    children: [{ threadId: 'child-1' }, { threadId: 'child-2' }] });
});

test('driver exhaustion after a worker dispatch pauses, then resumes on the same pin', () => {
  const paused = decide(run({ exhaustion: { evidence: 'native://turn-error/quota' } }));
  expect(paused).toMatchObject({ disposition: 'pause', reason: 'driver-exhausted-paused', binding: neon('medium') });
  expect(paused.children.map((c) => c.threadId)).toEqual(['child-1', 'child-2']);
  const resumed = decide({ ...run(), ...observation({ fiveHour: 1, weekly: 1 }) });
  expect(resumed).toMatchObject({ disposition: 'resume', binding: neon('medium') });
  expect(resumed.children).toEqual(paused.children);
});

test('an uncertain child holds for reconciliation before any retry', () => {
  const f = run(); f.run.children[1].state = 'uncertain';
  expect(decide(f)).toMatchObject({ disposition: 'hold', reason: 'reconcile-children' });
});

test.each([
  ['schemaVersion', (f) => { f.schemaVersion = 2; }],
  ['entry', (f) => { f.entry = 'scheduled'; }],
  ['explicit shape', (f) => { f.explicit = 'neon'; }],
  ['resume without run', (f) => { f.entry = 'resume'; }],
  ['manual without current', (f) => { f.entry = 'manual'; }],
])('malformed %s is an input error', (_, change) => {
  expect(() => decide(mutate(change))).toThrow();
});

test('terms report only pass/fail/unknown/n/a with counts', () => {
  const d = decide(facts());
  expect(d.terms.every((t) => ['pass', 'fail', 'unknown', 'n/a'].includes(t.state))).toBe(true);
  expect(Object.values(d.counts).reduce((a, b) => a + b, 0)).toBe(d.terms.length);
});

test('readUsage reports both raw fractions and never averages', () => {
  const u = readUsage(observation().usage, { environmentId: 'env-local', providerInstanceId: 'antigravity' }, NOW);
  expect(u.fiveHour).toMatchObject({ remainingFraction: 0.68, resetTime: '2026-11-29T15:49:50Z', bucketId: 'gemini-5h' });
  expect(u.weekly).toMatchObject({ remainingFraction: 0.55, bucketId: 'gemini-weekly' });
  expect(u.group).toBe('Gemini Models');
});

test('the helper never touches New Chat defaults, networks or files beyond stdout', () => {
  const source = readFileSync(script, 'utf8');
  for (const word of ['defaultModelSelection', 'fetch(', 'writeFileSync', 'Bun.spawn', 'process.env']) {
    expect(source).not.toContain(word);
  }
});

function cli(f, extra = []) {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/driver-select-`);
  writeFileSync(`${dir}/facts.json`, JSON.stringify(f));
  writeFileSync(`${dir}/catalog.json`, catalogText());
  const r = Bun.spawnSync([process.execPath, script, '--facts', `${dir}/facts.json`,
    '--capabilities', `${dir}/catalog.json`, '--now', String(NOW), ...extra], { stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, output: r.stdout.toString(), error: r.stderr.toString() };
}

test('CLI emits the decision JSON and exits 0 for a binding', () => {
  const r = cli(facts());
  expect(r.status, r.error).toBe(0);
  expect(JSON.parse(r.output)).toMatchObject({ kind: 'driver-decision', driver: 'neon-medium' });
});

test('CLI exits 2 for a hold and 1 for malformed input', () => {
  expect(cli(facts({ explicit: { model: 'neon', effort: 'low' } })).status).toBe(2);
  expect(cli(facts({ schemaVersion: 9 })).status).toBe(1);
});

test('CLI --help lists every flag and the read-only boundary', () => {
  const r = Bun.spawnSync([process.execPath, script, '--help'], { stdout: 'pipe' });
  expect(r.exitCode).toBe(0);
  for (const flag of ['--facts', '--capabilities', '--now', '--help']) expect(r.stdout.toString()).toContain(flag);
  expect(r.stdout.toString()).toMatch(/no network/i);
});

test('account refs in output remain sanitized', () => {
  const d = decide(facts());
  expect(JSON.stringify(d)).toContain(ACCOUNT.slice(0, 12));
  expect(JSON.stringify(d)).not.toMatch(/@/);
});
