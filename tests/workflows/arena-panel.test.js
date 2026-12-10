import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

// Declared instruction checks only: the mixed Rung 2 three-judge panel. Each
// check uses single-concept matchers, fails when its rule is removed, inverted
// or negated, and accepts two independent rewordings.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const arena = () => read('skills/axstack-brainstorm/references/arena.md');
const because = (accepts, why) => (text) => sentences(text).some((clause) => accepts(clause)
  && reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason))));
const rule = (...concepts) => (text) => requires(text, ...concepts);
const check = (text, accepts, rewordings, inversions, concepts) => {
  for (const rewording of rewordings) checkRule(text, accepts, rewording, inversions, concepts);
};
const seats = [/axstack-escalation-fable/, /axstack-arena-judge-astra/, /axstack-arena-judge-neon/];
const readings = [/independent/i, /readings?/i];

test('mixed runs one panel round at Rung 2', () => {
  const concepts = [/`?mixed`?/i, /\bone\b/i, /panel/i];
  check(arena(), because(rule(...concepts), readings), [
    'In mixed, one panel round requires axstack-escalation-fable, axstack-arena-judge-astra and axstack-arena-judge-neon, so that the driver sees three independent readings.',
    'Mixed holds one panel with axstack-arena-judge-neon, axstack-arena-judge-astra and axstack-escalation-fable together, so that each reading stays independent.',
  ], [[/\bone\b/i, 'two'], [/\b(?:requires|holds)\b/i, 'does not require']], [...concepts, ...readings]);
});

test('the mixed panel requires all three judge seats', () => {
  const concepts = [/`?mixed`?/i, /\b(?:requires?|needs?|holds?)\b/i, ...seats];
  check(arena(), because(rule(...concepts), readings), [
    'In mixed, one panel round requires axstack-escalation-fable, axstack-arena-judge-astra and axstack-arena-judge-neon, so that the driver sees three independent readings.',
    'Every mixed panel needs axstack-arena-judge-neon, axstack-arena-judge-astra and axstack-escalation-fable, so that the readings stay independent.',
  ], [[/\b(?:requires|needs)\b/i, 'does not require']], [...concepts, ...readings]);
});

test('each panel judge rates each candidate out of 10', () => {
  const concepts = [/panel/i, /\brat(?:es?|ings?)\b/i, /candidates?/i, /out of 10\b|\/10\b/i];
  const why = [/why/i, /points?/i];
  check(arena(), because(rule(...concepts), why), [
    'Every panel judge rates each candidate out of 10 and names the reason for each withheld point, so that the driver sees why points were lost.',
    'A panel judge gives every candidate a rating out of 10, so that the driver learns why each point went.',
  ], [[/out of 10\b/i, 'out of 100'], [/\b(?:rates|gives)\b/i, 'does not rate']], [...concepts, ...why]);
});

test('each withheld point carries a reason tied to a criterion or evidence', () => {
  const concepts = [/panel/i, /\breasons?\b/i, /\b(?:withheld|deducted|lost)\b/i, /\bpoints?\b/i, /criteri(?:on|a)/i, /evidence/i];
  const why = [/why/i, /points?/i];
  check(arena(), because(rule(...concepts), why), [
    'Every panel judge rates each candidate out of 10 and names the reason for each withheld point from a rubric criterion or named evidence, so that the driver sees why points were lost.',
    'For each deducted point a panel judge cites a reason drawn from the criteria or from evidence, so that the driver knows why that point went.',
  ], [[/\b(?:every|each)\b(?=[^.]*\bpoint)/i, 'no'], [/\b(?:gives|names|cites)\b/i, 'does not give']], [...concepts, ...why]);
});

test('the driver never averages judge ratings', () => {
  const why = [/independent/i];
  const accepts = because((text) => prohibits(text, /never averages?/i, /driver/i, /ratings?/i), why);
  check(arena(), accepts, [
    'The driver never averages the ratings, because each reading must stay independent.',
    'Ratings are something the driver never averages, because each judge reads independently.',
  ], [[/never averages?/i, 'averages']], [/driver/i, /ratings?/i, ...why]);
});

test('the Neon judge score, rating and recommendation for a Neon candidate stay out of the comparison', () => {
  const concepts = [/Neon candidate/i, /\bexclud(?:e|es|ing)\b/i, /Neon judge/i, /\bscores?\b/i, /\bratings?\b/i,
    /\brecommendations?\b/i, /comparison/i];
  const why = [/self-vote|own (?:model|candidate)/i];
  check(arena(), because(rule(...concepts), why), [
    'For a Neon candidate the driver must exclude the Neon judge score, rating and recommendation from the official comparison, so that it holds no Neon self-vote.',
    'The driver excludes from the comparison the recommendation, score and rating that the Neon judge gives a Neon candidate, because Neon would judge its own model.',
  ], [[/\bexclud(?:e|es)\b/i, 'include'], [/\b(?:lets the driver exclude|must exclude|excludes)\b/i, 'does not exclude']],
  [...concepts, ...why]);
});

