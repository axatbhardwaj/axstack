import { expect, test } from 'bun:test';
import { DEFAULT_PINS, planRace, raceSlots } from '../../skills/axstack/scripts/writer-race.js';

// Fixture-only Hydrogen pin: the repository pins no Hydrogen model ID yet.
const PINS = { hydrogen: 'gemini-4-hydrogen' };
const LAB = { astra: 'openai', sol: 'openai', neon: 'google', hydrogen: 'google', opus: 'claude' };
const DRIVER = { openai: 'codex', google: 'antigravity', claude: 'claudeAgent' };
const OPTION = { openai: 'reasoningEffort', google: 'thought_level', claude: 'effort' };
const MODEL = { ...DEFAULT_PINS, ...PINS };

// A quota-pick style resolution with private extras that a plan must never copy.
const pickFor = ({ key, effort }, over = {}) => {
  const lab = LAB[key];
  const model = MODEL[key];
  const options = { [OPTION[lab]]: effort };
  return { action: 'pick', lab, model, pool: { lab, state: 'ok', headroom: 5, email: 'seat@example.test' },
    target: { providerInstanceId: DRIVER[lab], model, options },
    modelSelection: { provider: DRIVER[lab], instanceId: DRIVER[lab], model, options: { ...options } }, ...over };
};
const calls = [];
const resolver = (patch = () => ({})) => (req) => { calls.push(req); return pickFor(req, patch(req)); };
const plan = (mode, patch, pins = PINS) => planRace({ mode, resolve: resolver(patch), pins });
const bySlot = (p) => Object.fromEntries(p.slots.map((s) => [s.slot, s]));

test('standard race binds Astra and Neon medium authors in worktrees', () => {
  const p = plan('standard');
  expect(p).toMatchObject({ action: 'plan', mode: 'standard', reviewLab: 'claude', gaps: [] });
  const s = bySlot(p);
  expect(s['author-openai']).toMatchObject({ role: 'axstack-author', key: 'astra', effort: 'medium',
    lab: 'openai', model: 'gpt-6.3-astra', isolation: 'worktree' });
  expect(s['author-google']).toMatchObject({ key: 'neon', effort: 'medium', lab: 'google', isolation: 'worktree' });
});

test('budget race binds Sol high and Hydrogen medium authors', () => {
  const s = bySlot(plan('budget'));
  expect(s['author-openai']).toMatchObject({ key: 'sol', effort: 'high', model: 'gpt-6.2-sol', isolation: 'worktree' });
  expect(s['author-google']).toMatchObject({ key: 'hydrogen', effort: 'medium', model: 'gemini-4-hydrogen' });
});

for (const mode of ['standard', 'budget']) test(`${mode} keeps fixed cross-challenges, verifier and review`, () => {
  const s = bySlot(plan(mode));
  expect(Object.keys(s).sort()).toEqual(['author-google', 'author-openai', 'challenge-google', 'challenge-openai',
    'formal-review', 'verifier']);
  expect(s['challenge-google']).toMatchObject({ key: 'astra', effort: 'high', lab: 'openai',
    subject: 'author-google', readOnly: true, fresh: true });
  expect(s['challenge-openai']).toMatchObject({ key: 'neon', effort: 'high', lab: 'google',
    subject: 'author-openai', readOnly: true, fresh: true });
  expect(s.verifier).toMatchObject({ role: 'axstack-verifier', key: 'astra', effort: 'medium', readOnly: true });
  expect(s['formal-review']).toMatchObject({ role: 'axstack-reviewer', key: 'opus', effort: 'high', lab: 'claude',
    excludeLabs: ['openai', 'google'] });
  const others = Object.values(s).filter((x) => x.role !== 'axstack-author');
  for (const slot of others) expect(slot.isolation).toBeUndefined();
});

test('the resolver receives model key, effort, purpose and role for every slot', () => {
  calls.length = 0;
  plan('standard');
  expect(calls.map((c) => [c.slot, c.key, c.effort, c.purpose, c.role])).toEqual([
    ['author-openai', 'astra', 'medium', 'race-author', 'axstack-author'],
    ['author-google', 'neon', 'medium', 'race-author', 'axstack-author'],
    ['challenge-google', 'astra', 'high', 'cross-challenge', 'axstack-reviewer'],
    ['challenge-openai', 'neon', 'high', 'cross-challenge', 'axstack-reviewer'],
    ['verifier', 'astra', 'medium', 'verification', 'axstack-verifier'],
    ['formal-review', 'opus', 'high', 'formal-review', 'axstack-reviewer'],
  ]);
});

test('a plan copies only binding fields, never pools or account data', () => {
  const text = JSON.stringify(plan('standard'));
  expect(text).not.toContain('example.test');
  expect(text).not.toContain('headroom');
});

test('raceSlots is a pure table and rejects unknown modes', () => {
  expect(raceSlots('budget').map((s) => s.slot)).toHaveLength(6);
  expect(() => raceSlots('turbo')).toThrow('unknown race mode turbo');
  expect(() => planRace({ mode: 'standard' })).toThrow('resolve');
});

const held = (p, text) => {
  expect(p.action).toBe('held');
  expect(p.slots).toEqual([]);
  expect(p.gaps.join('\n')).toContain(text);
};

test('a held or absent binding holds the whole race and names the slot', () => {
  held(plan('standard', (r) => (r.slot === 'verifier' ? { action: 'held', reason: 'catalog lacks gpt-6.3-astra' } : {})),
    'verifier: held: catalog lacks gpt-6.3-astra');
  held(planRace({ mode: 'standard', resolve: (r) => (r.slot === 'formal-review' ? null : pickFor(r)) }),
    'formal-review: held: no binding');
  held(planRace({ mode: 'standard', resolve: () => { throw Error('probe failed'); } }), 'author-openai: probe failed');
});

test('wrong model, lab or effort fails closed without a swap', () => {
  held(plan('standard', (r) => (r.key === 'neon' ? { model: 'gemini-3-pro' } : {})), 'author-google: model gemini-3-pro');
  held(plan('standard', (r) => (r.slot === 'formal-review' ? { lab: 'openai' } : {})), 'formal-review: lab openai');
  // A consistent binding at another effort, so that only the effort differs.
  const at = (slot, effort) => (r) => (r.slot === slot ? pickFor({ ...r, effort }) : {});
  held(plan('budget', at('author-openai', 'medium')), 'author-openai: effort medium is not high');
  held(plan('standard', at('verifier', 'xhigh')), 'verifier: banned effort xhigh');
});

test('blocked pools and incomplete bindings hold', () => {
  held(plan('standard', (r) => (r.key === 'opus' ? { pool: { lab: 'claude', state: 'reserve' } } : {})),
    'formal-review: pool reserve');
  held(plan('standard', (r) => (r.slot === 'author-openai' ? { modelSelection: undefined } : {})),
    'author-openai: incomplete binding');
  held(plan('standard', (r) => (r.slot === 'challenge-openai' ? { target: { model: MODEL.neon,
    options: { thought_level: 'high' } } } : {})), 'challenge-openai: incomplete binding');
  held(plan('standard', (r) => (r.slot === 'verifier' ? { modelSelection: { ...pickFor(r).modelSelection,
    provider: 'claudeAgent' } } : {})), 'verifier: incomplete binding');
});

test('budget mode holds without a Hydrogen pin and pins cannot replace policy models', () => {
  held(plan('budget', undefined, {}), 'author-google: no pinned model for hydrogen');
  expect(() => plan('standard', undefined, { astra: 'gpt-6.2-sol' })).toThrow('cannot replace pinned astra');
});
