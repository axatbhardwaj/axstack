import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';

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
const must = (name, source, concepts, inversions, rewording) =>
  ({ name, source, concepts, inversions, rewording, accepts: (text) => requires(text, ...concepts) });
const mustNot = (name, source, prohibition, concepts, inversion, rewording) =>
  ({ name, source, concepts, rewording, inversions: [[prohibition, inversion]],
    accepts: (text) => prohibits(text, prohibition, ...concepts) });

const hostRule = (name, source) => mustNot(name, source, /never install/i,
  [/dependenc/i, /PR code/i, /host/i], 'always install',
  'Follow Peer execution and never install dependencies or execute PR code on the host.');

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
  hostRule('reference keeps host execution boundary', nf),
  mustNot('reference records unreachable advisory lookup', nf, /`?Not verified:`?/i,
    [/advisory/i, /lookup/i, /unreachable/i, /instead of/i, /pass/i, /blocker/i], 'a pass',
    'If the advisory lookup is unreachable, write Not verified: instead of a pass or a blocker.'),
  must('accidental scaling maps to angle 2 without a claim', nf,
    [/angle 2/i, /scaling/i, /cost/i, /without (?:a )?performance claim/i, /hot path/i, /unbounded|user-controlled/i,
      /quer|I\/O/i, /allocation/i, /metered|paid/i, /LLM/i],
    [[/angle 2/gi, 'angle 5'], [/without (?:a )?performance claim/gi, 'only with a performance claim']],
    'Under angle 2, check scaling and cost even without a performance claim when the diff touches a hot path, an unbounded loop, a query or I/O, an allocation, or a metered API, RPC or LLM call.'),
  must('performance checklist stays claims-only', nf, [/Performance checklist/i, /performance claims/i, /only/i],
    [[/only/gi, 'and accidental regressions']], 'Use the Performance checklist only for performance claims.'),
  must('scaling evidence bar', nf, [/scaling or cost/i, /quoted code path/i, /O\(n²\)|N\+1/i, /scaled repro/i],
    [[/scaled repro/gi, 'small fixture run'], [/quoted code path/gi, 'hunch']],
    'A scaling or cost finding cites a quoted code path such as N+1 or O(n²) on a hot path, or a scaled repro.'),
  mustNot('reference small fixture does not clear a bound', nf, /does not clear|never clears/i,
    [/small fixture/i, /scaling or cost bound/i], 'clears', 'A small fixture run never clears a scaling or cost bound.'),
  must('observability maps to angle 3 on triggered diffs only', nf,
    [/angle 3/i, /observability/i, /rollout/i, /only when/i, /failure path/i, /migration/i, /stateful rollout/i, /user-facing/i],
    [[/angle 3/gi, 'angle 6'], [/only when/gi, 'whenever or']],
    'Under angle 3, check observability and rollout only when the diff changes a failure path, a migration, a stateful rollout or user-facing behavior.'),
  mustNot('pure helpers do not trigger observability', nf, /do not trigger|never trigger/i,
    [/pure helpers/i, /internal refactors/i], 'also trigger', 'Pure helpers and internal refactors never trigger these checks.'),
  must('swallowed failures', nf, [/failure path/i, /observable/i, /logs?/i, /metrics?/i, /rather than swallowed/i],
    [[/rather than swallowed/gi, 'or swallowed']], 'Every new failure path stays observable in logs or metrics rather than swallowed.'),
  must('rolling deploy and rollback', nf, [/rolling deploy/i, /backward compatible/i, /migration/i, /roll back|rollback/i, /beyond/i, /Revert/i],
    [[/backward compatible/gi, 'breaking']],
    'A rolling deploy stays backward compatible and a migration can roll back, beyond the Revert line classification.'),
  must('rollout guard', nf, [/risky change/i, /(?:has|needs) a/i, /feature flag/i, /rollout guard/i],
    [[/(?:has|needs) a/gi, 'lacks a']], 'Each risky change needs a feature flag or rollout guard.'),

  // Authored and peer candidate review: angles 1-3 fold the checks in.
  must('review angle 1 supply chain', angle(1), [/security/i, /supply.chain/i, /manifest|lockfile/i],
    [[/supply.chain/gi, 'style']], 'Security and trust boundaries, with supply-chain checks when a lockfile or manifest changes a dependency.'),
  must('review angle 2 accidental scaling', angle(2), [/accidental scaling/i, /cost/i, /without (?:a )?performance claim/i],
    [[/without (?:a )?performance claim/gi, 'only with a performance claim']],
    'Check accidental scaling and cost regressions even without a performance claim.'),
  must('review angle 3 observability', angle(3), [/observability/i, /rollout/i, /only when/i, /failure path/i, /migration/i],
    [[/only when/gi, 'whenever or']],
    'Check observability and rollout safety only when the diff changes a failure path or a migration.'),
  must('review loads the reference when triggered', candidate, [/load/i, /Non-functional checks/i, /trigger/i, /angles 1-3/i],
    [[/trigger\w*/gi, 'ignored']], 'Load Non-functional checks for each check triggered under angles 1-3.'),

  // Codebase findings mode: lenses 1-3.
  must('codebase lens 1 supply chain', lens(1), [/security/i, /supply.chain/i], [[/supply.chain/gi, 'style']],
    'Security and trust boundaries in existing behavior, with supply chain.'),
  must('codebase lens 2 scaling and cost', lens(2), [/correctness/i, /accidental scaling/i, /cost/i],
    [[/accidental scaling/gi, 'style']], 'Correctness, failures and edge cases, with accidental scaling and cost.'),
  must('codebase lens 3 observability', lens(3), [/observability/i, /rollout/i], [[/observability/gi, 'style']],
    'Integration and regressions, with observability and rollout safety.'),
  must('codebase loads the reference when triggered', codebase, [/load/i, /Non-functional checks/i, /trigger/i, /lenses 1-3/i],
    [[/trigger\w*/gi, 'ignored']], 'Load Non-functional checks when the scope triggers a check under lenses 1-3.'),

  // Peer blocking bar.
  must('peer blocks supply-chain defects', peer, [/peer blocker/i, /supply.chain/i, /CVE/i, /license/i, /suspicious source/i, /unjustified dependenc/i],
    [[/peer blocker/gi, 'non-blocking note']],
    'A peer blocker also covers an evidenced supply-chain defect such as a known CVE, a missing or incompatible license, a suspicious source or an unjustified dependency.'),
  must('peer blocks scaling and cost regressions', peer, [/peer blocker/i, /scaling or cost regression/i, /quoted code path/i, /scaled repro/i],
    [[/peer blocker/gi, 'non-blocking note']],
    'A peer blocker also covers a scaling or cost regression shown by a quoted code path or a scaled repro.'),
  must('peer blocks diff-triggered observability and rollout gaps', peer,
    [/peer blocker/i, /diff-triggered path/i, /swallowed|unobservable/i, /rolling.deploy|migration/i, /backward compatib/i, /rollout guard|flag/i],
    [[/peer blocker/gi, 'non-blocking note']],
    'On a diff-triggered path a peer blocker also covers an unobservable failure, a migration or rolling-deploy change that breaks backward compatibility, or a risky change lacking a rollout guard or flag.'),
  hostRule('peer keeps host execution boundary', peer),
  mustNot('peer records unreachable advisory lookup', peer, /`?Not verified:`?/i,
    [/advisory/i, /lookup/i, /unreachable/i, /instead of/i, /blocker/i], 'a blocker',
    'If the advisory lookup is unreachable, write Not verified: instead of a blocker.'),

  // Evidence ladder.
  mustNot('ran it on a small fixture does not clear a bound', blast, /does not clear|never clears/i,
    [/small fixture/i, /ran it|step 4/i, /scaling or cost bound/i], 'clears',
    'Step 4 on a small fixture never clears a scaling or cost bound.'),
  must('scaling facts need a scaled repro or proof', blast, [/scaling or cost/i, /scaled repro/i, /quoted code.path/i, /complexity/i],
    [[/scaled repro/gi, 'small fixture run']], 'A scaling or cost fact needs a scaled repro or a quoted code-path or complexity proof.'),
];

for (const rule of rules) {
  test(`non-functional review: ${rule.name}`, () =>
    checkRule(rule.source(), rule.accepts, rule.rewording, rule.inversions, rule.concepts));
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
