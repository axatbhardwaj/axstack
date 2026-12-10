import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, denied, prohibits, requires, ruleText as textOf, sentences } from './prose-contract.js';

// Declared instruction checks only (R-CUT-5, R-GAP-1); not live dispatch proof.
// Each rule is checked for removal, inversion and two independent rewordings.
// Per R-REASON the checks read rule text only: a rule's reason is never asserted.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8').replace(/\s+/g, ' ');
const roster = () => read('skills/axstack/references/role-roster.md');
const readers = () => roster().split('## Research and Scout readers')[1] ?? '';
const research = () => read('skills/axstack-research/SKILL.md');
const workflows = () => read('docs/workflows.md');
const installation = () => read('docs/installation.md');
const scout = () => read('skills/axstack-scout/SKILL.md');
const preset = (name) => JSON.parse(readFileSync(`${root}/profiles/presets/${name}.json`, 'utf8')).roles;
// Required labels hold words the denial guard reads as negation.
const unmask = (text) => text.replace(/not-found/gi, 'absence').replace(/optional[- ]seat/gi, 'seat');
// An exception clause inverts a condition, so a rule clause holding one is rejected.
const noException = /^(?![\s\S]*\b(?:unless|except)\b)/i;
const ruleText = (concepts, mask = (text) => text) => (text) => requires(mask(text), ...concepts, noException);
const check = (source, accepts, rewordings, inversions, concepts) => {
  for (const rewording of rewordings) checkRule(source, accepts, rewording, inversions, concepts);
};
const rule = (name, source, concepts, rewordings, inversions, mask) => test(name, () =>
  check(source(), ruleText(concepts, mask), rewordings, inversions, concepts));

rule('one reader per source class or facet is the default', readers,
  [/\bone (?:reader|seat)\b/i, /class(?:es)? or facets?/i, /\bdefault\b|\bstarts? with\b/i, /base seat/i],
  ['By default each source class or facet gets one reader which is the preset base seat, because most claims settle on one cited reading.',
    'Research and Scout give every class or facet one seat by default which is its base seat, because a single cited reading settles most claims.'],
  [[/\bone (?:reader|seat)\b/i, 'two readers']]);

rule('a second reader joins only a doubtful answer-changing claim', readers,
  // The claim condition joins the evidence condition with no "or" between them,
  // and the evidence list itself is a disjunction ending in a not-found.
  [/second (?:reader|seat)/i, /\b(?:adds?|joins?)\b/i, /\b(?:when|only if|if)\b/i,
    /(?:change the answer|answer-changing)(?:(?!\bor\b)[^.])*\b(?:thin|weak)\b/i, /contested|disputed/i,
    /(?:thin|weak)[^.]*\bor\b[^.]*(?:not-found|absence)/i],
  ['The driver adds a second reader when a claim would change the answer and its first evidence is thin, contested or a not-found, because a second reading pays off on a doubtful claim.',
    'A second seat joins only if an answer-changing claim rests on weak or disputed evidence or a not-found, because extra reading pays off on an uncertain claim.'],
  [[/\b(?:when|only if|if)\b/i, 'unless'], [/\bor\b/i, 'and']], unmask);

rule('the driver records which seats ran and why', readers,
  [/\b(?:records?|logs?)\b/i, /seats/i, /\bran\b/i, /\bwhy\b|the reason/i],
  ['The driver records which seats ran and why, so that the audit can check the sizing.',
    'For each claim the driver logs the seats that ran and the reason, so that an audit can check the size.'],
  [[/\b(?:records?|logs?)\b/i, 'hides']]);

