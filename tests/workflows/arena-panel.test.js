import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires, ruleText, sentences } from './prose-contract.js';

// Declared instruction checks only: the mixed Rung 2 three-judge panel. Each
// check reads the rule text alone (never its reason), uses single-concept
// matchers, fails when the rule is removed, inverted or negated, and accepts
// two independent rewordings. A clause with an exception (unless or except)
// never counts, and some checks also refuse a disjunction or a foreign scope.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const arena = () => read('skills/axstack-brainstorm/references/arena.md');
const ruleDeny = (deny, ...concepts) => (text) => sentences(text).map(ruleText)
  .some((clause) => requires(clause, ...concepts) && !deny.test(clause));
const rule = (...concepts) => ruleDeny(/\b(?:unless|except)\b/i, ...concepts);
const panelOnly = /\b(?:unless|except|or)\b|codex-only|claude-only|Rung 1/i;
const ratingOnly = /\b(?:unless|except)\b|\bor\s+(?:gives|names|cites)\b|codex-only|claude-only|\b(?:one|single|combined|overall|shared)\s+(?:\w+\s+)?reasons?\b/i;
const singles = /`?codex-only`? and `?claude-only`?|`?claude-only`? and `?codex-only`?/;
// The rating scale is 1 to 10, so a 0 or an open ceiling never counts.
const SCALE = /\b1 ?(?:to|-|–) ?10\b/i;
const clauses = (text) => sentences(text).map(ruleText);
const check = (text, accepts, rewordings, inversions, concepts) => {
  for (const rewording of rewordings) checkRule(text, accepts, rewording, inversions, concepts);
};
// Negate the whole clause rather than one verb, so a paraphrase with any verb is still negated.
const NEGATE = [/^/, 'It is not so that '];
const seats = [/axstack-escalation-fable/, /axstack-arena-judge-astra/, /axstack-arena-judge-neon/];

test('mixed runs one panel round at Rung 2', () => {
  const concepts = [/`?mixed`?/i, /\bone\b/i, /panel/i];
  check(arena(), ruleDeny(panelOnly, ...concepts), [
    'In mixed, one panel round requires axstack-escalation-fable, axstack-arena-judge-astra and axstack-arena-judge-neon, so that the driver sees three independent readings.',
    'Mixed holds one panel with axstack-arena-judge-neon, axstack-arena-judge-astra and axstack-escalation-fable together, so that each reading stays independent.',
  ], [[/\bone\b/i, 'two'], NEGATE], concepts);
});

test('the mixed panel requires all three judge seats', () => {
  const concepts = [/`?mixed`?/i, /\b(?:requires?|needs?|holds?)\b/i, ...seats];
  check(arena(), ruleDeny(panelOnly, ...concepts), [
    'In mixed, one panel round requires axstack-escalation-fable, axstack-arena-judge-astra and axstack-arena-judge-neon, so that the driver sees three independent readings.',
    'Every mixed panel needs axstack-arena-judge-neon, axstack-arena-judge-astra and axstack-escalation-fable, so that the readings stay independent.',
  ], [NEGATE], concepts);
});

test('each panel judge rates each candidate from 1 to 10', () => {
  const concepts = [/panel/i, /\brat(?:es?|ings?)\b/i, /candidates?/i, SCALE];
  check(arena(), ruleDeny(ratingOnly, ...concepts), [
    'Every panel judge rates each candidate from 1 to 10 and names a separate reason for each withheld point, so that the driver sees why points were lost.',
    'A panel judge gives every candidate a 1-10 rating, so that the driver learns why each point went.',
  ], [[SCALE, '0 to 10'], NEGATE], concepts);
});

test('each withheld point carries a reason tied to a criterion or evidence', () => {
  const concepts = [/panel/i, /\breasons?\b/i, /\b(?:withheld|deducted|lost)\b/i, /\bpoints?\b/i, /criteri(?:on|a)/i, /evidence/i];
  check(arena(), ruleDeny(ratingOnly, ...concepts), [
    'Every panel judge rates each candidate from 1 to 10 and names a separate reason for each withheld point from a rubric criterion or named evidence, so that the driver sees why points were lost.',
    'For each deducted point a panel judge cites a reason drawn from the criteria or from evidence, so that the driver knows why that point went.',
  ], [[/\b(?:every|each)\b(?=[^.]*\bpoint)/i, 'no'], NEGATE], concepts);
});

