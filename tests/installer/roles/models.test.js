import { expect, test } from 'bun:test';
import { COUNCIL_PHASE_MODELS, assertBundleRoles, assessRoleReadiness, deriveModelClass } from '../../../src/roles.js';

const role = (id, model = 'gpt-6.3-astra', overrides = {}) => ({
  id,
  name: id,
  provider: 'codex',
  model,
  thinkingOptionId: 'high',
  ...overrides,
});

test('model classes accept v2 Codex and Claude families and reject legacy or mismatched classes', () => {
  for (const [modelClass, id, provider, effort] of [
    ['astra', 'gpt-6.3-astra', 'codex', 'high'],
    ['sol', 'gpt-6.2-sol', 'codex', 'high'],
    ['fable', 'claude-fable-5-2', 'claude', 'high'],
    ['opus', 'claude-opus-5-6', 'claude', 'high'],
    ['haiku', 'claude-haiku-5-5', 'claude', 'medium'],
    ['luna', 'gpt-6-luna', 'codex', 'medium'],
    ['terra', 'gpt-6.1-terra', 'codex', 'medium'],
  ]) {
    expect(() => assertBundleRoles([role('axstack-driver', id, {
      provider, modelClass, thinkingOptionId: effort,
    })]), `${modelClass} ${id}`).not.toThrow();
  }
  for (const [modelClass, id, provider] of [
    ['sonnet', 'claude-sonnet-5-6', 'claude'],
    ['luna', 'claude-haiku-5-5', 'claude'],
    ['terra', 'gpt-6.3-astra', 'codex'],
  ]) {
    expect(() => assertBundleRoles([role('axstack-driver', id, { provider, modelClass })]), modelClass).toThrow();
  }
  for (const id of ['gpt-5.6-terra', 'gpt-5.5', 'gpt-reserve', 'gpt-6-sol-preview', 'xgpt-6-sol']) {
    expect(() => assertBundleRoles([role('axstack-driver', id, { modelClass: 'sol' })])).toThrow();
  }
});

test('deriveModelClass maps exact model families and rejects IDs outside them', () => {
  for (const [model, expected] of [
    ['gpt-6.3-astra', 'astra'],
    ['gpt-6.2-sol', 'sol'],
    ['claude-fable-5-2', 'fable'],
    ['claude-opus-5-6', 'opus'],
    ['claude-haiku-5-5', 'haiku'],
    ['claude-sonnet-5-6', 'sonnet'],
    ['gpt-6.1-luna', 'luna'],
    ['gpt-6.1-terra', 'terra'],
    ['gpt-5.5', null],
    ['gpt-reserve', null],
    ['gpt-sol', null],
    ['gpt-6..1-sol', null],
    ['gpt-6-sol-mini', null],
    ['xgpt-6-sol', null],
    ['claude-opus', null],
    ['claude-opusx-5', null],
    ['xclaude-opus-5', null],
    ['claude-terra-1', null],
  ]) {
    expect(deriveModelClass(model), model).toBe(expected);
  }
});

