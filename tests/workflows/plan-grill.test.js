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