test('bound second seat: mixed crosses families and codex-only records the same family', () => {
  // Each preset owns its own family clause, so swapping the presets is rejected.
  const concepts = [/(?:binds?|has) a (?:bound )?second seat|bound second seat/i, /that seat/i,
    /\bmixed\b(?:(?!codex-only)[^.])*\bCodex\b(?:(?!codex-only)[^.])*(?:another|different) (?:model )?family/i,
    /codex-only(?:(?!\bmixed\b)[^.])*same[- ]family/i];
  check(readers(), ruleText(concepts), [
    'If the preset binds a second seat the second reader is that seat (in mixed the Codex seat of another model family, in codex-only a same-family seat recorded as same-family), because the preset names it.',
    'When a preset has a bound second seat the driver uses that seat: in mixed a Codex seat from a different model family and in codex-only a same family seat recorded as such, because the preset already names it.',
  ], [[/another (?:model )?family|different (?:model )?family/i, 'the same model family']], concepts);
  for (const name of ['mixed', 'codex-only']) {
    for (const id of ['axstack-research-code-sol', 'axstack-explore-execution-sol']) {
      expect(preset(name).find((role) => role.id === id), `${name} ${id}`).toMatchObject({ provider: 'codex', modelClass: 'sol' });
    }
  }
  expect(preset('mixed').find(({ id }) => id === 'axstack-explore-codebase-terra')).toMatchObject({ provider: 'codex' });
  expect(preset('codex-only').find(({ id }) => id === 'axstack-explore-codebase-luna')).toMatchObject({ provider: 'codex', modelClass: 'luna' });
});

// The driver may add a Neon third reader: permission, its trigger and the
// by-default prohibition are required; a mandatory verb is rejected.
const permission = /\b(?:may|can|is (?:allowed|permitted) to) (?:also )?(?:add|dispatch)\b/i;
const byDefault = /\b(?:never|not) by default\b/i;
const neonThird = (text) => sentences(text).map(textOf).some((clause) =>
  /\bNeon\b/i.test(clause) && /third (?:reader|seat)/i.test(clause) && /same (?:condition|trigger)/i.test(clause)
  && permission.test(clause) && byDefault.test(clause) && !/\b(?:must|shall|always)\b/i.test(clause)
  && !denied.test(clause.replace(permission, '').replace(byDefault, '')));
for (const [where, source] of [['roster', readers], ['workflow docs', workflows]]) {
  test(`${where}: the driver may add a Neon third reader on the same trigger and never by default`, () => {
    check(source(), neonThird, [
      'In mixed the driver may add the class Neon seat as a third reader on the same condition, never by default.',
      'Where mixed binds a Neon seat the driver is allowed to add it as a third seat on the same trigger and not by default.',
    ], [[permission, 'must add'], [byDefault, 'by default'], [/same (?:condition|trigger)/i, 'any trigger']],
    [/\bNeon\b/i, /third (?:reader|seat)/i, /same (?:condition|trigger)/i]);
    expect(neonThird('In mixed the driver adds the Neon seat as a third reader on the same condition, never by default.')).toBe(false);
  });
}

test('no second seat: the driver re-checks and labels an unconfirmed claim unverified', () => {
  const concepts = [/unbound|without a bound second seat/i, /claude-only/i, /\bweb\b/i, /codex-only/i, /requirements/i,
    /re-?runs?|repeats?/i, /decisive/i, /itself|its own/i, /unverified/i];
  check(readers(), ruleText(concepts), [
    'Where the preset leaves the second seat unbound (every claude-only class, web in codex-only, requirements everywhere), the driver re-runs the decisive source or search check itself and labels what it cannot confirm `unverified`, because an unchecked claim must stay visible.',
    'For a class without a bound second seat (all claude-only classes, codex-only web and requirements anywhere) the driver repeats the decisive search on its own and marks each claim it cannot confirm unverified, because an unchecked claim must stay visible.',
  ], [[/re-?runs?|repeats?/i, 'trusts'], [/`?unverified`?/i, 'verified']], concepts);
  for (const name of ['mixed', 'codex-only', 'claude-only']) {
    expect(preset(name).filter(({ id }) => /^axstack-research-requirements-/.test(id)), name).toEqual([]);
  }
  for (const [name, id] of [['claude-only', 'axstack-research-code-sol'], ['claude-only', 'axstack-explore-execution-sol'],
    ['claude-only', 'axstack-explore-codebase-luna'], ['claude-only', 'axstack-research-web-sol'], ['codex-only', 'axstack-research-web-sol']]) {
    expect(preset(name).find((role) => role.id === id)?.model, `${name} ${id}`).toBeNull();
  }
});

