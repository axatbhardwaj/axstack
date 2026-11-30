import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { makeTempDir } from '../temp-dir.js';

const root = `${import.meta.dir}/../..`;
const script = `${root}/skills/axstack/scripts/resolve-models.js`;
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
      model: 'gemini-4-neon', effortOption: { id: 'thought_level', value: effort },
      source: 'capabilities', path: result.path });
  });
}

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
