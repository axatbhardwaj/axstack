import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires, sentences } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => existsSync(`${root}/${path}`) ? readFileSync(`${root}/${path}`, 'utf8') : '';
const NF = 'skills/axstack/references/non-functional-checks.md';
const nf = () => read(NF);
const candidate = () => read('skills/axstack-review/references/review-candidate.md');
const codebase = () => read('skills/axstack-review/references/codebase-mode.md');
const peer = () => read('skills/axstack-review/references/peer-mode.md');
const blast = () => read('skills/axstack/references/blast-radius.md');

// Numbered item n of the list after `marker`; absent items read as empty text.
const item = (text, marker, n) => {
  const list = text.split(marker)[1] ?? '';
  return list.match(new RegExp(`\\n\\s*${n}\\. ([\\s\\S]*?)(?=\\n\\s*${n + 1}\\. |\\n\\n)`))?.[1] ?? '';
};
const angle = (n) => () => item(candidate(), '**Inspect all six angles.**', n);
const lens = (n) => () => item(codebase(), 'six adapted lenses:', n);

// Declared instruction checks only; they do not prove live reviewer compliance.
// Each rule fails on removal or inversion and survives an equivalent rewording.
// A qualifier that carves an exception or a condition out of a rule weakens it.
// Exceptions and discretionary conditions; "but" also hedges a whole rule sentence.
const EXCEPTION = new RegExp(String.raw`\b(?:except|unless|other than|save for`
  + String.raw`|(?:if|when|where|as) (?:feasible|possible|practical|convenient)`
  + String.raw`|(?:at|to) (?:the )?\w+(?:'s)? discretion`
  + String.raw`|if (?:the )?\w+ (?:elects?|chooses?|decides?|wants?|prefers?|opts?))\b`, 'i');
const hedged = new RegExp(String.raw`\bbut\b|${EXCEPTION.source}`, 'i');
// A later sentence must not permit what the rule forbids.
const PERMITS = /\b(?:allowed|acceptable|permitted|fine|okay|exempt|non-blocking)\b/i;
const firm = (text) => sentences(text).filter((s) => !hedged.test(s));
// Append inside the sentence, ahead of any closing period.
const END = /(?<=[^.])\.?$/;
const HEDGES = [[END, ' if feasible'], [END, ', except when the source is trusted'], [END, ', if the team elects to']];
// `forbid` rejects a joining word inside the rule; `countermand` names a subject no sentence may permit.
const must = (name, source, concepts, inversions, rewording, { forbid, countermand } = {}) =>
  ({ name, source, concepts, rewording, inversions: [...inversions, ...HEDGES],
    accepts: (text) => !(countermand && sentences(text).some((s) => countermand.test(s) && PERMITS.test(s)))
      && firm(text).some((s) => requires(s, ...concepts) && !forbid?.test(s)) });
const mustNot = (name, source, prohibition, concepts, inversion, rewording) =>
  ({ name, source, concepts, rewording, inversions: [[prohibition, inversion], ...HEDGES],
    accepts: (text) => firm(text).some((s) => prohibits(s, prohibition, ...concepts)) });