rule('a failed optional second reader falls back to the driver re-check', readers,
  [/second (?:reader|seat)/i, /\bfails?\b/i, /leaves the claim|falls back/i, /re-?check/i],
  ['A second reader that fails as an optional seat leaves the claim to the same driver re-check, so that a lost seat never hides a gap.',
    'If the second seat fails under the optional-seat rule the claim falls back to the driver recheck, so that a missing seat never hides a gap.'],
  [[/re-?check/i, 'reviewer vote']], unmask);

const shared = ['skills/axstack/references/role-roster.md', 'skills/axstack/references/routing.md',
  'skills/axstack/references/parallel-first.md'];
for (const path of shared) {
  rule(`research and Scout readers replace pairs and floors: ${path}`, () => read(path),
    [/research and Scout (?:readers|seats)/i, /\b(?:follow|use)\b/i, /\binstead\b/i],
    ['Research and Scout readers follow the roster reader rule instead, because they are sized per claim.',
      'Research and Scout seats use their own reader rule instead, because they are added by claim.'],
    [[/\binstead\b/i, 'as well as the floors']]);
  rule(`corroborating teams keep their seats: ${path}`, () => read(path),
    [/arena judges/i, /peer first.pass/i, /audit pairs/i, /\b(?:preserve|retain|remain required)\b/i,
      /independen(?:ce|t)/i, /absence rules/i],
    ['Preserve arena judges, peer first-pass reviewers and audit pairs with their independence and absence rules, because independent corroboration is their purpose.',
      'Arena judges, peer first-pass reviewers and audit pairs remain required under their independent corroboration and absence rules, because corroboration is their purpose.'],
    [[/\b(?:preserve|retain|remain required)\b/i, 'drop'], [/absence rules/i, 'substitution rules']]);
}

rule('Sol seats run independently of their base seat', roster,
  [/independent(?:ly)?/i, /base seat/i, /same (?:bounded )?brief/i, /without cross-reading/i],
  ['Each Sol seat runs independently of its base seat on the same bounded brief without cross-reading, so that one reading cannot anchor the other.',
    'Every Sol seat works independently from its base seat on the same brief without cross-reading, so that neither reading can anchor another.'],
  [[/without cross-reading/i, 'after cross-reading']]);

test('research reconciles per claim and never averages', () => {
  const prohibition = /\b(?:never|without) averag\w*/i;
  const concepts = [/reconcil/i, /per claim/i];
  check(research(), (text) => prohibits(text, prohibition, ...concepts), [
    'The driver reconciles findings per claim without averaging them, because an average hides a contested claim.',
    'Reconcile disagreements per claim, never averaging findings, because averaging masks a contested claim.',
  ], [[prohibition, 'by averaging']], concepts);
});

rule('research records each seat distinct findings', research,
  [/\brecord\b/i, /each seat/i, /distinct (?:valid )?findings/i, /contradictions/i, /\bmiss(?:es)?\b/i],
  ["Record each seat's distinct findings, contradictions and misses, because agreement alone is insufficient.",
    'For each seat record its distinct valid findings plus contradictions and material misses, because agreement alone is not enough.'],
  [[/\brecord\b/i, 'ignore']]);

rule('a harder brief pins the Neon high variant before dispatch', research,
  [/\b(?:pick|select|choose)\b/i, /-high/i, /before dispatch/i, /harder/i, /\bpin\b/i],
  ['Choose `-high` before dispatch for a harder brief and pin it, so that the recorded binding matches the run.',
    'For a materially harder brief select the `-high` Neon variant before dispatch and pin it, so that the recorded binding stays true.'],
  [[/before dispatch/i, 'after dispatch']]);

