import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, reasonOf, requires, sentences } from './prose-contract.js';

// Declared instruction checks only: AGENTS.md states the rule-reason convention
// with a reason of its own, and the checks survive rewording.
const agents = () => readFileSync(`${import.meta.dir}/../../AGENTS.md`, 'utf8').replace(/\s+/g, ' ');
const withReason = (rule, why) => (text) => sentences(text).some((clause) => requires(clause, ...rule)
  && reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason))));

test('each new or rewritten rule states when it applies and why', () => {
  const rule = [/new or rewritten rules?/i, /when it applies/i, /\bwhy\b/i];
  const why = [/\b(?:judge|decide)\b/i, /\bcases?\b/i];
  checkRule(agents(), withReason(rule, why),
    'Every new or rewritten rule states when it applies and why, because an agent must decide cases the rule leaves unnamed.',
    [[/\bstates\b/i, 'need not state']], [...rule, ...why]);
});

test('a reason is kept free of commas because it ends at its first comma', () => {
  const rule = [/\breasons?\b/i, /free of commas|comma.free/i];
  const why = [/\bends\b/i, /first comma/i];
  checkRule(agents(), withReason(rule, why),
    'Write each reason comma-free, because the reason ends at the first comma.',
    [[/free of commas|comma.free/i, 'not free of commas']], [...rule, ...why]);
});

test('the reason follows its rule in one of the two marker forms', () => {
  const text = agents();
  expect(text).toContain('`<rule>, because <reason>.`');
  expect(text).toContain('`<rule>, so that <purpose>.`');
  const concepts = [/write the reason/i, /\bafter\b/i, /\brule\b/i];
  checkRule(text, (value) => requires(value, ...concepts),
    'Write the reason after the rule it explains.', [[/\bafter\b/i, 'before']], concepts);
});
