import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, reasonOf, requires, sentences } from './prose-contract.js';

const pr = readFileSync(new URL('../../skills/axstack-implement/references/pr.md', import.meta.url), 'utf8');
const concepts = [/40\b/, /1,?500\b/, /lines/i, /split/i, /PRs?/, /stack\w*/i, /parent branch/i, /deliverable behaviou?r/i];
const accepts = text => requires(text, ...concepts);

test('oversized PRs split into a stack on parent branches by deliverable behavior with a reason', () => {
  checkRule(pr, accepts,
    'Past 40 commits or 1500 lines split the work into PRs stacked on a parent branch with one deliverable behavior each',
    [[/split/i, 'never split'], [/split/i, 'optionally split']], concepts);
  const reasons = sentences(pr).filter(accepts).flatMap(reasonOf);
  expect(reasons.some(why => /review/i.test(why) && /large|big|oversiz/i.test(why))).toBe(true);
});
