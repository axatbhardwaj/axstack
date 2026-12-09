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

// Scoped to one sentence: the placement, the choice of either form and the
// sentence's own reason must all hold in the same clause. The action is a concept
// pair, so a rewording with another verb, connective and rationale still passes.
test('the reason follows its rule in either marker form', () => {
  const forms = '`<rule>, because <reason>.` or `<rule>, so that <purpose>.`';
  const rule = [/\breasons?\b/i, /\bafter (?:the|its) rule\b/i];
  const why = [/\breader\b/i, /\brule first\b/i];
  const accepts = (text) => sentences(text).some((clause) => clause.includes(forms)
    && requires(clause, ...rule) && reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason))));
  const rewording = `Place each reason after its rule using ${forms}, because a reader should see the rule first.`;
  expect(sentences(agents())).not.toContain(rewording.replace(/\.$/, ''));
  checkRule(agents(), accepts, rewording,
    [[/after (?:the|its) rule/i, 'before the rule'], [/` or `/, '` and `']], [...rule, ...why]);
});
