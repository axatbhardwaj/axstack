import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { resolveModel } from '../../skills/axstack/scripts/resolve-models.js';
import { makeTempDir } from '../temp-dir.js';

// An explicit instance pin resolves exactly that instance. Without a pin the fixed
// canonical binding (4dbca6db) still applies: no sibling inference or fallback.
const opus = (values = ['medium', 'high'], id = 'effort') => ({ id: 'claude-opus-5-5', options: [{ id, values }] });
const claude = (providerInstanceId, extra = {}) => ({ providerInstanceId, driverKind: 'claudeAgent',
  canRunChildTask: true, constraints: [], models: [opus()], ...extra });
const resolve = (providers, options = {}) => resolveModel({ providers },
  { provider: 'claude', model: 'claude-opus-5-5', effort: 'high', excluded: [], ...options });

test('an explicit host-local pin resolves under its own instance ID', () => {
  expect(resolve([claude('claudeAgent-b')], { instance: 'claudeAgent-b' })).toMatchObject({
    providerInstanceId: 'claudeAgent-b', model: 'claude-opus-5-5', effortOption: { id: 'effort', value: 'high' } });
});

test('an explicit sibling pin wins even while the canonical instance is available', () => {
  expect(resolve([claude('claudeAgent'), claude('claude-b')], { instance: 'claude-b' }).providerInstanceId).toBe('claude-b');
});

test('without a pin a lone host-local instance is never inferred', () => {
  expect(() => resolve([claude('claudeAgent-b')])).toThrow(/unknown or ambiguous provider instance claudeAgent/);
});

test.each([
  ['a missing pinned instance', [claude('claudeAgent')], 'claude-b'],
  ['a duplicated pinned instance', [claude('claude-b'), claude('claude-b')], 'claude-b'],
  ['a pinned instance of another driver kind', [claude('claudeAgent'), { ...claude('codex-b'), driverKind: 'codex' }], 'codex-b'],
])('%s holds', (_, providers, instance) => {
  expect(() => resolve(providers, { instance })).toThrow(/unknown or ambiguous provider instance/);
});

test('an advertised High under the wrong effort key does not resolve on a pinned instance', () => {
  expect(() => resolve([claude('claude-b', { models: [opus(['high'], 'reasoningEffort')] })], { instance: 'claude-b' }))
    .toThrow(/unsupported effort high/);
});

test.each([
  ['an explicit model outside its accepted class', { class: 'fable' }, /does not match class fable/],
  ['a consistent explicit model and class', { class: 'opus' }, null],
])('%s', (_, options, error) => {
  if (error) expect(() => resolve([claude('claudeAgent')], options)).toThrow(error);
  else expect(resolve([claude('claudeAgent')], options).model).toBe('claude-opus-5-5');
});

test('the resolver CLI forwards --instance', () => {
  const path = `${makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/resolve-instance-`)}/catalog.json`;
  writeFileSync(path, JSON.stringify({ providers: [claude('claudeAgent'), claude('claude-b')] }));
  const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../skills/axstack/scripts/resolve-models.js`,
    '--provider', 'claude', '--capabilities', path, '--effort', 'high', '--model', 'claude-opus-5-5', '--instance', 'claude-b'],
  { stdout: 'pipe', stderr: 'pipe' });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  expect(JSON.parse(r.stdout.toString()).providerInstanceId).toBe('claude-b');
});
