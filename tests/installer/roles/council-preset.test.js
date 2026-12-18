import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as roles from '../../../src/roles.js';
import * as packaged from '../../../skills/axstack/scripts/model-binding.js';
import { COUNCIL_PHASES, JUDGES, MODEL_IDS } from '../../../skills/axstack/scripts/quota-pick.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);
const preset = () => JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
const byId = (id) => preset().find((r) => r.id === id);
const role = (id, model, overrides = {}) => ({ id, name: id, provider: 'codex', model, thinkingOptionId: 'medium', ...overrides });
// The exact allow-list gap of a role, so that a scoped model holds wherever it is not listed.
const bindingGap = (id, gaps) => gaps.some((gap) => gap.startsWith(`${id} requires a supported binding: `));

test('the shipped Council role is always judged with three high judges and the picker phase table', () => {
  const { council } = byId('axstack-council');
  expect(council.modes).toEqual(['judged']);
  expect(council).not.toHaveProperty('seats');
  expect(council.judges.map((s) => [s.lab, s.model, s.thinkingOptionId])).toEqual([
    ['claude', MODEL_IDS[JUDGES.claude], 'high'], ['google', MODEL_IDS[JUDGES.google], 'high'],
    ['openai', MODEL_IDS[JUDGES.openai], 'high']]);
  expect(council.judges[0].fallbackModel).toBe('claude-opus-5-5');
  const picker = Object.fromEntries(Object.entries(COUNCIL_PHASES).map(([phase, { effort, seats }]) => [phase,
    { effort, models: Object.fromEntries(Object.entries(seats).map(([lab, key]) => [lab, MODEL_IDS[key]])) }]));
  expect(council.phases).toEqual(picker);
  expect(roles.COUNCIL_PHASE_MODELS).toEqual(picker);
});

test('preset validation rejects unjudged modes, legacy seats and drifted phases', () => {
  const good = byId('axstack-council');
  const bad = (council) => () => roles.assertBundleRoles([{ ...good, council: { ...good.council, ...council } }]);
  expect(() => roles.assertBundleRoles([good])).not.toThrow();
  expect(bad({ modes: ['fast-council'] })).toThrow(/judged/);
  expect(bad({ modes: ['judged', 'arena-judge'] })).toThrow(/judged/);
  expect(bad({ judges: good.council.judges.slice(0, 2) })).toThrow(/3 blind high judges/);
  expect(bad({ judges: undefined, seats: good.council.judges })).toThrow(/3 blind high judges/);
  const phases = structuredClone(good.council.phases);
  phases.spec.models.claude = 'claude-sonnet-5-5';
  expect(bad({ phases })).toThrow(/phase table/);
  const medium = structuredClone(good.council.phases);
  medium.recovery.effort = 'medium';
  expect(bad({ phases: medium })).toThrow(/phase table/);
  expect(bad({ phases: undefined })).toThrow(/phase table/);
});

test('readiness pins the scout role to Codex Luna medium as the scouting panel seat', () => {
  expect(byId('axstack-scout')).toMatchObject({ provider: 'codex', modelClass: 'luna', model: 'gpt-6-luna',
    thinkingOptionId: 'medium' });
  const luna = role('axstack-scout', 'gpt-6-luna', { modelClass: 'luna', modeId: 'full-access' });
  expect(roles.assessRoleReadiness([luna], 'mixed')).toEqual({ ready: true, gaps: [] });
  const astra = role('axstack-scout', 'gpt-6.3-astra', { modelClass: 'astra', modeId: 'full-access' });
  expect(roles.assessRoleReadiness([astra], 'mixed').gaps)
    .toContain('axstack-scout requires a supported binding: codex gpt-6-luna medium');
});

test('readiness keeps scoped models in their designated roles', () => {
  const cases = [
    ['luna', 'gpt-6-luna', 'codex', 'axstack-scout'],
    ['terra', 'gpt-6.1-terra', 'codex', null],
    ['haiku', 'claude-haiku-5-5', 'claude', 'axstack-sweeper'],
  ];
  for (const [modelClass, model, provider, allowed] of cases) {
    for (const id of roles.V2_ROLE_IDS.filter((x) => x !== allowed && x !== 'axstack-council')) {
      const gaps = roles.assessRoleReadiness([role(id, model, { provider, modelClass })], 'mixed').gaps;
      expect(bindingGap(id, gaps), `${model} ${id}`).toBe(true);
    }
  }
  const sweeper = role('axstack-sweeper', 'claude-haiku-5-5', { provider: 'claude', modelClass: 'haiku' });
  expect(roles.assessRoleReadiness([sweeper], 'mixed')).toEqual({ ready: true, gaps: [] });
  for (const model of ['gemini-helium', 'gemini-4-hydrogen', 'gemini-4-helium']) {
    for (const id of roles.QUOTA_ROLE_IDS) {
      const pin = role(id, model, { provider: 'antigravity', modeId: 'full-access' });
      expect(() => roles.assertBundleRoles([pin])).toThrow(/exact pin/);
    }
  }
});

test('new discovery proposals use Helium medium and retain exact Hydrogen pins', () => {
  const council = byId('axstack-council');
  for (const name of ['scout', 'research', 'budget-research']) {
    const phase = council.council.phases[name];
    expect(phase).toMatchObject({ effort: 'medium', models: { google: 'gemini-helium' } });
    phase.models.google = 'gemini-4-helium';
    expect(() => roles.assertBundleRoles([council])).toThrow(/phase table/);
    phase.models.google = 'gemini-4-hydrogen';
    expect(roles.assessRoleReadiness([council], 'mixed').ready).toBe(true);
  }
  council.council.phases.spec.models.google = 'gemini-4-hydrogen';
  expect(() => roles.assertBundleRoles([council])).toThrow(/phase table/);
});

test('both binding helpers recognize scoped models and restrict Helium to medium', () => {
  for (const helper of [roles, packaged]) {
    expect(helper.allowedEfforts('gemini-helium')).toEqual(['medium']);
    expect(helper.modelFamily('gemini-helium')).toBe('google');
    expect(helper.modelFamily('gemini-4-helium')).toBeNull();
    expect(helper.allowedEfforts('gemini-4-helium')).toBeNull();
    expect(['gemini-4-hydrogen', 'gpt-6-luna', 'gpt-6.1-terra'].map(helper.modelFamily)).toEqual(['google', 'codex', 'codex']);
    expect(['luna', 'terra'].map((modelClass) => helper.roleFamily({ modelClass }))).toEqual(['codex', 'codex']);
  }
});

test('judged presets accept reordered phase keys and reject leftover legacy seats', () => {
  const role = byId('axstack-council');
  role.council.phases = Object.fromEntries(Object.entries(role.council.phases).reverse());
  expect(roles.assessRoleReadiness([role], 'mixed').ready).toBe(true);
  role.council.seats = role.council.judges;
  expect(roles.assessRoleReadiness([role], 'mixed').ready).toBe(false);
});
