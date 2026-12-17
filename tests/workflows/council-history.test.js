import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { renderInstructionBlock } from '../../src/instructions.js';
import { checkRule, requires } from './prose-contract.js';

const read = path => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

for (const [source, text] of [
  ['routing block', renderInstructionBlock()],
  ['runtime', read('skills/axstack/references/t3-runtime.md')],
  ['dispatch help', read('skills/axstack/scripts/dispatch.js')],
  ['PR facts help', read('skills/axstack/scripts/pr-gate.js')],
  ['workflow guide', read('docs/workflows.md')],
]) {
  test(`${source} requires both halves of Council recovery in T3`, () => {
    const terms = [/three|3/i, /proposals/i, /judgments/i, /T3/i, /history|rounds/i, /verif|check/i];
    checkRule(text, clause => requires(clause, ...terms),
      'Check three proposals and three judgments against T3 history before recovery.',
      [[/judgments/i, 'votes']], terms);
  });
}

test('the owner checks the actual calls independently of the supplied records', () => {
  const terms = [/check|verif|match/i, /T3/i, /runs/i, /model/i, /effort/i, /brief/i, /packet/i];
  checkRule(read('skills/axstack-council/SKILL.md'), clause => requires(clause, ...terms),
    'Check the model, effort, brief and packet against the six T3 runs.',
    [[/T3/i, 'local']], terms);
});