test('the driver never averages judge ratings even to break a tie', () => {
  // Any clause that mentions averaging must forbid it, so a later tie-break permission fails.
  const permits = (text) => clauses(text).some((clause) => /\baverag/i.test(clause) && !/\b(?:never|without|no|not)\b/i.test(clause));
  const accepts = (text) => prohibits(text, /never averages?/i, /driver/i, /ratings?/i, /\btie\b/i) && !permits(text);
  check(arena(), accepts, [
    'The driver never averages the ratings, even to break a tie, because each reading must stay independent.',
    'Even for a tie the driver never averages ratings, because each judge reads independently.',
  ], [[/never averages?/i, 'averages']], [/driver/i, /ratings?/i, /\btie\b/i]);
});

test('the Neon judge score, rating and recommendation for a Neon candidate stay out of the comparison', () => {
  const concepts = [/Neon candidate/i, /\bexclud(?:e|es|ing)\b/i, /Neon judge/i, /\bscores?\b/i, /\bratings?\b/i,
    /\brecommendations?\b/i, /comparison/i];
  check(arena(), ruleDeny(/\b(?:unless|except|or)\b/i, ...concepts), [
    'For a Neon candidate the driver must exclude the Neon judge score, rating and recommendation from the official comparison, so that it holds no Neon self-vote.',
    'The driver excludes from the comparison the recommendation, score and rating that the Neon judge gives a Neon candidate, because Neon would judge its own model.',
  ], [[/\bexclud(?:e|es)\b/i, 'include'], NEGATE],
  concepts);
});

test('a rejected synthesis reruns the mixed panel', () => {
  const concepts = [/re-?invo(?:kes?|cation)/i, /reject(?:s|ion)?/i, /panel/i, /\b(?:again|reruns?|re-runs?)\b/i];
  check(arena(), rule(...concepts), [
    'When the caller re-invokes with the user rejection of the synthesis it reruns the panel, so that the new pick gets fresh readings.',
    'A rejection followed by a re-invocation runs the whole panel again, so that the driver works from fresh readings.',
  ], [NEGATE], concepts);
});

test('single-provider round 1 requires the Fable seat and holds without it', () => {
  const concepts = [/codex-only/, /claude-only/, /round 1/i, /\b(?:requires?|needs?|must)\b/i, /fable/i, /\bholds?\b/i];
  check(arena(), ruleDeny(/\b(?:unless|except|mixed)\b|panel/i, ...concepts), [
    'In claude-only and codex-only round 1 needs axstack-escalation-fable and holds when Fable cannot bind, because those presets keep two rounds.',
    'Round 1 in codex-only and claude-only requires the Fable seat and holds the question when it is absent.',
  ], [[singles, 'mixed'], [/\bholds?\b/i, 'proceeds'], NEGATE], concepts);
});

test('the legacy round 2 trigger is fenced to the single-provider presets', () => {
  const concepts = [/codex-only/, /claude-only/, /round 2/i, /disagree/i];
  check(arena(), ruleDeny(/\b(?:unless|except|mixed)\b|every preset|all presets/i, ...concepts), [
    'Round 2 runs in codex-only and claude-only only when the driver and Fable disagree on the base.',
    'In claude-only and codex-only a disagreement with the Fable judge triggers round 2.',
  ], [[singles, 'every preset'], NEGATE], concepts);
});

test('each mixed judge note rates candidates from 1 to 10 with withheld-point reasons', () => {
  const roles = JSON.parse(read('profiles/presets/mixed.json')).roles;
  const concepts = [/\brat(?:es?|ings?)\b/i, SCALE, /\breasons?\b/i, /\b(?:withheld|deducted)\b/i, /\bpoints?\b/i];
  for (const id of ['axstack-escalation-fable', 'axstack-arena-judge-astra', 'axstack-arena-judge-neon']) {
    check(roles.find((role) => role.id === id).notes, ruleDeny(ratingOnly, ...concepts), [
      'It rates each candidate from 1 to 10 with a reason for every withheld point, so that the driver sees why each point was lost.',
      'Each deducted point in its 1-10 rating gets a reason, so that the driver knows why points went.',
    ], [[SCALE, '0 to 10'], NEGATE], concepts);
  }
});

test('local artifacts require Fable in each panel and round 1', () => {
  const concepts = [/Fable/, /\brequired\b/i, /judge/i, /panel/i, /round 1/i];
  check(read('skills/axstack/references/local-artifacts.md'), rule(...concepts), [
    'Fable is a required judge in every panel and in round 1, because each preset routes escalation through Fable.',
    'In round 1 and in each panel the Fable judge is required, because escalation in every preset runs through Fable.',
  ], [[/\brequired\b/i, 'optional']], concepts);
});

