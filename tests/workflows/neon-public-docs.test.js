// Public caller docs describe the deployed #770 mixed roster; Grok appears only as legacy.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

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

// Repository verification recipes must exercise the new cross-package fixtures, not mis-test the roles.
const recipe = (name) => read(`.agents/skills/verify-axstack/features/${name}.md`);
test('install recipe runs upgrade/rollback acceptance and refuses its history skip', () => {
  const install = recipe('install');
  expect(install).toContain('tests/installer/neon-upgrade-rollback.test.js');
  expect(install).toMatch(/grep[^\n]*neon-upgrade-rollback: skipped/);
});

test('dispatch recipe covers Antigravity and legacy-only Grok dispatch', () => {
  const dispatch = recipe('dispatch');
  for (const path of ['tests/workflows/legacy-local-dispatch.test.js', 'tests/workflows/fleet-scope-legacy.test.js']) {
    expect(dispatch, path).toContain(path);
  }
  expect(dispatch).not.toMatch(/accepts only Codex, Claude and Grok/);
  const active = sentences(dispatch).filter((s) => /grok/i.test(s) && !legacyOnly.test(s));
  expect(active).toEqual([]);
});

test.each(['docs/workflows.md', 'docs/installation.md'])('%s explains the held mixed intake driver choice', (path) => {
  const text = read(path).replace(/\s+/g, ' ');
  expect(text).toContain('fleet-dispatch.md#mixed-driver-selection');
  expect(text).toMatch(/Neon Medium[^.]*both[^.]*at least 50%[^.]*otherwise[^.]*Opus High/i);
  expect(text).toMatch(/automatic Neon stays held until/i);
});

// Review F5: a prior helper holds candidate-era pins, so rollback must drain or hold those runs first.
test('the rollback procedure drains or holds pending Neon runs and recovers them on the same pin', () => {
  const rollback = read('docs/host-operations.md').split('### Manual reinstall and rollback')[1]?.split('\n## ')[0] ?? '';
  const drain = [/before/i, /restor/i, /drain or hold/i, /pending/i, /Neon/i];
  checkRule(rollback, (text) => requires(text, ...drain),
    'Before restoring the earlier release, drain or hold every run with a pending Neon dispatch.',
    [[/drain or hold/i, 'ignore']], drain);
  const recover = [/held run/i, /resume/i, /same pin/i, /reinstall/i];
  checkRule(rollback, (text) => requires(text, ...recover),
    'Resume a held run only on the same pin after reinstalling a release that serves it.',
    [[/same pin/i, 'a new binding']], recover);
  const keep = [/never/i, /rebind/i, /substitute/i];
  checkRule(rollback, (text) => prohibits(text, ...keep),
    'Never rebind or substitute its model.', [[/never/i, 'always']], keep.slice(1));
  expect(rollback).toMatch(/receipts/i);
});

// Review F1 follow-up: each pending retired-seat route has an executable way to finish.
test('retired-seat guidance routes No-project and repository pending dispatches to a finish', () => {
  const text = read('skills/axstack/references/local-artifacts.md').replace(/\s+/g, ' ');
  const repository = [/repository/i, /v0\.89\.0/, /preserved/i, /dispatch-plan/, /same run/i, /snapshot/i, /saved plan/i];
  checkRule(text, (t) => requires(t, ...repository),
    'Finish a pending repository dispatch in the same run with the preserved v0.89.0 dispatch-plan on its snapshot, matching its saved plan.',
    [[/preserved/i, 'current']], repository.slice(0, 3));
  const operations = read('docs/host-operations.md').replace(/\s+/g, ' ');
  expect(operations).toMatch(/releases\/0\.89\.0\/package\/skills\/axstack\/scripts\/dispatch-plan\.js/);
  expect(operations).toMatch(/No-project[^.]*--legacy-run/);
});
