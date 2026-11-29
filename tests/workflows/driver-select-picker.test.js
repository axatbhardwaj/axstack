// A manual hold names a picker change only to a binding the catalog can actually serve. When the
// requested choice is unavailable it explains availability instead of a null picker target.
import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';
import { NOW, facts } from './driver-select-fixture.js';

const script = `${import.meta.dir}/../../skills/axstack/scripts/driver-select.js`;
const io = () => JSON.parse(readFileSync(`${import.meta.dir}/fixtures/t3-0.1.13-io-capabilities.json`, 'utf8'));
const withoutNeon = () => { const c = io(); c.providers = c.providers.filter((p) => p.driverKind !== 'antigravity'); return c; };
const opus = { providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: { effort: 'high' }, runtimeMode: 'full-access' };
const grok = { providerInstanceId: 'grok', model: 'grok-4.7', options: { reasoningEffort: 'high' }, runtimeMode: 'full-access' };

function decide(current, explicit, catalog = io()) {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/driver-select-picker-`);
  writeFileSync(`${dir}/facts.json`, JSON.stringify(facts({ serverVersion: '0.1.13', entry: 'manual', manual: { current }, explicit })));
  writeFileSync(`${dir}/catalog.json`, JSON.stringify(catalog));
  const r = Bun.spawnSync([process.execPath, script, '--facts', `${dir}/facts.json`, '--capabilities', `${dir}/catalog.json`,
    '--now', String(NOW)], { stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, d: JSON.parse(r.stdout.toString()) };
}

test('an explicit Neon High the catalog cannot serve holds with an availability explanation', () => {
  const r = decide(opus, { model: 'neon', effort: 'high' }, withoutNeon());
  expect(r.status).toBe(2);
  expect(r.d).toMatchObject({ disposition: 'hold', reason: 'explicit-binding-unavailable', binding: null,
    availability: { requested: { model: 'neon', effort: 'high' }, state: 'unavailable' } });
  expect(r.d.pickerChange).toBeUndefined();
});

test.each([
  ['an explicit Neon alias on an unavailable current binding', grok, { model: 'neon' }],
  ['an explicit Opus alias absent from the catalog', opus, { model: 'opus', effort: 'xhigh' }],
])('%s never names a null picker target', (_, current, explicit) => {
  const r = decide(current, explicit, withoutNeon());
  expect(r.status).toBe(2);
  if (r.d.pickerChange !== undefined) expect(r.d.pickerChange.to).not.toBeNull();
  if (!r.d.pickerChange) expect(r.d.availability).toMatchObject({ state: 'unavailable' });
});
