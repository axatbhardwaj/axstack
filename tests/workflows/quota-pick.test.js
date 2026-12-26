import { expect, test } from 'bun:test';
import { assertAllowed, pick, REVIEWER_MODELS, ROLES } from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

const pool = (lab, state = 'ok', quotaPressure = 1.0, remaining = 50, fable = null) => ({
  lab, state, quotaPressure, remaining,
  fable: lab === 'claude' ? (fable ?? { used: 10, autoOk: true, councilOk: true }) : null,
});
const pools = (over = {}) => ({ claude: pool('claude'), openai: pool('openai'), google: pool('google'), ...over });
const run = (role, p = pools(), extra = {}) => pick({ role, pools: p, settings: settings(), ...extra });
const model = (r) => r.target?.model;
const effort = (r) => Object.values(r.target?.options ?? {})[0];

test('REVIEWER_MODELS preserves PR #1161 exports', () => {
  expect(REVIEWER_MODELS).toEqual(['gemini-4-neon', 'gpt-6.3-astra', 'claude-opus-5-6', 'claude-fable-5-2']);
});

test('targets are ready-to-pass T3 shapes bound to discovered instances', () => {
  const r = run('axstack-driver');
  expect(r).toMatchObject({ action: 'pick', role: 'axstack-driver', lab: 'openai' });
  expect(r.target).toEqual({ providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } });
  const s = settings();
  s.providerInstances = { mine: { driver: 'codex', enabled: true } };
  expect(pick({ role: 'axstack-verifier', pools: pools(), settings: s }).target.providerInstanceId).toBe('mine');
});

for (const bad of [
  { model: 'gpt-6.3-astra', options: { reasoningEffort: 'xhigh' } },
  { model: 'gpt-6.3-astra', options: { reasoningEffort: 'low' } },
  { model: 'claude-opus-5-6', options: { effort: 'max' } },
  { model: 'gemini-4-neon', options: { thought_level: 'Ultrafast' } },
  { model: 'claude-sonnet-5-6', options: { effort: 'medium' } },
  { model: 'claude-haiku-5-5', options: { effort: 'high' } },
  { model: 'gpt-6.3-astra', options: { reasoningEffort: 'high', effort: 'max' } },
  { model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] },
  { model: 'gpt-6.3-astra', options: {} },
]) {
  test(`hard ban rejects ${bad.model} ${JSON.stringify(bad.options)}`, () => {
    expect(() => assertAllowed({ providerInstanceId: 'x', ...bad })).toThrow();
  });
}

test('T3 delegate_task and t3_thread_launch options are an { option: value } map', () => {
  expect(assertAllowed({ providerInstanceId: 'x', model: 'gemini-4-neon', options: { thought_level: 'high' } }).options)
    .toEqual({ thought_level: 'high' });
  const r = run('axstack-verifier');
  expect(r.target.options).toEqual({ reasoningEffort: 'medium' });
  expect(r.modelSelection.options).toEqual({ reasoningEffort: 'medium' });
});

