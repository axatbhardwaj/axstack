import { checkRule, prohibits, requires } from './prose-contract.js';
import { readSkillFile as readFileSync } from './skill-source.js';
import { expect, test } from 'bun:test';


const root = import.meta.dir.slice(0, -'/tests/workflows'.length);
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const compact = (path) => read(path).replace(/\s+/g, ' ');

test('watch keeps the separate PASS gate for release and risk PRs', () => {
  checkRule(compact('skills/axstack-watch/SKILL.md').replace(/`/g, ''), (text) => requires(text,
    /release PR or risk PR/i, /also needs a separate diligence PASS/i),
  'A release PR or risk PR also needs a separate diligence PASS at the same head and base.',
  [[/also needs/i, 'skips']]);
});

test('review sends diligence findings to the same author within the same round', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  expect(review).toMatch(/A diligence `FINDINGS` receipt[^.]{0,140}it is not an extra `REQUEST_CHANGES` round\./);
});

test('authored receipt count excludes separate diligence', () => {
  const review = compact('skills/axstack-review/SKILL.md');
  checkRule(review.replace(/`/g, ''), (text) => prohibits(text, /does not count/i,
    /separate diligence/i, /reviewer receipt/i),
  'Separate diligence does not count as a reviewer receipt.',
  [[/does not count/i, 'counts']]);
  expect(review).toMatch(/an authored reviewer receipt count other than one is not the selected mode\./i);
});

test('implement counts a combined or separate failing round once toward step-back', () => {
  const implement = compact('skills/axstack-implement/SKILL.md').replace(/`/g, '');
  checkRule(implement, (text) => requires(text,
    /\bround with reviewer REQUEST_CHANGES\b.*\bdiligence FINDINGS\b/i,
    /Scope: FINDINGS/i, /\bincrements repairs once\b/i,
    /\bcounts once toward\b.*\bround-3 step-back\b/i),
  'A round with reviewer REQUEST_CHANGES and/or diligence FINDINGS (including Scope: FINDINGS) increments repairs once and counts once toward the round-3 step-back.',
  [[/\bcounts once\b/i, 'counts twice'], [/Scope: FINDINGS/i, 'Scope: PASS']]);
  checkRule(implement, (text) => requires(text,
    /\bany counted failing review round\b/i, /\bleaves rounds at (?:3 or more|least 3)\b/i, /\bwhile step-back: unused\b/i, /\bdriver\b.*\bsteps back\b/i, /\bexactly one extra repair round\b/i),
  'On any counted failing review round that leaves rounds at least 3 while step-back: unused, the driver steps back to assess exactly one extra repair round.',
  [[/\bsteps back\b/i, 'holds without stepping back']]);
});

test('diligence rejects stale receipts and binds PR evidence to head and base', () => {
  const rule = compact('skills/axstack/references/diligence.md');
  expect(rule).toMatch(/A stale or missing receipt is not a pass\./);
  expect(rule).toMatch(/Bind the result to the exact head and base\./);
});

test('release check has its own linked paragraph', () => {
  const rule = read('skills/axstack/references/candidate-publication.md');
  expect(rule).toMatch(/For a release PR, dispatch `axstack-diligence` under\n\[Diligence\]\(diligence\.md\) to check the release PR body\nagainst the merged PRs before publication\./);
});

test('publication returns receipt evidence gaps to the responsible writer and holds publication', () => {
  const text = compact('skills/axstack/references/candidate-publication.md').replace(/`/g, '');
  const owner = /responsible package or integration author/i;
  const concepts = [/missing or mismatched evidence/i, /holds publication/i, owner, /existing session/i, /worktree/i];
  checkRule(text, (source) => requires(source, ...concepts),
    'Missing or mismatched evidence holds publication and goes back to the responsible package or integration author in its existing session and worktree.',
    [[owner, 'a replacement author'], [/existing session/i, 'a new session'],
      [/holds publication/i, 'permits publication']], concepts);
});

test('diligence FINDINGS are report-only and stay in the owning phase', () => {
  expect(compact('skills/axstack/references/diligence.md')).toMatch(/`FINDINGS` identifies a medium or high mismatch for the driver to resolve at the owning phase; it does not edit the artifact or create another review round by itself\./);
});

// Peer no-diligence and first/follow-up receipts: peer-review.test.js (B4).
