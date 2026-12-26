// Axstack 3.0 S1: single-role preferences, scoped exceptions and reviewer-or-hold.
import { expect, test } from 'bun:test';
import { assertAllowed, checkRequest, labOf, pick, ROLES } from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

const LABS = ['claude', 'openai', 'google'];
const pool = (lab, state = 'ok', quotaPressure = 1.0, remaining = 50) => ({ lab, state, quotaPressure, remaining,
  fable: lab === 'claude' ? { used: 10, autoOk: true, councilOk: true } : null });
const pools = (over = {}) => ({ claude: pool('claude'), openai: pool('openai'), google: pool('google'), ...over });
const run = (role, p = pools(), extra = {}) => pick({ role, pools: p, settings: settings(), ...extra });
const model = (r) => r.target?.model;
const effort = (r) => Object.values(r.target?.options ?? {})[0];
const bind = (r) => [model(r), effort(r)];
const subset = (mask) => LABS.filter((_, i) => mask & (1 << i));
// Drop one effort from one catalog model, so that a missing effort must hold.
const withoutEffort = (slug, value) => catalogs().map((c) => ({ ...c, models: c.models.map((m) => (m.slug !== slug ? m
  : { ...m, capabilities: { optionDescriptors: m.capabilities.optionDescriptors.map((o) => ({
    ...o, options: o.options.filter((v) => v.id !== value) })) } })) }));

test('owner prefers Opus medium inside the 0.06x scaled band only', () => {
  // Opus at 1.20x trails 1.24x by 0.04x (inside 0.06 * 1.24 = 0.0744x) with least remaining.
  const band = pools({ claude: pool('claude', 'ok', 1.2, 10), openai: pool('openai', 'ok', 1.24, 90), google: pool('google', 'ok', 1.22, 90) });
  expect(bind(run('axstack-owner', band))).toEqual(['claude-opus-5-6', 'medium']);
  const outside = pools({ claude: pool('claude', 'ok', 1.16, 90), openai: pool('openai', 'ok', 1.24, 10), google: pool('google', 'ok', 1.22, 90) });
  expect(model(run('axstack-owner', outside))).not.toBe('claude-opus-5-6');
  // A stale Opus reading earns no preference over fresh measured data.
  const stale = pools({ claude: { ...pool('claude', 'ok', 1.04, 10), stale: true }, openai: pool('openai', 'exhausted', null, null),
    google: pool('google', 'ok', 1.02, 90) });
  expect(model(run('axstack-owner', stale))).toBe('gemini-4-neon');
});