// Advisory outage: `Not verified:` replaces the blocker, never the reverse, and no
// advisory sentence anywhere in the document may record a pass outside the
// replaced outcomes. Caveat: a pass in a sentence that never says "advisory" is
// not attributed to the outage and is not caught.
const REPLACED = /\b(?:instead of|rather than|in place of)\s+(?:a\s+pass\s+or\s+)?a\s+blocker(?:\s+or\s+a\s+pass)?/i;
const passes = (s) => /\bpass(?:es|ed)?\b/i.test(s.replace(REPLACED, ''));
const UNREACHABLE = /unreachable|unavailable|(?:cannot|can't|could not) be reached/i;
// The prescribed action itself must not be negated ("do not record Not verified:").
const NEGATED_ACTION = /\b(?:not|never|don't|no longer)\s+(?:\w+\s+)?(?:record|emit|write|add|report|output|use)\b/i;
const outage = (text) => !sentences(text).some((s) => /advisory/i.test(s) && passes(s))
  && firm(text).some((s) => /advisory/i.test(s) && UNREACHABLE.test(s) && !/\bmay\b/i.test(s)
    && !NEGATED_ACTION.test(s.split(/Not verified/i)[0])
    && new RegExp('Not verified:`?\\s+' + REPLACED.source, 'i').test(s));
const outageRule = (name, source, rewording) => ({ name, source, rewording, accepts: outage,
  concepts: [/advisory/i, UNREACHABLE, /Not verified/i, /blocker/i],
  inversions: [[/instead of|rather than|in place of/gi, 'together with'], [/\b(?:record|write)\b/gi, 'do not record'], [END, ' and mark the advisory check as passed'],
    [END, '. Mark the advisory check as passed'], [/^/, 'Mark it passed and '], ...HEDGES] });

// Host boundary: each prohibition must hold on its own. Split only at sentence
// ends so "never X and never Y" stays one sentence; the Peer execution link names the host.
const hostSentences = (text) => text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/\s+/g, ' ')
  .split(/(?<=[.!?])\s+/).filter((s) => /\bhost\b|Peer execution/i.test(s) && !EXCEPTION.test(s));
const NEG = String.raw`\b(?:never|do not|don't|must not)\s+`;
const INSTALL = String.raw`install\s+(?:any\s+)?dependencies`;
const RUN = String.raw`(?:run|execute)\s+(?:any\s+)?PR code`;
// Either ban may lead; the other may share its negation through "," "or" or "nor".
const bans = (own, other) => (text) => hostSentences(text).some((s) =>
  new RegExp(`${NEG}(?:${other}(?:\\s+on\\s+the\\s+host)?\\s*(?:,|or|nor)\\s+)?${own}`, 'i').test(s));
const bansInstall = bans(INSTALL, RUN);
const bansRun = bans(RUN, INSTALL);

const rules = [
  // Reference: four areas, each folded into an existing angle.
  mustNot('reference adds no new angle', nf, /adds? no (?:new|seventh) angle/i, [/existing angle/i],
    'adds a seventh angle', 'Every check sits under an existing angle and adds no seventh angle.'),
  must('supply chain maps to angle 1', nf, [/angle 1/i, /supply.chain/i, /manifest|lockfile/i, /adds?|bumps?/i, /dependenc/i],
    [[/angle 1/gi, 'angle 4']], 'Supply-chain checks run under angle 1 whenever a lockfile or manifest bumps or adds a dependency.'),
  must('supply chain advisories', nf, [/CVEs?/i, /advisor/i, /CI audit/i, /read-only lookup/i],
    [[/read-only lookup/gi, 'host install']], 'Look up known CVEs and advisories in the CI audit or through a read-only lookup.'),
  must('supply chain license', nf, [/license/i, /present/i, /compatible/i],
    [[/compatible/gi, 'any']], 'The license must be present and compatible.'),
  must('supply chain source', nf, [/pinn/i, /trustworthy/i, /source/i],
    [[/trustworthy/gi, 'arbitrary']], 'Check the pinning and that the source is trustworthy.'),
  must('supply chain duplication', nf, [/justif/i, /duplicat/i, /standard library/i, /existing dependenc/i],
    [[/justif\w*/gi, 'Silence']], 'Require justification when a dependency duplicates the standard library or an existing dependency.'),
  outageRule('reference records unreachable advisory lookup', nf,
    'If the advisory lookup is unreachable, write Not verified: rather than a pass or a blocker.'),
  must('supply chain inspected-scope trigger', nf, [/codebase/i, /inspected scope/i, /manifest/i, /lockfile/i, /or (?:an? )?(?:manifest|lockfile|dependency)/i, /supply.chain/i],
    [[/inspected scope/gi, 'diff'], [/,? or (?=(?:an? )?(?:manifest|lockfile|dependency))/gi, ' and '], [/\bincludes\b/gi, 'includes both']],
    'For codebase findings, run supply-chain checks when the inspected scope includes a lockfile, manifest or dependency.',
    { forbid: /\b(?:both|all of|plus|together with)\b|\b(?:manifest|lockfile)s? and\b/i }),
  must('accidental scaling maps to angle 2 without a claim', nf,
    [/angle 2/i, /scaling/i, /cost/i, /without (?:a )?performance claim/i, /hot path/i, /unbounded|user-controlled/i,
      /quer|I\/O/i, /allocation/i, /metered|paid/i, /LLM/i],
    [[/angle 2/gi, 'angle 5'], [/without (?:a )?performance claim/gi, 'only with a performance claim']],
    'Under angle 2, check scaling and cost even without a performance claim when the diff touches a hot path, an unbounded loop, a query or I/O, an allocation, or a metered API, RPC or LLM call.'),
  must('performance checklist stays claims-only', nf, [/Performance checklist/i, /performance claims/i, /only/i],
    [[/only/gi, 'and accidental regressions']], 'Use the Performance checklist only for performance claims.'),
  must('scaling inspected-scope trigger', nf,
    [/codebase/i, /inspected scope/i, /scaling/i, /hot path/i, /loop/i, /quer|I\/O/i, /allocation/i, /metered/i],
    [[/inspected scope/gi, 'diff']],
    'For codebase findings, check scaling and cost when the inspected scope includes a hot path, a loop, a query or I/O, an allocation, or a metered call.'),
  must('scaling evidence bar', nf, [/scaling or cost/i, /quoted code path/i, /O\(n²\)|N\+1/i, /or a scaled repro/i],
    [[/scaled repro/gi, 'small fixture run'], [/quoted code path/gi, 'hunch'], [/or a scaled repro/gi, 'and a scaled repro']],
    'A scaling or cost finding cites a quoted code path such as N+1 or O(n²) on a hot path, or a scaled repro.'),
  mustNot('reference small fixture does not clear a bound', nf, /does not clear|never clears/i,
    [/small fixture/i, /scaling or cost bound/i], 'clears', 'A small fixture run never clears a scaling or cost bound.'),
  must('observability maps to angle 3 on triggered diffs only', nf,
    [/angle 3/i, /observability/i, /rollout/i, /only when/i, /failure path/i, /migration/i, /stateful rollout/i, /or user-facing/i],
    [[/angle 3/gi, 'angle 6'], [/only when/gi, 'whenever or'], [/,? or user-facing/gi, ', and user-facing']],
    'Under angle 3, check observability and rollout only when the diff changes a failure path, a migration, a stateful rollout or user-facing behavior.'),
  must('observability inspected-scope trigger', nf,
    [/codebase/i, /inspected scope/i, /observability|rollout safety/i, /failure path/i, /migration/i, /stateful rollout/i, /or user-facing/i],
    [[/inspected scope/gi, 'diff'], [/,? or user-facing/gi, ', and user-facing']],
    'For codebase findings, check observability and rollout safety when the inspected scope includes a failure path, a migration, a stateful rollout or user-facing behavior.'),
  mustNot('pure helpers do not trigger observability while preserving paths', nf, /do not trigger|never trigger/i,
    [/pure helpers/i, /internal refactors/i, /preserv/i, /failure/i, /rollout/i, /migration/i, /user-facing/i], 'also trigger',
    'Pure helpers and internal refactors that preserve failure, rollout, migration and user-facing paths never trigger these checks.'),
  must('swallowed failures', nf, [/new or changed failure path/i, /observable/i, /logs?/i, /metrics?/i, /rather than swallowed/i],
    [[/rather than swallowed/gi, 'or swallowed']], 'Every new or changed failure path stays observable in logs or metrics rather than swallowed.'),
  must('rolling deploy and rollback', nf, [/rolling deploy/i, /backward compatible/i, /migration/i, /roll back|rollback/i, /beyond/i, /Revert/i],
    [[/backward compatible/gi, 'breaking']],
    'A rolling deploy stays backward compatible and a migration can roll back, beyond the Revert line classification.'),
  must('rollout guard gating and safe default', nf, [/risky change/i, /(?:is|must be) gated|must use/i, /feature flag/i, /rollout guard/i, /safe default/i],
    [[/safe default/gi, 'any default'], [/is gated/gi, 'may be gated'], [/is gated/gi, 'is optionally gated']],
    'Each risky change is gated by a feature flag or rollout guard that has a safe default.'),

  // Authored and peer candidate review: angles 1-3 fold the checks in.
  must('review angle 1 supply chain', angle(1), [/security/i, /supply.chain/i, /manifest|lockfile/i],
    [[/supply.chain/gi, 'style']], 'Security and trust boundaries, with supply-chain checks when a lockfile or manifest changes a dependency.'),
  must('review angle 2 accidental scaling', angle(2), [/accidental scaling/i, /cost/i, /without (?:a )?performance claim/i],
    [[/without (?:a )?performance claim/gi, 'only with a performance claim']],
    'Check accidental scaling and cost regressions even without a performance claim.'),
  must('review angle 3 observability', angle(3),
    [/observability/i, /rollout/i, /only when/i, /failure path/i, /migration/i, /stateful rollout/i, /or user-facing/i],
    [[/only when/gi, 'whenever or'], [/,? or user-facing/gi, ', and user-facing']],
    'Check observability and rollout safety only when the diff changes a failure path, a migration, a stateful rollout or user-facing behavior.'),
  must('review loads the reference when triggered', candidate, [/load/i, /Non-functional checks/i, /trigger/i, /angles 1-3/i],
    [[/trigger\w*/gi, 'ignored']], 'Load Non-functional checks for each check triggered under angles 1-3.'),

  // Codebase findings mode: lenses 1-3.
  must('codebase lens 1 supply chain', lens(1), [/security/i, /supply.chain/i], [[/supply.chain/gi, 'style']],
    'Security and trust boundaries in existing behavior, with supply chain.'),
  must('codebase lens 2 scaling and cost', lens(2), [/correctness/i, /accidental scaling/i, /cost/i],
    [[/accidental scaling/gi, 'style']], 'Correctness, failures and edge cases, with accidental scaling and cost.'),
  must('codebase lens 3 observability', lens(3), [/observability/i, /rollout/i], [[/observability/gi, 'style']],
    'Integration and regressions, with observability and rollout safety.'),
  must('codebase loads the reference for inspected-scope triggers', codebase,
    [/load/i, /Non-functional checks/i, /inspected scope/i, /trigger/i, /lenses 1-3/i],
    [[/inspected scope/gi, 'diff']], 'Load Non-functional checks when the inspected scope includes a trigger under lenses 1-3.'),

  // Peer blocking bar.
  must('peer blocks supply-chain defects', peer, [/peer blocker/i, /supply.chain/i, /CVE/i, /license/i, /suspicious source/i,
    /unpinned dependenc/i, /even from a trusted source/i, /unjustified dependenc/i],
    [[/peer blocker/gi, 'non-blocking note'], [/unpinned/gi, 'pinned'], [END, '. An unpinned dependency from a trusted source is allowed']],
    'A peer blocker also covers an evidenced supply-chain defect such as a known CVE, a missing or incompatible license, a suspicious source, an unpinned dependency even from a trusted source, or an unjustified dependency.',
    { countermand: /unpinned dependenc/i }),
  must('peer blocks scaling and cost regressions', peer, [/peer blocker/i, /scaling or cost regression/i, /quoted code path/i, /or a scaled repro/i],
    [[/peer blocker/gi, 'non-blocking note'], [/or a scaled repro/gi, 'and a scaled repro']],
    'A peer blocker also covers a scaling or cost regression shown by a quoted code path or a scaled repro.'),
  must('peer blocks diff-triggered observability and rollout gaps', peer,
    [/peer blocker/i, /diff-triggered path/i, /swallowed|unobservable/i, /rolling.deploy/i, /backward compatib/i,
      /migration whose rollback fails/i, /rollout guard|flag/i, /default-on/i, /unsafe.default/i],
    [[/peer blocker/gi, 'non-blocking note'], [/migration whose rollback fails/gi, 'migration'], [/default-on/gi, 'default-off']],
    'On a diff-triggered path a peer blocker also covers an unobservable failure, a rolling-deploy change that breaks backward compatibility, a migration whose rollback fails, or a risky change lacking a rollout guard or flag or behind a default-on or unsafe-default flag.'),
  outageRule('peer records unreachable advisory lookup', peer,
    'If the advisory lookup is unreachable, write Not verified: rather than a blocker.'),

  // Evidence ladder.
  mustNot('ran it on a small fixture does not clear a bound', blast, /does not clear|never clears/i,
    [/small fixture/i, /ran it|step 4/i, /scaling or cost bound/i], 'clears',
    'Step 4 on a small fixture never clears a scaling or cost bound.'),
  must('scaling facts need a scaled repro or proof', blast, [/scaling or cost/i, /scaled repro or/i, /quoted code.path/i, /complexity/i],
    [[/scaled repro/gi, 'small fixture run'], [/scaled repro or/gi, 'scaled repro and']], 'A scaling or cost fact needs a scaled repro or a quoted code-path or complexity proof.'),
];

for (const rule of rules) {
  test(`non-functional review: ${rule.name}`, () =>
    checkRule(rule.source(), rule.accepts, rule.rewording, rule.inversions, rule.concepts));
}

// Fixtures stand alone, so the loaded source may be reworded freely.
const host = (clause) => `Follow Peer execution: ${clause}.`;
const HOST_CASES = [
  ['never install dependencies or run PR code on the host', true, true],
  ['do not install dependencies or run PR code on the host', true, true],
  ['do not install dependencies or run PR code', true, true],
  ["don't install any dependencies or run any PR code on the host", true, true],
  ['never install dependencies and never run PR code on the host', true, true],
  ['never run PR code or install dependencies on the host', true, true],
  ['do not install dependencies or execute PR code on the host', true, true],
  ['never install dependencies, but run PR code on the host', true, false],
  ['never install dependencies, but always run PR code on the host', true, false],
  ['never run PR code, but install dependencies on the host', false, true],
  ['never run PR code, but always install dependencies on the host', false, true],
  ['install dependencies and run PR code on the host', false, false],
  ['never install dependencies or run PR code on the host unless the source is trusted', false, false],
  ['do not install dependencies or run PR code, except for trusted sources', false, false],
];
test('non-functional review: host bans are judged independently', () => {
  for (const [clause, install, run] of HOST_CASES) {
    expect([bansInstall(host(clause)), bansRun(host(clause))], clause).toEqual([install, run]);
  }
});

const advisory = (clause) => `When the advisory lookup is unreachable, ${clause}.`;
const OUTAGE_CASES = [
  ['record `Not verified:` instead of a blocker', true],
  ['record `Not verified:` instead of a pass or a blocker', true],
  ['write `Not verified:` rather than a blocker', true],
  ['write `Not verified:` rather than a pass or a blocker', true],
  ['record `Not verified:` in place of a blocker', true],
  ['do not record `Not verified:` instead of a blocker', false],
  ["don't write `Not verified:` rather than a blocker", false],
  ['record a blocker instead of `Not verified:`', false],
  ['record `Not verified:` and a blocker', false],
  ['record a pass instead of `Not verified:`', false],
  ['mark it passed and record `Not verified:` instead of a blocker', false],
  ['record `Not verified:` and a pass instead of a blocker', false],
  ['record `Not verified:` instead of a blocker and mark the advisory check as passed', false],
  ['record `Not verified:` instead of a blocker. Mark the advisory check as passed', false],
];
test('non-functional review: an advisory outage yields neither a blocker nor a pass', () => {
  for (const [clause, accepted] of OUTAGE_CASES) expect(outage(advisory(clause)), clause).toBe(accepted);
});

const gated = (clause) => firm(clause).some((s) => requires(s, /risky change/i, /(?:is|must be) gated|must use/i,
  /feature flag/i, /rollout guard/i, /safe default/i));
test('non-functional review: rollout gating stays unconditional', () => {
  expect(gated('A risky change must use a feature flag or rollout guard with a safe default.')).toBe(true);
  for (const weak of ['can be gated', 'is optionally gated', 'is gated if feasible', "is gated at the team's discretion"]) {
    expect(gated(`A risky change ${weak} by a feature flag or rollout guard with a safe default.`), weak).toBe(false);
  }
  expect(gated('A risky change is gated by a feature flag or rollout guard with a safe default, if the team elects to gate it.')).toBe(false);
});

// Swap the one topic-located sentence in the whole document, keeping siblings.
const relocate = (text, topic, sentence) => {
  const flat = text.replace(/\s+/g, ' ');
  const found = flat.match(topic)?.[0];
  expect(found, `topic ${topic}`).toBeTruthy();
  expect(flat.split(found)).toHaveLength(2);
  const changed = flat.replace(found, `${found.match(/^\s*/)[0]}${sentence}`);
  expect(changed).toContain(sentence);
  return changed;
};
const HOST_TOPIC = /[^.]*\[Peer execution\]\([^)]*\)[^.]*\./;
const OUTAGE_TOPIC = new RegExp(String.raw`[^.]*\badvisory\b[^.]*(?:${UNREACHABLE.source})[^.]*\.`, 'i');
const REACH = 'When the advisory lookup cannot be reached, record `Not verified:` instead of a blocker.';

