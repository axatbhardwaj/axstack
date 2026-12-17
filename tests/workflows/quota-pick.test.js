import { expect, test } from 'bun:test';
import { assertAllowed, pick, ROLES } from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

const pool = (lab, state = 'ok', headroom = 0, remaining = 50, fable = null) => ({ lab, state, headroom, remaining,
  fable: lab === 'claude' ? (fable ?? { used: 10, autoOk: true, councilOk: true }) : null });
const pools = (over = {}) => ({ claude: pool('claude'), openai: pool('openai'), google: pool('google'), ...over });
const run = (role, p = pools(), extra = {}) => pick({ role, pools: p, settings: settings(), ...extra });
const model = (r) => r.target?.model;
const effort = (r) => Object.values(r.target?.options ?? {})[0];

test('targets are ready-to-pass T3 shapes bound to discovered instances', () => {
  const r = run('axstack-driver');
  expect(r).toMatchObject({ action: 'pick', role: 'axstack-driver', lab: 'openai' });
  expect(r.target).toEqual({ providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'high' } });
  const s = settings(); s.providerInstances = { mine: { driver: 'codex', enabled: true } };
  expect(pick({ role: 'axstack-verifier', pools: pools(), settings: s }).target.providerInstanceId).toBe('mine');
});

for (const bad of [
  { model: 'gpt-6.3-astra', options: { reasoningEffort: 'xhigh' } },
  { model: 'gpt-6.3-astra', options: { reasoningEffort: 'low' } },
  { model: 'claude-opus-5-5', options: { effort: 'max' } },
  { model: 'gemini-4-neon', options: { thought_level: 'Ultrafast' } },
  { model: 'claude-sonnet-5-5', options: { effort: 'medium' } },
  { model: 'claude-haiku-5-5', options: { effort: 'high' } },
  { model: 'gpt-6.3-astra', options: { reasoningEffort: 'high', effort: 'max' } },
  { model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] },
  { model: 'gpt-6.3-astra', options: {} },
]) test(`hard ban rejects ${bad.model} ${JSON.stringify(bad.options)}`, () => {
  expect(() => assertAllowed({ providerInstanceId: 'x', ...bad })).toThrow();
});

test('T3 delegate_task and t3_thread_launch options are an { option: value } map', () => {
  expect(assertAllowed({ providerInstanceId: 'x', model: 'gemini-4-neon', options: { thought_level: 'high' } }).options)
    .toEqual({ thought_level: 'high' });
  const r = run('axstack-verifier');
  expect(r.target.options).toEqual({ reasoningEffort: 'medium' });
  expect(r.modelSelection.options).toEqual({ reasoningEffort: 'medium' });
});