test('v2 bundle roles enforce effort ceiling, Haiku medium-only, Sonnet ban, and v2 role IDs', () => {
  const valid = [
    role('axstack-owner', 'gemini-4-neon', { provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'high' }),
    role('axstack-driver', 'gpt-6.3-astra', { modelClass: 'astra', modeId: 'full-access', thinkingOptionId: 'high' }),
    role('axstack-author', 'gpt-6.3-astra', { modelClass: 'astra', modeId: 'full-access', thinkingOptionId: 'high' }),
    role('axstack-reviewer', 'claude-opus-5-6', { provider: 'claude', modelClass: 'opus', modeId: 'bypassPermissions', thinkingOptionId: 'high' }),
    role('axstack-scout', 'gpt-6-luna', { provider: 'codex', modelClass: 'luna', modeId: 'full-access', thinkingOptionId: 'medium' }),
    role('axstack-verifier', 'gpt-6.3-astra', { modelClass: 'astra', modeId: 'full-access', thinkingOptionId: 'medium' }),
    role('axstack-sweeper', 'gemini-4-neon', { provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'medium' }),
  ];
  expect(() => assertBundleRoles(valid)).not.toThrow();
  expect(assessRoleReadiness(valid, 'mixed')).toEqual({ ready: true, gaps: [] });

  for (const [bad, pattern] of [
    [role('axstack-diligence', 'claude-opus-5-6', { provider: 'claude' }), /legacy|unknown|v2 role/i],
    [role('axstack-reviewer-primary', 'gpt-6.2-sol'), /legacy|unknown|v2 role/i],
    [role('axstack-escalate', 'claude-fable-5-2', { provider: 'claude' }), /legacy|unknown|v2 role/i],
    [role('axstack-author', 'claude-sonnet-5-6', { provider: 'claude' }), /sonnet/i],
    [role('axstack-author', 'gpt-6.3-astra', { thinkingOptionId: 'low' }), /effort|low/i],
    [role('axstack-author', 'gpt-6.3-astra', { thinkingOptionId: 'xhigh' }), /effort|xhigh/i],
    [role('axstack-author', 'claude-opus-5-6', { provider: 'claude', thinkingOptionId: 'max' }), /effort|max/i],
    [role('axstack-owner', 'gemini-4-neon', { provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'Ultrafast' }), /effort|thought_level|medium or high/i],
    [role('axstack-scout', 'claude-haiku-5-5', { provider: 'claude', modelClass: 'haiku', thinkingOptionId: 'high' }), /haiku|medium/i],
    [role('axstack-driver', null, { provider: 'claude', modelClass: 'sol' }), /class.*provider/i],
    [role('axstack-driver', 'gpt-6.3-astra', { modelClass: 'sol' }), /pin.*class/i],
    [role('axstack-driver', null, { modelClass: 'unknown' }), /modelClass/i],
    [role('axstack-driver', null, { modelClass: ['sol'] }), /modelClass/i],
    [{ id: 'axstack-driver', name: 'Driver', provider: 'codex' }, /model/i],
    [role('axstack-driver', 'gpt-6.3-astra', { failover: 'claude' }), /failover/i],
    [role('axstack-owner', 'claude-opus-5-6', { provider: 'antigravity', modeId: 'full-access', thinkingOptionId: 'high' }), /gemini-4-neon/],
  ]) {
    expect(() => assertBundleRoles([bad]), JSON.stringify(bad)).toThrow(pattern);
  }
});

test('axstack-council validates 3 blind high judges across distinct labs with no xhigh or max', () => {
  const council = {
    id: 'axstack-council',
    name: 'Axstack council',
    provider: 'claude',
    modelClass: 'fable',
    model: 'claude-fable-5-2',
    modeId: 'bypassPermissions',
    thinkingOptionId: 'high',
    council: {
      modes: ['judged'],
      phases: COUNCIL_PHASE_MODELS,
      judges: [
        { lab: 'claude', provider: 'claude', modelClass: 'fable', model: 'claude-fable-5-2', fallbackModel: 'claude-opus-5-6', modeId: 'bypassPermissions', thinkingOptionId: 'high' },
        { lab: 'google', provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: 'high' },
        { lab: 'openai', provider: 'codex', modelClass: 'astra', model: 'gpt-6.3-astra', modeId: 'full-access', thinkingOptionId: 'high' },
      ],
    },
  };
  expect(() => assertBundleRoles([council])).not.toThrow();
  expect(assessRoleReadiness([council], 'mixed')).toEqual({ ready: true, gaps: [] });

  expect(() => assertBundleRoles([{ ...role('axstack-author'), council: council.council }])).toThrow(/council/i);
  expect(() => assertBundleRoles([{ ...council, council: { ...council.council, judges: council.council.judges.slice(0, 2) } }])).toThrow(/3.*judge/i);
  expect(() => assertBundleRoles([{
    ...council,
    council: {
      ...council.council,
      judges: council.council.judges.map((s) => (s.lab === 'openai' ? { ...s, thinkingOptionId: 'xhigh' } : s)),
    },
  }])).toThrow(/high/i);
  expect(() => assertBundleRoles([{
    ...council,
    council: {
      ...council.council,
      judges: council.council.judges.map((s) => (s.lab === 'google' ? { ...s, provider: 'codex', model: 'gpt-6.2-sol' } : s)),
    },
  }])).toThrow(/council seat google requires one of: antigravity gemini-4-neon high/);
});
