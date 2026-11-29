import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { selectDriver } from '../../skills/axstack/scripts/driver-select.js';
import { makeTempDir } from '../temp-dir.js';
import { NOW, catalog, facts, observation } from './driver-select-fixture.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/driver-select.js`;
const decide = (f, options) => selectDriver(f, JSON.stringify(catalog(options)), NOW);
const mutate = (change, base = facts()) => { change(base); return base; };
const buckets = (f) => f.usage.payload.command.data.groups[0].buckets; // [weekly, 5h]
const neon = (level, providerInstanceId = 'antigravity') => ({ providerInstanceId, model: 'gemini-4-neon',
  options: { thought_level: level }, runtimeMode: 'full-access' });
const opus = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' };

function cli(f, options) {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/driver-select-hardening-`);
  writeFileSync(`${dir}/facts.json`, JSON.stringify(f));
  writeFileSync(`${dir}/catalog.json`, JSON.stringify(catalog(options)));
  const r = Bun.spawnSync([process.execPath, script, '--facts', `${dir}/facts.json`,
    '--capabilities', `${dir}/catalog.json`, '--now', String(NOW)], { stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, decision: r.stdout.length ? JSON.parse(r.stdout.toString()) : null, error: r.stderr.toString() };
}

// Third-party buckets moved into the Neon group with full, validly timed windows.
const misplaced = () => mutate((f) => {
  const group = f.usage.payload.command.data.groups[0];
  group.buckets = [
    { id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '2026-12-06T05:49:50Z' },
    { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-11-29T15:49:50Z' }];
}, facts(observation({ fiveHour: 0.1, weekly: 0.1 })));

test('misplaced third-party buckets in the Neon group cannot drive automatic Neon (CLI)', () => {
  const r = cli(misplaced());
  expect(r.status, r.error).toBe(0);
  expect(r.decision).toMatchObject({ driver: 'opus-high', reason: 'quota-unknown', binding: opus });
  expect(r.decision.windows.fiveHour).toMatchObject({ state: 'fail', reason: 'bucket-id-mismatch', remainingFraction: null });
  expect(r.decision.windows.weekly).toMatchObject({ state: 'fail', reason: 'bucket-id-mismatch' });
});

test.each([
  ['wrong five-hour id', (f) => { buckets(f)[1].id = '3p-5h'; }, 'fiveHour', 'weekly'],
  ['missing weekly id', (f) => { delete buckets(f)[0].id; }, 'weekly', 'fiveHour'],
])('%s fails that window only and keeps the other valid window', (_, change, bad, good) => {
  const d = decide(mutate(change));
  expect(d.windows[bad]).toMatchObject({ state: 'fail', reason: 'bucket-id-mismatch', remainingFraction: null });
  expect(d.windows[good]).toMatchObject({ state: 'pass' });
  expect(d).toMatchObject({ driver: 'opus-high', reason: 'quota-unknown' });
});

test('swapped bucket ids fail both windows', () => {
  const d = decide(mutate((f) => { buckets(f)[0].id = 'gemini-5h'; buckets(f)[1].id = 'gemini-weekly'; }));
  expect([d.windows.fiveHour.state, d.windows.weekly.state]).toEqual(['fail', 'fail']);
  expect(d.driver).toBe('opus-high');
});

const manual = (current, extra = {}) => facts({ entry: 'manual', manual: { current }, ...extra });
test.each([
  ['Neon on a Codex instance', neon('medium', 'codex'), undefined],
  ['Neon on an absent Antigravity instance', neon('medium'), { neon: false }],
  ['a level the instance does not offer', neon('high'), { neonLevels: ['low', 'medium'] }],
  ['an instance without plain Neon', neon('medium'), { neonModel: 'gemini-4-carbon' }],
  ['another model on Antigravity', { providerInstanceId: 'antigravity', model: 'gemini-pro-orchestrator-neon', options: {}, runtimeMode: 'full-access' }, undefined],
])('manual Google binding with %s holds with zero launches', (_, current, options) => {
  const r = cli(manual(current), options);
  expect(r.status, r.error).toBe(2);
  expect(r.decision).toMatchObject({ disposition: 'hold', reason: 'disallowed-google-binding', binding: null });
});

test('a pinned Neon run on a Codex instance cannot resume', () => {
  const d = decide(facts({ entry: 'resume', run: { runId: 'run-1', binding: neon('medium', 'codex'), children: [] } }));
  expect(d).toMatchObject({ disposition: 'hold', reason: 'pinned-binding-unavailable' });
});

const exhausted = (providerInstanceId) => [{ providerInstanceId, evidence: 'native://turn-error/quota' }];
test.each([
  ['a matching Opus binding', opus, { explicit: { model: 'opus' }, exhaustion: exhausted('claudeAgent') }],
  ['an automatic-mismatch Opus binding', opus, { exhaustion: exhausted('claudeAgent') }],
  ['a Neon binding at account-verified zero', neon('medium'), observation({ fiveHour: 0 })],
])('manual %s that is confirmed exhausted holds', (_, current, extra) => {
  const r = cli(manual(current, extra));
  expect(r.status, r.error).toBe(2);
  expect(r.decision).toMatchObject({ disposition: 'hold', reason: 'driver-exhausted', binding: null });
});

test('exhaustion of an unused recommendation never holds the manual binding in use', () => {
  const d = decide(manual(opus, { exhaustion: exhausted('antigravity') }));
  expect(d).toMatchObject({ disposition: 'proceed', reason: 'manual-automatic-mismatch', binding: opus });
});

test.each([
  ['confirmed provider exhaustion', { exhaustion: exhausted('antigravity') }],
  ['account-verified zero', observation({ weekly: 0 })],
])('resume pauses on the pinned Neon after %s', (_, extra) => {
  const d = decide(facts({ entry: 'resume', ...extra, run: { runId: 'run-1', binding: neon('medium'), children: [{ threadId: 'c1', state: 'completed' }] } }));
  expect(d).toMatchObject({ disposition: 'pause', reason: 'driver-exhausted-paused', binding: neon('medium'), children: [{ threadId: 'c1' }] });
});

test.each([
  ['Opus below High', { model: 'opus', effort: 'low' }],
  ['an unsupported model', { model: 'sol' }],
])('explicit %s holds instead of binding a substitute', (_, explicit) => {
  const r = cli(facts({ explicit }));
  expect(r.status, r.error).toBe(2);
  expect(r.decision).toMatchObject({ disposition: 'hold', reason: 'unsupported-explicit-binding', binding: null });
});

test.each([
  ['an unknown key', { model: 'neon', effort: 'medium', provider: 'codex' }],
  ['a non-string effort', { model: 'neon', effort: 5 }],
])('explicit selection with %s is an input error', (_, explicit) => {
  expect(cli(facts({ explicit })).status).toBe(1);
});

test.each([
  ['missing observation time', (f) => { delete f.identity.dispatch.observedAt; }, 'unknown', 'dispatch-observation-missing'],
  ['stale observation', (f) => { f.identity.dispatch.observedAt = NOW - 600000; }, 'unknown', 'dispatch-observation-stale'],
  ['future observation', (f) => { f.identity.dispatch.observedAt = NOW + 1; }, 'fail', 'dispatch-observation-time'],
  ['malformed observation time', (f) => { f.identity.dispatch.observedAt = '2026-11-29T13:39:30Z'; }, 'fail', 'dispatch-observation-time'],
])('dispatch account with %s is not verified by its evidence label', (_, change, state, reason) => {
  const r = cli(mutate(change));
  expect(r.status, r.error).toBe(0);
  expect(r.decision).toMatchObject({ driver: 'opus-high', reason: 'account-unverified', identity: { state } });
  expect(r.decision.identity.evidence.reason).toBe(reason);
});

test('a fresh independent dispatch observation still verifies the account', () => {
  expect(cli(facts()).decision).toMatchObject({ driver: 'neon-medium', identity: { state: 'pass' } });
});
