import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

test('review angle 2 checks concurrency and resilience lenses on stateful or async diffs', () => {
  const text = read('skills/axstack-review/references/review-candidate.md');
  const concepts = [
    /concurren\w*|locks?|queues?|shared state|async/i,
    /\b(?:check|evaluate|verify|inspect)\b/i,
    /liveness/i,
    /deadlock freedom/i,
    /linearizability/i,
    /graceful degradation/i,
  ];
  checkRule(
    text,
    (doc) => requires(doc, ...concepts),
    'For changes affecting locks, queues, shared state, or async workflows, inspect liveness, deadlock freedom, linearizability, and graceful degradation.',
    [
      [/\b(?:check|evaluate|verify|inspect)\b/i, 'skip checking'],
      [/liveness/i, 'skip liveness'],
    ],
    concepts,
  );
});

test('improve UI discovery evaluates perceived latency, optimistic UI rollback, graceful degradation, progressive disclosure, and information scent', () => {
  const text = read('skills/axstack-improve/SKILL.md');
  const concepts = [
    /\b(?:evaluate|assess|check|inspect)\b/i,
    /perceived latency/i,
    /optimistic UI/i,
    /rollback|reconcil/i,
    /graceful degradation/i,
    /progressive disclosure/i,
    /information scent/i,
  ];
  checkRule(
    text,
    (doc) => requires(doc, ...concepts),
    'For interactive screens, assess perceived latency, optimistic UI reconciliation, graceful degradation, progressive disclosure, and information scent.',
    [
      [/\b(?:evaluate|assess|check|inspect)\b/i, 'avoid assessing'],
      [/perceived latency/i, 'never perceived latency'],
    ],
    concepts,
  );
});

test('UI verification checks perceived latency, optimistic UI rollback, graceful degradation, progressive disclosure, and information scent on async flows', () => {
  const text = read('skills/axstack/references/ui-verification.md');
  const concepts = [
    /async|external dependencies/i,
    /\b(?:verify|check|confirm|inspect)\b/i,
    /perceived latency/i,
    /optimistic UI/i,
    /rollback|reconcil/i,
    /graceful degradation/i,
    /progressive disclosure/i,
    /information scent/i,
  ];
  checkRule(
    text,
    (doc) => requires(doc, ...concepts),
    'For interactive flows using async state or external dependencies, inspect perceived latency feedback, optimistic UI reconciliation, graceful degradation, progressive disclosure, and information scent.',
    [
      [/\b(?:verify|check|confirm|inspect)\b/i, 'skip verifying'],
      [/information scent/i, 'skip information scent'],
    ],
    concepts,
  );
});
