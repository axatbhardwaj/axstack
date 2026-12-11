import { expect, test } from 'bun:test';
import { assertAllowed, pick } from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

const pool = (lab, state = 'ok', headroom = 0, remaining = 50, fable = null) => ({ lab, state, headroom, remaining,
  fable: lab === 'claude' ? (fable ?? { used: 10, autoOk: true, councilOk: true }) : null });
const pools = (over = {}) => ({ claude: pool('claude'), openai: pool('openai'), google: pool('google'), ...over });
const run = (role, p = pools(), extra = {}) => pick({ role, pools: p, settings: settings(), ...extra });
const model = (r) => r.target?.model;
const effort = (r) => r.target?.options[0].value;

test('targets are ready-to-pass T3 shapes bound to discovered instances', () => {
  const r = run('axstack-driver');
  expect(r).toMatchObject({ action: 'pick', role: 'axstack-driver', lab: 'claude' });
  expect(r.target).toEqual({ providerInstanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'high' }] });
  const s = settings(); s.providerInstances = { mine: { driver: 'codex', enabled: true } };
  expect(pick({ role: 'axstack-verifier', pools: pools(), settings: s }).target.providerInstanceId).toBe('mine');
});

for (const bad of [
  { model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'xhigh' }] },
  { model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'low' }] },
  { model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'max' }] },
  { model: 'gemini-4-neon', options: [{ id: 'thought_level', value: 'Ultrafast' }] },
  { model: 'claude-sonnet-5-5', options: [{ id: 'effort', value: 'medium' }] },
  { model: 'claude-haiku-5-5', options: [{ id: 'effort', value: 'high' }] },
]) test(`hard ban rejects ${bad.model} ${bad.options[0].value}`, () => {
  expect(() => assertAllowed({ providerInstanceId: 'x', ...bad })).toThrow();
});

