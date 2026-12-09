import { checkRule, requires } from './prose-contract.js';
import { readSkillFile as readFileSync } from './skill-source.js';
import { expect, test } from 'bun:test';


const root = `${import.meta.dir}/../..`;
const prose = (path) => readFileSync(`${root}/${path}`, 'utf8').replace(/\s+/g, ' ');

test('review names each defect class and searches the full affected surface', () => {
  const review = prose('skills/axstack-review/SKILL.md');
  expect(review).toMatch(/each finding[^.]*defect class[^.]*every instance[^.]*pinned diff[^.]*dependent surfaces/i);
  expect(review).toMatch(/callers[^.]*sibling docs[^.]*README[^.]*tests/i);
  expect(review).toMatch(/later instance[^.]*already-named class[^.]*coverage miss/i);
});

test('implement accepts non-blocking review notes without driver-elected polish', () => {
  const implement = prose('skills/axstack-implement/SKILL.md');
  checkRule(implement.replace(/`/g, ''), (text) => requires(text,
    /APPROVE/i, /non-blocking findings/i, /applicable diligence evidence/i,
    /merge-ready/i, /full predicate passes/i),
  'APPROVE with only non-blocking findings plus applicable diligence evidence can be merge-ready when the full predicate passes.',
  [[/applicable diligence evidence/i, 'CI alone']]);
  expect(implement).toMatch(/driver records[^.]*non-blocking notes[^.]*does not elect a repair/i);
  expect(implement).toMatch(/only the user[^.]*ask for polish/i);
  checkRule(implement.replace(/`/g, ''), (text) => requires(text,
    /\bany counted failing review round\b/i, /\bleaves rounds at (?:3 or more|least 3)\b/i, /\bwhile step-back: unused\b/i, /\bdriver\b.*\bsteps back\b/i, /\bexactly one extra repair round\b/i),
  'On any counted failing review round that leaves rounds at least 3 while step-back: unused, the driver steps back to assess exactly one extra repair round.',
  [[/\bsteps back\b/i, 'holds without stepping back']]);
});

test('optional adviser notes are dispositioned without changing the draft', () => {
  for (const path of ['skills/axstack-spec/SKILL.md', 'skills/axstack-align/SKILL.md']) {
    const skill = prose(path);
    expect(skill).toMatch(/optional adviser note[^.]*deferred or rejected[^.]*`Decisions` row[^.]*draft unchanged/i);
    expect(skill).toMatch(/optional adviser note[^.]*no new adviser pair/i);
    // Spec-draft adviser reads and their return triggers: autonomy-planning.test.js.
  }
});

test('blocking and exact-revision holdouts still apply', () => {
  const review = prose('skills/axstack-review/SKILL.md');
  const implement = prose('skills/axstack-implement/SKILL.md');
  const spec = prose('skills/axstack-spec/SKILL.md');
  expect(review).toMatch(/Any authoring change makes prior receipts stale/i);
  expect(review).toMatch(/Refresh each mode-required receipt for the new exact SHA and current base/i);
  expect(review).toMatch(/validated blocking defects[^.]*REQUEST_CHANGES/i);
  checkRule(implement, (text) => requires(text, /REQUEST_CHANGES/i, /failed required check/i,
    /returns/i, /exclusive package author/i, /integration author/i, /new revision/i),
  'REQUEST_CHANGES or a failed required check returns findings to the exclusive package author and integration author for a new revision.',
  [[/returns/gi, 'discards']]);
  expect(spec).toMatch(/driver owns the draft[^.]*user approves it/i);
});
