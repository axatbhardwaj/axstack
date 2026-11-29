import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, loadedReferences, requires } from './prose-contract.js';

const skill = readFileSync(new URL('../../skills/axstack-brainstorm/SKILL.md', import.meta.url), 'utf8');
const arena = readFileSync(new URL('../../skills/axstack-brainstorm/references/arena.md', import.meta.url), 'utf8');

// The shipped prompts are the workflow interface. These checks exercise the
// instructions and their mutations, not model compliance or checker output.
function rule(name, concepts, rewording, ...inversions) {
  test(`Arena matrix: ${name}`, () => {
    checkRule(arena, (text) => requires(text, ...concepts), rewording, inversions, concepts);
  });
}

test('Arena matrix: Brainstorm loads the shared design guidance and Arena links the checker', () => {
  expect(loadedReferences(skill)).toContain('../axstack/references/axiomatic-design.md');
  expect(arena).toMatch(/\]\(\.\.\/\.\.\/axstack\/scripts\/design-matrix\.js\)/);
  expect(arena).toMatch(/`bun [^`\s]+ --input [^`\s]+`/);
});

const common = /same|shared|common/i;
rule('independent candidates use a common problem and recording convention',
  [common, /problem|question/i, /matrix convention|recording format/i, /every candidate|all candidates/i],
  'Give all candidates a shared question and recording format.',
  [common, 'different']);

const bothRungs = /either rung|both rungs|Rungs 1 and 2/i;
const beforeScoring = /(?:before|prior to) scoring/i;
const exactSnapshot = /exact (?:scoring|candidate) snapshot|actual bytes (?:being )?scored/i;
rule('the light and judged paths both check the exact scoring snapshot before scoring',
  [bothRungs, /driver/i, /check(?:er|s)?|run/i, beforeScoring, exactSnapshot],
  'In both rungs the driver checks the actual bytes being scored prior to scoring.',
  [bothRungs, 'Rung 2 only'], [beforeScoring, 'after scoring'], [exactSnapshot, 'original draft']);

const relabelFirst = /(?:relabel|rename)\b.*\bbefore (?:checking|running the checker)/i;
const scrubIdentity = /(?:scrub|remove|strip) identifying (?:details|metadata)/i;
rule('the checked judge snapshot is anonymized first',
  [/anonymiz/i, relabelFirst, scrubIdentity],
  'Strip identifying metadata and rename anonymized candidates before running the checker.',
  [/\bbefore\b/i, 'after'], [scrubIdentity, 'keep identifying metadata']);

const identical = /byte[- ]identical|the very bytes/i;
const withFacts = /with (?:its|their|the) (?:compact |checker )?facts|together with (?:its|their|the) findings/i;
rule('each judge receives the checked bytes and paired facts',
  [/each judge|every judge/i, /snapshot|candidate/i, /checked/i, identical, withFacts],
  'Give every judge the very bytes of the checked candidate together with its findings.',
  [identical, 'summaries'], [withFacts, 'without its findings']);

const driverOnly = /private to the driver|driver alone|only the driver/i;
rule('candidate identities stay with the driver',
  [/provenance map|identity mapping/i, driverOnly],
  'Only the driver keeps the candidate identity mapping.',
  [driverOnly, 'shared with judges']);

const asSubmitted = /as submitted|as received/i;
const noRepair = /without (?:a |dispatching )?candidate repair(?: dispatch| round|s)?|without sending candidates back for repairs/i;
rule('score failures and unknowns as submitted without a repair dispatch',
  [/score|grade/i, /failures|failed findings/i, /unknowns/i, asSubmitted, noRepair],
  'Grade failed findings and unknowns as received without sending candidates back for repairs.',
  [asSubmitted, 'after repair'], [noRepair, 'after dispatching candidate repairs']);

const visible = /visible|explicit/i;
rule('unknowns remain visible in comparisons',
  [/unknowns|uncertainties/i, visible, /comparisons?/i],
  'Keep uncertainties explicit in comparisons.',
  [visible, 'hidden']);

const evidence = /contracts?/i;
rule('scorers ground effects, zeroes and decision-sensitive unknowns',
  [/trace|ground/i, /effects?/i, /(?:material|meaningful) zero(?:e)?s?/i, /decision[- ](?:sensitive|changing) unknowns/i,
    evidence, /source/i, /observations?/i],
  'Ground recorded effects, meaningful zeros and decision-changing unknowns in a source, observation or contract.',
  [/trace|ground/i, 'assume'], [/decision[- ](?:sensitive|changing) unknowns/i, 'guesswork']);

const missing = /missing evidence|evidence gaps/i;
rule('scorers identify evidence gaps',
  [/name|identify|disclose/i, missing],
  'Identify evidence gaps.',
  [/name|identify|disclose/i, 'conceal']);

const omitted = /omitted dependencies|missing dependencies/i;
rule('the Independence Axiom applies to omitted as well as recorded dependencies',
  [/independence axiom/i, /recorded|declared/i, omitted],
  'Assess declared and missing dependencies under the Independence Axiom.',
  [omitted, 'recorded dependencies']);

const conditions = /(?:same|shared|matched) operating conditions/i;
rule('the Information Axiom compares joint success under matched conditions',
  [/information axiom/i, /compar/i, /joint success|meeting all conditions together/i, conditions],
  'Use the Information Axiom to compare the chance of meeting all conditions together under matched operating conditions.',
  [conditions, 'different operating conditions'], [/joint success|meeting all conditions together/i, 'each isolated outcome']);

const reuse = /reuse|carry forward/i;
const digest = /(?:snapshot|input) SHA-256|digest of the (?:snapshot|input)/i;
const version = /(?:helper|checker) version/i;
const bothMatch = /\band\b.*\b(?:both match|are unchanged)\b/i;
rule('reviewers reuse facts only for a matching digest and helper version',
  [reuse, /reviewers|judges/i, /facts|findings/i, /only (?:when|if)/i, digest, version, bothMatch],
  'Carry forward findings across judges only if the digest of the input and checker version are unchanged.',
  [/\band\b/i, 'or'], [/only (?:when|if)/i, 'even if']);

const recheck = /recheck|recompute|run the checker again/i;
const change = /change|differ/i;
const changedIdentity = /(?:input|snapshot) bytes or (?:helper|checker) version/i;
rule('a correction, byte change or helper version change invalidates prior facts',
  [recheck, /correction/i, changedIdentity, change],
  'Recompute after a correction or when snapshot bytes or checker version differ.',
  [recheck, 'reuse'], [changedIdentity, 'input bytes and helper version']);

const changedGraft = /modifying graft|graft changes? (?:the )?synthesis/i;
const passingSources = /even (?:if|when) (?:both |the )?(?:source|parent) candidates passed/i;
rule('a modifying graft is rechecked even when each original candidate passed',
  [recheck, changedGraft, passingSources],
  'When a graft changes the synthesis, run the checker again even when both parent candidates passed.',
  [recheck, 'reuse prior findings'], [/even (?:if|when)/i, 'unless']);

const outside = /outside|separate from|external to/i;
rule('receipts stay outside the hashed design documents',
  [/receipts/i, outside, /candidate/i, /synthesis/i, /Markdown|documents/i],
  'Store receipts separate from candidate and synthesis documents.',
  [outside, 'inside']);
