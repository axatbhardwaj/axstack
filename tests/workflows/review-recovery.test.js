import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, requires, prohibits } from './prose-contract.js';

const read = file => readFileSync(new URL(`../../skills/axstack${file}`, import.meta.url), 'utf8');
const implement = read('-implement/SKILL.md');
const review = read('-review/SKILL.md');
const pr = read('-implement/references/pr.md');

function rule(text, concepts, paraphrase, inversion) {
  checkRule(text, candidate => requires(candidate, ...concepts), paraphrase, [inversion], concepts);
}

test('High findings preserve coverage but block both verdict and merge', () => {
  rule(review, [/finish|complete/i, /safe/i, /review/i, /High/i, /all|every/i, /finding/i],
    'After a High, complete the safe review and collect every finding.', [/finish|complete/i, 'abandon']);
  rule(review, [/block|hold/i, /approval/i, /merge/i, /finding/i, /validated|genuine/i],
    'Hold merge and approval for validated findings.', [/hold|block/i, 'allow']);
});

test('stalls, early stops and adoption route to Council automatically', () => {
  rule(implement, [/automatic/i, /Council/i, /cap/i, /stall|stuck/i, /repair/i, /review/i, /early High/i, /adopt/i],
    'Automatically consult Council on early High stops, adoption of stuck work, review or repair stalls or cap exhaustion.',
    [/automatic\w*/i, 'optionally']);
});

test('one recovery window includes historical exceptions', () => {
  rule(implement, [/one|single/i, /non-renewable|once only/i, /\+2|two extra/i, /4/i, /5/i, /security/i],
    'Allow one non-renewable window of two extra rounds up to 4 ordinary or 5 security.',
    [/non-renewable/i, 'renewable']);
  rule(implement, [/count|include/i, /exception/i, /round/i, /restart/i, /replacement|successor/i],
    'Across restarts and successor PRs include exceptional rounds.', [/include|count/i, 'discard']);
});

test('terminal recovery changes the plan while retaining evidence', () => {
  rule(implement, [/exhaust|terminal/i, /Draft/i, /evidence/i, /replan|split/i, /material/i, /next/i, /action|step/i],
    'At exhaustion keep Draft evidence and materially split scope with a next action.', [/replan|split/i, 'repeat']);
});

test('recovery requires real T3 history before either CLI opt-in', () => {
  rule(read('/references/t3-runtime.md'), [/owner/i, /three|3/i, /complet/i, /history/i, /before/i, /--after-council/, /dispatch/, /pr facts/],
    'Owner checks three completed seats and history before --after-council on dispatch and pr facts.',
    [/before/i, 'after']);
  rule(read('-council/SKILL.md'), [/chang|different/i, /approach/i, /regression/i, /proof|evidence/i],
    'Require regression evidence for a different approach.', [/regression/i, 'anecdotal']);
});

test('technical uncertainty and failed fixes stay with the owner', () => {
  rule(read('-debug/SKILL.md'), [/automatic/i, /Council/i, /failed/i, /fix|repair/i],
    'Automatically call Council after two failed repairs.', [/automatic\w*/i, 'optionally']);
  rule(read('-plan/SKILL.md'), [/reversible/i, /proceed|continue/i, /scope/i, /autonom/i],
    'For reversible decisions in scope continue autonomously.', [/proceed|continue/i, 'pause']);
  rule(pr, [/unknown/i, /investigat|trace/i, /Council/i, /effect/i],
    'Trace unknown effects and call Council if stuck.', [/investigat\w*|trace/i, 'ignore']);
});

test('actual effects govern authorized own merges and releases on any branch', () => {
  rule(pr, [/merge/i, /authorized/i, /own/i, /below staging/i, /automatic/i, /green/i],
    'Automatically merge authorized green own PRs below staging.', [/automatic\w*/i, 'optionally']);
  rule(pr, [/human/i, /staging/i, /higher|above/i, /live/i, /release/i, /any branch/i],
    'Require human consent at staging or higher and for live effects including releases on any branch.',
    [/human/i, 'automated']);
  checkRule(pr, text => prohibits(text, /never/i, /branch/i, /alone/i, /effect/i),
    'Never classify effects by branch alone.', [[/never/i, 'always']]);
});
