import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { assessRoleReadiness } from '../../src/roles.js';
import { configuration, setup } from './dispatch-plan/fixtures.js';
import { checkRule, requires, sentences } from './prose-contract.js';

const read = (path) => readFileSync(`${import.meta.dir}/../../${path}`, 'utf8');
const preset = (name) => JSON.parse(read(`profiles/presets/${name}.json`));

test('mixed web pair resolves and reads back Sol high; single-provider absence stays in bounds', () => {
  const id = 'axstack-research-web-sol';
  for (const name of ['mixed', 'codex-only', 'claude-only']) {
    const data = preset(name);
    const role = data.roles.find((role) => role.id === id);
    expect(role, name).toBeDefined();
    expect(assessRoleReadiness(data.roles, name)).toEqual({ ready: true, gaps: [] });
    const f = setup(); f.roles.roles = [role];
    f.capabilities.providers[0].models.push({ id: 'gpt-6.2-sol', options: [
      { id: 'reasoningEffort', options: [{ id: 'high' }] },
    ] });
    if (name === 'mixed') {
      expect(role).toMatchObject({ provider: 'codex', modelClass: 'sol', thinkingOptionId: 'high' });
      const result = f.run(id, 'task');
      expect(result.status).toBe(0);
      expect(JSON.parse(result.output).target).toEqual({ providerInstanceId: 'codex', model: 'gpt-6.2-sol',
        options: [{ id: 'reasoningEffort', value: 'high' }] });
      const effective = configuration(); effective.thread.model = 'gpt-6.2-sol';
      expect(f.run(id, 'task', effective).status).toBe(0);
    } else {
      expect(role.provider).toBe(name === 'codex-only' ? 'codex' : 'claude');
      expect(role.model).toBeNull();
      expect(role.modelClass).toBeUndefined();
      expect(role.notes).toMatch(/intentional single-provider absence/i);
      expect(f.run(id, 'task').status).toBe(2);
    }
  }
});

test('web research names its mixed-only Sol second seat under the optional-seat policy', () => {
  const text = read('skills/axstack-research/SKILL.md').replace(/\s+/g, ' ');
  const concepts = [/`axstack-research-web`/, /second seat/i, /`axstack-research-web-sol`/, /Sol high in mixed only/i];
  for (const rewording of [
    '`axstack-research-web` reads web sources, with second seat `axstack-research-web-sol` (Sol high in mixed only).',
    'For web sources `axstack-research-web` is the base seat and `axstack-research-web-sol` is its second seat, Sol high in mixed only.',
  ]) checkRule(sentences(text).join('. '), (source) => requires(source, ...concepts), rewording,
    [[/Sol high in mixed only/i, 'Sol high in every preset']], concepts);
  const roster = read('skills/axstack/references/role-roster.md');
  const optional = roster.split('Optional seats:')[1]?.split('Always dispatch')[0];
  expect(optional).toContain('axstack-research-web-sol');
});
