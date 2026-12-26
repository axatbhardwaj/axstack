import { expect, test } from 'bun:test';
import { MODEL_IDS } from '../../skills/axstack/scripts/quota-pick.js';
import * as race from '../../skills/axstack/scripts/writer-race.js';

const { planGaps, planRace, raceSlots } = race;
const LAB = { astra: 'openai', sol: 'openai', neon: 'google', helium: 'google', opus: 'claude' };
const DRIVER = { openai: 'codex', google: 'antigravity', claude: 'claudeAgent' };
const OPTION = { openai: 'reasoningEffort', google: 'thought_level', claude: 'effort' };
const MODEL = MODEL_IDS;

// A quota-pick style resolution with private extras that a plan must never copy.
const pickFor = ({ key, effort }, over = {}) => {
  const lab = LAB[key];
  const model = MODEL[key];
  const options = { [OPTION[lab]]: effort };
  return { action: 'pick', lab, model, pool: { lab, state: 'ok', quotaPressure: 1.5, headroom: 5, email: 'seat@example.test' },
    target: { providerInstanceId: DRIVER[lab], model, options, trace: 'private-extra' },
    modelSelection: { provider: DRIVER[lab], instanceId: DRIVER[lab], model, options: { ...options }, note: 'private-extra' },
    ...over };
};
const calls = [];
const resolver = (patch = () => ({})) => (req) => { calls.push(req); return pickFor(req, patch(req)); };
const plan = (mode, patch) => planRace({ mode, resolve: resolver(patch) });
const bySlot = (p) => Object.fromEntries(p.slots.map((s) => [s.slot, s]));

test('standard race binds Astra and Neon medium authors in worktrees', () => {
  const p = plan('standard');
  expect(p).toMatchObject({ action: 'plan', mode: 'standard', reviewLab: 'claude', gaps: [] });
  const s = bySlot(p);
  expect(s['author-openai']).toMatchObject({ role: 'axstack-author', key: 'astra', effort: 'medium',
    lab: 'openai', model: 'gpt-6.3-astra', isolation: 'worktree' });
  expect(s['author-google']).toMatchObject({ key: 'neon', effort: 'medium', lab: 'google', isolation: 'worktree' });
});

test('budget race binds Sol high and the pinned Helium medium authors', () => {
  const s = bySlot(plan('budget'));
  expect(s['author-openai']).toMatchObject({ key: 'sol', effort: 'high', model: 'gpt-6.2-sol', isolation: 'worktree' });
  expect(s['author-google']).toMatchObject({ key: 'helium', effort: 'medium', model: 'gemini-helium' });
});

test('slots bind the shared quota-pick model IDs without a shadow table', () => {
  expect(race.DEFAULT_PINS).toBeUndefined();
  for (const mode of ['standard', 'budget']) {
    for (const s of raceSlots(mode)) expect(s.model, s.slot).toBe(MODEL_IDS[s.key]);
  }
});

test('Google race authors pass policy only under the race-author scope', () => {
  for (const mode of ['standard', 'budget']) expect(plan(mode).action).toBe('plan');
  const scoped = Object.fromEntries(raceSlots('budget').map((s) => [s.slot, s.scope]));
  expect(scoped).toEqual({ 'author-openai': 'axstack-author', 'author-google': 'race-author',
    'challenge-google': 'axstack-reviewer', 'challenge-openai': 'axstack-reviewer', verifier: 'axstack-verifier',
    'formal-review': 'axstack-reviewer' });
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
  expect(calls.map((c) => [c.slot, c.key, c.effort, c.purpose, c.role, c.scope])).toEqual([
    ['author-openai', 'astra', 'medium', 'race-author', 'axstack-author', 'axstack-author'],
    ['author-google', 'neon', 'medium', 'race-author', 'axstack-author', 'race-author'],
    ['challenge-google', 'astra', 'high', 'cross-challenge', 'axstack-reviewer', 'axstack-reviewer'],
    ['challenge-openai', 'neon', 'high', 'cross-challenge', 'axstack-reviewer', 'axstack-reviewer'],
    ['verifier', 'astra', 'medium', 'verification', 'axstack-verifier', 'axstack-verifier'],
    ['formal-review', 'opus', 'high', 'formal-review', 'axstack-reviewer', 'axstack-reviewer'],
  ]);
});

