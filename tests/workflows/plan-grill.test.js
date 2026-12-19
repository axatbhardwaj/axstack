import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires } from './prose-contract.js';

const plan = readFileSync(new URL('../../skills/axstack-plan/SKILL.md', import.meta.url), 'utf8');
const align = plan.split('## Intake')[1].split('## Decide')[0];

test('even a single ticket waits for an accepted gap', () => {
  checkRule(align, (text) => requires(text, /accepted gap/i, /before/i, /spec/i, /ticket/i, /handoff/i),
    'Require an accepted gap before any spec, ticket or handoff.', [[/before/i, 'after']]);
  expect(requires(align, /explicit acceptance/i, /exact readback/i, /reply/i)).toBe(true);
});

test('a driver wake cannot open a second question or acceptance prompt', () => {
  checkRule(align, (text) => requires(text, /one/i, /question/i, /acceptance prompt/i, /across/i, /wakes/i, /restarts/i),
    'Keep one question or acceptance prompt across wakes and restarts.', [[/one/i, 'two']]);
  expect(requires(align, /late/i, /deferred/i, /preserve/i, /active prompt/i)).toBe(true);
});

test('the parent budgets a complete panel even on retries', () => {
  expect(requires(align, /parent/i, /Council/, /alignment/i)).toBe(true);
  expect(requires(align, /12/, /attempt/i, /reserve/i, /remaining/i, /judges/i)).toBe(true);
  expect(requires(align, /changed packet/i, /invalidate/i, /judgments/i)).toBe(true);
});

const council = readFileSync(new URL('../../skills/axstack-council/SKILL.md', import.meta.url), 'utf8');

test('attempt 13 needs automatic pacing renewal and the same recovery rules', () => {
  expect(align).not.toMatch(/until Axat explicitly renews budget/i);
  expect(requires(align, /12/, /automatically/i, /renew/i, /pacing/i)).toBe(true);
  expect(requires(align, /Council/i, /recovery/i)).toBe(true);
  expect(requires(council, /count/i, /every attempt/i, /restarts/i)).toBe(true);
  expect(requires(council, /quota/i, /spend/i, /credentials/i, /consent/i)).toBe(true);
});

test('one truncated delivery leaves verified seats intact and a bounded retry', () => {
  expect(requires(council, /retain/i, /verified seats/i, /bindings/i)).toBe(true);
  checkRule(council, t => requires(t, /retry only/i, /missing/i, /once/i, /identical/i, /correct/i),
    'Retry only missing seats once on identical inputs after correcting delivery.', [[/only/i, 'all'], [/once/i, 'forever']]);
  expect(requires(council, /stop/i, /progress/i, /report/i, /resume/i)).toBe(true);
  expect(requires(council, /packet/i, /invalidate/i, /judgments/i)).toBe(true);
  expect(requires(council, /verify/i, /T3/i, /outputs/i, /judge/i)).toBe(true);
});