test('owner Opus bias keeps the scaled 0.20x incumbent lead and the 0.60x floor', () => {
  const p = (claude, google, openai) => pools({ claude: pool('claude', 'ok', claude), google: pool('google', 'ok', google),
    openai: pool('openai', 'ok', openai) });
  expect(model(run('axstack-owner', p(1.19, 1.0, 1.0), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(1.2, 1.0, 1.0), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-6');
  // Opus sits inside the band but only 0.14x ahead, so that the preference cannot claim the switch.
  expect(model(run('axstack-owner', p(1.14, 1.0, 1.2), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  // Once both lead by 0.20x the band preference applies.
  expect(model(run('axstack-owner', p(1.2, 1.0, 1.24), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-6');
  expect(model(run('axstack-owner', p(1.26, 1.0, 1.08), { current: 'gpt-6.3-astra' }))).toBe('gpt-6.3-astra');
  const floor = (q) => run('axstack-owner', pools({ claude: pool('claude', 'behind', q),
    google: pool('google', 'behind', 0.58), openai: pool('openai', 'behind', 0.58) }));
  expect(model(floor(0.6))).toBe('claude-opus-5-6');
  expect(floor(0.58).action).toBe('held');
});

test('driver stays on Astra high and takes Neon high for performance or investigation', () => {
  expect(bind(run('axstack-driver'))).toEqual(['gpt-6.3-astra', 'high']);
  const neonBand = pools({ google: pool('google', 'ok', 1.2, 10), openai: pool('openai', 'ok', 1.24, 90), claude: pool('claude', 'ok', 1.22, 90) });
  for (const purpose of ['performance', 'investigation']) {
    expect(bind(run('axstack-driver', neonBand, { purpose }))).toEqual(['gemini-4-neon', 'high']);
  }
});

test('routine author prefers Sol high inside the 0.06x band and paces outside it', () => {
  const sol = run('axstack-author');
  expect(sol.target).toEqual({ providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } });
  expect(sol.modelSelection).toEqual({ provider: 'codex', instanceId: 'codex', model: 'gpt-6.2-sol',
    options: { reasoningEffort: 'high' } });
  const band = pools({ openai: pool('openai', 'ok', 1.2, 10), claude: pool('claude', 'ok', 1.24, 90), google: pool('google', 'ok', 1.22, 90) });
  expect(bind(run('axstack-author', band))).toEqual(['gpt-6.2-sol', 'high']);
  const outside = pools({ openai: pool('openai', 'ok', 1.2, 90), claude: pool('claude', 'ok', 1.3, 90), google: pool('google', 'ok', 1.0) });
  expect(bind(run('axstack-author', outside))).toEqual(['claude-opus-5-6', 'high']);
  // A depleted OpenAI pool paces the routine author to another lab and never to Astra.
  const depleted = run('axstack-author', pools({ openai: pool('openai', 'exhausted', null, null) }));
  expect(depleted.lab).not.toBe('openai');
  expect(depleted.excluded).toContainEqual(expect.objectContaining({ model: 'gpt-6.2-sol', reason: 'pool exhausted' }));
});

test('author lab pins never substitute', () => {
  expect(bind(run('axstack-author', pools(), { lab: 'openai' }))).toEqual(['gpt-6.2-sol', 'high']);
  expect(bind(run('axstack-author', pools(), { lab: 'claude' }))).toEqual(['claude-opus-5-6', 'high']);
  expect(bind(run('axstack-author', pools(), { lab: 'google' }))).toEqual(['gemini-4-neon', 'high']);
  const gone = run('axstack-author', pools(), { lab: 'openai', catalogs: catalogs(['gpt-6.2-sol']) });
  expect(gone.action).toBe('held');
  expect(JSON.stringify(gone.target ?? null)).toBe('null');
  expect(run('axstack-author', pools({ openai: pool('openai', 'reserve', -5, 5) }), { lab: 'openai' }).action).toBe('held');
});

test('--purpose complex pins one Astra medium author and holds instead of substituting', () => {
  const r = run('axstack-author', pools({ claude: pool('claude', 'ok', 30) }), { purpose: 'complex' });
  expect([r.purpose, ...bind(r)]).toEqual(['complex', 'gpt-6.3-astra', 'medium']);
  expect(bind(run('axstack-author', pools(), { purpose: 'complex', lab: 'openai' }))).toEqual(['gpt-6.3-astra', 'medium']);
  for (const state of ['exhausted', 'throttled', 'reserve']) {
    expect(run('axstack-author', pools({ openai: pool('openai', state, -5, 5) }), { purpose: 'complex' }).action).toBe('held');
  }
  const noAstra = run('axstack-author', pools(), { purpose: 'complex', catalogs: catalogs(['gpt-6.3-astra']) });
  const noMedium = run('axstack-author', pools(), { purpose: 'complex', catalogs: withoutEffort('gpt-6.3-astra', 'medium') });
  for (const held of [noAstra, noMedium]) {
    expect(held.action).toBe('held');
    expect(JSON.stringify(held)).not.toMatch(/"model":"(gpt-6\.2-sol|claude-opus-5-6|gemini-4-neon)"/);
  }
  for (const lab of ['claude', 'google']) {
    expect(() => run('axstack-author', pools(), { purpose: 'complex', lab })).toThrow(/complex/);
  }
  for (const role of ROLES.filter((x) => x !== 'axstack-author')) {
    expect(() => run(role, pools(), { purpose: 'complex' })).toThrow(`purpose complex does not apply to ${role}`);
  }
});

test('performance and investigation authors keep Neon preferred at high with Astra beside it', () => {
  const neonBand = pools({ google: pool('google', 'ok', 1.2, 10), openai: pool('openai', 'ok', 1.24, 90), claude: pool('claude', 'ok', 1.22, 90) });
  const openaiAhead = pools({ openai: pool('openai', 'ok', 1.4) });
  for (const purpose of ['performance', 'investigation']) {
    expect(bind(run('axstack-author', neonBand, { purpose }))).toEqual(['gemini-4-neon', 'high']);
    expect(bind(run('axstack-author', openaiAhead, { purpose }))).toEqual(['gpt-6.3-astra', 'high']);
    expect(bind(run('axstack-author', pools(), { purpose, lab: 'openai' }))).toEqual(['gpt-6.3-astra', 'high']);
  }
});

test('reviewer is high outside every contributing lab or holds, for every lab combination', () => {
  let checked = 0;
  for (let writers = 1; writers < 8; writers++) {
    for (let blocked = 0; blocked < 8; blocked++) {
      for (const purpose of [undefined, 'peer']) {
        const p = Object.fromEntries(LABS.map((lab) => [lab, pool(lab, subset(blocked).includes(lab) ? 'exhausted' : 'ok', 15, 55)]));
        const r = run('axstack-reviewer', p, { authorLabs: subset(writers), purpose });
        const open = LABS.filter((lab) => !subset(writers).includes(lab) && !subset(blocked).includes(lab));
        if (!open.length) expect(r.action).toBe('held');
        else {
          expect(open).toContain(r.lab);
          expect(effort(r)).toBe('high');
        }
        expect(JSON.stringify(r)).not.toMatch(/gpt-6\.2-sol|claude-sonnet|claude-haiku/);
        checked++;
      }
    }
  }
  expect(checked).toBe(112);
});

test('reviewer preference follows the writer labs', () => {
  // Each preferred lab trails by 0.04x with the least remaining, so that only the preference can pick it.
  const near = (lab) => pools(Object.fromEntries(LABS.map((l) => [l, l === lab ? pool(l, 'ok', 1.2, 10) : pool(l, 'ok', 1.24, 90)])));
  expect(model(run('axstack-reviewer', near('google'), { authorLabs: ['openai'] }))).toBe('gemini-4-neon');
  expect(model(run('axstack-reviewer', near('openai'), { authorLabs: ['claude'] }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', near('openai'), { authorLabs: ['google'] }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', near('google'), { authorLabs: ['claude'], exclude: ['openai'] }))).toBe('gemini-4-neon');
  // Opus stays eligible for an OpenAI writer once it leads outside the 0.06x scaled band (1.36 * 0.94 = 1.2784 > 1.24).
  const opusAhead = pools({ claude: pool('claude', 'ok', 1.36), google: pool('google', 'ok', 1.24), openai: pool('openai', 'ok', 1.6) });
  expect(model(run('axstack-reviewer', opusAhead, { authorLabs: ['openai'] }))).toBe('claude-opus-5-6');
  expect(bind(run('axstack-reviewer', pools(), { authorLabs: ['openai', 'google'] }))).toEqual(['claude-opus-5-6', 'high']);
  expect(run('axstack-reviewer', pools(), { authorLabs: ['openai', 'google', 'claude'] }).action).toBe('held');
  expect(run('axstack-reviewer', pools({ claude: pool('claude', 'exhausted') }), { authorLabs: ['openai', 'google'] }).action)
    .toBe('held');
  expect(model(run('axstack-reviewer', near('google'), { authorLabs: ['claude'], purpose: 'peer' }))).toBe('gemini-4-neon');
});

test('lab aliases resolve by model family or fail, so that no alias evades an exclusion', () => {
  expect(LABS.map(labOf)).toEqual(LABS);
  expect(['gpt-6.2-sol', 'gpt-6.3-astra', 'claude-opus-5-6', 'claude-haiku-5-5', 'gemini-4-neon'].map(labOf))
    .toEqual(['openai', 'openai', 'claude', 'claude', 'google']);
  for (const alias of ['codex', 'claudeAgent', 'antigravity', 'anthropic', 'gemini', 'gpt', 'OpenAI', 'Claude', ' openai', '',
    'neon', 'sol', undefined, null, 42]) {
    expect(() => labOf(alias), String(alias)).toThrow(/invalid lab/);
    expect(() => run('axstack-reviewer', pools(), { authorLabs: [alias] }), String(alias)).toThrow(/invalid lab/);
    expect(() => run('axstack-reviewer', pools(), { authorLabs: ['claude'], exclude: [alias] }), String(alias)).toThrow(/invalid lab/);
  }
  // A writer model ID excludes its own lab.
  const r = run('axstack-reviewer', pools({ openai: pool('openai', 'ok', 30) }), { authorLabs: ['gpt-6.2-sol'] });
  expect(r.lab).not.toBe('openai');
  expect(r.excluded).toContainEqual(expect.objectContaining({ lab: 'openai', reason: 'author or excluded lab' }));
});

test('maintenance sweeps bind Haiku medium only up to 80k tokens', () => {
  for (const tokens of [0, 80000]) {
    const r = run('axstack-sweeper', pools(), { purpose: 'maintenance', tokens });
    expect([r.purpose, ...bind(r)]).toEqual(['maintenance', 'claude-haiku-5-5', 'medium']);
  }
  const big = run('axstack-sweeper', pools(), { purpose: 'maintenance', tokens: 80001 });
  expect(big.action).toBe('held');
  expect(big.reason).toMatch(/80k/);
  expect(() => run('axstack-sweeper', pools(), { purpose: 'maintenance' })).toThrow(/--tokens/);
  expect(run('axstack-sweeper', pools({ claude: pool('claude', 'exhausted') }), { purpose: 'maintenance', tokens: 10 }).action)
    .toBe('held');
  expect(run('axstack-sweeper', pools(), { purpose: 'maintenance', tokens: 10, catalogs: catalogs(['claude-haiku-5-5']) }).action)
    .toBe('held');
  for (const role of ROLES.filter((x) => x !== 'axstack-sweeper')) {
    expect(() => run(role, pools(), { purpose: 'maintenance', tokens: 10 })).toThrow(`purpose maintenance does not apply to ${role}`);
  }
  // Existing automation keeps the fixed Neon medium chain.
  expect(bind(run('axstack-sweeper', pools(), { tokens: 10 }))).toEqual(['gemini-4-neon', 'medium']);
  expect(bind(run('axstack-sweeper'))).toEqual(['gemini-4-neon', 'medium']);
});

test('Sol is scoped to the author role and Sonnet to the research proposal', () => {
  const sol = { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } };
  expect(assertAllowed(sol, 'axstack-author')).toEqual(sol);
  for (const role of [...ROLES, undefined]) {
    if (role === 'axstack-author') continue;
    expect(() => assertAllowed(sol, role), String(role)).toThrow(/gpt-6\.2-sol targets are limited to/);
  }
  for (const role of [...ROLES, undefined]) {
    expect(() => assertAllowed({ providerInstanceId: 'claudeAgent', model: 'claude-sonnet-5-6', options: { effort: 'high' } },
      role)).toThrow(/claude-sonnet-5-6 targets are limited to proposal:research/);
  }
  // Video and UI verification stay on Astra.
  expect(bind(run('axstack-verifier', pools(), { mode: 'video' }))).toEqual(['gpt-6.3-astra', 'high']);
  expect(bind(run('axstack-verifier', pools(), { mode: 'browser' }))).toEqual(['gpt-6.3-astra', 'medium']);
  // No role other than the author ever returns Sol, across pacing states.
  for (const role of ROLES.filter((x) => x !== 'axstack-author')) {
    for (const p of [pools(), pools({ openai: pool('openai', 'ok', 40) }), pools({ claude: pool('claude', 'exhausted'),
      google: pool('google', 'exhausted') })]) {
      const extra = role === 'axstack-reviewer' ? { authorLabs: ['claude'] } : role === 'axstack-scout' ? { tokens: 10 } : {};
      expect(JSON.stringify(run(role, p, extra)), role).not.toContain('gpt-6.2-sol');
    }
  }
});

test('checkRequest rejects malformed requests before any usage probe', () => {
  expect(() => checkRequest({ role: 'axstack-author', purpose: 'complex', lab: 'google' })).toThrow(/complex/);
  expect(() => checkRequest({ role: 'axstack-sweeper', purpose: 'maintenance' })).toThrow(/--tokens/);
  expect(() => checkRequest({ role: 'axstack-reviewer', authorLabs: ['codex'] })).toThrow(/invalid lab codex/);
  expect(() => checkRequest({ role: 'axstack-author', purpose: 'planning' })).toThrow(/--council/);
  expect(() => checkRequest({ role: 'axstack-nope' })).toThrow(/unknown role/);
  expect(checkRequest({ role: 'axstack-sweeper', purpose: 'maintenance', tokens: 80001 })).toBeUndefined();
});