test('a plan copies only trusted binding fields, never pools, extras or account data', () => {
  const p = plan('standard');
  const text = JSON.stringify(p);
  for (const word of ['example.test', 'quotaPressure', 'headroom', 'private-extra']) expect(text).not.toContain(word);
  expect(bySlot(p).verifier.target).toEqual({ providerInstanceId: 'codex', model: 'gpt-6.3-astra',
    options: { reasoningEffort: 'medium' } });
  expect(bySlot(p).verifier.modelSelection).toEqual({ provider: 'codex', instanceId: 'codex', model: 'gpt-6.3-astra',
    options: { reasoningEffort: 'medium' } });
});

test('raceSlots is a pure table and rejects unknown modes without echoing input', () => {
  expect(raceSlots('budget').map((s) => s.slot)).toHaveLength(6);
  expect(() => raceSlots('turbo')).toThrow('unknown race mode');
  expect(() => raceSlots('turbo')).not.toThrow('turbo');
  expect(() => raceSlots(['standard'])).toThrow('unknown race mode');
  expect(() => raceSlots('constructor')).toThrow('unknown race mode');
  expect(() => planRace({ mode: 'standard' })).toThrow('resolve');
});

const held = (p, text) => {
  expect(p.action).toBe('held');
  expect(p.slots).toEqual([]);
  expect(p.gaps.join('\n')).toContain(text);
};
const leaks = (p, word) => expect(JSON.stringify(p)).not.toContain(word);

test('a held or absent binding holds the whole race and names the slot', () => {
  held(plan('standard', (r) => (r.slot === 'verifier' ? { action: 'held', reason: 'catalog' } : {})),
    'verifier: held: catalog');
  held(planRace({ mode: 'standard', resolve: (r) => (r.slot === 'formal-review' ? null : pickFor(r)) }),
    'formal-review: held: no binding');
  held(planRace({ mode: 'standard', resolve: () => { throw Error('probe failed'); } }), 'author-openai: resolver failed');
});

test('gaps never echo resolver errors, reasons or values', () => {
  const secret = 'seat@example.test token=abc';
  const thrown = planRace({ mode: 'standard', resolve: () => { throw Error(secret); } });
  leaks(thrown, 'example.test');
  const reason = plan('standard', (r) => (r.slot === 'verifier' ? { action: 'held', reason: secret } : {}));
  held(reason, 'verifier: held');
  leaks(reason, 'example.test');
  for (const patch of [{ lab: secret }, { model: secret }, { pool: { state: secret } }]) {
    leaks(plan('standard', (r) => (r.slot === 'verifier' ? patch : {})), 'example.test');
  }
});

test('held reasons pass only as fixed codes, never as resolver text', () => {
  for (const reason of ['catalog lacks gpt-6.3-astra', 'acct.user-01', 'seat 1', 'ws-1', 'codex_main', 'constructor']) {
    const p = plan('standard', (r) => (r.slot === 'verifier' ? { action: 'held', reason } : {}));
    expect(p.gaps).toEqual(['verifier: held: no binding']);
  }
  for (const code of ['catalog', 'capability', 'instance', 'policy', 'unavailable']) {
    expect(plan('standard', (r) => (r.slot === 'verifier' ? { action: 'held', reason: code } : {})).gaps)
      .toEqual([`verifier: held: ${code}`]);
  }
});

test('absent, invalid or mismatched pools hold', () => {
  const at = (pool) => plan('standard', (r) => (r.slot === 'author-google' ? { pool } : {}));
  for (const pool of [undefined, null, 'ok', []]) held(at(pool), 'author-google: pool missing');
  for (const state of ['weird', undefined, 'constructor']) held(at({ lab: 'google', state }), 'author-google: pool invalid');
  held(at({ lab: 'openai', state: 'ok' }), 'author-google: pool lab is not google');
  held(at({ state: 'ok' }), 'author-google: pool lab is not google');
  held(at({ lab: 'google', state: 'unknown' }), 'author-google: pool unknown');
  for (const state of ['ok', 'behind']) expect(at({ lab: 'google', state }).action).toBe('plan');
});

test('wrong model, lab or effort fails closed without a swap', () => {
  held(plan('standard', (r) => (r.key === 'neon' ? { model: 'gemini-3-pro' } : {})), 'author-google: model is not gemini-4-neon');
  held(plan('standard', (r) => (r.slot === 'formal-review' ? { lab: 'openai' } : {})), 'formal-review: lab is not claude');
  // A consistent binding at another effort, so that only the effort differs.
  const at = (slot, effort) => (r) => (r.slot === slot ? pickFor({ ...r, effort }) : {});
  held(plan('budget', at('author-openai', 'medium')), 'author-openai: effort is not reasoningEffort high');
  held(plan('standard', at('verifier', 'xhigh')), 'verifier: effort is not reasoningEffort medium');
});

