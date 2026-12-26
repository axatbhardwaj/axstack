import { expect, test } from 'bun:test';
import * as picker from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

const { assertAllowed, checkRequest, labOf, pick } = picker;

const pool = (lab, state = 'ok', quotaPressure = 1.0, fable = null) => ({ lab, state, quotaPressure, remaining: 50,
  fable: lab === 'claude' ? (fable ?? { used: 10, autoOk: true, councilOk: true }) : null });
const pools = (over = {}) => ({ claude: pool('claude'), openai: pool('openai'), google: pool('google'), ...over });
const council = (extra = {}, p = pools()) => pick({ role: 'axstack-council', pools: p, settings: settings(), ...extra });
const bind = (seats) => Object.fromEntries(seats.map((s) => [s.lab, [s.target.model, Object.values(s.target.options)[0]]]));
const JUDGES = { claude: ['claude-fable-5-2', 'high'], openai: ['gpt-6.3-astra', 'high'], google: ['gemini-4-neon', 'high'] };

const PANELS = [
  ['scout', false, 'medium', { openai: 'gpt-6-luna', claude: 'claude-haiku-5-5', google: 'gemini-helium' }],
  ['research', false, 'medium', { openai: 'gpt-6.2-sol', claude: 'claude-sonnet-5-6', google: 'gemini-helium' }],
  ['research', true, 'medium', { openai: 'gpt-6.1-terra', claude: 'claude-haiku-5-5', google: 'gemini-helium' }],
  ['alignment', false, 'high', { openai: 'gpt-6.3-astra', claude: 'claude-opus-5-6', google: 'gemini-4-neon' }],
  ['spec', false, 'high', { openai: 'gpt-6.3-astra', claude: 'claude-fable-5-2', google: 'gemini-4-neon' }],
  ['tickets', false, 'high', { openai: 'gpt-6.3-astra', claude: 'claude-opus-5-6', google: 'gemini-4-neon' }],
  ['recovery', false, 'high', { openai: 'gpt-6.3-astra', claude: 'claude-fable-5-2', google: 'gemini-4-neon' }],
];

for (const [phase, budget, effort, models] of PANELS) {
  test(`${budget ? 'budget ' : ''}${phase} panel binds three labs at ${effort} and three high judges`, () => {
    const r = council({ phase, budget, tokens: 1000 });
    expect(r).toMatchObject({ action: 'pick', phase, budget, effort });
    expect(bind(r.proposals)).toEqual(Object.fromEntries(Object.entries(models).map(([lab, m]) => [lab, [m, effort]])));
    expect(bind(r.judges)).toEqual(JUDGES);
    for (const s of [...r.proposals, ...r.judges]) {
      expect(s.modelSelection).toMatchObject({ instanceId: s.target.providerInstanceId, model: s.target.model,
        options: s.target.options });
    }
  });
}

test('the default phase is spec and every phase is judged', () => {
  const r = council();
  expect(r.phase).toBe('spec');
  expect(r.judges).toHaveLength(3);
  expect(r).not.toHaveProperty('seats');
  expect(Object.keys(picker.COUNCIL_PHASES ?? {}).sort()).toEqual(['alignment', 'budget-research', 'recovery', 'research', 'scout',
    'spec', 'tickets']);
});

test('scout role dispatch is the scouting panel', () => {
  const r = pick({ role: 'axstack-scout', pools: pools(), settings: settings(), tokens: 2000 });
  expect(r).toMatchObject({ action: 'pick', role: 'axstack-scout', phase: 'scout', effort: 'medium' });
  expect(bind(r.proposals).claude).toEqual(['claude-haiku-5-5', 'medium']);
  expect(bind(r.judges)).toEqual(JUDGES);
});

test('a closed Fable gate or catalog gap substitutes Opus high and discloses it', () => {
  const gated = council({}, pools({ claude: pool('claude', 'ok', 0, { used: 96, autoOk: false, councilOk: false }) }));
  for (const seat of [gated.proposals, gated.judges].map((s) => s.find((x) => x.lab === 'claude'))) {
    expect(seat.target.model).toBe('claude-opus-5-6');
    expect(seat.fallback).toEqual({ from: 'claude-fable-5-2', reason: 'Fable council gate closed' });
  }
  const gap = council({ catalogs: catalogs(['claude-fable-5-2']) });
  expect(gap.judges.find((x) => x.lab === 'claude').fallback).toEqual({ from: 'claude-fable-5-2',
    reason: 'catalog lacks claude-fable-5-2' });
  expect(council().judges.find((x) => x.lab === 'claude')).not.toHaveProperty('fallback');
  // Alignment names Opus directly, so that no fallback is disclosed there.
  expect(council({ phase: 'alignment' }).proposals.find((x) => x.lab === 'claude')).not.toHaveProperty('fallback');
});