rule('Scout base and dispatched second seats stay required', scout,
  [/base seat/i, /dispatched (?:Terra|Luna|second seat)/i, /\brequired\b/i],
  ['The base seat and any dispatched Terra or Luna seat stay required, because each seat keeps its failure rule.',
    'Both the base seat and a dispatched second seat such as Terra or Luna are required, because every seat keeps its failure rule.'],
  [[/\brequired\b/i, 'optional']]);

rule('Scout brief can name several repositories', scout,
  [/brief/i, /(?:several|multiple) repositories/i],
  ['Each Scout brief can name several repositories, so that one Scout covers work that spans them.',
    'A Scout brief lists multiple repositories when needed, so that a single Scout covers work that crosses them.'],
  [[/several|multiple/i, 'one']]);

rule('each repository has its own content identity named by every claim', scout,
  [/(?:each|every) (?:named )?repository/i, /own (?:content )?identity/i, /(?:every|each) claim/i, /\b(?:names?|cites?)\b/i],
  ['Pin each named repository to its own content identity and make every claim name the repository and identity it came from, so that each claim can be traced.',
    'Every repository gets its own content identity and each claim cites the repository and identity it came from, so that it is traceable.'],
  [[/(?:every|each) claim/i, 'the summary']]);

rule('seats read authorized local checkouts or results come through owning Stream Drivers', scout,
  [/seats? read/i, /(?:checkouts?|clones?) on this host|local checkouts?/i, /authori[sz]ed/i, /otherwise/i,
    /collects?|gathers?/i, /owning Stream Drivers?/i],
  ['Seats read checkouts on this host that the driver is authorized to read and otherwise the driver collects results through the owning Stream Driver, because a seat cannot reach another host.',
    'Seats read local checkouts the driver is authorized to read and otherwise the driver gathers results from the owning Stream Driver, because a seat cannot reach other hosts.'],
  [[/owning Stream Drivers?/i, 'a remote seat']]);

rule('a changed identity invalidates only the claims of that repository', scout,
  [/changed (?:content )?identity|identity changes?|identity change/i, /invalidates? only|only invalidates?/i, /claims/i,
    /(?:that|its) repository/i],
  ['A changed identity invalidates only claims that depend on that repository, so that claims from unchanged repositories stay reusable.',
    'An identity change only invalidates claims from its repository, so that claims of unchanged repositories stay valid.'],
  [[/invalidates? only|only invalidates?/i, 'invalidates all']]);

// Research and Scout readers carry no fixed pair or family floor. A sentence that
// requires a pair, both seats or two readers for research or Scout restores one.
const restoresPair = (text) => requires(text, /\bresearch\b|\bScout\b|\bfacets?\b|source class/i,
  /\bpairs?\b|\bboth\b|\btwo\b|family floors?/i, /\b(?:requires?|retains?|must|keeps?|preserves?)\b/i);
test('research and Scout readers carry no restored fixed pair or floor', () => {
  const sources = { roster, routing: () => read('skills/axstack/references/routing.md'),
    parallel: () => read('skills/axstack/references/parallel-first.md'), research, scout };
  for (const [name, source] of Object.entries(sources)) expect(restoresPair(source()), name).toBe(false);
  for (const restored of [
    'In mixed, each facet requires an independent pair of `axstack-explore-codebase` and `axstack-explore-codebase-terra`.',
    'For each needed source class, retain two isolated branches where configured.',
    'A sized mixed research fan-out requires dispatched branches spanning at least two different model families.',
    'Scout keeps both seats for every facet.',
  ]) expect(restoresPair(`${scout()} ${restored}`), restored).toBe(true);
  for (const paraphrase of [
    'Research and Scout readers follow the reader rule instead of fixed pairs and floors.',
    'Research and Scout seats use their own reader rule instead, because they are added by claim.',
  ]) expect(restoresPair(`${scout()} ${paraphrase}`), paraphrase).toBe(false);
});

