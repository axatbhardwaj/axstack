import { expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import {
  ANTIGRAVITY_BINDINGS,
  ANTIGRAVITY_CLAUDE_ROLE_IDS,
  antigravityEfforts,
  modelFamily,
  roleFamily,
} from '../../skills/axstack/scripts/model-binding.js';

const root = `${import.meta.dir}/../..`;
const bindingScript = `${root}/skills/axstack/scripts/model-binding.js`;

test('model-binding exports frozen Antigravity pins, efforts, and Claude role allowlist', () => {
  expect(Object.isFrozen(ANTIGRAVITY_BINDINGS)).toBe(true);
  expect(Object.isFrozen(ANTIGRAVITY_CLAUDE_ROLE_IDS)).toBe(true);
  for (const efforts of Object.values(ANTIGRAVITY_BINDINGS)) {
    expect(Object.isFrozen(efforts)).toBe(true);
  }
  expect(antigravityEfforts('gemini-4-neon')).toEqual(['medium', 'high']);
  expect(() => { ANTIGRAVITY_BINDINGS['claude-haiku-5-5'] = ['high']; }).toThrow(TypeError);
  expect(() => { ANTIGRAVITY_BINDINGS['gemini-4-neon'].push('low'); }).toThrow(TypeError);
  expect(() => { ANTIGRAVITY_CLAUDE_ROLE_IDS.push('axstack-author'); }).toThrow(TypeError);
  for (const model of ['claude-haiku-5-5', 'claude-fable-5-2', 'gemini-pro-orchestrator-neon', 'toString', '', null]) {
    expect(antigravityEfforts(model)).toBeNull();
  }
});

test('model-binding stays self-contained with no retired Gemini pins', () => {
  const source = readFileSync(bindingScript, 'utf8');
  expect(source).not.toMatch(/^\s*import\b|\bimport\(|\brequire\(/m);
  expect(source).not.toMatch(/\bgemini\b(?!-4-neon\b)/);
});

test.each([
  ['gemini-4-neon', 'google'],
  ['claude-opus-5-5', 'claude'],
  ['claude-haiku-5-5', 'claude'],
  ['gpt-6.2-sol', 'codex'],
  ['grok-4.7', 'grok'],
  ['gemini-4.1-neon', null],
  ['gemini-4-neon-preview', null],
  ['xgrok-4.7', null],
  ['codex-auto-review', null],
  ['', null],
  [null, null],
  [undefined, null],
  [42, null],
])('modelFamily(%j) is %j', (model, family) => {
  expect(modelFamily(model)).toBe(family);
});

test.each([
  [{ provider: 'antigravity', model: 'claude-opus-5-5' }, 'claude'],
  [{ provider: 'antigravity', model: 'gemini-4-neon' }, 'google'],
  [{ provider: 'antigravity' }, null],
  [{ provider: 'codex', modelClass: 'sol' }, 'codex'],
  [{ provider: 'claude', model: null, modelClass: 'fable' }, 'claude'],
  [{ model: 'gpt-6.2-sol', modelClass: 'opus' }, 'codex'],
  ...['fable', 'opus', 'sonnet', 'haiku'].map((modelClass) => [{ modelClass }, 'claude']),
  ...['astra', 'sol', 'luna', 'terra'].map((modelClass) => [{ modelClass }, 'codex']),
  [{ modelClass: 'neon' }, null],
  [{ modelClass: 'toString' }, null],
  [{}, null],
  [null, null],
  [undefined, null],
])('roleFamily(%j) is %j', (role, family) => {
  expect(roleFamily(role)).toBe(family);
});

test('roleFamily never reports the antigravity provider as a family for any shipped preset role', () => {
  const presetsDir = `${root}/profiles/presets`;
  const files = existsSync(presetsDir)
    ? readdirSync(presetsDir).filter((name) => name.endsWith('.json')).map((name) => `${presetsDir}/${name}`)
    : [];
  const topRoles = `${root}/profiles/roles.json`;
  if (existsSync(topRoles)) files.push(topRoles);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const { roles } = JSON.parse(readFileSync(file, 'utf8'));
    for (const role of roles) expect(['claude', 'codex', 'google', 'grok', null], role.id).toContain(roleFamily(role));
  }
});