test('owner keeps current unless the challenger leads by at least 10 headroom points', () => {
  const p = (neon, astra) => pools({ google: pool('google', 'ok', neon), openai: pool('openai', 'ok', astra) });
  expect(model(run('axstack-owner', p(5, 14), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(5, 15), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(14, 5), { current: 'gpt-6.3-astra' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(5, 14)))).toBe('gpt-6.3-astra');
  expect(effort(run('axstack-owner', p(20, 5)))).toBe('high');
  expect(run('axstack-owner', p(20, 5)).target.options).toEqual([{ id: 'thought_level', value: 'high' }]);
});

test('owner never leaves an unknown current pool on missing telemetry', () => {
  const p = pools({ google: pool('google', 'unknown', 0, null), openai: pool('openai', 'ok', 32) });
  expect(model(run('axstack-owner', p, { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  const behind = pools({ google: pool('google', 'behind', -15), openai: pool('openai', 'ok', 0) });
  expect(model(run('axstack-owner', behind, { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
});

for (const [name, google, openai, expected] of [
  ['both blocked', pool('google', 'exhausted'), pool('openai', 'reserve', -5, 5), 'claude-opus-5-5'],
  ['deeply behind and throttled', pool('google', 'behind', -25), pool('openai', 'throttled'), 'claude-opus-5-5'],
  ['one lab out', pool('google', 'exhausted'), pool('openai', 'behind', -15), 'gpt-6.3-astra'],
]) test(`owner overflow: ${name}`, () => {
  const r = run('axstack-owner', pools({ google, openai }));
  expect(model(r)).toBe(expected);
  expect(effort(r)).toBe('high');
});

test('driver and author priority with lab override and behind fallback', () => {
  expect(model(run('axstack-driver'))).toBe('claude-opus-5-5');
  expect(model(run('axstack-driver', pools({ claude: pool('claude', 'exhausted') })))).toBe('gpt-6.3-astra');
  const behind = pools({ claude: pool('claude', 'exhausted'), openai: pool('openai', 'behind', -30), google: pool('google', 'behind', -12) });
  expect(model(run('axstack-driver', behind))).toBe('gemini-4-neon');
  expect(model(run('axstack-author', pools(), { lab: 'google' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-author', pools(), { lab: 'openai' }))).toBe('gpt-6.3-astra');
  const none = run('axstack-driver', pools({ claude: pool('claude', 'exhausted'), openai: pool('openai', 'throttled'), google: pool('google', 'reserve') }));
  expect(none.action).toBe('held');
});

test('reviewer excludes every author lab, never picks Sol, and holds without a lab', () => {
  const p = pools({ google: pool('google', 'ok', 4), openai: pool('openai', 'ok', 20), claude: pool('claude', 'ok', 40) });
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude'] }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude', 'openai'] }))).toBe('gemini-4-neon');
  const r = run('axstack-reviewer', p, { authorLabs: ['claude'], exclude: ['google', 'openai'] });
  expect(r.action).toBe('held');
  expect(r.excluded.map((e) => e.lab).sort()).toEqual(['claude', 'google', 'openai']);
  const blocked = run('axstack-reviewer', pools({ openai: pool('openai', 'exhausted') }), { authorLabs: ['claude', 'google'] });
  expect(blocked.action).toBe('held');
  expect(JSON.stringify(blocked)).not.toContain('gpt-6.2-sol');
});

for (const [tokens, expected, value] of [[undefined, 'claude-haiku-5-5', 'medium'], [80000, 'claude-haiku-5-5', 'medium'],
  [80001, 'claude-opus-5-5', 'medium']]) test(`scout with ${tokens} tokens -> ${expected}`, () => {
  const r = run('axstack-scout', pools(), { tokens });
  expect([model(r), effort(r)]).toEqual([expected, value]);
});

test('escalate: Fable only when its auto gate is open; concrete goes Astra then Neon', () => {
  expect(model(run('axstack-escalate'))).toBe('claude-fable-5-2');
  const shut = pools({ claude: pool('claude', 'ok', 0, 50, { used: 75, autoOk: false, councilOk: true }),
    google: pool('google', 'ok', 30), openai: pool('openai', 'ok', 10) });
  expect(model(run('axstack-escalate', shut))).toBe('gemini-4-neon');
  expect(model(run('axstack-escalate', pools(), { kind: 'concrete' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-escalate', pools({ openai: pool('openai', 'exhausted') }), { kind: 'concrete' }))).toBe('gemini-4-neon');
});

test('verifier pins Sol high (Astra for video) and holds instead of substituting', () => {
  expect([model(run('axstack-verifier')), effort(run('axstack-verifier'))]).toEqual(['gpt-6.2-sol', 'high']);
  expect(model(run('axstack-verifier', pools(), { mode: 'video' }))).toBe('gpt-6.3-astra');
  for (const state of ['exhausted', 'throttled']) {
    expect(run('axstack-verifier', pools({ openai: pool('openai', state) })).action).toBe('held');
  }
  const missing = run('axstack-verifier', pools(), { catalogs: catalogs(['gpt-6.2-sol']) });
  expect(missing.action).toBe('held');
  expect(missing.excluded[0].reason).toMatch(/catalog/);
});

test('sweeper prefers Neon medium, then Opus medium', () => {
  expect([model(run('axstack-sweeper')), effort(run('axstack-sweeper'))]).toEqual(['gemini-4-neon', 'medium']);
  expect(model(run('axstack-sweeper', pools({ google: pool('google', 'exhausted') })))).toBe('claude-opus-5-5');
});

test('council returns blind high targets, degrades Fable to Opus, and needs two labs', () => {
  const all = run('council');
  expect(all.targets.map((t) => t.model)).toEqual(['claude-fable-5-2', 'gemini-4-neon', 'gpt-6.3-astra']);
  expect(all.targets.every((t) => t.options[0].value === 'high')).toBe(true);
  const degraded = run('council', pools({ claude: pool('claude', 'ok', 0, 50, { used: 96, autoOk: false, councilOk: false }) }));
  expect(degraded.targets[0].model).toBe('claude-opus-5-5');
  const two = run('council', pools({ google: pool('google', 'exhausted') }));
  expect(two.targets).toHaveLength(2);
  expect(run('council', pools({ google: pool('google', 'exhausted'), openai: pool('openai', 'throttled') })).action).toBe('held');
});

test('catalogs gate candidates with recorded exclusion reasons', () => {
  const r = run('axstack-driver', pools(), { catalogs: catalogs(['claude-opus-5-5']) });
  expect(model(r)).toBe('gpt-6.3-astra');
  expect(r.excluded[0]).toMatchObject({ model: 'claude-opus-5-5', reason: expect.stringMatching(/catalog/) });
  const c = catalogs(); c.find((x) => x.driver === 'codex').status = 'error';
  const s = run('axstack-driver', pools({ claude: pool('claude', 'exhausted') }), { catalogs: c });
  expect(model(s)).toBe('gemini-4-neon');
  expect(() => run('axstack-nope')).toThrow(/unknown role/);
});