test('owner keeps current unless the challenger leads by at least 10 headroom points', () => {
  const p = (neon, astra) => pools({ google: pool('google', 'ok', neon), openai: pool('openai', 'ok', astra) });
  expect(model(run('axstack-owner', p(5, 14), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(5, 15), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(14, 5), { current: 'gpt-6.3-astra' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(5, 14)))).toBe('gpt-6.3-astra');
  expect(effort(run('axstack-owner', p(20, 5)))).toBe('high');
  expect(run('axstack-owner', p(20, 5)).target.options).toEqual({ thought_level: 'high' });
});

test('owner hysteresis holds every eligible incumbent, unknown included, until a 10-point lead', () => {
  const p = (neon, astra) => pools({ google: neon, openai: astra, claude: pool('claude', 'exhausted') });
  const keep = (g, o) => model(run('axstack-owner', p(g, o), { current: 'gemini-4-neon' }));
  expect(keep(pool('google', 'unknown', 0, null), pool('openai', 'ok', 9))).toBe('gemini-4-neon');
  expect(keep(pool('google', 'unknown', 0, null), pool('openai', 'ok', 10))).toBe('gpt-6.3-astra');
  expect(keep(pool('google', 'unknown', 0, null), pool('openai', 'ok', 32))).toBe('gpt-6.3-astra');
  expect(keep(pool('google', 'behind', -11), pool('openai', 'ok', -10))).toBe('gemini-4-neon');
  expect(keep(pool('google', 'behind', -15), pool('openai', 'ok', -6))).toBe('gemini-4-neon');
  expect(keep(pool('google', 'behind', -15), pool('openai', 'ok', -5))).toBe('gpt-6.3-astra');
  // Ineligible incumbents leave at once.
  for (const state of ['exhausted', 'throttled', 'reserve']) {
    expect(keep(pool('google', state, 20), pool('openai', 'ok', 0))).toBe('gpt-6.3-astra');
  }
});

for (const [name, google, openai, expected] of [
  ['both blocked', pool('google', 'exhausted'), pool('openai', 'reserve', -5, 5), 'claude-opus-5-5'],
  ['deeply behind and throttled', pool('google', 'behind', -25), pool('openai', 'throttled'), 'claude-opus-5-5'],
  ['one lab out and Opus ahead', pool('google', 'exhausted'), pool('openai', 'behind', -15), 'claude-opus-5-5'],
]) test(`owner Opus is a normal candidate: ${name}`, () => {
  const r = run('axstack-owner', pools({ google, openai }));
  expect(model(r)).toBe(expected);
  expect(effort(r)).toBe('high');
});

test('owner paces Opus high beside Neon and Astra under one -20 threshold', () => {
  const p = (claude, google, openai) => pools({ claude, google, openai });
  expect(model(run('axstack-owner', p(pool('claude', 'ok', 20), pool('google', 'ok', 5), pool('openai', 'ok', 4)))))
    .toBe('claude-opus-5-5');
  // -20 is inclusive for every lab; below it Opus is excluded like Neon and Astra.
  const low = (h) => run('axstack-owner', p(pool('claude', 'behind', h), pool('google', 'behind', -21), pool('openai', 'behind', -21)));
  expect(model(low(-20))).toBe('claude-opus-5-5');
  const none = low(-21);
  expect(none.action).toBe('held');
  expect(none.excluded).toEqual(expect.arrayContaining(['claude', 'google', 'openai']
    .map((lab) => expect.objectContaining({ lab, reason: 'headroom below -20' }))));
  // A catalog gap no longer holds the owner while Opus is eligible.
  const gap = run('axstack-owner', p(pool('claude'), pool('google'), pool('openai', 'behind', -25)),
    { catalogs: catalogs(['gemini-4-neon']) });
  expect(model(gap)).toBe('claude-opus-5-5');
  expect(run('axstack-owner', pools(), { catalogs: catalogs(['gemini-4-neon', 'gpt-6.3-astra', 'claude-opus-5-5']) }).action)
    .toBe('held');
});

test('owner keeps any eligible incumbent, Opus included, until a 10-point lead', () => {
  const p = (claude, google, openai) => pools({ claude: pool('claude', 'ok', claude), google: pool('google', 'ok', google),
    openai: pool('openai', 'ok', openai) });
  expect(model(run('axstack-owner', p(5, 0, 14), { current: 'claude-opus-5-5' }))).toBe('claude-opus-5-5');
  expect(model(run('axstack-owner', p(5, 0, 15), { current: 'claude-opus-5-5' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-owner', p(9, 0, 0), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', p(10, 0, 0), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-5');
});

test('owner switches only to a challenger that alone leads the incumbent by 10', () => {
  const p = (claude, google, openai) => pools({ claude: pool('claude', 'ok', claude), google: pool('google', 'ok', google),
    openai: pool('openai', 'ok', openai) });
  // Opus sits inside the 3-point band but only 7 ahead, so the Opus preference cannot claim the switch.
  expect(model(run('axstack-owner', p(10, 0, 7), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-5');
  expect(model(run('axstack-owner', p(7, 0, 10), { current: 'gemini-4-neon' }))).toBe('gpt-6.3-astra');
  // Once both clear the lead the band and the Opus preference apply as before.
  expect(model(run('axstack-owner', p(10, 0, 12), { current: 'gemini-4-neon' }))).toBe('claude-opus-5-5');
  expect(model(run('axstack-owner', p(9, 0, 7), { current: 'gemini-4-neon' }))).toBe('gemini-4-neon');
});

test('owner prefers Opus inside the 3-point band and weights decide outside it', () => {
  const band = pools({ google: pool('google', 'ok', 12, 90), claude: pool('claude', 'ok', 10, 10), openai: pool('openai', 'ok', 11, 25) });
  expect(model(run('axstack-owner', band))).toBe('claude-opus-5-5');
  const outside = pools({ google: pool('google', 'ok', 12, 90), claude: pool('claude', 'ok', 8, 90), openai: pool('openai', 'ok', 11, 25) });
  // Google 0.21 x 90 beats OpenAI 0.21 x 25 once Opus leaves the band.
  expect(model(run('axstack-owner', outside))).toBe('gemini-4-neon');
});

test('driver and author pace by headroom; driver Astra and author Sol win inside 3 points', () => {
  for (const role of ['axstack-driver', 'axstack-author']) {
    const openai = role === 'axstack-driver' ? 'gpt-6.3-astra' : 'gpt-6.2-sol';
    expect(model(run(role))).toBe(openai);
    const ahead = pools({ claude: pool('claude', 'ok', 20, 60), openai: pool('openai', 'ok', 5), google: pool('google', 'ok', 10) });
    expect(model(run(role, ahead))).toBe('claude-opus-5-5');
    const band = pools({ claude: pool('claude', 'ok', 14, 90), openai: pool('openai', 'ok', 11, 10), google: pool('google', 'ok', 12, 90) });
    expect(model(run(role, band))).toBe(openai);
    const noAstra = pools({ claude: pool('claude', 'ok', 14, 25), openai: pool('openai', 'exhausted'), google: pool('google', 'ok', 12, 95) });
    // Without OpenAI in the band: weight x remaining decides, Google 0.21 x 95 beating Claude 0.58 x 25.
    expect(model(run(role, noAstra))).toBe('gemini-4-neon');
    const outside = pools({ claude: pool('claude', 'ok', 8, 90), openai: pool('openai', 'ok', 12, 10), google: pool('google', 'ok', 11, 90) });
    // Opus 4 points back stays outside the band, where the OpenAI preference still wins.
    expect(model(run(role, outside))).toBe(openai);
    const behind = pools({ claude: pool('claude', 'exhausted'), openai: pool('openai', 'behind', -30), google: pool('google', 'behind', -12) });
    expect(model(run(role, behind))).toBe('gemini-4-neon');
    expect(effort(run(role))).toBe('high');
    expect(model(run(role, pools(), { lab: 'google' }))).toBe('gemini-4-neon');
    expect(model(run(role, ahead, { lab: 'openai' }))).toBe(openai);
    expect(model(run(role, ahead, { lab: 'claude' }))).toBe('claude-opus-5-5');
    // A pin never substitutes another lab.
    expect(run(role, pools({ google: pool('google', 'exhausted') }), { lab: 'google' }).action).toBe('held');
    const none = run(role, pools({ claude: pool('claude', 'exhausted'), openai: pool('openai', 'throttled'), google: pool('google', 'reserve') }));
    expect(none.action).toBe('held');
  }
});

test('reviewer near-ties are transitive across three labs', () => {
  const p = pools({ google: pool('google', 'ok', 10, 95), openai: pool('openai', 'ok', 12, 80), claude: pool('claude', 'ok', 14, 25) });
  // Peer review needs no writer lab; Neon trails outside the band and weights rank the rest.
  expect(model(run('axstack-reviewer', p, { purpose: 'peer' }))).toBe('gpt-6.3-astra');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['openai'] }))).toBe('claude-opus-5-5');
});

test('reviewer prefers Astra inside the band after excluding every writer lab', () => {
  const p = pools({ google: pool('google', 'ok', 13, 95), openai: pool('openai', 'ok', 12, 10), claude: pool('claude', 'ok', 14, 25) });
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude'] }))).toBe('gpt-6.3-astra');
  // An OpenAI writer moves the preference to Neon, which sits inside the band.
  expect(model(run('axstack-reviewer', p, { authorLabs: ['openai'] }))).toBe('gemini-4-neon');
  expect(model(run('axstack-reviewer', p, { authorLabs: ['claude', 'openai'] }))).toBe('gemini-4-neon');
});

// Neon trails by 2 with the least remaining, so that only a Neon preference can pick it.
const neonBand = () => pools({ google: pool('google', 'ok', 10, 10), openai: pool('openai', 'ok', 12, 90), claude: pool('claude', 'ok', 11, 90) });

for (const purpose of ['performance', 'investigation']) test(`--purpose ${purpose} prefers Neon for driver and author`, () => {
  for (const role of ['axstack-driver', 'axstack-author']) {
    const r = run(role, neonBand(), { purpose });
    expect([r.purpose, model(r), effort(r)]).toEqual([purpose, 'gemini-4-neon', 'high']);
    // No preference reaches outside the band, and a lab pin stays strict.
    const outside = pools({ google: pool('google', 'ok', 8, 90), openai: pool('openai', 'ok', 12, 10), claude: pool('claude', 'ok', 11, 90) });
    expect(model(run(role, outside, { purpose }))).not.toBe('gemini-4-neon');
    expect(model(run(role, neonBand(), { purpose, lab: 'openai' }))).toBe('gpt-6.3-astra');
    expect(run(role, pools({ google: pool('google', 'exhausted') }), { purpose, lab: 'google' }).action).toBe('held');
  }
});

test('--purpose peer prefers Neon for the reviewer and keeps writer exclusions', () => {
  const r = run('axstack-reviewer', neonBand(), { purpose: 'peer', authorLabs: ['claude'] });
  expect([r.purpose, model(r)]).toEqual(['peer', 'gemini-4-neon']);
  expect(model(run('axstack-reviewer', neonBand(), { purpose: 'peer', authorLabs: ['google'] }))).not.toBe('gemini-4-neon');
});

test('a new preference never lets unknown or stale telemetry beat measured headroom', () => {
  const unknown = (lab) => ({ ...pool(lab, 'unknown', 0, null), stale: false });
  const stale = (lab, h) => ({ ...pool(lab, 'ok', h, 50), stale: true });
  // Without the guard each preferred lab below would win its band; weights decide instead.
  expect(model(run('axstack-owner', pools({ claude: unknown('claude'), google: pool('google', 'ok', 1, 90),
    openai: pool('openai', 'ok', 2, 10) })))).toBe('gemini-4-neon');
  expect(model(run('axstack-owner', pools({ claude: { ...stale('claude', 2), remaining: 10 }, google: pool('google', 'ok', 1, 90),
    openai: pool('openai', 'exhausted') })))).toBe('gemini-4-neon');
  expect(model(run('axstack-author', pools({ openai: unknown('openai'), google: pool('google', 'ok', 1, 90),
    claude: pool('claude', 'ok', 2, 10) })))).toBe('gemini-4-neon');
  expect(model(run('axstack-reviewer', pools({ openai: unknown('openai'), google: pool('google', 'ok', 1, 90) }),
    { authorLabs: ['claude'] }))).toBe('gemini-4-neon');
  expect(model(run('axstack-driver', pools({ google: stale('google', 2), openai: pool('openai', 'ok', 1, 90),
    claude: pool('claude', 'exhausted') }), { purpose: 'performance' }))).toBe('gpt-6.3-astra');
  // With no measured competitor the preference stands, and an unknown incumbent still stays.
  const blind = pools({ claude: unknown('claude'), openai: unknown('openai'), google: unknown('google') });
  expect(model(run('axstack-author', blind))).toBe('gpt-6.2-sol');
  expect(model(run('axstack-owner', blind))).toBe('claude-opus-5-5');
  expect(model(run('axstack-owner', pools({ openai: unknown('openai'), google: pool('google', 'ok', 9, 90) }),
    { current: 'gpt-6.3-astra' }))).toBe('gpt-6.3-astra');
  // The driver's Astra tie-break yields too, so that no role keeps a freshness exemption.
  expect(model(run('axstack-driver', pools({ openai: unknown('openai'), claude: pool('claude', 'ok', 2, 90),
    google: pool('google', 'exhausted') })))).toBe('claude-opus-5-5');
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

const scoutSeat = (r, lab) => r.proposals?.find((x) => x.lab === lab)?.target.model;
for (const tokens of [0, 80000]) test(`scout panel binds Luna, Haiku and Hydrogen medium with ${tokens} tokens`, () => {
  const r = run('axstack-scout', pools(), { tokens });
  expect(['openai', 'claude', 'google'].map((lab) => scoutSeat(r, lab)))
    .toEqual(['gpt-6-luna', 'claude-haiku-5-5', 'gemini-4-hydrogen']);
  expect(r.proposals.map((x) => Object.values(x.target.options)[0])).toEqual(['medium', 'medium', 'medium']);
});

// Drop one effort from one catalog model, so that a missing effort must hold.
const withoutEffort = (slug, value) => catalogs().map((c) => ({ ...c, models: c.models.map((m) => (m.slug !== slug ? m
  : { ...m, capabilities: { optionDescriptors: m.capabilities.optionDescriptors.map((o) => ({
    ...o, options: o.options.filter((v) => v.id !== value) })) } })) }));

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
  expect(run('axstack-scout', pools({ openai: pool('openai', 'exhausted') }), { tokens: 10 }).action).toBe('held');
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
  const s = settings(); s.providerInstances.mine = { driver: 'antigravity', enabled: true }; delete s.providerInstances.antigravity;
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
    expect(run('axstack-verifier', pools({ openai: pool('openai', state) })).action).toBe('held');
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

test('sweeper prefers Neon medium, then Opus medium', () => {
  expect([model(run('axstack-sweeper')), effort(run('axstack-sweeper'))]).toEqual(['gemini-4-neon', 'medium']);
  expect(model(run('axstack-sweeper', pools({ google: pool('google', 'exhausted') })))).toBe('claude-opus-5-5');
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
  const degraded = run('axstack-council', pools({ claude: pool('claude', 'ok', 0, 50, { used: 96, autoOk: false, councilOk: false }) }));
  expect(degraded.proposals[0].target.model).toBe('claude-opus-5-5');
  const two = run('axstack-council', pools({ google: pool('google', 'exhausted') }));
  expect(two.action).toBe('held');
  expect(two).not.toHaveProperty('proposals');
});

test('council keeps the Claude seat on Opus high when the catalog lacks Fable', () => {
  const r = run('axstack-council', pools(), { catalogs: catalogs(['claude-fable-5-2']) });
  expect(seatModels(r)).toEqual(['claude-opus-5-5', 'gpt-6.3-astra', 'gemini-4-neon']);
  expect(r.excluded).toEqual(expect.arrayContaining([expect.objectContaining({ model: 'claude-fable-5-2' })]));
  const neither = run('axstack-council', pools(), { catalogs: catalogs(['claude-fable-5-2', 'claude-opus-5-5']) });
  expect(neither.action).toBe('held');
});

test('catalogs gate candidates with recorded exclusion reasons', () => {
  const r = run('axstack-driver', pools(), { catalogs: catalogs(['gpt-6.3-astra']) });
  expect(model(r)).toBe('claude-opus-5-5');
  expect(r.excluded[0]).toMatchObject({ model: 'gpt-6.3-astra', reason: expect.stringMatching(/catalog/) });
  const c = catalogs(); c.find((x) => x.driver === 'codex').status = 'error';
  const s = run('axstack-driver', pools({ claude: pool('claude', 'exhausted') }), { catalogs: c });
  expect(model(s)).toBe('gemini-4-neon');
  expect(() => run('axstack-nope')).toThrow(/unknown role/);
});
