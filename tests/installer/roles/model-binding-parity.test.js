import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as installer from '../../../src/roles.js';
import * as packaged from '../../../skills/axstack/scripts/model-binding.js';
import { ROLES as QUOTA_ROLES } from '../../../skills/axstack/scripts/quota-pick.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);

// The installer ships src/ without skills/, so src/roles.js mirrors the packaged binding helper.
test('src/roles.js stays self-contained with no skills import', () => {
  const source = readFileSync(`${root}/src/roles.js`, 'utf8');
  expect(source).not.toMatch(/from\s+['"][^'"]*\/skills\//);
  expect(source).not.toMatch(/import\(\s*['"][^'"]*\/skills\//);
  expect(installer).not.toHaveProperty('NEON_BINDING');
});

test('installer v2 role IDs match quota-pick authority exactly', () => {
  expect(installer.V2_ROLE_IDS).toEqual(QUOTA_ROLES);
  expect(Object.isFrozen(installer.V2_ROLE_IDS)).toBe(true);
  expect(installer.QUOTA_ROLE_IDS).toEqual(QUOTA_ROLES.filter((id) => id !== 'axstack-council'));
  expect(installer.COUNCIL_ROLE_ID).toBe('axstack-council');
});

test('installer Antigravity and effort bindings mirror the packaged helper', () => {
  expect(installer.ANTIGRAVITY_BINDINGS).toEqual(packaged.ANTIGRAVITY_BINDINGS);
  expect(installer.ANTIGRAVITY_BINDINGS).toEqual({ 'gemini-4-neon': ['medium', 'high'] });
  expect(installer.ANTIGRAVITY_CLAUDE_ROLE_IDS).toEqual([]);
  expect(packaged.ANTIGRAVITY_CLAUDE_ROLE_IDS).toEqual([]);
  expect(installer.ALLOWED_EFFORTS).toEqual(packaged.ALLOWED_EFFORTS);
  expect(installer.HAIKU_EFFORTS).toEqual(packaged.HAIKU_EFFORTS);
  expect(Object.isFrozen(installer.ANTIGRAVITY_BINDINGS)).toBe(true);
  expect(Object.isFrozen(installer.ANTIGRAVITY_CLAUDE_ROLE_IDS)).toBe(true);
  expect(Object.isFrozen(installer.ALLOWED_EFFORTS)).toBe(true);
  expect(Object.isFrozen(installer.HAIKU_EFFORTS)).toBe(true);
});

test('packaged helper enforces high effort ceiling, Haiku medium-only, and Sonnet ban', () => {
  expect(packaged.allowedEfforts('gpt-6.3-astra')).toEqual(['medium', 'high']);
  expect(packaged.allowedEfforts('claude-opus-5-5')).toEqual(['medium', 'high']);
  expect(packaged.allowedEfforts('claude-fable-5-2')).toEqual(['medium', 'high']);
  expect(packaged.allowedEfforts('gemini-4-neon')).toEqual(['medium', 'high']);
  expect(packaged.allowedEfforts('claude-haiku-5-5')).toEqual(['medium']);
  expect(packaged.allowedEfforts('claude-sonnet-5-5')).toBeNull();
  for (const [model, effort] of [
    ['gpt-6.3-astra', 'high'],
    ['claude-opus-5-5', 'medium'],
    ['claude-haiku-5-5', 'medium'],
    ['gemini-4-neon', 'high'],
  ]) {
    expect(() => packaged.assertAllowedEffort(model, effort)).not.toThrow();
  }
  for (const [model, effort] of [
    ['gpt-6.3-astra', 'xhigh'],
    ['gpt-6.3-astra', 'low'],
    ['claude-opus-5-5', 'max'],
    ['gemini-4-neon', 'Ultrafast'],
    ['claude-haiku-5-5', 'high'],
    ['claude-sonnet-5-5', 'medium'],
    ['claude-sonnet-5-5', 'high'],
  ]) {
    expect(() => packaged.assertAllowedEffort(model, effort), `${model} ${effort}`).toThrow();
  }
});

test('installer model and role families match the packaged helper', () => {
  const models = [
    'gemini-4-neon', 'gemini-4-neon-high', 'gemini-pro-orchestrator-neon',
    'claude-opus-5-5', 'claude-fable-5-2', 'claude-haiku-5-5', 'claude-sonnet-5-5',
    'gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna', 'grok-5', 'unknown', '', null, undefined, 42,
  ];
  for (const model of models) {
    expect(installer.modelFamily(model), String(model)).toBe(packaged.modelFamily(model));
  }
  const classes = ['fable', 'opus', 'haiku', 'astra', 'sol', 'sonnet', 'luna', 'terra', 'antigravity', 'toString', undefined];
  const roles = [null, undefined, {}, ...classes.map((modelClass) => ({ modelClass })),
    ...models.map((model) => ({ model })), { model: 'gpt-6.2-sol', modelClass: 'opus' }, { model: 'unknown', modelClass: 'sol' }];
  for (const role of roles) {
    expect(installer.roleFamily(role), JSON.stringify(role)).toBe(packaged.roleFamily(role));
  }
  expect(installer.roleFamily({ provider: 'antigravity', model: 'gemini-4-neon' })).toBe('google');
  expect(installer.roleFamily({ provider: 'antigravity' })).toBeNull();
});
