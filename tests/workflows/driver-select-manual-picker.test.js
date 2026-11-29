import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { NOW, facts } from './driver-select-fixture.js';

// Manual picker choices over the genuine io 0.1.13 catalog through the ordinary CLI.
const script = `${import.meta.dir}/../../skills/axstack/scripts/driver-select.js`;
const ioText = readFileSync(`${import.meta.dir}/fixtures/t3-0.1.13-io-capabilities.json`, 'utf8');

function cli(f) {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/driver-select-picker-`);
  writeFileSync(`${dir}/facts.json`, JSON.stringify(f));
  writeFileSync(`${dir}/catalog.json`, ioText);
  const r = Bun.spawnSync([process.execPath, script, '--facts', `${dir}/facts.json`,
    '--capabilities', `${dir}/catalog.json`, '--now', String(NOW)], { stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, d: r.stdout.length ? JSON.parse(r.stdout.toString()) : null, error: r.stderr.toString() };
}

const neonHigh = { providerInstanceId: 'antigravity', model: 'gemini-4-neon', options: { thought_level: 'high' }, runtimeMode: 'full-access' };
const opusHigh = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' };
const manual = (current, explicit) => facts({ serverVersion: '0.1.13', entry: 'manual', manual: { current }, explicit });

test.each([
  ['the exact Neon picker ID', neonHigh, { model: 'gemini-4-neon', effort: 'high' }],
  ['the exact Neon ID on its named instance', neonHigh, { model: 'gemini-4-neon', effort: 'high', providerInstanceId: 'antigravity' }],
  ['the Neon alias on its named instance', neonHigh, { model: 'neon', effort: 'high', providerInstanceId: 'antigravity' }],
  ['the Opus alias on its named instance', opusHigh, { model: 'opus', providerInstanceId: 'claudeAgent' }],
  ['the accepted Opus pin on its named instance', opusHigh, { model: 'claude-opus-5-5', effort: 'high', providerInstanceId: 'claudeAgent' }],
])('a manual thread matches %s', (_, current, explicit) => {
  const r = cli(manual(current, explicit));
  expect(r.status, r.error).toBe(0);
  expect(r.d).toMatchObject({ disposition: 'proceed', reason: 'manual-match', binding: current });
});

test.each([
  ['the Neon alias on a nonexistent instance', neonHigh, { model: 'neon', effort: 'high', providerInstanceId: 'antigravity-2' }],
  ['the exact Neon ID on a Codex instance', neonHigh, { model: 'gemini-4-neon', effort: 'high', providerInstanceId: 'codex' }],
  ['the Opus alias on a Codex instance', opusHigh, { model: 'opus', providerInstanceId: 'codex' }],
  ['the exact Neon ID at another level', neonHigh, { model: 'gemini-4-neon', effort: 'medium' }],
])('%s holds with zero launches', (_, current, explicit) => {
  const r = cli(manual(current, explicit));
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', binding: null });
});

test.each([
  ['an unsupported Neon level by exact ID', { model: 'gemini-4-neon', effort: 'low' }],
  ['another Gemini model', { model: 'gemini-4-carbon', effort: 'high' }],
  ['an orchestrator', { model: 'gemini-pro-orchestrator-neon' }],
])('%s stays disallowed', (_, explicit) => {
  const r = cli(manual(neonHigh, explicit));
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'disallowed-google-binding', binding: null });
});

test('new-thread explicit scope is not broadened to exact Neon IDs', () => {
  const r = cli(facts({ serverVersion: '0.1.13', explicit: { model: 'gemini-4-neon', effort: 'high' } }));
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', binding: null });
});
