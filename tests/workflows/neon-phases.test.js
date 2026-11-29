import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires } from './prose-contract.js';

// Declared phase contracts for mixed Neon/Opus seats (r4 §2–3); not live dispatch proof.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const arena = 'skills/axstack-brainstorm/references/arena.md';
const brainstorm = 'skills/axstack-brainstorm/SKILL.md';
const spec = 'skills/axstack-spec/SKILL.md';
const tickets = 'skills/axstack-tickets/SKILL.md';
const research = 'skills/axstack-research/SKILL.md';
const scout = 'skills/axstack-scout/SKILL.md';
const roster = 'skills/axstack/references/role-roster.md';
const contracts = 'skills/axstack/references/contracts.md';
const align = 'skills/axstack-align/SKILL.md';

// [name, path, concepts, rewording, inversions]
const required = [
  ['mixed arena adds a required Opus and a Neon candidate', arena,
    [/mixed/i, /required/i, /`axstack-arena-candidate-opus`/, /`axstack-arena-candidate-neon`/],
    'Mixed runs add the required `axstack-arena-candidate-opus` and `axstack-arena-candidate-neon`.',
    [[/required/i, 'optional']]],
  ['Neon candidate is attempted at every mixed brainstorm under reserve', arena,
    [/attempt/i, /`axstack-arena-candidate-neon`/, /every mixed brainstorm/i, /reserve/i],
    'Every mixed brainstorm attempts `axstack-arena-candidate-neon`, also under the reserve.',
    [[/every/i, 'no']]],
  ['Neon absence is disclosed in the synthesis and the arena continues', arena,
    [/Neon/, /exhaust/i, /unavailab/i, /missing proposal/i, /reason/i, /synthesis/i, /continue/i, /required seats and floors/i],
    'When Neon is confirmed exhausted or unavailable, state the missing proposal and its reason in the synthesis and continue if the required seats and floors hold.',
    [[/continue/i, 'stop']]],
  ['Rung 1 records a base sharing the driver model', arena,
    [/Rung 1/i, /records?/i, /base/i, /shares/i, /model/i],
    'At Rung 1 the driver records whether the chosen base shares its own model.',
    [[/records?/i, 'hides']]],
  ['round 2 excludes the Opus judge own-model vote', arena,
    [/Opus candidate/i, /provenance map/i, /exclude/i, /Opus judge/i, /score/i, /recommendation/i, /official comparison/i],
    'For an Opus candidate the driver excludes, via its private provenance map, the Opus judge score and recommendation for it from the official comparison.',
    [[/exclude/i, 'include']]],
  ['Astra and earlier non-Opus judging assess an Opus proposal', arena,
    [/Astra/, /non-Opus/i, /independent assessment/i],
    'Only the Astra judge and earlier non-Opus judging give the independent assessment.',
    [[/independent/i, 'shared']]],
  ['mixed Spec dispatches a fresh report-only Opus planner before drafting', spec,
    [/mixed/i, /before drafting/i, /non-Opus driver/i, /fresh/i, /report-only/i, /`axstack-planner-opus`/, /selected design/i, /aligned scope/i],
    'In mixed Spec, before drafting, a non-Opus driver passes the selected design or aligned scope to a fresh report-only `axstack-planner-opus`.',
    [[/before drafting/i, 'after approval']]],
  ['planner returns sequence, dependencies and verification', spec,
    [/returns/i, /implementation sequence/i, /dependencies/i, /verification steps/i],
    'The planner returns an implementation sequence with dependencies and verification steps.',
    [[/returns/i, 'omits']]],
  ['an Opus driver refines directly', spec,
    [/Opus driver/i, /refinement itself|refines (?:it )?(?:directly|itself)/i],
    'An Opus driver refines directly.',
    [[/itself|directly/i, 'by delegation']]],
  ['an unavailable planner holds drafting', spec,
    [/unavailable planner/i, /holds/i, /drafting/i],
    'Drafting holds on an unavailable planner.',
    [[/holds/i, 'skips']]],
  ['the draft adopts the plan or records each deviation', spec,
    [/adopts the plan/i, /records/i, /each substantive deviation/i, /reason/i],
    'The draft either adopts the plan or records each substantive deviation with its reason.',
    [[/records/i, 'drops']]],
  ['the planner stays apart from candidates and authors', spec,
    [/planner/i, /apart|separate/i, /candidate/i, /author/i],
    'Keep the planner separate from candidate and author sessions.',
    [[/apart|separate/i, 'merged']]],
  ['web readers verify an X post from its original', research,
    [/answer-changing X post/i, /web readers/i, /original/i, /cite/i, /URL/, /date/i, /corroborat/i],
    'For an answer-changing X post, web readers open the original, cite its URL and date and corroborate material claims.',
    [[/original/i, 'summary']]],
  ['missing X access or corroboration stays visible', research,
    [/stays unverified/i, /access/i, /corroboration/i, /missing/i],
    'When access or corroboration is missing, name what stays unverified.',
    [[/stays unverified/i, 'is verified']]],
  ['mixed web and code classes add a Neon reader', research,
    [/mixed/i, /web or code class/i, /`axstack-research-web-neon`/, /`axstack-research-code-neon`/, /same brief/i, /reserve/i],
    'In mixed, a needed web or code class also sends `axstack-research-web-neon` or `axstack-research-code-neon` the same brief, even under the reserve.',
    [[/same brief/i, 'a different brief']]],
  ['Neon -high is chosen before dispatch and pinned', research,
    [/-high/, /before dispatch/i, /harder brief/i, /record/i, /pin/i],
    'Pick the `-high` variant before dispatch for a materially harder brief, and record and pin it.',
    [[/before dispatch/i, 'after the receipt']]],
  ['a completed Neon branch counts toward the two-provider floor', research,
    [/completed Neon branch/i, /distinct provider/i, /two-provider floor/i],
    'A completed Neon branch is one distinct provider for the two-provider floor.',
    [[/completed/i, 'absent']]],
  ['an absent Neon seat is recorded with brief, binding and reason', research,
    [/absent Neon seat/i, /record/i, /brief/i, /binding/i, /reason/i],
    'Record each absent Neon seat with its brief, binding and reason.',
    [[/record/i, 'ignore']]],
  ['research records per-seat findings, contradictions and misses', research,
    [/distinct valid findings/i, /contradictions/i, /material misses/i, /each seat/i],
    'For each seat, record distinct valid findings, contradictions and material misses per claim.',
    [[/material misses/i, 'agreements only']]],
  ['mixed Scout adds a Neon seat per facet', scout,
    [/mixed/i, /each facet/i, /`axstack-explore-codebase-neon`/, /same brief/i, /incumbent seats stay required/i],
    'In mixed, each facet also sends `axstack-explore-codebase-neon` the same brief, and both incumbent seats stay required.',
    [[/same brief/i, 'a narrower brief']]],
  ['an unavailable Scout Neon seat is recorded and incumbent evidence carries', scout,
    [/unavailable Neon seat/i, /absent/i, /reason/i, /carry/i, /evidence forward/i],
    'Record an unavailable Neon seat absent with its reason and carry the pair evidence forward.',
    [[/carry/i, 'discard']]],
  ['mixed authors bind Opus high', roster,
    [/`axstack-author`/, /Opus high in mixed/i],
    '`axstack-author` writes each package, Opus high in mixed.',
    [[/Opus high/i, 'Sol xhigh']]],
  ['roster binds the mixed candidates and planner', roster,
    [/Mixed adds/i, /`axstack-arena-candidate-opus`/, /`axstack-arena-candidate-neon`/, /`axstack-planner-opus`/, /report-only/i],
    'Mixed adds `axstack-arena-candidate-opus`, `axstack-arena-candidate-neon` and the report-only `axstack-planner-opus`.',
    [[/report-only/i, 'writer']]],
  ['roster binds the mixed Neon readers', roster,
    [/`axstack-research-web-neon`/, /`axstack-research-code-neon`/, /`axstack-explore-codebase-neon`/, /Neon medium/i, /-high/],
    'Neon medium readers `axstack-research-web-neon`, `axstack-research-code-neon` and `axstack-explore-codebase-neon` have `-high` variants.',
    [[/Neon medium/i, 'Neon low']]],
  ['confirmed exhaustion makes a Neon seat absent', roster,
    [/confirmed exhaustion/i, /Neon seat/i, /absent/i],
    'A Neon seat with confirmed exhaustion is absent too.',
    [[/confirmed exhaustion/i, 'a guessed reset']]],
  ['only the mixed intake driver choice reads quota', contracts,
    [/mixed intake/i, /driver/i, /quota/i],
    'The mixed intake driver choice alone reads quota.',
    [[/mixed intake/i, 'every dispatch']]],
];

