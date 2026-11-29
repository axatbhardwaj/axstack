// Public caller docs describe the deployed #770 mixed roster; Grok appears only as legacy.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sentences } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const DOCS = ['README.md', 'docs/concepts.md', 'docs/installation.md', 'docs/workflows.md'];
// Grok as an install harness (skill directory) is outside the seat retirement.
const legacyOnly = /legacy|retired|pre-v?0\.90|before v?0\.90|original run|pinned|skills-dir|explicit-path/i;

test.each(DOCS)('%s names Grok only as a retired or pinned legacy seat', (path) => {
  const active = sentences(read(path)).filter((s) => /grok|axstack-research-x\b/i.test(s) && !legacyOnly.test(s));
  expect(active).toEqual([]);
});

test('workflow docs name Opus high as the mixed author and the Neon seats', () => {
  const workflows = read('docs/workflows.md');
  expect(workflows).toMatch(/^\| `mixed` \| Opus high \|/m);
  for (const id of ['axstack-arena-candidate-opus', 'axstack-arena-candidate-neon', 'axstack-planner-opus',
    'axstack-research-code-neon', 'axstack-research-web-neon', 'axstack-explore-codebase-neon']) {
    expect(workflows, id).toContain(`\`${id}\``);
  }
  expect(workflows).toMatch(/-high` variants?/);
});

test('concepts bind Neon to the exact Antigravity model', () => {
  expect(read('docs/concepts.md')).toMatch(/`antigravity`[^.]*`gemini-4-neon`[^.]*`thought_level`/);
});