test('owner keeps current unless challenger leads by scaled 0.20x at 0.60x, 1.00x and 4.50x', () => {
  const p = (neon, astra) => pools({ google: pool('google', 'ok', neon), openai: pool('openai', 'ok', astra),
    claude: pool('claude', 'exhausted', null, null) });
  // At 1.10x: needs >= 1.10 + 0.20 * 1.10 = 1.32x.
  expect(model(run('axstack-owner', p(1.1, 1.31), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(1.1, 1.32), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  // At 4.50x: needs >= 4.50 + 0.20 * 4.50 = 5.40x.
  expect(model(run('axstack-owner', p(4.5, 5.39), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(4.5, 5.4), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(1.31, 1.1), { current: 'gpt-6.3-astra' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(1.1, 1.31)))).toBe('gpt-6.3-astra');
  expect(effort(run('axstack-owner', p(1.4, 1.1)))).toBe('high');
  expect(run('axstack-owner', p(1.4, 1.1)).target.options).toEqual({ thought_level: 'high' });
});

test('owner hysteresis holds every eligible incumbent: unknown stays until 1.20x, behind stays until +0.20x', () => {
  const p = (neon, astra) => pools({ google: neon, openai: astra, claude: pool('claude', 'exhausted', null, null) });
  const keep = (g, o) => model(run('axstack-owner', p(g, o), { current: 'gemini-4-neon' }));
  expect(keep(pool('google', 'unknown', null, null), pool('openai', 'ok', 1.19))).toBe('gemini-4-neon');
  expect(keep(pool('google', 'unknown', null, null), pool('openai', 'ok', 1.2))).toBe('gpt-6.3-astra');
  expect(keep(pool('google', 'unknown', null, null), pool('openai', 'ok', 1.64))).toBe('gpt-6.3-astra');
  expect(keep(pool('google', 'behind', 0.78), pool('openai', 'ok', 0.8))).toBe('gemini-4-neon');
  expect(keep(pool('google', 'behind', 0.7), pool('openai', 'ok', 0.89))).toBe('gemini-4-neon');
  expect(keep(pool('google', 'behind', 0.7), pool('openai', 'ok', 0.9))).toBe('gpt-6.3-astra');
  // Ineligible incumbents leave at once.
  for (const state of ['exhausted', 'throttled', 'reserve']) {
    expect(keep(pool('google', state, 1.4), pool('openai', 'ok', 1.0))).toBe('gpt-6.3-astra');
  }
});

for (const [name, google, openai, expected] of [
  ['both blocked', pool('google', 'exhausted', null, null), pool('openai', 'reserve', 0.5, 5), 'claude-opus-5-6'],
  ['deeply behind and throttled', pool('google', 'behind', 0.5), pool('openai', 'throttled', 1.0), 'claude-opus-5-6'],
  ['one lab out and Opus ahead', pool('google', 'exhausted', null, null), pool('openai', 'behind', 0.7), 'claude-opus-5-6'],
]) {
  test(`owner Opus is a normal candidate: ${name}`, () => {
    const r = run('axstack-owner', pools({ google, openai }));
    expect(model(r)).toBe(expected);
    expect(effort(r)).toBe('medium');
  });
}

test('owner paces Opus medium beside Neon and Astra under one 0.60x floor', () => {
  const p = (claude, google, openai) => pools({ claude, google, openai });
  expect(model(run('axstack-owner', p(pool('claude', 'ok', 1.4), pool('google', 'ok', 1.1), pool('openai', 'ok', 1.08)))))
    .toBe('claude-opus-5-6');
  // 0.60x is inclusive for every measured lab; below it all labs are excluded with quotaPressure below 0.60x.
  const low = (q) => run('axstack-owner', p(pool('claude', 'behind', q), pool('google', 'behind', 0.58), pool('openai', 'behind', 0.58)));
  expect(model(low(0.6))).toBe('claude-opus-5-6');
  const none = low(0.59);
  expect(none.action).toBe('held');
  expect(none.excluded).toEqual(expect.arrayContaining(['claude', 'google', 'openai']
    .map((lab) => expect.objectContaining({ lab, reason: 'quotaPressure below 0.60x' }))));
  // Catalog gap no longer holds the owner while Opus is eligible.
  const gap = run('axstack-owner', p(pool('claude'), pool('google'), pool('openai', 'behind', 0.5)),
    { catalogs: catalogs(['gemini-4-neon']) });
  expect(model(gap)).toBe('claude-opus-5-6');
  expect(run('axstack-owner', pools(), { catalogs: catalogs(['gemini-4-neon', 'gpt-6.3-astra', 'claude-opus-5-6']) }).action)
    .toBe('held');
});

test('owner keeps any eligible incumbent, Opus included, until a scaled 0.20x lead', () => {
  const p = (claude, google, openai) => pools({
    claude: pool('claude', 'ok', claude),
    google: pool('google', 'ok', google),
    openai: pool('openai', 'ok', openai),
  });
  expect(model(run('axstack-owner', p(1.0, 1.0, 1.19), { current: 'claude-opus-5-6' }))).toBe('claude-opus-5-6');
  expect(model(run('axstack-owner', p(1.0, 1.0, 1.2), { current: 'claude-opus-5-6' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(1.19, 1.0, 1.0), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(1.2, 1.0, 1.0), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-6');
});

test('owner switches only to a challenger that alone leads the incumbent by 0.20x', () => {
  const p = (claude, google, openai) => pools({
    claude: pool('claude', 'ok', claude),
    google: pool('google', 'ok', google),
    openai: pool('openai', 'ok', openai),
  });
  expect(model(run('axstack-owner', p(1.2, 1.0, 1.14), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-6');
  expect(model(run('axstack-owner', p(1.14, 1.0, 1.2), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(1.2, 1.0, 1.24), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-6');
  expect(model(run('axstack-owner', p(1.18, 1.0, 1.14), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
});

test('owner prefers Opus inside the 0.06x scaled band and weights decide outside it', () => {
  const band = pools({ google: pool('google', 'ok', 1.24, 90), claude: pool('claude', 'ok', 1.2, 10), openai: pool('openai', 'ok', 1.22, 25) });
  expect(model(run('axstack-owner', band))).toBe('claude-opus-5-6');
  const outside = pools({ google: pool('google', 'ok', 1.24, 90), claude: pool('claude', 'ok', 1.16, 90), openai: pool('openai', 'ok', 1.22, 25) });
  expect(model(run('axstack-owner', outside))).toBe('gemini-4-neon');
});

test('driver and author pace by quotaPressure; driver Astra and author Sol win inside 0.06x band', () => {
  for (const role of ['axstack-driver', 'axstack-author']) {
    const openai = role === 'axstack-driver' ? 'gpt-6.3-astra' : 'gpt-6.2-sol';
    expect(model(run(role))).toBe(openai);
    const ahead = pools({ claude: pool('claude', 'ok', 1.4, 60), openai: pool('openai', 'ok', 1.1), google: pool('google', 'ok', 1.2) });
    expect(model(run(role, ahead))).toBe('claude-opus-5-6');
    const band = pools({ claude: pool('claude', 'ok', 1.28, 90), openai: pool('openai', 'ok', 1.22, 10), google: pool('google', 'ok', 1.24, 90) });
    expect(model(run(role, band))).toBe(openai);
    const noAstra = pools({ claude: pool('claude', 'ok', 1.28, 25), openai: pool('openai', 'exhausted', null, null), google: pool('google', 'ok', 1.24, 95) });
    expect(model(run(role, noAstra))).toBe('gemini-4-neon');
    const outside = pools({ claude: pool('claude', 'ok', 1.16, 90), openai: pool('openai', 'ok', 1.24, 10), google: pool('google', 'ok', 1.22, 90) });
    expect(model(run(role, outside))).toBe(openai);
    const behind = pools({ claude: pool('claude', 'exhausted', null, null), openai: pool('openai', 'behind', 0.4), google: pool('google', 'behind', 0.76) });
    expect(model(run(role, behind))).toBe('gemini-4-neon');
    expect(effort(run(role))).toBe('high');
    expect(model(run(role, pools(), { lab: 'google' }))).toBe('gemini-4-neon');
    expect(model(run(role, ahead, { lab: 'openai' }))).toBe(openai);
    expect(model(run(role, ahead, { lab: 'claude' }))).toBe('claude-opus-5-6');
    expect(run(role, pools({ google: pool('google', 'exhausted', null, null) }), { lab: 'google' }).action).toBe('held');
    const none = run(role, pools({
      claude: pool('claude', 'exhausted', null, null),
      openai: pool('openai', 'throttled', 1.0),
      google: pool('google', 'reserve', 0.5, 5),
    }));
    expect(none.action).toBe('held');
  }
});

test('reviewer near-ties are transitive across three labs', () => {
  const p = pools({ google: pool('google', 'ok', 1.2, 95), openai: pool('openai', 'ok', 1.24, 80), claude: pool('claude', 'ok', 1.28, 25) });
  expect(model(run('axstack-reviewer', p, { purpose: 'peer' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['openai'] }))).toBe('claude-opus-5-6');
});

test('reviewer prefers Astra inside the 0.06x band after excluding every writer lab', () => {
  const p = pools({ google: pool('google', 'ok', 1.26, 95), openai: pool('openai', 'ok', 1.24, 10), claude: pool('claude', 'ok', 1.28, 25) });
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude'] }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['openai'] }))).toBe('gemini-4-neon');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude', 'openai'] }))).toBe('gemini-4-neon');
});

const neonBand = () => pools({ google: pool('google', 'ok', 1.2, 10), openai: pool('openai', 'ok', 1.24, 90), claude: pool('claude', 'ok', 1.22, 90) });

for (const purpose of ['performance', 'investigation']) {
  test(`--purpose ${purpose} prefers Neon for driver and author`, () => {
    for (const role of ['axstack-driver', 'axstack-author']) {
      const r = run(role, neonBand(), { purpose });
      expect([r.purpose, model(r), effort(r)]).toEqual([purpose, 'gemini-4-neon', 'high']);
      const outside = pools({ google: pool('google', 'ok', 1.16, 90), openai: pool('openai', 'ok', 1.24, 10), claude: pool('claude', 'ok', 1.22, 90) });
      expect(model(run(role, outside, { purpose }))).not.toBe('gemini-4-neon');
      expect(model(run(role, neonBand(), { purpose, lab: 'openai' }))).toBe('gpt-6.3-astra');
      expect(run(role, pools({ google: pool('google', 'exhausted', null, null) }), { purpose, lab: 'google' }).action).toBe('held');
    }
  });
}

test('--purpose peer prefers Neon for the reviewer and keeps writer exclusions', () => {
  const r = run('axstack-reviewer', neonBand(), { purpose: 'peer', authorLabs: ['claude'] });
  expect([r.purpose, model(r)]).toEqual(['peer', 'gemini-4-neon']);
  expect(model(run('axstack-reviewer', neonBand(), { purpose: 'peer', authorLabs: ['google'] }))).not.toBe('gemini-4-neon');
});

test('unknown or stale pools never beat measured quotaPressure; unknown fallback uses preference', () => {
  const unknown = (lab) => ({ ...pool(lab, 'unknown', null, null), stale: false });
  const stale = (lab, q) => ({ ...pool(lab, 'ok', q, 50), stale: true });
  expect(model(run('axstack-owner', pools({ claude: unknown('claude'), google: pool('google', 'ok', 1.02, 90),
    openai: pool('openai', 'ok', 1.04, 10) })))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', pools({ claude: { ...stale('claude', 1.04), remaining: 10 }, google: pool('google', 'ok', 1.02, 90),
    openai: pool('openai', 'exhausted', null, null) })))).toBe('gemini-4-neon');
  expect(model(run('axstack-author', pools({ openai: unknown('openai'), google: pool('google', 'ok', 1.02, 90),
    claude: pool('claude', 'ok', 1.04, 10) })))).toBe('gemini-4-neon');
  expect(model(run('axstack-reviewer', pools({ openai: unknown('openai'), google: pool('google', 'ok', 1.02, 90) }),
    { authorLabs: ['claude'] }))).toBe('gemini-4-neon');
  expect(model(run('axstack-driver', pools({ google: stale('google', 1.04), openai: pool('openai', 'ok', 1.02, 90),
    claude: pool('claude', 'exhausted', null, null) }), { purpose: 'performance' }))).toBe('gpt-6.3-astra');
  // Even a low measured pool (0.40x) beats an unknown pool in best().
  expect(model(run('axstack-driver', pools({ openai: unknown('openai'), claude: pool('claude', 'behind', 0.4, 20),
    google: pool('google', 'exhausted', null, null) })))).toBe('claude-opus-5-6');
  // With no measured competitor the preference stands, and an unknown incumbent stays below 1.20x.
  const blind = pools({ claude: unknown('claude'), openai: unknown('openai'), google: unknown('google') });
  expect(model(run('axstack-author', blind))).toBe('gpt-6.2-sol');
  expect(model(run('axstack-owner', blind))).toBe('claude-opus-5-6');
  expect(model(run('axstack-owner', pools({ openai: unknown('openai'), google: pool('google', 'ok', 1.19, 90),
    claude: pool('claude', 'exhausted', null, null) }), { current: 'gpt-6.3-astra' }))).toBe('gpt-6.3-astra');
});

test('planning, unknown and role-incompatible purposes are rejected', () => {
  for (const role of ['axstack-driver', 'axstack-author', 'axstack-reviewer']) {
    expect(() => run(role, pools(), { purpose: 'planning' })).toThrow(/--council/);
  }
  expect(() => run('axstack-author', pools(), { purpose: 'speed' })).toThrow(/invalid purpose speed/);
  for (const [role, purpose] of [['axstack-owner', 'performance'], ['axstack-reviewer', 'investigation'],
    ['axstack-driver', 'peer'], ['axstack-author', 'peer'], ['axstack-scout', 'investigation'],
    ['axstack-verifier', 'peer'], ['axstack-sweeper', 'performance'], ['axstack-council', 'peer']]) {
    expect(() => run(role, pools(), { purpose })).toThrow(`purpose ${purpose} does not apply to ${role}`);
  }
  expect(run('axstack-author')).not.toHaveProperty('purpose');
});

test('reviewer excludes every author lab, never picks Sol, and holds without a lab', () => {
  const p = pools({ google: pool('google', 'ok', 1.08), openai: pool('openai', 'ok', 1.4), claude: pool('claude', 'ok', 1.8) });
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude'] }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude', 'openai'] }))).toBe('gemini-4-neon');
  const r = run('axstack-reviewer', p, { authorLabs: ['claude'], exclude: ['google', 'openai'] });
  expect(r.action).toBe('held');
  expect(r.excluded.map((e) => e.lab).sort()).toEqual(['claude', 'google', 'openai']);
  const blocked = run('axstack-reviewer', pools({ openai: pool('openai', 'exhausted', null, null) }), { authorLabs: ['claude', 'google'] });
  expect(blocked.action).toBe('held');
  expect(JSON.stringify(blocked)).not.toContain('gpt-6.2-sol');
});

const scoutSeat = (r, lab) => r.proposals?.find((x) => x.lab === lab)?.target.model;
for (const tokens of [0, 80000]) {
  test(`scout panel binds Luna, Haiku and Helium medium with ${tokens} tokens`, () => {
    const r = run('axstack-scout', pools(), { tokens });
    expect(['openai', 'claude', 'google'].map((lab) => scoutSeat(r, lab)))
      .toEqual(['gpt-6-luna', 'claude-haiku-5-5', 'gemini-helium']);
    expect(r.proposals.map((x) => Object.values(x.target.options)[0])).toEqual(['medium', 'medium', 'medium']);
  });
}

const withoutEffort = (slug, value) => catalogs().map((c) => ({
  ...c,
  models: c.models.map((m) => (m.slug !== slug ? m : {
    ...m,
    capabilities: { optionDescriptors: m.capabilities.optionDescriptors.map((o) => ({
      ...o,
      options: o.options.filter((v) => v.id !== value),
    })) },
  })),
}));

test('scout holds instead of substituting when Luna or medium is missing', () => {
  const gone = run('axstack-scout', pools(), { tokens: 10, catalogs: catalogs(['gpt-6-luna']) });
  expect(gone.action).toBe('held');
  expect(gone.excluded[0]).toMatchObject({ model: 'gpt-6-luna', reason: 'catalog lacks gpt-6-luna' });
  const noMedium = run('axstack-scout', pools(), { tokens: 10, catalogs: withoutEffort('gpt-6-luna', 'medium') });
  expect(noMedium.action).toBe('held');
  expect(noMedium.excluded[0].reason).toBe('catalog lacks reasoningEffort=medium');
  expect(JSON.stringify([gone, noMedium])).not.toContain('gpt-6.2-sol');
});

test('scout holds when Codex is exhausted even if Claude is healthy', () => {
  expect(run('axstack-scout', pools({ openai: pool('openai', 'exhausted', null, null) }), { tokens: 10 }).action).toBe('held');
});

test('roles are seven plus axstack-council; escalate is retired', () => {
  expect(ROLES).toEqual(['axstack-owner', 'axstack-driver', 'axstack-author', 'axstack-reviewer', 'axstack-scout',
    'axstack-verifier', 'axstack-sweeper', 'axstack-council']);
  expect(() => run('axstack-escalate')).toThrow(/unknown role/);
  expect(() => run('council')).toThrow(/unknown role/);
});

test('every pick carries a T3 launch modelSelection beside the delegate target', () => {
  const r = run('axstack-driver');
  expect(r.modelSelection).toEqual({ provider: 'codex', instanceId: 'codex', model: 'gpt-6.3-astra',
    options: { reasoningEffort: 'high' } });
  for (const role of ROLES.filter((x) => !['axstack-council', 'axstack-scout'].includes(x))) {
    const one = run(role);
    if (one.action !== 'pick') continue;
    expect(one.modelSelection).toEqual({ provider: expect.any(String), instanceId: one.target.providerInstanceId,
      model: one.target.model, options: one.target.options });
  }
  const s = settings();
  s.providerInstances.mine = { driver: 'antigravity', enabled: true };
  delete s.providerInstances.antigravity;
  expect(pick({ role: 'axstack-sweeper', pools: pools(), settings: s }).modelSelection)
    .toMatchObject({ provider: 'antigravity', instanceId: 'mine', model: 'gemini-4-neon' });
});

test('verifier pins Astra medium for browser and device, Astra high for video, and holds', () => {
  for (const mode of [undefined, 'browser', 'device']) {
    const r = run('axstack-verifier', pools(), { mode });
    expect([model(r), effort(r)]).toEqual(['gpt-6.3-astra', 'medium']);
  }
  const video = run('axstack-verifier', pools(), { mode: 'video' });
  expect([model(video), effort(video)]).toEqual(['gpt-6.3-astra', 'high']);
  for (const state of ['exhausted', 'throttled']) {
    expect(run('axstack-verifier', pools({ openai: pool('openai', state, null, null) })).action).toBe('held');
  }
  const missing = run('axstack-verifier', pools(), { catalogs: catalogs(['gpt-6.3-astra']) });
  expect(missing.action).toBe('held');
  expect(missing.excluded[0].reason).toMatch(/catalog/);
  const noMedium = run('axstack-verifier', pools(), { mode: 'device', catalogs: withoutEffort('gpt-6.3-astra', 'medium') });
  expect(noMedium.action).toBe('held');
  expect(noMedium.excluded[0].reason).toBe('catalog lacks reasoningEffort=medium');
  const noHigh = run('axstack-verifier', pools(), { mode: 'video', catalogs: withoutEffort('gpt-6.3-astra', 'high') });
  expect(noHigh.action).toBe('held');
  expect(noHigh.excluded[0].reason).toBe('catalog lacks reasoningEffort=high');
  expect(JSON.stringify([missing, noMedium, noHigh])).not.toContain('gpt-6.2-sol');
});

test('sweeper firstHealthy orders ok -> unknown -> behind across Neon, Opus, Astra', () => {
  expect([model(run('axstack-sweeper')), effort(run('axstack-sweeper'))]).toEqual(['gemini-4-neon', 'medium']);
  expect(model(run('axstack-sweeper', pools({ google: pool('google', 'exhausted', null, null) })))).toBe('claude-opus-5-6');
  // ok beats unknown even if Neon is earlier in the chain.
  expect(model(run('axstack-sweeper', pools({ google: pool('google', 'unknown', null, null), claude: pool('claude', 'ok', 1.0) }))))
    .toBe('claude-opus-5-6');
  // unknown beats behind.
  expect(model(run('axstack-sweeper', pools({
    google: pool('google', 'unknown', null, null),
    claude: pool('claude', 'behind', 0.7),
    openai: pool('openai', 'behind', 0.6),
  })))).toBe('gemini-4-neon');
});

const seatModels = (r) => r.proposals.map((x) => x.target.model);
test('axstack-council returns blind high spec seats, degrades Fable to Opus, and holds a missing lab', () => {
  const all = run('axstack-council');
  expect(seatModels(all)).toEqual(['claude-fable-5-2', 'gpt-6.3-astra', 'gemini-4-neon']);
  expect(all.proposals.map((x) => x.lab)).toEqual(['claude', 'openai', 'google']);
  expect(all.proposals.map((x) => x.target.options)).toEqual([{ effort: 'high' }, { reasoningEffort: 'high' }, { thought_level: 'high' }]);
  for (const x of [...all.proposals, ...all.judges]) {
    expect(x.modelSelection).toEqual({ provider: expect.any(String), instanceId: x.target.providerInstanceId,
      model: x.target.model, options: x.target.options });
  }
  expect(JSON.stringify(all)).not.toMatch(/"(max|xhigh)"/);
  const degraded = run('axstack-council', pools({ claude: pool('claude', 'ok', 1.0, 50, { used: 96, autoOk: false, councilOk: false }) }));
  expect(degraded.proposals[0].target.model).toBe('claude-opus-5-6');
  const two = run('axstack-council', pools({ google: pool('google', 'exhausted', null, null) }));
  expect(two.action).toBe('held');
  expect(two).not.toHaveProperty('proposals');
});

test('council keeps the Claude seat on Opus high when the catalog lacks Fable', () => {
  const r = run('axstack-council', pools(), { catalogs: catalogs(['claude-fable-5-2']) });
  expect(seatModels(r)).toEqual(['claude-opus-5-6', 'gpt-6.3-astra', 'gemini-4-neon']);
  expect(r.excluded).toEqual(expect.arrayContaining([expect.objectContaining({ model: 'claude-fable-5-2' })]));
  const neither = run('axstack-council', pools(), { catalogs: catalogs(['claude-fable-5-2', 'claude-opus-5-6']) });
  expect(neither.action).toBe('held');
});

test('catalogs gate candidates with recorded exclusion reasons', () => {
  const r = run('axstack-driver', pools(), { catalogs: catalogs(['gpt-6.3-astra']) });
  expect(model(r)).toBe('claude-opus-5-6');
  expect(r.excluded[0]).toMatchObject({ model: 'gpt-6.3-astra', reason: expect.stringMatching(/catalog/) });
  const c = catalogs();
  c.find((x) => x.driver === 'codex').status = 'error';
  const s = run('axstack-driver', pools({ claude: pool('claude', 'exhausted', null, null) }), { catalogs: c });
  expect(model(s)).toBe('gemini-4-neon');
  expect(() => run('axstack-nope')).toThrow(/unknown role/);
});