rule('a second or third reader gets the same brief without cross-reading', readers,
  [/second (?:or third )?reader|added reader/i, /same (?:bounded )?brief/i, /without cross-reading/i],
  ['A second or third reader gets the same bounded brief without cross-reading, so that one reading cannot anchor another.',
    'Every added reader works from the same brief without cross-reading, so that no reading anchors another.'],
  [[/same (?:bounded )?brief/i, 'a different brief'], [/without cross-reading/i, 'after cross-reading']]);

rule('Scout seats for one facet share one brief without cross-reading', scout,
  [/seats/i, /(?:one|each|a) facet/i, /same (?:bounded )?brief/i, /without cross-reading/i],
  ['Give seats for one facet the same brief without cross-reading.',
    'Seats of each facet share the same bounded brief and work without cross-reading.'],
  [[/same (?:bounded )?brief/i, 'different briefs'], [/without cross-reading/i, 'after cross-reading']]);

test('research branches have one owner and no cross-reading', () => {
  const prohibition = /\b(?:allow no|no|never|without) cross-reading\b/i;
  const concepts = [/each branch/i, /one owner/i];
  check(research(), (text) => prohibits(text, prohibition, ...concepts), [
    'Give each branch one owner and allow no cross-reading.',
    'Each branch has one owner and works without cross-reading.',
  ], [[prohibition, 'allow cross-reading']], concepts);
});

rule('Scout records a definitive Neon absence and carries the other evidence forward', scout,
  [/Neon seat/i, /unavailable/i, /absent/i, /carry|keep/i, /other seats'? evidence/i],
  ["Record a definitively unavailable Neon seat absent with its facet and carry the other seats' evidence forward, so that the evidence that arrived still counts.",
    "Mark an unavailable Neon seat absent with facet and binding and keep the other seats evidence, so that arrived evidence counts."],
  [[/carry|keep/i, 'discard']]);

rule('workflow docs: a second reader only for a doubtful answer-changing claim', workflows,
  [/second reader|second seat/i, /\b(?:adds?|joins?)\b/i, /\bonly (?:when|if)\b/i,
    /(?:change the answer|answer-changing)(?:(?!\bor\b)[^.])*\b(?:thin|weak)\b/i, /contested|disputed/i,
    /(?:thin|weak)[^.]*\bor\b[^.]*(?:not-found|absence)/i],
  ["The driver adds a second reader only when an answer-changing claim's evidence is thin, contested or a not-found, because a second reading pays off on a doubtful claim.",
    'A second seat joins only if an answer-changing claim rests on weak or disputed evidence or a not-found, because extra reading pays off on an uncertain claim.'],
  [[/\bonly (?:when|if)\b/i, 'always'], [/\bor\b/i, 'and']], unmask);

rule('workflow docs: unbound second seat means a driver re-check', workflows,
  [/no second seat is bound|unbound|without a bound second seat/i, /re-?runs?|repeats?/i, /decisive/i, /unverified/i],
  ['Where no second seat is bound, the driver re-runs the decisive check itself and labels an unconfirmed claim unverified, because an unchecked claim must stay visible.',
    'Without a bound second seat the driver repeats the decisive check and marks what it cannot confirm unverified, because an unchecked claim must stay visible.'],
  [[/re-?runs?|repeats?/i, 'trusts'], [/unverified/i, 'verified']], (text) => text.replace(/no second seat is bound/gi, 'unbound'));

rule('installation: codex-only adds Luna as a conditional same-family second seat', installation,
  [/codex-only/i, /`axstack-explore-codebase-luna`/, /same-family second seat/i, /same condition|only for/i],
  ['`codex-only` starts each facet with `axstack-explore-codebase` (Sol high) and adds `axstack-explore-codebase-luna` (Luna xhigh) as a same-family second seat on the same condition.',
    'In `codex-only` the driver adds `axstack-explore-codebase-luna` as a same-family second seat only for a doubtful claim.'],
  [[/same condition|only for/i, 'every facet']]);
