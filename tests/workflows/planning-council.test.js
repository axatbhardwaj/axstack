import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

const read = (path) => readFileSync(new URL(`../../skills/${path}`, import.meta.url), 'utf8');
const plan = read('axstack-plan/SKILL.md');
const council = read('axstack-council/SKILL.md');
const routing = read('axstack/references/routing.md');
const runtime = read('axstack/references/t3-runtime.md');

function rule(text, concepts, rewording, inversion) {
  checkRule(text, (t) => requires(t, ...concepts), rewording, [inversion], concepts);
}

test('substantive planning goes to Council by default without an automatic launch', () => {
  rule(plan, [/substantive/i, /scope/i, /design/i, /spec/i, /ticket/i, /Council/i, /default/i],
    'By default send substantive scope, design, spec and ticket work to Council.', [/default/i, 'request']);
  const routed = sentences(plan).filter((s) => requires(s, /Council/i, /default/i));
  expect(routed.length).toBeGreaterThan(0);
  for (const s of routed) expect(s).not.toMatch(/automatic/i);
});

test('a missing Council seat holds instead of a sole planner', () => {
  expect(prohibits(plan, /never/i, /plan/i, /alone|sole|single/i)).toBe(true);
  expect(requires(council, /hold/i, /missing/i, /seat/i)).toBe(true);
});

test('already defined tasks go straight to work without another planning round', () => {
  // The routing table has no sentence ends, so that only the paragraph after it is read as rules.
  const direct = routing.split(/\n\s*\n/).find((p) => p.startsWith('Use the request'));
  rule(direct, [/directly/i, /bounded change/i, /acceptance checks/i],
    'Use the chosen issue directly for a bounded change with acceptance checks.', [/directly/i, 'after planning']);
});

test('Council names planning while judging stays on request', () => {
  expect(council).toMatch(/^description: Use for substantive planning, /m);
  expect(requires(council, /--judge/i, /only/i, /request/i)).toBe(true);
});

test('runtime guidance passes stated purposes to dispatch and plans with --council', () => {
  expect(runtime).toContain('axstack dispatch --role axstack-author --purpose performance --capabilities "$CAPS" --json');
  rule(runtime, [/--purpose performance/, /investigation/, /peer/, /driver or author/i, /reviewer/i],
    'Add --purpose performance to a driver or author, investigation likewise and peer to a reviewer.', [/peer/, 'planning']);
  expect(requires(runtime, /planning/i, /--council/)).toBe(true);
  expect(runtime).not.toMatch(/--purpose planning/);
});
