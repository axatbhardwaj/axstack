import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { NOW, facts, observation } from './driver-select-fixture.js';

// Ordinary entry point over the genuine saved io catalog (T3 0.1.13).
const script = `${import.meta.dir}/../../skills/axstack/scripts/driver-select.js`;
const ioText = readFileSync(`${import.meta.dir}/fixtures/t3-0.1.13-io-capabilities.json`, 'utf8');
const io = () => JSON.parse(ioText);
const base = (extra = {}) => facts({ serverVersion: '0.1.13', ...extra });

function cli(f, catalog = io()) {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/driver-select-repair-`);
  writeFileSync(`${dir}/facts.json`, JSON.stringify(f));
  writeFileSync(`${dir}/catalog.json`, JSON.stringify(catalog));
  const r = Bun.spawnSync([process.execPath, script, '--facts', `${dir}/facts.json`,
    '--capabilities', `${dir}/catalog.json`, '--now', String(NOW)], { stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, d: r.stdout.length ? JSON.parse(r.stdout.toString()) : null, error: r.stderr.toString() };
}

const opus = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' };
const neon = { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'medium' }, runtimeMode: 'full-access' };
const astra = (effort, extra = {}) => ({ providerInstanceId: 'codex', model: 'gpt-6.2-astra',
  options: { reasoningEffort: effort, ...extra }, runtimeMode: 'full-access' });

test('the genuine 0.1.13 catalog binds Opus through the verified omission rule', () => {
  const r = cli(base(observation({ weekly: 0.2 })));
  expect(r.status, r.error).toBe(0);
  expect(r.d).toMatchObject({ disposition: 'bind', driver: 'opus-high', binding: opus });
});

test('the genuine catalog binds automatic Neon on its executable Antigravity instance', () => {
  expect(cli(base()).d).toMatchObject({ disposition: 'bind', driver: 'neon-medium', binding: neon });
});

test.each([
  ['an unverified server version', base({ serverVersion: '0.1.12', ...observation({ weekly: 0.2 }) })],
  ['a missing server version', (() => { const f = base(observation({ weekly: 0.2 })); delete f.serverVersion; return f; })()],
])('omitted Claude modes with %s hold instead of binding Opus', (_, f) => {
  const r = cli(f);
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'driver-unavailable', binding: null });
});

test.each([
  ['disabled', (p) => { p.canRunChildTask = false; p.constraints = ['Provider instance is disabled.']; }],
  ['constrained', (p) => { p.constraints = ['Provider instance is disabled.']; }],
  ['without full access', (p) => { p.runtimeModes = ['approval-required', 'auto']; }],
])('a %s Neon instance holds with no launch binding', (_, change) => {
  const c = io(); change(c.providers.find((p) => p.providerInstanceId === 'antigravity'));
  const r = cli(base(), c);
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'driver-unavailable', binding: null });
});

const manual = (current, extra = {}) => base({ entry: 'manual', manual: { current }, ...extra });
test('a manual thread on explicitly requested Astra High matches', () => {
  const r = cli(manual(astra('high', { serviceTier: 'default' }), { explicit: { model: 'gpt-6.2-astra', effort: 'high' } }));
  expect(r.status, r.error).toBe(0);
  expect(r.d).toMatchObject({ disposition: 'proceed', reason: 'manual-match', binding: astra('high', { serviceTier: 'default' }) });
});

test('a manual explicit Astra High on an Astra Medium thread holds with a usable picker change', () => {
  const r = cli(manual(astra('medium'), { explicit: { model: 'gpt-6.2-astra', effort: 'high' } }));
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'manual-explicit-mismatch', binding: null,
    pickerChange: { from: astra('medium'), to: astra('high') } });
});

test('an explicit picker choice can name its provider instance', () => {
  const r = cli(manual(astra('high'), { explicit: { providerInstanceId: 'codex', model: 'gpt-6.2-astra', effort: 'high' } }));
  expect(r.d).toMatchObject({ disposition: 'proceed', reason: 'manual-match' });
});

test.each([
  ['an unadvertised Opus effort', { ...opus, options: { effort: 'ultra' } }],
  ['a non-full-access mode', { ...opus, runtimeMode: 'approval-required' }],
  ['a model on a disabled instance', { providerInstanceId: 'grok', model: 'gpt-6.2-astra', options: { reasoningEffort: 'high' }, runtimeMode: 'full-access' }],
])('manual %s holds with a picker change to the recommendation', (_, current) => {
  const r = cli(manual(current));
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'manual-binding-unavailable', binding: null,
    pickerChange: { from: current, to: neon } });
});

test('a manual explicit request for an unavailable model holds', () => {
  const r = cli(manual(astra('high'), { explicit: { model: 'gpt-9', effort: 'high' } }));
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'unsupported-explicit-binding' });
});

test('new-thread explicit scope stays Neon or Opus only', () => {
  expect(cli(base({ explicit: { model: 'gpt-6.2-astra', effort: 'high' } })).d)
    .toMatchObject({ disposition: 'hold', reason: 'unsupported-explicit-binding', binding: null });
  expect(cli(base({ explicit: { providerInstanceId: 'codex', model: 'opus' } })).status).toBe(1);
});

test('a pinned run on a now-disabled instance cannot resume', () => {
  const c = io(); const p = c.providers.find((v) => v.providerInstanceId === 'antigravity');
  p.canRunChildTask = false; p.constraints = ['Provider instance is disabled.'];
  const r = cli(base({ entry: 'resume', run: { runId: 'run-1', binding: neon, children: [] } }), c);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'pinned-binding-unavailable' });
});