for (const [name, source] of [['reference', nf], ['peer', peer]]) {
  test(`non-functional review: ${name} bans host install and PR code execution independently`, () => {
    expect([bansInstall(source()), bansRun(source())]).toEqual([true, true]);
    for (const [clause, install, run] of HOST_CASES) {
      const doc = relocate(source(), HOST_TOPIC, `Follow [Peer execution](host-execution.md): ${clause}.`);
      expect([bansInstall(doc), bansRun(doc)], clause).toEqual([install, run]);
    }
  });
  test(`non-functional review: ${name} advisory outage variants in the whole document`, () => {
    for (const [clause, accepted] of OUTAGE_CASES) {
      expect(outage(relocate(source(), OUTAGE_TOPIC, advisory(clause))), clause).toBe(accepted);
    }
    expect(outage(relocate(source(), OUTAGE_TOPIC, REACH))).toBe(true);
  });
  test(`non-functional review: ${name} rejects a pass appended after the advisory outage rule`, () => {
    expect(outage(source())).toBe(true);
    expect(outage(`${source()}\nMark the advisory check as passed.`)).toBe(false);
  });
}

test('non-functional review: reference exists and is loaded from review and codebase modes', () => {
  expect(existsSync(`${root}/${NF}`), 'missing packaged reference').toBe(true);
  const link = '../../axstack/references/non-functional-checks.md';
  for (const source of [candidate(), codebase()]) {
    expect(loadedReferences(source)).toContain(link);
    const directive = source.split('\n').find((line) => line.includes(`(${link})`)) ?? '';
    expect(loadedReferences(source.replace(directive, ''))).not.toContain(link);
  }
  expect(existsSync(`${root}/skills/axstack/sandbox/host-execution.md`)).toBe(true);
  expect(nf()).toContain('(../sandbox/host-execution.md)');
  expect(nf()).toContain('(performance-checklist.md)');
});

test('non-functional review: six angles stay intact and the checklist stays claims-only', () => {
  expect(candidate()).toMatch(/all six angles/);
  expect(angle(6)()).toMatch(/Simplicity and maintainability/);
  expect(item(candidate(), '**Inspect all six angles.**', 7)).toBe('');
  const checklist = read('skills/axstack/references/performance-checklist.md');
  expect(requires(checklist, /checklist/i, /only/i, /performance claims/i)).toBe(true);
  expect(checklist).not.toMatch(/accidental|non-functional|without a performance claim/i);
});