test('a rejected synthesis reruns the mixed panel', () => {
  const concepts = [/re-?invo(?:kes?|cation)/i, /reject(?:s|ion)?/i, /panel/i, /\b(?:again|reruns?|re-runs?)\b/i];
  const why = [/fresh/i, /readings?/i];
  check(arena(), because(rule(...concepts), why), [
    'When the caller re-invokes with the user rejection of the synthesis it reruns the panel, so that the new pick gets fresh readings.',
    'A rejection followed by a re-invocation runs the whole panel again, so that the driver works from fresh readings.',
  ], [[/\b(?:runs|reruns)\b/i, 'does not run']], [...concepts, ...why]);
});

test('single-provider presets keep the round 1 Fable judge', () => {
  const concepts = [/codex-only/, /claude-only/, /round 1/i, /axstack-escalation-fable/];
  const why = [/binds?/i, /\bone\b/i, /judge/i];
  check(arena(), because(rule(...concepts), why), [
    'In codex-only and claude-only, the round 1 judge axstack-escalation-fable scores first, because each of those presets binds one judge.',
    'Round 1 in claude-only and codex-only starts with axstack-escalation-fable, because each such preset binds only one judge.',
  ], [[/codex-only`? and `?claude-only|claude-only and codex-only/, 'mixed'], [/\b(?:scores|starts)\b/i, 'does not score']],
  [...concepts, ...why]);
});

test('each mixed judge note rates candidates out of 10 with withheld-point reasons', () => {
  const roles = JSON.parse(read('profiles/presets/mixed.json')).roles;
  const concepts = [/\brat(?:es?|ings?)\b/i, /out of 10\b|\/10\b/i, /\breasons?\b/i, /\b(?:withheld|deducted)\b/i, /\bpoints?\b/i];
  const why = [/why/i, /points?/i];
  for (const id of ['axstack-escalation-fable', 'axstack-arena-judge-astra', 'axstack-arena-judge-neon']) {
    check(roles.find((role) => role.id === id).notes, because(rule(...concepts), why), [
      'It rates each candidate out of 10 with a reason for every withheld point, so that the driver sees why each point was lost.',
      'Each deducted point in its rating out of 10 gets a reason, so that the driver knows why points went.',
    ], [[/out of 10\b/i, 'out of 100'], [/\b(?:Rates|rates|gets)\b/, 'does not rate']], [...concepts, ...why]);
  }
});

test('local artifacts require Fable in each panel and round 1', () => {
  const concepts = [/Fable/, /\brequired\b/i, /judge/i, /panel/i, /round 1/i];
  const why = [/escalation/i, /presets?/i];
  check(read('skills/axstack/references/local-artifacts.md'), because(rule(...concepts), why), [
    'Fable is a required judge in every panel and in round 1, because each preset routes escalation through Fable.',
    'In round 1 and in each panel the Fable judge is required, because escalation in every preset runs through Fable.',
  ], [[/\brequired\b/i, 'optional']], [...concepts, ...why]);
});

test('shared references name the mixed panel and its seats', () => {
  const files = [
    ['skills/axstack/references/role-roster.md', [/axstack-escalation-fable/, /round 1/i, /round 2/i, /panel/i, /\bmixed\b/i],
      ['In mixed, axstack-escalation-fable judges in one panel, otherwise it judges round 1 before round 2.',
        'Fable judges round 1 and Astra round 2 except in mixed, where axstack-escalation-fable sits on the panel.']],
    ['skills/axstack/references/local-artifacts.md', [/Rung 2/, /panel/i, /\bmixed\b/i, /round 1/i],
      ['At Rung 2 mixed uses one panel and other presets use round 1.',
        'Rung 2 means round 1 outside mixed and a panel in mixed.']],
    ['docs/installation.md', [/\bmixed\b/i, /panel/i, /Fable/, /Astra/, /Neon/],
      ['In mixed one panel needs Fable, Astra and Neon.', 'The mixed panel seats Neon, Astra and Fable together.']],
    ['docs/workflows.md', [/\bmixed\b/i, /panel/i, /Fable/, /Astra/, /Neon/, /out of 10\b|\/10\b/i],
      ['At Rung 2 mixed runs a Fable, Astra and Neon panel that rates out of 10.',
        'Ratings out of 10 come from the mixed panel of Neon, Astra and Fable.']],
  ];
  for (const [path, concepts, rewordings] of files) {
    check(read(path), rule(...concepts), rewordings, [[/\bmixed\b/i, 'codex-only']], concepts);
  }
});

test('Fable escalation stays scoped to arena judging', () => {
  const concepts = [/axstack-escalation-fable/, /\bonly\b/i, /\barena\b/i, /\bjudg(?:ing|es?)\b/i];
  check(read('skills/axstack/references/contracts.md'), rule(...concepts), [
    'Use axstack-escalation-fable only for arena judging and high-stakes decisions.',
    'Only arena judging and the bounded triggers call axstack-escalation-fable.',
  ], [[/\bjudg(?:ing|es?)\b/i, 'authoring']], concepts);
});
