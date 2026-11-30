import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { ANTIGRAVITY_BINDINGS, ANTIGRAVITY_CLAUDE_ROLE_IDS, antigravityEfforts, modelFamily, roleFamily }
  from '../../skills/axstack/scripts/model-binding.js';
import { makeTempDir } from '../temp-dir.js';

const root = `${import.meta.dir}/../..`;
const script = `${root}/skills/axstack/scripts/resolve-models.js`;
const bindingScript = `${root}/skills/axstack/scripts/model-binding.js`;
const dispatchScript = `${root}/skills/axstack/scripts/dispatch-plan.js`;
const base = JSON.parse(readFileSync(`${import.meta.dir}/fixtures/t3-capabilities.json`, 'utf8'));
// Plain Neon exposes thought_level values; Orchestrator (Neon) is a separate ineligible model ID.
const antigravity = () => ({
  providerInstanceId: 'antigravity', driverKind: 'antigravity', displayName: 'Antigravity',
  models: [
    { id: 'gemini-4-neon', label: 'Gemini 4 Neon',
      options: [{ id: 'thought_level', values: ['low', 'medium', 'high', 'xhigh'], default: 'high' }] },
    { id: 'gemini-pro-orchestrator-neon', label: 'Orchestrator (Neon)' },
  ],
});
const catalog = () => ({ providers: [...structuredClone(base.providers), antigravity()] });