const forbidden = [
  ['Standalone Brainstorm launches no planner', brainstorm, /\bno planner\b/i,
    [/standalone/i, /synthesis/i], 'Standalone Brainstorm ends at synthesis and dispatches no planner.'],
  ['Shared model families add no provider', arena, /\bnever\b/i,
    [/shared model famil/i, /extra providers?/i], 'Shared model families never count as extra providers.'],
  ['Tickets dispatches no second planner', tickets, /\bno second planner\b/i,
    [/consumes?/i, /approved/i, /Opus plan/i], 'Tickets consumes the approved Opus plan and dispatches no second planner.'],
  ['web readers add no X specialist', research, /\bnever\b/i,
    [/substitute X specialist/i], 'Never add a substitute X specialist.'],
  ['a Neon branch never replaces required named seats', research, /\bnever\b/i,
    [/required Claude or Codex seat/i, /Sol/], 'It never satisfies a required Claude or Codex seat or removes the Sol attempt.'],
  ['an absent Neon seat never corroborates or substitutes', research, /\bnever\b/i,
    [/absent Neon seat/i, /corroboration/i, /substitute/i], 'Never count an absent Neon seat toward corroboration or substitute another model.'],
  ['single-provider presets request no mixed seat', roster, /\bnever\b/i,
    [/single-provider presets/i, /mixed Opus or Neon seats/i], 'Single-provider presets never request the mixed Opus or Neon seats.'],
];

