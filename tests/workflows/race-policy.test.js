import { expect, test } from 'bun:test';
import * as picker from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

const { assertAllowed, bindPinned, MODEL_IDS, modelSpec } = picker;
const t = (model, option, value) => ({ providerInstanceId: 'x', model, options: { [option]: value } });
const ok = (target, scope) => expect(assertAllowed(target, scope), `${target.model} ${scope}`).toEqual(target);
const no = (target, scope, re = /limited to/) => expect(() => assertAllowed(target, scope), `${target.model} ${scope}`).toThrow(re);
const pools = (over = {}) => ({ claude: { lab: 'claude', state: 'ok' }, openai: { lab: 'openai', state: 'ok' },
  google: { lab: 'google', state: 'ok' }, ...over });

test('legacy Hydrogen and Neon race bindings keep their effort restrictions', () => {
  ok(t('gemini-4-hydrogen', 'thought_level', 'medium'), 'race-author');
  no(t('gemini-4-hydrogen', 'thought_level', 'medium'), 'axstack-author');
  no(t('gemini-4-hydrogen', 'thought_level', 'high'), 'race-author', /effort/);
  ok(t('gemini-4-neon', 'thought_level', 'medium'), 'race-author');
  no(t('gemini-4-neon', 'thought_level', 'medium'), 'axstack-author', /effort/);
  no(t('gemini-4-neon', 'thought_level', 'high'), 'race-author', /effort/);
  ok(t('gemini-4-neon', 'thought_level', 'high'), 'axstack-author');
  // Existing Neon medium automation keeps its sweeper binding.
  ok(t('gemini-4-neon', 'thought_level', 'medium'), 'axstack-sweeper');
});

test('Sol stays high for writers and medium for research proposals', () => {
  ok(t('gpt-6.2-sol', 'reasoningEffort', 'high'), 'axstack-author');
  no(t('gpt-6.2-sol', 'reasoningEffort', 'medium'), 'axstack-author', /effort/);
  ok(t('gpt-6.2-sol', 'reasoningEffort', 'medium'), 'proposal:research');
  no(t('gpt-6.2-sol', 'reasoningEffort', 'high'), 'proposal:research', /effort/);
  no(t('gpt-6.2-sol', 'reasoningEffort', 'high'), 'race-author');
});

test('race-author admits no other scoped model', () => {
  for (const [model, option] of [['claude-haiku-5-5', 'effort'], ['gpt-6-luna', 'reasoningEffort'],
    ['gpt-6.1-terra', 'reasoningEffort'], ['claude-sonnet-5-5', 'effort']]) no(t(model, option, 'medium'), 'race-author');
});

test('modelSpec exposes the shared table read-only and rejects unknown keys', () => {
  expect(modelSpec('hydrogen')).toEqual({ lab: 'google', provider: 'antigravity', model: MODEL_IDS.hydrogen,
    option: 'thought_level' });
  for (const key of ['constructor', 'gemini', '', undefined]) expect(modelSpec(key)).toBeNull();
  const spec = modelSpec('astra');
  spec.model = 'gpt-6.2-sol';
  expect(modelSpec('astra').model).toBe('gpt-6.3-astra');
});

test('bindPinned binds the exact key and effort or holds with a fixed code', () => {
  const base = { pools: pools(), settings: settings(), catalogs: catalogs() };
  const r = bindPinned({ ...base, key: 'hydrogen', effort: 'medium', scope: 'race-author' });
  expect(r).toMatchObject({ action: 'pick', lab: 'google', model: 'gemini-4-hydrogen',
    target: { providerInstanceId: 'antigravity', model: 'gemini-4-hydrogen', options: { thought_level: 'medium' } },
    modelSelection: { provider: 'antigravity', instanceId: 'antigravity', model: 'gemini-4-hydrogen' } });
  expect(r.pool).toMatchObject({ lab: 'google', state: 'ok' });
  const held = (o) => bindPinned({ ...base, ...o });
  expect(held({ key: 'hydrogen', effort: 'medium', scope: 'axstack-author' })).toEqual({ action: 'held', reason: 'policy' });
  expect(held({ key: 'bogus', effort: 'high', scope: 'axstack-author' })).toEqual({ action: 'held', reason: 'policy' });
  expect(held({ key: 'neon', effort: 'medium', scope: 'race-author', catalogs: catalogs(['gemini-4-neon']) }))
    .toEqual({ action: 'held', reason: 'catalog' });
  const s = settings();
  s.providerInstances.extra = { driver: 'codex', enabled: true };
  expect(held({ key: 'astra', effort: 'medium', scope: 'axstack-author', settings: s }))
    .toEqual({ action: 'held', reason: 'instance' });
  // A blocked pool is returned for the caller to hold, never swapped for another model.
  expect(held({ key: 'opus', effort: 'high', scope: 'axstack-reviewer',
    pools: pools({ claude: { lab: 'claude', state: 'reserve' } }) })).toMatchObject({ model: 'claude-opus-5-5',
    pool: { state: 'reserve' } });
});

test('Helium requires medium thought level in every allowed seat', () => {
  for (const scope of ['proposal:scout', 'proposal:research', 'proposal:budget-research', 'race-author']) {
    ok(t('gemini-helium', 'thought_level', 'medium'), scope);
    no(t('gemini-helium', 'thought_level', 'high'), scope, /effort/);
    no(t('gemini-helium', 'effort', 'medium'), scope, /thought_level/);
    no(t('gemini-4-helium', 'thought_level', 'medium'), scope, /model/);
    const pin = { key: 'hydrogen', effort: 'medium', scope, pools: pools(), settings: settings() };
    expect(bindPinned({ ...pin, catalogs: catalogs() }).model).toBe('gemini-4-hydrogen');
    expect(bindPinned({ ...pin, catalogs: catalogs(['gemini-4-hydrogen']) }).reason).toBe('catalog');
  }
});