test('an incomplete proposal or judging phase holds instead of shrinking the panel', () => {
  const noGoogle = council({}, pools({ google: pool('google', 'exhausted') }));
  expect(noGoogle).toMatchObject({ action: 'held', phase: 'spec' });
  expect(noGoogle.reason).toMatch(/google/);
  expect(noGoogle).not.toHaveProperty('proposals');
  const noHelium = council({ phase: 'research', catalogs: catalogs(['gemini-helium']) });
  expect(noHelium.action).toBe('held');
  expect(noHelium.reason).toMatch(/proposal google/);
  const noJudge = council({ phase: 'scout', tokens: 10, catalogs: catalogs(['gpt-6.3-astra']) });
  expect(noJudge.action).toBe('held');
  expect(noJudge.reason).toMatch(/judge openai/);
  const neither = council({ catalogs: catalogs(['claude-fable-5-2', 'claude-opus-5-6']) });
  expect(neither.action).toBe('held');
});

test('Haiku panels require a context size and hold above 80k', () => {
  for (const extra of [{ phase: 'scout' }, { phase: 'research', budget: true }]) {
    expect(() => checkRequest({ role: 'axstack-council', ...extra })).toThrow(/--tokens/);
    expect(council({ ...extra, tokens: 80000 }).action).toBe('pick');
    expect(council({ ...extra, tokens: 80001 })).toMatchObject({ action: 'held', reason: 'Haiku proposal above 80k tokens' });
  }
  expect(() => checkRequest({ role: 'axstack-scout' })).toThrow(/--tokens/);
  expect(checkRequest({ role: 'axstack-council', phase: 'research' })).toBeUndefined();
});

test('malformed council requests fail before any usage probe', () => {
  expect(() => checkRequest({ role: 'axstack-council', phase: 'planning' })).toThrow(/invalid phase planning/);
  expect(() => checkRequest({ role: 'axstack-council', phase: 'spec', budget: true })).toThrow(/budget.*research/);
  expect(() => checkRequest({ role: 'axstack-author', phase: 'spec' })).toThrow(/phase/);
  expect(() => checkRequest({ role: 'axstack-scout', phase: 'spec' })).toThrow(/phase/);
  expect(() => checkRequest({ role: 'axstack-council', purpose: 'planning' })).toThrow(/--council/);
});

test('scoped models are allowed only in their designated seats', () => {
  const t = (model, option, value = 'medium') => ({ providerInstanceId: 'x', model, options: { [option]: value } });
  const cases = [
    [t('claude-sonnet-5-6', 'effort'), ['proposal:research']],
    // Sol writes at high and proposes research at medium.
    [t('gpt-6.2-sol', 'reasoningEffort'), ['proposal:research']],
    [t('gpt-6.2-sol', 'reasoningEffort', 'high'), ['axstack-author']],
    [t('gpt-6-luna', 'reasoningEffort'), ['proposal:scout']],
    [t('gpt-6.1-terra', 'reasoningEffort'), ['proposal:budget-research']],
    [t('gemini-4-hydrogen', 'thought_level'), ['proposal:scout', 'proposal:research', 'proposal:budget-research',
      'race-author']],
    [t('gemini-helium', 'thought_level'), ['proposal:scout', 'proposal:research', 'proposal:budget-research',
      'race-author']],
    [t('claude-haiku-5-5', 'effort'), ['axstack-sweeper', 'proposal:scout', 'proposal:budget-research']],
  ];
  const scopes = ['axstack-owner', 'axstack-driver', 'axstack-author', 'axstack-reviewer', 'axstack-scout',
    'axstack-verifier', 'axstack-sweeper', 'axstack-council', 'judge', 'proposal:scout', 'proposal:research',
    'proposal:budget-research', 'proposal:alignment', 'proposal:spec', 'proposal:tickets', 'proposal:recovery', 'race-author',
    undefined];
  for (const [target, allowed] of cases) {
    for (const scope of scopes) {
      if (allowed.includes(scope)) expect(assertAllowed(target, scope), `${target.model} ${scope}`).toEqual(target);
      else expect(() => assertAllowed(target, scope), `${target.model} ${scope}`).toThrow(/limited to/);
    }
  }
  expect(() => assertAllowed(t('claude-haiku-5-5', 'effort', 'high'), 'proposal:scout')).toThrow(/effort/);
});

test('new model IDs resolve to their lab and unknown Google IDs still fail closed', () => {
  expect(['gpt-6-luna', 'gpt-6.1-terra', 'claude-sonnet-5-6', 'gemini-4-hydrogen'].map(labOf))
    .toEqual(['openai', 'openai', 'claude', 'google']);
  expect(labOf('gemini-helium')).toBe('google');
  expect(() => labOf('gemini-helium-preview')).toThrow(/invalid lab/);
  expect(() => labOf('gemini-4-helium')).toThrow(/invalid lab/);
});

test('both panel routes reject single-role filters in shared request validation', () => {
  for (const role of ['axstack-council', 'axstack-scout']) {
    for (const filter of [{ lab: 'claude' }, { authorLabs: ['openai'] }, { exclude: ['google'] },
      { current: 'claude-opus-5-6' }, { mode: 'video' }]) {
      const request = { role, tokens: 100, ...filter };
      expect(() => checkRequest(request)).toThrow(/does not apply to a Council panel/);
      expect(() => pick(request)).toThrow(/does not apply to a Council panel/);
    }
  }
});
