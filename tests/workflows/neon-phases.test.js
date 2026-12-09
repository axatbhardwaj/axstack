import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, requires } from './prose-contract.js';

// Declared phase contracts for mixed Neon/Opus seats; not live dispatch proof.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');
const arena = 'skills/axstack-brainstorm/references/arena.md';
const brainstorm = 'skills/axstack-brainstorm/SKILL.md';
const spec = 'skills/axstack-spec/SKILL.md';
const tickets = 'skills/axstack-tickets/SKILL.md';
const research = 'skills/axstack-research/SKILL.md';
const scout = 'skills/axstack-scout/SKILL.md';
const roster = 'skills/axstack/references/role-roster.md';
const align = 'skills/axstack-align/SKILL.md';

const required = [
  ['mixed arena adds a required Opus and a Neon candidate', arena,
    [/mixed/i, /required/i, /`axstack-arena-candidate-opus`/, /`axstack-arena-candidate-neon`/],
    'Mixed runs add the required `axstack-arena-candidate-opus` and `axstack-arena-candidate-neon`.',
    [[/required/i, 'optional']],
    (t) => t.replace(/\boptional\s+`axstack-arena-candidate-neon`/gi, '`axstack-arena-candidate-neon`')],
  ['Neon absence is disclosed in the synthesis and the arena continues', arena,
    [/Neon/, /exhaust/i, /unavailab/i, /missing proposal/i, /reason/i, /synthesis/i, /continue/i, /required seats and floors/i],
    'When Neon is confirmed exhausted or unavailable, state the missing proposal and its reason in the synthesis and continue if the required seats and floors hold.',
    [[/continue/i, 'stop']]],
  ['Rung 1 records a base sharing the driver model', arena,
    [/Rung 1/i, /records?/i, /base/i, /shares/i, /model/i],
    'At Rung 1 the driver records whether the chosen base shares its own model.',
    [[/records?/i, 'hides']]],
  ['round 2 excludes the Neon judge own-model vote', arena,
    [/Neon candidate/i, /provenance map/i, /exclude/i, /Neon judge/i, /score/i, /recommendation/i, /official comparison/i],
    'For a Neon candidate the driver excludes, via its private provenance map, the Neon judge score and recommendation for it from the official comparison.',
    [[/exclude/i, 'include']]],
  ['mixed advisers include Neon alongside Codex and Claude', align,
    [/`axstack-advisor-codex`/, /`axstack-advisor-claude`/, /mixed/i, /`axstack-advisor-neon`/, /independently/i],
    'Consult `axstack-advisor-codex`, `axstack-advisor-claude`, and in mixed `axstack-advisor-neon` independently.',
    [[/independently/i, 'together']]],
  ['mixed Spec dispatches a fresh report-only Opus planner before drafting', spec,
    [/mixed/i, /before drafting/i, /non-Opus driver/i, /fresh/i, /report-only/i, /`axstack-planner-opus`/, /selected design/i, /aligned scope/i],
    'In mixed Spec, before drafting, a non-Opus driver passes the selected design or aligned scope to a fresh report-only `axstack-planner-opus`.',
    [[/before drafting/i, 'after approval']]],
  ['an Opus driver refines directly', spec,
    [/Opus driver/i, /refines (?:it )?(?:directly|itself)/i],
    'An Opus driver refines directly.',
    [[/directly|itself/i, 'by delegation']]],
  ['an unavailable planner holds drafting', spec,
    [/unavailable planner/i, /holds/i, /drafting/i],
    'Drafting holds on an unavailable planner.',
    [[/holds/i, 'skips']]],
  ['web readers verify an X post from its original', research,
    [/answer-changing X post/i, /web readers/i, /original/i, /cite/i, /URL/, /date/i, /corroborat/i],
    'For an answer-changing X post, web readers open the original, cite its URL and date and corroborate material claims.',
    [[/original/i, 'summary']]],
  ['mixed Scout binds a Neon third seat', scout,
    [/mixed/i, /`axstack-explore-codebase-neon`/, /third seat/i],
    'In mixed the third seat is `axstack-explore-codebase-neon`.',
    [[/third seat/i, 'base seat']]],
  ['Scout base and dispatched second seats stay required', scout,
    [/base seat/i, /dispatched Terra or Luna seat/i, /required/i],
    'The base seat and any dispatched Terra or Luna seat are required.',
    [[/required/i, 'optional']]],
  ['mixed authors bind Opus medium', roster,
    [/`axstack-author`/, /Opus medium in mixed/i],
    '`axstack-author` writes each package, Opus medium in mixed.',
    [[/Opus medium/i, 'Sol xhigh']]],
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
  ['single-provider presets request no mixed seat', roster, /\bnever\b/i,
    [/single-provider presets/i, /mixed Opus or Neon seats/i], 'Single-provider presets never request mixed Opus or Neon seats.'],
];

for (const [name, path, concepts, rewording, inversions, norm = (t) => t] of required) {
  test(`neon phases: ${name}`, () => {
    checkRule(norm(read(path)), (text) => requires(text, ...concepts), rewording, inversions, concepts);
  });
}

for (const [name, path, prohibition, concepts, rewording] of forbidden) {
  test(`neon phases: ${name}`, () => {
    checkRule(read(path), (text) => prohibits(text, prohibition, ...concepts), rewording,
      [[prohibition, 'always']], concepts);
  });
}

test('neon phases: fresh phase prose requests no retired seat', () => {
  for (const path of [arena, brainstorm, spec, tickets, research, scout, roster, align]) {
    const text = read(path);
    expect(text, path).not.toMatch(/axstack-(?:arena-candidate-grok|research-x|arena-judge-opus)\b/);
    expect(text, path).not.toMatch(/\bGrok\b/i);
    expect(text, path).not.toMatch(/\(requirements, code, execution, web, X\)|once configured, X\b/);
  }
});
