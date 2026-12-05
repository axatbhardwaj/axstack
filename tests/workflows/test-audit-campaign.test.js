import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires } from './prose-contract.js';
import { readSkillFile } from './skill-source.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => readSkillFile(`${root}/skills/${path}`, 'utf8')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ');

const improveRaw = readFileSync(`${root}/skills/axstack-improve/SKILL.md`, 'utf8');
const testValue = read('axstack/references/test-value.md');

test('axstack-improve links to the campaign reference for full-suite test pruning', () => {
  expect(improveRaw).toContain('../axstack/references/test-audit-campaign.md');
});

test('test-audit campaign reference enforces inventory, batched audit, over-cut review, mechanical edits, and production-diff audit', () => {
  const campaign = read('axstack/references/test-audit-campaign.md');
  const rules = [
    [
      'inventory and baseline timings',
      [/inventory|catalog/i, /static signals?/i, /baseline/i, /timings?/i, /before/i],
      'Inventory test files with static signals and baseline timings before cutting.',
      [/before/i, 'after'],
    ],
    [
      'parallel batched rubric audit',
      [/parallel/i, /batch/i, /rubric/i, /production bug/i],
      'Audit files in parallel batches against one rubric focused on realistic production bugs.',
      [/parallel/i, 'single unbatched'],
    ],
    [
      'multi-pass over-cut safety review',
      [/over-cut/i, /security|permission/i, /data[- ]loss|migration/i, /sole guards?|restore/i],
      'Run multi-pass over-cut reviews across security, permission, data-loss, and migration cuts to restore sole guards.',
      [/sole guards?|restore/i, 'discard'],
    ],
    [
      'CI bug-catch history check',
      [/CI/i, /flake|history|ledger/i, /bug/i, /restore|retain/i],
      'Check CI flake and bug history to restore tests that caught real code-fixed bugs.',
      [/restore|retain/i, 'delete'],
    ],
    [
      'mechanical AST edits',
      [/AST|mechanical/i, /describe path|title|occurrence/i],
      'Apply deletions mechanically with AST matching by describe path, title, and occurrence.',
      [/AST|mechanical/i, 'ad-hoc'],
    ],
    [
      'table-trim type rollback',
      [/revert|roll ?back/i, /table|\.each/i, /type/i],
      'Revert table or .each row trims that break type inference.',
      [/revert|roll ?back/i, 'ignore'],
    ],
    [
      'follow-on hygiene and non-test diff review',
      [/dead|unused/i, /exports?|dependencies/i, /non-test|production/i, /zero|no unintended/i, /behavior/i],
      'Clean unused test-only exports and dependencies, and review all non-test production edits to verify zero unintended behavior changes.',
      [/zero|no unintended/i, 'allow arbitrary'],
    ],
    [
      'before and after verification table',
      [/before/i, /after/i, /test counts?/i, /wall time|timings?/i, /same/i],
      'Verify with a before and after table of test counts and wall time on the same command.',
      [/same/i, 'different'],
    ],
  ];

  for (const [, concepts, rewording, inversion] of rules) {
    checkRule(campaign, (text) => requires(text, ...concepts), rewording, [inversion], concepts);
  }
});

test('test-value rubric covers redundant table rows, cosmetic edges, and CI bug history', () => {
  const rules = [
    [
      'redundant table rows and cosmetic edges',
      [/table|\.each/i, /cosmetic|copy/i],
      'Investigate redundant .each table rows and cosmetic or copy assertions.',
      [/cosmetic|copy/i, 'security'],
    ],
    [
      'CI bug history before deletion',
      [/CI/i, /history|flake|regression/i, /caught|bug/i],
      'Check CI history before deleting tests that caught real bugs.',
      [/before/i, 'never'],
    ],
  ];

  for (const [, concepts, rewording, inversion] of rules) {
    checkRule(testValue, (text) => requires(text, ...concepts), rewording, [inversion], concepts);
  }
});