test('shared references name the mixed panel and its seats', () => {
  const files = [
    ['skills/axstack/references/role-roster.md', [/axstack-escalation-fable/, /round 1/i, /round 2/i, /panel/i, /\bmixed\b/i],
      ['In mixed, axstack-escalation-fable judges in one panel, otherwise it judges round 1 before round 2.',
        'Fable judges round 1 and Astra round 2 outside mixed, where axstack-escalation-fable sits on the panel instead.']],
    ['skills/axstack/references/local-artifacts.md', [/Rung 2/, /panel/i, /\bmixed\b/i, /round 1/i],
      ['At Rung 2 mixed uses one panel and other presets use round 1.',
        'Rung 2 means round 1 outside mixed and a panel in mixed.']],
    ['docs/installation.md', [/\bmixed\b/i, /panel/i, /Fable/, /Astra/, /Neon/],
      ['In mixed one panel needs Fable, Astra and Neon.', 'The mixed panel seats Neon, Astra and Fable together.']],
    ['docs/workflows.md', [/\bmixed\b/i, /panel/i, /Fable/, /Astra/, /Neon/, SCALE],
      ['At Rung 2 mixed runs a Fable, Astra and Neon panel that rates from 1 to 10.',
        'Ratings from 1 to 10 come from the mixed panel of Neon, Astra and Fable.']],
    ['docs/workflows.md', [/\bmixed\b/i, /panel judge/i, /axstack-arena-judge-neon/],
      ['In mixed the panel judge axstack-arena-judge-neon runs at high effort.',
        'Mixed adds axstack-arena-judge-neon as a panel judge.']],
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

test('Brainstorm returns completed judge rounds with any panel ratings and reasons', () => {
  const concepts = [/\breturn/i, /judge rounds?/i, /panel/i, /\bratings?\b/i, /\breasons?\b/i];
  check(read('skills/axstack-brainstorm/SKILL.md'), rule(...concepts), [
    'Return the verdict with base, grafts, dropouts and each completed judge round including any panel ratings and their reasons.',
    'The returned verdict carries every completed judge round and, where a panel ran, its ratings with their reasons.',
  ], [NEGATE], concepts);
});

test('every fresh judge session gets the same rubric bytes and anonymized snapshots', () => {
  const concepts = [/\b(?:each|every)\b/i, /\bfresh\b/i, /\bjudge\b/i, /\bsame\b[^,;]*\brubric\b|\brubric\b[^,;]*\bsame\b/i,
    /\bbytes?\b|byte-identical/i, /anonymi[sz]ed/i, /snapshots?/i];
  check(arena(), ruleDeny(/\b(?:unless|except|different|tailored|own|per[- ]judge)\b/i, ...concepts), [
    'Every fresh judge session receives the same frozen rubric bytes with the same anonymized checked snapshots.',
    'The driver hands each fresh judge byte-identical anonymized snapshots and the same rubric bytes.',
  ], [[/\bsame\b/i, 'a different'], NEGATE], concepts);
});

test('every judge scores each candidate per criterion and recommends a base', () => {
  const concepts = [/\b(?:each|every)\b/i, /\bjudge\b/i, /\bscores?\b/i, /criterion/i, /\brecommends?\b/i];
  check(arena(), rule(...concepts), [
    'Every judge scores each candidate per criterion and recommends a base with reasons.',
    'Each judge recommends a base after it scores every criterion.',
  ], [NEGATE], concepts);
});

test('the driver reads every rating and reason before the pick', () => {
  const concepts = [/\bdriver\b/i, /\breads?\b/i, /\bevery\b/i, /\bratings?\b/i, /\breasons?\b/i];
  check(arena(), ruleDeny(/\b(?:unless|except|first|some)\b/i, ...concepts), [
    'The driver reads every rating and reason before it picks.',
    'Before picking the driver reads every reason and every rating.',
  ], [[/\bevery\b/gi, 'the first'], NEGATE], concepts);
});

test('the pick compares only the judgments eligible for each candidate', () => {
  const concepts = [/\bcompares?\b/i, /\bonly\b/i, /\beligible\b/i, /\bcandidates?\b/i];
  check(arena(), ruleDeny(/\b(?:unless|except|first)\b/i, ...concepts), [
    'The driver compares only the judgments eligible for each candidate.',
    'For each candidate it compares only eligible judgments.',
  ], [[/\beligible\b/i, 'ineligible'], NEGATE], concepts);
});

test('a Neon self-vote never counts in agreement or disagreement at the pick', () => {
  const concepts = [/\bNeon\b/, /self-vote/i, /\bagreement\b|\bdisagreement\b/i];
  check(arena(), (text) => prohibits(text, /never counts?/i, ...concepts), [
    'A Neon self-vote never counts in agreement or disagreement.',
    'In agreement and disagreement alike the pick never counts a Neon self-vote.',
  ], [[/never counts?/i, 'counts']], concepts);
});

test('only Fable and Astra assess a Neon candidate', () => {
  const concepts = [/\bonly\b/i, /\bFable\b/, /\bAstra\b/, /independent assessment/i];
  check(arena(), rule(...concepts), [
    'Only Fable and Astra give the Neon candidate its independent assessment.',
    'The independent assessment of that candidate comes only from Astra and Fable.',
  ], [[/\b(?:supply|give|comes)\b/i, 'do not supply']], concepts);
});

test('the fenced absence rule applies to the optional Neon candidate', () => {
  const concepts = [/fenced absence/i, /\boptional\b/i, /Neon candidate/i];
  // "optional" is the rule's own subject here, so match rule text without the denial guard.
  const accepts = (text) => sentences(text).map(ruleText).some((clause) => concepts.every((concept) => concept.test(clause)));
  check(read('skills/axstack/references/local-artifacts.md'), accepts, [
    'Apply the fenced absence rule of the arena to the optional Neon candidate.',
    'The optional Neon candidate falls under the fenced absence rule.',
  ], [[/\boptional\b/i, 'required']], concepts);
});

test('Brainstorm candidates and judges keep independent report-only duties and rounds', () => {
  const concepts = [/Brainstorm candidates/i, /\bjudges\b/i, /\bretain/i, /independent/i, /report-only/i, /\brounds\b/i];
  check(read('skills/axstack/references/lifecycle.md'), ruleDeny(/\b(?:unless|except)\b|conditional/i, ...concepts), [
    'Brainstorm candidates and applicable judges retain independent report-only arena duties and their rounds.',
    'Judges and Brainstorm candidates each retain their rounds and independent report-only duties.',
  ], [[/\bretain\b/i, 'do not retain']], concepts);
});

test('an unavailable or failed required judge holds the question', () => {
  const concepts = [/\brequired\b/i, /\bjudge\b/i, /unavailable/i, /\bfail(?:ed|s)?\b/i, /\bholds?\b/i];
  check(arena(), rule(...concepts), [
    'A required judge that is unavailable or returns a failed receipt holds the question.',
    'The question holds when a required judge is unavailable or has failed.',
  ], [NEGATE], concepts);
});

test('Rung 1 stays without judges', () => {
  const concepts = [/Rung 1/, /without (?:any )?judges/i];
  check(arena(), ruleDeny(/\b(?:unless|except)\b|panel/i, ...concepts), [
    'At Rung 1 the driver scores and picks without judges.',
    'Rung 1 runs without any judges and the driver grafts alone.',
  ], [[/without (?:any )?judges/i, 'with the judges']], concepts);
});

test('the mixed Astra and Neon judge notes mark a required panel seat', () => {
  const roles = JSON.parse(read('profiles/presets/mixed.json')).roles;
  const concepts = [/\brequired\b/i, /panel judge/i];
  for (const id of ['axstack-arena-judge-astra', 'axstack-arena-judge-neon']) {
    check(roles.find((role) => role.id === id).notes, rule(...concepts), [
      'This seat is a required panel judge.',
      'A required read-only panel judge for mixed Rung 2.',
    ], [[/\brequired\b/i, 'optional']], concepts);
  }
});

test('a failed required judge hands the caller a proposed question', () => {
  const concepts = [/\brecord/i, /\bgap\b/i, /\breturn/i, /question/i, /\bcaller\b/i, /proceed/i];
  check(arena(), rule(...concepts), [
    'Record the gap and return to the caller a proposed question on whether to proceed.',
    'Return the caller a proposed question about whether to proceed after you record the gap.',
  ], [NEGATE], concepts);
});

test('single-provider shared references keep round 1 on Fable with its hold', () => {
  for (const path of ['docs/installation.md', 'docs/workflows.md']) {
    const concepts = [/\belsewhere\b/i, /round 1/i, /fable/i, /\bholds?\b/i];
    check(read(path), ruleDeny(/\b(?:unless|except|mixed)\b/i, ...concepts), [
      'Elsewhere round 1 needs Fable and holds when that seat cannot bind.',
      'Round 1 elsewhere holds when Fable is missing.',
    ], [[/\belsewhere\b/i, 'in mixed'], NEGATE], concepts);
  }
});

test('the mixed Fable note scores every candidate as a read-only panel judge', () => {
  const notes = JSON.parse(read('profiles/presets/mixed.json')).roles.find(({ id }) => id === 'axstack-escalation-fable').notes;
  const concepts = [/read-only/i, /panel judge/i, /\bscores?\b/i, /every candidate/i];
  check(notes, rule(...concepts), [
    'As a read-only panel judge it scores every candidate by label.',
    'It scores every candidate and stays a read-only panel judge.',
  ], [NEGATE], concepts);
});