test('only the exact provider effort option binds', () => {
  const opts = (options) => (r) => (r.slot === 'author-openai'
    ? { target: { ...pickFor(r).target, options }, modelSelection: { ...pickFor(r).modelSelection, options } } : {});
  held(plan('standard', opts({ other: 'medium' })), 'author-openai: effort is not reasoningEffort medium');
  held(plan('standard', opts({ thought_level: 'medium' })), 'author-openai: effort');
  held(plan('standard', opts({ reasoningEffort: 'medium', fast: 'on' })), 'author-openai: effort');
  held(plan('standard', opts(['medium'])), 'author-openai: effort');
});

test('blank or mismatched instances and incomplete bindings hold', () => {
  const instance = (id) => (r) => (r.slot === 'author-openai'
    ? { target: { ...pickFor(r).target, providerInstanceId: id }, modelSelection: { ...pickFor(r).modelSelection, instanceId: id } }
    : {});
  for (const id of ['', ' ', ' codex', ['codex'], 7]) held(plan('standard', instance(id)), 'author-openai: incomplete binding');
  held(plan('standard', (r) => (r.slot === 'author-openai' ? { modelSelection: undefined } : {})),
    'author-openai: incomplete binding');
  held(plan('standard', (r) => (r.slot === 'challenge-openai' ? { target: { model: MODEL.neon,
    options: { thought_level: 'high' } } } : {})), 'challenge-openai: incomplete binding');
  held(plan('standard', (r) => (r.slot === 'verifier' ? { modelSelection: { ...pickFor(r).modelSelection,
    provider: 'claudeAgent' } } : {})), 'verifier: incomplete binding');
  held(plan('standard', (r) => (r.slot === 'verifier' ? { target: { ...pickFor(r).target, model: 'gpt-6.2-sol' } } : {})),
    'verifier: incomplete binding');
});

test('blocked pools hold', () => {
  held(plan('standard', (r) => (r.key === 'opus' ? { pool: { lab: 'claude', state: 'reserve' } } : {})),
    'formal-review: pool reserve');
});

test('callers cannot supply model pins', () => {
  const p = planRace({ mode: 'standard', resolve: resolver(), pins: { astra: 'gpt-6.2-sol' } });
  expect(bySlot(p)['author-openai'].model).toBe('gpt-6.3-astra');
  held(planRace({ mode: 'standard', resolve: resolver((r) => (r.key === 'astra' ? { model: 'gpt-6.2-sol' } : {})),
    pins: { astra: 'gpt-6.2-sol' } }), 'model is not gpt-6.3-astra');
});

test('planGaps accepts a planner result and rejects forged or partial plans', () => {
  for (const mode of ['standard', 'budget']) expect(planGaps(plan(mode))).toEqual([]);
  const forged = (mutate) => { const p = structuredClone(plan('standard')); mutate(p); return planGaps(p).join('\n'); };
  expect(forged((p) => { p.action = 'held'; })).toContain('plan: not a ready race plan');
  expect(forged((p) => { p.mode = 'turbo'; })).toContain('plan: not a ready race plan');
  expect(forged((p) => { p.reviewLab = 'openai'; })).toContain('plan: review lab is not claude');
  expect(forged((p) => { p.slots = p.slots.filter((s) => !s.subject); })).toContain('challenge-google: missing');
  expect(forged((p) => { p.slots.push(structuredClone(p.slots[0])); })).toContain('author-openai: duplicate');
  expect(forged((p) => { p.slots.push({ slot: 'author-claude' }); })).toContain('plan: unplanned slot');
  expect(forged((p) => { p.slots[4].model = 'gpt-6.2-sol'; })).toContain('verifier: model is not gpt-6.3-astra');
  expect(forged((p) => { p.slots[2].subject = 'author-openai'; })).toContain('challenge-google: subject');
  expect(forged((p) => { p.slots[5].excludeLabs = ['openai']; })).toContain('formal-review: excludeLabs');
  expect(forged((p) => { p.slots[0].target.providerInstanceId = ' '; })).toContain('author-openai: incomplete binding');
  expect(forged((p) => { p.slots[0].effort = 'high'; })).toContain('author-openai: effort');
  expect(planGaps(null)).toEqual(['plan: not a ready race plan']);
});
