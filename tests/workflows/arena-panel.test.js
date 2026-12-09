import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

// Declared instruction checks only: the mixed Rung 2 three-judge panel in the
// arena, each rule with its reason, surviving rewording and failing on inversion.
const arena = () => readFileSync(`${import.meta.dir}/../../skills/axstack-brainstorm/references/arena.md`, 'utf8');
const because = (accepts, why) => (text) => sentences(text).some((clause) => accepts(clause)
  && reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason))));
const rule = (...concepts) => (text) => requires(text, ...concepts);
const seats = [/axstack-escalation-fable/, /axstack-arena-judge-astra/, /axstack-arena-judge-neon/];
const readings = [/three independent readings/i];

test('mixed runs one panel round at Rung 2', () => {
  const concepts = [/`?mixed`?/i, /\bone panel round\b/i];
  checkRule(arena(), because(rule(...concepts), readings),
    'In mixed, one panel round requires each of axstack-escalation-fable, axstack-arena-judge-astra and axstack-arena-judge-neon, so that the driver sees three independent readings.',
    [[/\bone panel round\b/i, 'two panel rounds']], [...concepts, ...readings]);
});

test('the mixed panel requires all three judge seats', () => {
  const concepts = [/`?mixed`?/i, /\brequires\b/i, ...seats];
  checkRule(arena(), because(rule(...concepts), readings),
    'In mixed, one panel round requires each of axstack-escalation-fable, axstack-arena-judge-astra and axstack-arena-judge-neon, so that the driver sees three independent readings.',
    [[/\brequires\b/i, 'may use']], [...concepts, ...readings]);
});

test('each panel judge rates each candidate out of 10', () => {
  const concepts = [/panel judge/i, /\brates?\b/i, /each candidate/i, /out of 10\b/i];
  const why = [/why/i, /point/i];
  checkRule(arena(), because(rule(...concepts), why),
    'Every panel judge rates each candidate out of 10 with a reason for every withheld point tied to a rubric criterion or named evidence, so that the driver sees why each point was lost.',
    [[/out of 10\b/i, 'out of 100']], [...concepts, ...why]);
});

test('each withheld point carries a reason tied to a criterion or evidence', () => {
  const concepts = [/panel judge/i, /\breason\b/i, /every withheld point/i, /rubric criterion/i, /named evidence/i];
  const why = [/why/i, /point/i];
  checkRule(arena(), because(rule(...concepts), why),
    'Every panel judge rates each candidate out of 10 with a reason for every withheld point tied to a rubric criterion or named evidence, so that the driver sees why each point was lost.',
    [[/every withheld point/i, 'the overall rating']], [...concepts, ...why]);
});

test('the driver never averages judge ratings', () => {
  const why = [/independent/i];
  const accepts = because((text) => prohibits(text, /never averages?/i, /driver/i, /ratings?/i), why);
  checkRule(arena(), accepts,
    'The driver never averages the ratings, because each reading must stay independent.',
    [[/never averages?/i, 'averages']], [/driver/i, /ratings?/i, ...why]);
});

test('the Neon judge score, rating and recommendation for a Neon candidate stay out of the comparison', () => {
  const concepts = [/Neon candidate/i, /exclude/i, /Neon judge/i, /score/i, /rating/i, /recommendation/i, /official comparison/i];
  const why = [/self-vote/i];
  checkRule(arena(), because(rule(...concepts), why),
    'For a Neon candidate the driver must exclude the Neon judge score, rating and recommendation from the official comparison, so that it holds no Neon self-vote.',
    [[/exclude/i, 'include']], [...concepts, ...why]);
});

test('a rejected synthesis reruns the mixed panel', () => {
  const concepts = [/re-invocation|re-invokes?/i, /rejection|rejects?/i, /runs the panel again|reruns the panel/i];
  const why = [/fresh readings/i];
  checkRule(arena(), because(rule(...concepts), why),
    'When the caller re-invokes with the user rejection of the synthesis, it reruns the panel, so that the new pick gets fresh readings.',
    [[/runs the panel again|reruns the panel/i, 'keeps the old verdicts']], [...concepts, ...why]);
});

test('single-provider presets keep the two conditional rounds', () => {
  const concepts = [/codex-only/, /claude-only/, /round 1/i, /axstack-escalation-fable/];
  const why = [/binds one judge/i];
  checkRule(arena(), because(rule(...concepts), why),
    'In codex-only and claude-only, the round 1 judge axstack-escalation-fable scores first, because each of those presets binds one judge.',
    [[/codex-only`? and `?claude-only/, 'mixed']], [...concepts, ...why]);
});

test('each mixed judge note rates candidates out of 10 with withheld-point reasons', () => {
  const roles = JSON.parse(readFileSync(`${import.meta.dir}/../../profiles/presets/mixed.json`, 'utf8')).roles;
  const concepts = [/\brates?\b/i, /out of 10\b/i, /\breason\b/i, /every withheld point/i];
  const why = [/why/i, /point/i];
  for (const id of ['axstack-escalation-fable', 'axstack-arena-judge-astra', 'axstack-arena-judge-neon']) {
    checkRule(roles.find((role) => role.id === id).notes, because(rule(...concepts), why),
      'It rates each candidate out of 10 with a reason for every withheld point, so that the driver sees why each point was lost.',
      [[/out of 10\b/i, 'out of 100']], [...concepts, ...why]);
  }
});
