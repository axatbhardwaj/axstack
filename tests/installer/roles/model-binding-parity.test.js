import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as installer from '../../../src/roles.js';
import * as packaged from '../../../skills/axstack/scripts/model-binding.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);

// The installer ships src/ without skills/, so src/roles.js mirrors the packaged binding helper.
test('src/roles.js stays self-contained with no skills import', () => {
  const source = readFileSync(`${root}/src/roles.js`, 'utf8');
  expect(source).not.toMatch(/from\s+['"][^'"]*\/skills\//);
  expect(source).not.toMatch(/import\(\s*['"][^'"]*\/skills\//);
  expect(installer).not.toHaveProperty('NEON_BINDING');
});

test('installer Antigravity bindings mirror the packaged helper', () => {
  expect(installer.ANTIGRAVITY_BINDINGS).toEqual(packaged.ANTIGRAVITY_BINDINGS);
  expect(installer.ANTIGRAVITY_CLAUDE_ROLE_IDS).toEqual(packaged.ANTIGRAVITY_CLAUDE_ROLE_IDS);
  expect(Object.isFrozen(installer.ANTIGRAVITY_BINDINGS)).toBe(true);
  expect(Object.isFrozen(installer.ANTIGRAVITY_CLAUDE_ROLE_IDS)).toBe(true);
});

test('installer model and role families match the packaged helper', () => {
  const models = [
    'gemini-4-neon', 'gemini-4-neon-high', 'gemini-pro-orchestrator-neon', 'claude-opus-5-5', 'claude-sonnet-5-5',
    'gpt-6.2-sol', 'gpt-6-luna', 'grok-5', 'unknown', '', null, undefined, 42,
  ];
  for (const model of models) {
    expect(installer.modelFamily(model), String(model)).toBe(packaged.modelFamily(model));
  }
  const classes = ['fable', 'opus', 'sonnet', 'haiku', 'astra', 'sol', 'luna', 'terra', 'antigravity', 'toString', undefined];
  const roles = [null, undefined, {}, ...classes.map((modelClass) => ({ modelClass })),
    ...models.map((model) => ({ model })), { model: 'gpt-6.2-sol', modelClass: 'opus' }, { model: 'unknown', modelClass: 'sol' }];
  for (const role of roles) {
    expect(installer.roleFamily(role), JSON.stringify(role)).toBe(packaged.roleFamily(role));
  }
  expect(installer.roleFamily({ provider: 'antigravity', model: 'claude-sonnet-5-5' })).toBe('claude');
  expect(installer.roleFamily({ provider: 'antigravity' })).toBeNull();
});