for (const [name, path, concepts, rewording, inversions] of required) {
  test(`neon phases: ${name}`, () => {
    checkRule(read(path), (text) => requires(text, ...concepts), rewording, inversions, concepts);
  });
}

for (const [name, path, prohibition, concepts, rewording] of forbidden) {
  test(`neon phases: ${name}`, () => {
    checkRule(read(path), (text) => prohibits(text, prohibition, ...concepts), rewording,
      [[prohibition, 'always']], concepts);
  });
}

test('neon phases: fresh phase prose requests no retired Grok seat', () => {
  for (const path of [arena, brainstorm, spec, tickets, research, scout, roster, contracts, align]) {
    const text = read(path);
    expect(text, path).not.toMatch(/axstack-(?:arena-candidate-grok|research-x)\b/);
    expect(text, path).not.toMatch(/\bGrok\b/i);
    expect(text, path).not.toMatch(/\(requirements, code, execution, web, X\)|once configured, X\b/);
  }
});

test('neon phases: no-Grok guard catches a reintroduced seat', () => {
  for (const sample of ['Dispatch `axstack-research-x`.', 'X uses Grok.', 'Add `axstack-arena-candidate-grok`.']) {
    expect(/axstack-(?:arena-candidate-grok|research-x)\b|\bGrok\b/i.test(sample)).toBe(true);
  }
});
