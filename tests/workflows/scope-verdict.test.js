import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';
import { isVendored } from './vendored-paths.js';

// Declared instruction checks only: every authored review returns a Scope
// verdict, release and risk PRs keep a separate diligence PASS, and the driver
// checks receipts before publication. Each rule rejects removal and inversion
// and accepts independent wording; receipt and brief lines are wire contracts.
const root = `${import.meta.dir}/../..`;
const raw = (path) => readFileSync(`${root}/${path}`, 'utf8');
const plain = (text) => text.replace(/```[\s\S]*?```/g, '')
  .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/`/g, '').replace(/\s+/g, ' ');
const read = (path) => plain(raw(`skills/${path}`));
const diligence = 'axstack/references/diligence.md';
const publication = 'axstack/references/candidate-publication.md';
const review = 'axstack-review/references/review-candidate.md';
const receipt = 'axstack-review/references/review-receipt.md';
const readiness = 'axstack-watch/references/readiness.md';
const proof = 'axstack-watch/references/proven-verification.md';
const implement = 'axstack-implement/SKILL.md';

// Rules written with a reason are checked on their rule text only, never on the
// reason's wording, so that a reason can be reworded freely (R-REASON).
function rule(name, path, concepts, wording, inversions, ban) {
  test(`scope verdict: ${name}`, () => {
    checkRule(read(path), (text) => ban ? prohibits(text, ban, ...concepts) : requires(text, ...concepts),
      wording, inversions, concepts);
  });
}

rule('every authored PR review returns a Scope verdict at the same head and base', diligence,
  [/(?:every|each) authored PR review/i, /(?:returns?|records?|reports?) Scope: PASS\|FINDINGS\|UNKNOWN/i, /receipt/i, /same head and base/i],
  'Every authored PR review returns Scope: PASS|FINDINGS|UNKNOWN in its receipt at the same head and base as its verdict, because the reviewer already holds the diff and the intent.',
  [[/same head and base/i, 'previous head'], [/(?:every|each) authored PR review/i, 'an eligible small authored PR review']]);

rule('the Scope verdict performs every PR diligence check', diligence,
  [/Scope verdict performs every PR check/i, /each changed line/i, /accepted intent and exclusions/i,
    /both directions/i, /PR body, commits and author receipt/i, /against the diff/i,
    /author evidence/i, /red\/green logs/i, /full-suite failure rules/i],
  'The Scope verdict performs every PR check: each changed line against the accepted intent and exclusions in both directions, the PR body, commits and author receipt against the diff, author evidence and red/green logs, and the full-suite failure rules, so that folding the dispatch keeps its coverage.',
  [[/every PR check/i, 'selected PR checks']]);

rule('the fold replaces a dispatch and keeps diligence coverage', diligence,
  [/replaces a dispatch/i, /diligence coverage/i],
  'The fold replaces a dispatch, not diligence coverage.',
  [[/not diligence coverage/i, 'including diligence coverage']], /not diligence coverage/i);

// An ordinary PR's evidence must stay free of a separate diligence requirement.
const ordinaryEvidence = [/Scope evidence/i, /ordinary PR/i, /APPROVE with Scope: PASS/i, /same head and base/i];
const ordinaryDiligence = (text) => requires(text, /ordinary PR/i, /axstack-diligence|separate diligence|diligence PASS/i);
test('scope verdict: an ordinary PR needs APPROVE with Scope: PASS and no separate diligence', () => {
  const accepts = (text) => requires(text, ...ordinaryEvidence) && !ordinaryDiligence(text);
  checkRule(read(diligence), accepts,
    'For an ordinary PR, Scope evidence is APPROVE with Scope: PASS at the same head and base, because that reviewer already performed every PR check.',
    [[/APPROVE with Scope: PASS/i, 'APPROVE alone'],
      [/APPROVE with Scope: PASS at the same head and base/i, 'APPROVE with Scope: PASS at the same head and base and a separate axstack-diligence PASS']],
    ordinaryEvidence);
  for (const path of [diligence, readiness]) expect(ordinaryDiligence(read(path)), path).toBe(false);
  expect(ordinaryDiligence(plain(raw('docs/workflows.md')))).toBe(false);
});
test('scope verdict: reviewer probes on the universal and ordinary rules', () => {
  const text = read(diligence);
  const universal = (source) => requires(source, /(?:every|each) authored PR review/i,
    /(?:returns?|records?|reports?) Scope: PASS\|FINDINGS\|UNKNOWN/i, /receipt/i, /same head and base/i);
  expect(universal(text.replace('Every authored PR review returns', 'Each authored PR review records'))).toBe(true);
  const extra = text.replace(/(For an ordinary PR, Scope evidence is APPROVE with Scope: PASS at the same head and base)/,
    '$1 and a separate axstack-diligence PASS');
  expect(extra).not.toBe(text);
  expect(requires(extra, ...ordinaryEvidence) && !ordinaryDiligence(extra)).toBe(false);
});

rule('release and risk PRs need both the Scope pass and a separate diligence pass', diligence,
  [/release PR/i, /risk PR/i, /\bboth\b/i, /APPROVE with Scope: PASS/i, /separate axstack-diligence PASS/i, /same head and base/i],
  'A release PR or a risk PR requires both APPROVE with Scope: PASS and a separate axstack-diligence PASS at the same head and base, because an independent second reading earns its cost there.',
  [[/\bboth\b/i, 'either']]);

rule('a risk PR is the review-depth risk list', diligence,
  [/risk PR/i, /merge-risk list/i, /merge, dispatch or authority rules/i, /driver or reviewer/i,
    /security, data-loss or major-design concern/i],
  'A risk PR touches the merge-risk list, changes merge, dispatch or authority rules, or carries a driver or reviewer flag for a security, data-loss or major-design concern.',
  [[/merge, dispatch or authority rules/i, 'documentation']]);

rule('an unknown risk classification counts as risk', diligence,
  [/unknown risk classification/i, /counts as risk/i],
  'Any unknown risk classification counts as risk, because a guess must fail safe.',
  [[/counts as risk/i, 'counts as ordinary']]);

rule('the reviewer rechecks the driver risk class against the diff', diligence,
  [/driver classifies/i, /before review/i, /reviewer rechecks/i, /risk class/i, /diff/i],
  'The driver classifies each PR before review and the reviewer rechecks the risk class against the diff, so that a missed risk path still gets a second reading.',
  [[/rechecks/i, 'assumes']]);

rule('risk classification leaves merge authority unchanged', diligence,
  [/risk classification/i, /review depth only/i, /leaves merge authority unchanged/i],
  'Risk classification sets review depth only and leaves merge authority unchanged.',
  [[/leaves merge authority unchanged/i, 'grants merge authority']]);

rule('Scope FINDINGS returns to the author and blocks', diligence,
  [/Scope: FINDINGS/, /returns to/i, /responsible package or integration author/i,
    /existing session/i, /worktree/i, /same round/i, /blocks merge-ready/i],
  'Scope: FINDINGS returns to the responsible package or integration author in its existing session and worktree in the same round and blocks merge-ready.',
  [[/blocks merge-ready/i, 'permits merge-ready']]);
rule('Scope UNKNOWN holds with a recorded reason', diligence,
  [/Scope: UNKNOWN/, /holds merge-ready/i, /reason recorded/i, /driver disposition/i],
  'Scope: UNKNOWN holds merge-ready with its reason recorded for driver disposition.',
  [[/holds merge-ready/i, 'permits merge-ready']]);
rule('a disposition never converts unknown evidence into a pass', diligence,
  [/disposition/i, /unknown evidence/i, /pass/i],
  'A disposition never converts unknown evidence into a pass.',
  [[/never converts/i, 'converts']], /never converts/i);
rule('a missing or stale Scope receipt is never Scope evidence', diligence,
  [/missing or stale Scope receipt/i, /Scope evidence/i],
  'A missing or stale Scope receipt never counts as Scope evidence.',
  [[/never counts/i, 'counts']], /never counts/i);
rule('every head or base change invalidates the Scope receipt', diligence,
  [/every head or base change/i, /invalidates/i, /Scope receipt/i, /fresh/i, /review/i],
  'Every head or base change invalidates the Scope receipt and requires fresh review and Scope evidence.',
  [[/invalidates/i, 'preserves']]);
rule('the Scope reviewer keeps the mapped reviewer, independence and checkout rules', diligence,
  [/keep/i, /authored mode.s mapped reviewer/i, /non-author\/non-owner session independence/i, /checkout rules/i],
  "Keep the authored mode's mapped reviewer, non-author/non-owner session independence and checkout rules.",
  [[/keep/i, 'drop']]);

// D5: separate diligence outside PRs keeps its dispatch.
rule('research keeps its source re-open dispatch', 'axstack-research/SKILL.md',
  [/before the driver folds verified claims/i, /dispatch axstack-diligence/i, /reopen cited sources/i, /answer-changing claims/i],
  'Before the driver folds verified claims, dispatch axstack-diligence to reopen cited sources for answer-changing claims.',
  [[/dispatch axstack-diligence/i, 'let the driver judge']]);
rule('a spec draft keeps its diligence against the Align decisions', 'axstack-spec/SKILL.md',
  [/before user approval/i, /run axstack-diligence/i, /first draft/i, /Align decisions/i],
  'Before user approval, run axstack-diligence on the first draft and the approval revision against the Align decisions.',
  [[/run axstack-diligence/i, 'let the driver read']]);
rule('tickets keep the acceptance-map diligence', 'axstack-tickets/SKILL.md',
  [/before accepting the map/i, /dispatch axstack-diligence/i, /every spec acceptance item maps/i],
  "Before accepting the map, dispatch axstack-diligence to confirm every spec acceptance item maps to a capability's acceptance.",
  [[/dispatch axstack-diligence/i, 'let the driver judge']]);
rule('article diligence under local artifacts is unchanged', diligence,
  [/non-repository research\/article diligence/i, /uses Local artifacts/i, /independently reopened sources/i],
  'Explicit non-repository research/article diligence uses Local artifacts with independently reopened sources.',
  [[/independently reopened sources/i, 'author summaries']]);
rule('a release PR body keeps its diligence before publication', publication,
  [/release PR/i, /dispatch axstack-diligence/i, /release PR body/i, /merged PRs/i, /before publication/i],
  'For a release PR, dispatch axstack-diligence to check the release PR body against the merged PRs before publication.',
  [[/dispatch axstack-diligence/i, 'let the driver skim']]);

// D5: the driver-owned pre-publication receipt check replaces the dispatch.
rule('the driver itself checks every receipt against its evidence folder before publication', publication,
  [/before publication/i, /driver itself checks/i, /each package and integration receipt/i, /evidence folder/i,
    /red\/green logs/i, /counts, SHAs and paths/i],
  'Before publication the driver itself checks each package and integration receipt against its evidence folder for named red/green logs and matching counts, SHAs and paths, so that review starts from backed receipts.',
  [[/before publication/i, 'after merge'], [/driver itself checks/i, 'driver trusts']]);
rule('driver readback never supplies Scope PASS', publication,
  [/driver readback/i, /Scope: PASS/],
  'Driver readback never supplies Scope: PASS.', [[/never supplies/i, 'supplies']], /never supplies/i);
test('scope verdict: the pre-publication receipt check dispatches no diligence', () => {
  const text = read(publication);
  const dispatches = (source) => requires(source, /(?:dispatch|send|delegate|run)\w* axstack-diligence/i, /evidence folder/i);
  expect(dispatches(text)).toBe(false);
  expect(dispatches(`${text} Before publication, dispatch axstack-diligence to check each receipt against its evidence folder.`)).toBe(true);
  expect(dispatches(`${text} Send axstack-diligence to compare every receipt with its evidence folder.`)).toBe(true);
});

// Review dispatch and receipts.
rule('Scope review follows remote publication', review,
  [/Scope verdict/i, /after publication/i, /confirmed remote head/i, /pinned base/i],
  'The reviewer returns the Scope verdict after publication at the confirmed remote head and pinned base.',
  [[/after publication/i, 'before publication']]);
rule('review candidate returns Scope findings by the same repair route', review,
  [/Scope: FINDINGS/i, /same repair route/i],
  'Scope: FINDINGS uses that same repair route.', [[/same repair route/i, 'approval route']]);
rule('review candidate Scope UNKNOWN holds merge-ready', review,
  [/Scope: UNKNOWN\s+(?:holds?|blocks?) merge-ready/i],
  'Scope: UNKNOWN blocks merge-ready.', [[/holds?|blocks?/i, 'permits']]);
rule('Scope verdict is bound to the receipt head and base', receipt,
  [/Scope: verdict/i, /bound to/i, /same head and base/i, /Reviewer: line/i],
  'The Scope: verdict is bound to the same head and base as the Reviewer: line.',
  [[/same head and base/i, 'previous head only']]);
rule('authored receipts report the PR checks with the verdict', receipt,
  [/authored review/i, /reports/i, /PR checks/i, /evidence and limits/i, /Scope verdict|that verdict/i],
  'Every authored review reports the PR checks, evidence and limits with that verdict.',
  [[/reports/i, 'omits']]);
test('scope verdict: receipt wire follows Verdict and needs a verdict in authored mode', () => {
  const source = raw(`skills/${receipt}`);
  const line = 'Scope: <PASS | FINDINGS | UNKNOWN | n/a — peer>';
  const accepts = (text) => /^Verdict:[^\n]*\nScope: <PASS \| FINDINGS \| UNKNOWN \| n\/a — peer>$/m.test(text)
    && text.match(/^Scope:/gm)?.length === 1;
  expect(accepts(source)).toBe(true);
  expect(accepts(source.replace(line, ''))).toBe(false);
  expect(accepts(source.replace(line, line.replace('n/a — peer', 'n/a — separate diligence')))).toBe(false);
  expect(accepts(source.replace(line, `${line}\n${line}`))).toBe(false);
});
test('scope verdict: brief carries scope identity and the risk class', () => {
  const source = raw('skills/axstack-review/references/candidate-brief.md');
  const line = 'Risk class: <ordinary | release | risk> — <reason; unknown counts as risk>';
  const accepts = (text) => text.split('\n').includes(line)
    && /^Scope: <spec rev or linked issue \+ ticket \+ current base \+ exclusions>$/m.test(text)
    && !/^Combined review:/m.test(text);
  expect(accepts(source)).toBe(true);
  expect(accepts(source.replace(line, ''))).toBe(false);
  expect(accepts(source.replace(/^Scope:.*$/m, 'Scope: PASS'))).toBe(false);
  expect(accepts(`${source}\nCombined review: <yes | no>`)).toBe(false);
});

// The merge predicate states the replacement plainly.
rule('readiness takes APPROVE with Scope PASS for an ordinary PR', readiness,
  [/Scope evidence/i, /APPROVE with Scope: PASS/i, /ordinary PR/i, /exact head and base/i],
  'Scope evidence for an ordinary PR is APPROVE with Scope: PASS at the exact head and base.',
  [[/APPROVE with Scope: PASS/i, 'APPROVE alone']]);
rule('readiness keeps separate diligence for release and risk PRs', readiness,
  [/release PR or risk PR/i, /also needs/i, /separate diligence PASS/i],
  'A release PR or risk PR also needs a separate diligence PASS there.',
  [[/also needs/i, 'skips']]);
rule('readiness treats an unknown risk classification as risk', readiness,
  [/unknown risk classification/i, /counts as risk/i],
  'An unknown risk classification counts as risk.', [[/counts as risk/i, 'counts as ordinary']]);
rule('failed, unknown, missing or stale Scope blocks readiness', readiness,
  [/Scope: FINDINGS/i, /Scope: UNKNOWN/i, /missing or stale Scope receipt/i, /blocks merge-ready/i],
  'Scope: FINDINGS, Scope: UNKNOWN or a missing or stale Scope receipt blocks merge-ready.',
  [[/blocks merge-ready/i, 'allows merge-ready']]);
rule('a same-provider Scope PASS leaves the distinct-provider term unmet', readiness,
  [/single-provider preset/i, /same-provider Scope: PASS/i, /leaves this term unmet/i],
  'In a single-provider preset a same-provider Scope: PASS leaves this term unmet, because one provider gives no cross-provider reading.',
  [[/leaves this term unmet/i, 'meets this term']]);
rule('verification uses Scope evidence at the exact head and base', proof,
  [/verification requires/i, /Scope evidence/i, /exact head and base/i],
  'Verification requires Scope evidence at the exact head and base.',
  [[/requires/i, 'ignores']]);

rule('implement returns Scope findings within the round', implement,
  [/Scope: FINDINGS/i, /return to/i, /same package\/integration repair route/i, /within the review round/i],
  'Scope: FINDINGS and diligence FINDINGS return to the same package/integration repair route within the review round.',
  [[/return to/i, 'advance without']]);
rule('base-only retargets require fresh review and Scope evidence', implement,
  [/any head or base change/i, /requires fresh review/i, /Scope evidence/i, /base-only retargets/i],
  'Any head or base change requires fresh review and Scope evidence, including base-only retargets.',
  [[/requires fresh review/i, 'retains old review']]);
rule('authored publication requires the reviewer receipt and Scope evidence', 'axstack-review/SKILL.md',
  [/authored mode requires/i, /one current eligible configured reviewer receipt/i, /Scope evidence/i],
  'Authored mode requires its one current eligible configured reviewer receipt and current Scope evidence.',
  [[/requires/i, 'ignores']]);
rule('driver dispositions cannot replace required passes', 'axstack/references/advised-holds.md',
  [/disposition/i, /required Scope: PASS/i, /diligence PASS/i],
  'A disposition never substitutes for a required Scope: PASS or diligence PASS.',
  [[/never substitutes/i, 'substitutes']], /never substitutes/i);

// Discoverability at each consumer boundary instead of copied policy.
for (const path of [
  'axstack/references/lifecycle.md', 'axstack/references/pr-chain.md',
  'axstack/references/role-roster.md', 'axstack/references/autopilot.md',
  'axstack/references/advised-holds.md', 'axstack-watch/references/escalation.md',
  'axstack-watch/references/readiness.md', 'axstack-watch/references/proven-verification.md',
  'axstack-review/SKILL.md', 'axstack-review/references/review-candidate.md',
  'axstack-implement/SKILL.md', 'axstack-implement/references/step-back.md',
]) {
  test(`scope verdict: ${path} loads the Scope verdict`, () => {
    const refs = loadedReferences(raw(`skills/${path}`));
    expect(refs.some((ref) => /(?:^|\/)diligence\.md#scope-verdict$/.test(ref))).toBe(true);
  });
}

// Spec acceptance: no small-work eligibility limit on the Scope verdict remains.
test('scope verdict: no shipped text limits the Scope verdict to small or non-risk work', () => {
  const shipped = [
    ...readdirSync(`${root}/skills`, { recursive: true }).filter((path) => path.endsWith('.md')
      && !isVendored(`skills/${path}`) && !path.startsWith('axstack/sandbox/')).map((path) => `skills/${path}`),
    'docs/workflows.md',
  ];
  const notes = ['mixed', 'codex-only', 'claude-only'].flatMap((preset) => JSON.parse(raw(`profiles/presets/${preset}.json`))
    .roles.map((role) => [`profiles/presets/${preset}.json ${role.id}`, role.notes ?? '']));
  const texts = [...shipped.map((path) => [path, plain(raw(path))]), ...notes];
  // A limit in any wording: the Scope verdict or a combined route tied to small or non-risk work.
  const limits = (text) => requires(text, /Scope verdict|Scope: PASS|combined/i,
    /\bonly\b|limited to|restricted to|eligible/i, /small|non-risk/i);
  expect(limits('Only small PRs return the Scope verdict.')).toBe(true);
  expect(limits('The combined route is limited to non-risk work.')).toBe(true);
  expect(limits('Every authored PR review returns the Scope verdict.')).toBe(false);
  expect(texts.filter(([, text]) => limits(text)).map(([path]) => path)).toEqual([]);
  const stale = /eligible small|non-risk-path|combined review|combined reviewer|combined Scope|combined receipt|applicable diligence/i;
  expect(texts.filter(([, text]) => stale.test(text)).map(([path]) => path)).toEqual([]);
});

// The shared-checks section states when diligence is dispatched at all.
rule('diligence is dispatched only for release PRs, risk PRs and outside-PR checks', diligence,
  [/dispatch axstack-diligence only for a release PR, a risk PR or the outside-PR checks/i],
  'Dispatch axstack-diligence only for a release PR, a risk PR or the outside-PR checks below, because an ordinary PR gets these checks in its Scope verdict.',
  [[/only for a release PR, a risk PR or the outside-PR checks/i, 'for every PR']]);

// Scope timing: implementation candidates after publication, adopted repairs before it.
const repair = 'axstack-watch/references/repair-publication.md';
rule('an implementation candidate gets its Scope verdict after publication', review,
  [/implementation candidate/i, /returns the Scope verdict after publication/i, /confirmed remote head and pinned base/i],
  'For an implementation candidate the reviewer returns the Scope verdict after publication at the confirmed remote head and pinned base.',
  [[/after publication/i, 'before any push']]);
rule('an adopted-PR repair gets its Scope verdict at the local head before publication', review,
  [/adopted-PR repair/i, /Scope verdict/i, /exact local (?:candidate )?(?:head|SHA|revision)/i, /before publication/i],
  'For an adopted-PR repair the reviewer returns the Scope verdict at the exact local head and pinned base before publication.',
  [[/before publication/i, 'after publication']]);
rule('an adopted repair reads back the reviewed pair after publication', repair,
  [/after publication/i, /driver reads back/i, /remote head and base equal the reviewed (?:pair|revision and base)/i],
  'After publication the driver reads back that the remote head and base equal the reviewed pair.',
  [[/equal the reviewed/i, 'differ from the reviewed']]);
rule('the adopted repair receipt carries the local Scope verdict', repair,
  [/receipt/i, /Scope verdict/i, /exact local revision and (?:pinned )?base/i],
  'That receipt holds the Scope verdict for the exact local revision and pinned base.',
  [[/exact local revision/i, 'remote head']]);
rule('publication limits post-push Scope to implementation candidates', publication,
  [/implementation candidate/i, /Scope verdict follows publication/i, /confirmed remote head/i],
  'For an implementation candidate the Scope verdict follows publication at the confirmed remote head and pinned base.',
  [[/follows publication/i, 'precedes local review']]);
test('scope verdict: post-publication Scope timing always names implementation candidates', () => {
  const unqualified = (text) => requires(text, /Scope verdict/i, /after publication|follows publication|follows remote readback/i)
    && !requires(text, /Scope verdict/i, /after publication|follows publication|follows remote readback/i, /implementation candidate/i);
  for (const path of [read(review), read(publication), plain(raw('docs/workflows.md'))]) expect(unqualified(path)).toBe(false);
  expect(unqualified('The authored reviewer returns the Scope verdict after publication at the remote head.')).toBe(true);
  expect(unqualified('For an implementation candidate the Scope verdict follows publication.')).toBe(false);
  expect(requires(plain(raw('docs/workflows.md')), /adopted-PR repair/i, /Scope verdict/i, /before publication/i)).toBe(true);
});

// Presets: diligence is for release and risk PRs and outside-PR claims; the
// authored reviewers return the Scope verdict in every preset.
for (const preset of ['mixed', 'codex-only', 'claude-only']) {
  test(`scope verdict: ${preset} notes match the Scope verdict`, () => {
    const roles = JSON.parse(raw(`profiles/presets/${preset}.json`)).roles;
    const note = (id) => roles.find((role) => role.id === id)?.notes ?? '';
    expect(note('axstack-diligence')).toMatch(/release and risk PRs/i);
    expect(note('axstack-diligence')).not.toMatch(/receipt/i);
    expect(note('axstack-reviewer-secondary')).toMatch(/Scope verdict/i);
    if (preset === 'mixed') expect(note('axstack-reviewer-primary')).toMatch(/Scope verdict/i);
  });
}