function resolve(data, args, effort) {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/axstack-neon-capabilities-`);
  const path = `${dir}/capabilities.json`;
  writeFileSync(path, JSON.stringify(data));
  const result = Bun.spawnSync(['bun', script, '--provider', 'antigravity', '--capabilities', path,
    '--effort', effort, ...args], { stdout: 'pipe', stderr: 'pipe' });
  return { status: result.exitCode, output: result.stdout.toString(), error: result.stderr.toString(), path };
}

function held(result, reason) {
  expect(result.status).toBe(1);
  expect(result.output).toBe('');
  expect(result.error).toMatch(/hold/i);
  expect(result.error).toMatch(reason);
}

for (const effort of ['medium', 'high']) {
  test(`Antigravity binds the exact plain Neon pin at thought_level ${effort}`, () => {
    const result = resolve(catalog(), ['--model', 'gemini-4-neon'], effort);
    expect(result.status).toBe(0);
    expect(JSON.parse(result.output)).toEqual({ provider: 'antigravity', providerInstanceId: 'antigravity',
      model: 'gemini-4-neon', family: 'google', effortOption: { id: 'thought_level', value: effort },
      source: 'capabilities', path: result.path });
  });
}

// Subset of the live io orchestrator_capabilities() capture (sha256 cf7acb45...);
// the antigravity provider is verbatim, including its Claude models and runtime modes.
const effort = (id, values, extra = {}) => ({ id, values, ...extra });
const ioCatalog = () => ({
  inheritedProviderInstanceId: 'antigravity', inheritedModel: 'gemini-4-neon', runtimeMode: 'full-access',
  providers: [
    { providerInstanceId: 'codex', driverKind: 'codex', displayName: 'Codex Pool', models: [
      { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol', options: [
        effort('reasoningEffort', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'], { default: 'low' }),
        effort('serviceTier', ['default', 'priority'], { default: 'default' })] }],
    canRunChildTask: true, canRunCrossProviderChildTask: true, constraints: [] },
    { providerInstanceId: 'claudeAgent', driverKind: 'claudeAgent', displayName: 'Claude Pool', models: [
      'claude-opus-5-5', 'claude-sonnet-5-5'].map((id) => ({ id, options: [
      effort('effort', ['low', 'medium', 'high', 'xhigh', 'max', 'ultrathink'], { default: 'medium' }),
      effort('ultracode', [false, true])] })),
    omittedModels: 1, canRunChildTask: true, canRunCrossProviderChildTask: true, constraints: [] },
    { providerInstanceId: 'cursor', driverKind: 'cursor', models: [], canRunChildTask: false,
      constraints: ['Provider instance is disabled.'] },
    { providerInstanceId: 'antigravity', driverKind: 'antigravity', displayName: 'Antigravity', models: [
      { id: 'gemini-4-neon', label: 'Gemini 4 Neon',
        options: [effort('thought_level', ['low', 'medium', 'high', 'xhigh'], { default: 'high' })] },
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5',
        options: [effort('thought_level', ['low', 'medium', 'high'], { default: 'medium' })] },
      { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5',
        options: [effort('thought_level', ['low', 'medium', 'high'], { default: 'medium' })] }],
    runtimeModes: ['approval-required', 'auto-accept-edits', 'auto', 'full-access'],
    canRunChildTask: true, canRunCrossProviderChildTask: true, constraints: [] },
  ],
});
const matrix = [['gemini-4-neon', ['medium', 'high'], 'google'],
  ['claude-sonnet-5-5', ['low', 'medium', 'high'], 'claude'], ['claude-opus-5-5', ['low', 'medium', 'high'], 'claude']];

test('model-binding exports the exact frozen Antigravity pins, efforts and Claude role allowlist', () => {
  expect(ANTIGRAVITY_BINDINGS).toEqual(Object.fromEntries(matrix.map(([model, efforts]) => [model, efforts])));
  expect(ANTIGRAVITY_CLAUDE_ROLE_IDS).toEqual(['axstack-research-requirements', 'axstack-research-code',
    'axstack-research-web', 'axstack-explainer']);
  for (const value of [ANTIGRAVITY_BINDINGS, ANTIGRAVITY_CLAUDE_ROLE_IDS, ...Object.values(ANTIGRAVITY_BINDINGS)]) {
    expect(Object.isFrozen(value)).toBe(true);
  }
  expect(() => { ANTIGRAVITY_BINDINGS['claude-haiku-5-5'] = ['high']; }).toThrow(TypeError);
  expect(() => { ANTIGRAVITY_BINDINGS['gemini-4-neon'].push('low'); }).toThrow(TypeError);
  expect(() => { ANTIGRAVITY_CLAUDE_ROLE_IDS.push('axstack-author'); }).toThrow(TypeError);
  for (const [model, efforts] of matrix) expect(antigravityEfforts(model)).toEqual(efforts);
  for (const model of ['claude-haiku-5-5', 'claude-fable-5-2', 'gemini-pro-orchestrator-neon', 'toString', '', null]) {
    expect(antigravityEfforts(model)).toBeNull();
  }
});

test('model-binding stays self-contained and resolve-models imports it', () => {
  const source = readFileSync(bindingScript, 'utf8');
  expect(source).not.toMatch(/^\s*import\b|\bimport\(|\brequire\(/m);
  expect(source).not.toMatch(/\bgemini\b(?!-4-neon\b)/);
  expect(readFileSync(script, 'utf8')).toMatch(/^import \{[^}]+\} from '\.\/model-binding\.js';$/m);
});

test.each([
  ['gemini-4-neon', 'google'], ['claude-opus-5-5', 'claude'], ['claude-haiku-5-5', 'claude'],
  ['gpt-6.2-sol', 'codex'], ['grok-4.7', 'grok'], ['gemini-4.1-neon', null], ['gemini-4-neon-preview', null],
  ['xgrok-4.7', null], ['codex-auto-review', null], ['', null], [null, null], [undefined, null], [42, null],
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
  [{ modelClass: 'neon' }, null], [{ modelClass: 'toString' }, null], [{}, null], [null, null], [undefined, null],
])('roleFamily(%j) is %j', (role, family) => {
  expect(roleFamily(role)).toBe(family);
});

test('roleFamily never reports the antigravity provider as a family for any shipped preset role', () => {
  for (const preset of ['mixed', 'codex-only', 'claude-only']) {
    const { roles } = JSON.parse(readFileSync(`${root}/profiles/presets/${preset}.json`, 'utf8'));
    for (const role of roles) expect(['claude', 'codex', 'google', 'grok', null], role.id).toContain(roleFamily(role));
  }
});

for (const [model, efforts, family] of matrix) {
  test(`io capabilities bind Antigravity ${model} at ${efforts.join('|')} with family ${family}`, () => {
    for (const level of efforts) {
      const result = resolve(ioCatalog(), ['--model', model], level);
      expect(result.status, result.error).toBe(0);
      expect(JSON.parse(result.output)).toEqual({ provider: 'antigravity', providerInstanceId: 'antigravity',
        model, family, effortOption: { id: 'thought_level', value: level }, source: 'capabilities', path: result.path });
    }
    for (const level of ['low', 'medium', 'high', 'xhigh', 'max'].filter((value) => !efforts.includes(value))) {
      held(resolve(ioCatalog(), ['--model', model], level), new RegExp(`unsupported effort ${level}`));
    }
  });
}

test('Antigravity Claude pins reject efforts outside the allowlist even when advertised', () => {
  const data = ioCatalog();
  for (const model of data.providers.at(-1).models) model.options[0].values = ['low', 'medium', 'high', 'xhigh', 'max'];
  for (const model of ['claude-opus-5-5', 'claude-sonnet-5-5']) {
    for (const level of ['xhigh', 'max']) held(resolve(data, ['--model', model], level), /unsupported effort/);
  }
  held(resolve(data, ['--model', 'gemini-4-neon'], 'low'), /unsupported effort/);
});

test('Antigravity rejects unpinned Claude models and any class, even with an allowed pin', () => {
  const data = ioCatalog();
  data.providers.at(-1).models.push(...['claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-6'].map((id) => ({
    id, options: [{ id: 'thought_level', values: ['low', 'medium', 'high'] }] })));
  for (const model of ['claude-haiku-5-5', 'claude-fable-5-2', 'claude-opus-5-6', 'null']) {
    held(resolve(data, ['--model', model], 'high'), /antigravity.*gemini-4-neon/);
  }
  for (const args of [['--class', 'opus'], ['--class', 'opus', '--model', 'claude-opus-5-5'],
    ['--class', 'sonnet', '--model', 'claude-sonnet-5-5']]) {
    held(resolve(data, args, 'high'), /antigravity.*gemini-4-neon.*class/);
  }
});

test.each(['gemini-4-neon', 'claude-sonnet-5-5'])('Antigravity holds a duplicate %s in the resolved instance', (model) => {
  const data = ioCatalog();
  const instance = data.providers.at(-1);
  instance.models.push(structuredClone(instance.models.find(({ id }) => id === model)));
  held(resolve(data, ['--model', model], 'high'), new RegExp(`duplicate model ${model} in provider instance antigravity`));
});

test('Antigravity rejects advertised thought levels outside medium and high', () => {
  for (const effort of ['low', 'xhigh', 'max']) {
    held(resolve(catalog(), ['--model', 'gemini-4-neon'], effort), /unsupported effort/i);
  }
});

test('Antigravity rejects every Google binding except plain gemini-4-neon', () => {
  const data = catalog();
  data.providers.at(-1).models.push({ id: 'gemini-4.1-neon',
    options: [{ id: 'thought_level', values: ['medium', 'high'] }] });
  for (const model of ['gemini-pro-orchestrator-neon', 'gemini-4.1-neon', 'missing']) {
    held(resolve(data, ['--model', model], 'high'), /antigravity.*gemini-4-neon/i);
  }
  held(resolve(data, ['--model', 'null'], 'high'), /antigravity.*gemini-4-neon/i);
  held(resolve(data, ['--class', 'neon'], 'high'), /antigravity.*gemini-4-neon/i);
  held(resolve(data, ['--class', 'neon', '--model', 'gemini-4-neon'], 'high'), /class/i);
});

test('Antigravity holds without substitution when the catalog cannot serve the exact binding', () => {
  const missing = catalog();
  missing.providers.at(-1).models = missing.providers.at(-1).models.slice(1);
  held(resolve(missing, ['--model', 'gemini-4-neon'], 'high'), /missing requested model gemini-4-neon/);
  const noMedium = catalog();
  noMedium.providers.at(-1).models[0].options[0].values = ['high'];
  held(resolve(noMedium, ['--model', 'gemini-4-neon'], 'medium'), /unsupported effort medium/);
  const renamed = catalog();
  renamed.providers.at(-1).models[0].options[0].id = 'reasoningEffort';
  held(resolve(renamed, ['--model', 'gemini-4-neon'], 'high'), /unsupported effort/);
  held(resolve(catalog(), ['--model', 'gemini-4-neon', '--exclude', 'gemini-4-neon'], 'high'),
    /missing requested model/);
  const absent = { providers: structuredClone(base.providers) };
  held(resolve(absent, ['--model', 'gemini-4-neon'], 'high'), /provider instance antigravity/);
});

test('dispatch-plan emits a T3 task payload for a Neon role from saved capabilities', () => {
  const dir = makeTempDir(`${process.env.TMPDIR ?? '/tmp'}/axstack-neon-dispatch-`);
  const rolesPath = `${dir}/roles.json`;
  const capsPath = `${dir}/capabilities.json`;
  writeFileSync(rolesPath, JSON.stringify({
    version: 1,
    roles: [{ id: 'axstack-research-web-neon', provider: 'antigravity', model: 'gemini-4-neon',
      modeId: 'full-access', thinkingOptionId: 'medium' }],
  }));
  writeFileSync(capsPath, JSON.stringify(catalog()));
  const planned = Bun.spawnSync(['bun', dispatchScript, '--role', 'axstack-research-web-neon',
    '--roles', rolesPath, '--capabilities', capsPath, '--kind', 'task'], { stdout: 'pipe', stderr: 'pipe' });
  expect(planned.exitCode).toBe(0);
  expect(JSON.parse(planned.stdout.toString())).toMatchObject({
    target: { providerInstanceId: 'antigravity', model: 'gemini-4-neon',
      options: [{ id: 'thought_level', value: 'medium' }] },
    runtimeMode: 'full-access',
  });
});
