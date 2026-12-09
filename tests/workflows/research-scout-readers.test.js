import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

// Declared instruction checks only (R-CUT-5, R-GAP-1); not live dispatch proof.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8').replace(/\s+/g, ' ');
const roster = () => read('skills/axstack/references/role-roster.md').split('## Research and Scout readers')[1] ?? '';
const scout = () => read('skills/axstack-scout/SKILL.md');
const preset = (name) => JSON.parse(readFileSync(`${root}/profiles/presets/${name}.json`, 'utf8')).roles;
// Required labels hold words the denial guard reads as negation.
const unmask = (text) => text.replace(/not-found/gi, 'absence').replace(/optional seat/gi, 'seat');
const withReason = (rule, why, mask = (text) => text) => (text) => sentences(text).some((clause) =>
  requires(mask(clause), ...rule) && reasonOf(clause).some((reason) => why.every((concept) => concept.test(reason))));

test('one reader per source class or facet is the default', () => {
  const rule = [/one reader/i, /source class or facet/i, /default/i, /base seat/i];
  const why = [/claims?/i, /one cited reading/i];
  checkRule(roster(), withReason(rule, why),
    'One reader per source class or facet is the default and it is the base seat, because most claims settle on one cited reading.',
    [[/one reader/i, 'two readers']], [...rule, ...why]);
});

test('a second reader joins only a doubtful answer-changing claim', () => {
  const rule = [/adds a second reader/i, /when/i, /change the answer/i, /thin/i, /contested/i, /absence/i];
  const why = [/doubtful claim/i];
  checkRule(roster(), withReason(rule, why, unmask),
    'The driver adds a second reader when a claim would change the answer and its first evidence is thin, contested or a not-found, because a second reading pays off on a doubtful claim.',
    [[/\bwhen\b/i, 'unless']], [...rule.slice(0, 2), /change the answer/i, ...why]);
});

test('the driver records which seats ran and why', () => {
  const rule = [/driver records/i, /which seats ran/i, /\bwhy\b/i];
  const why = [/audit/i, /sizing/i];
  checkRule(roster(), withReason(rule, why),
    'The driver records which seats ran and why, so that the audit can check the sizing.',
    [[/records/i, 'hides']], [...rule, ...why]);
});

test('bound second seat: mixed crosses families and codex-only records the same family', () => {
  const rule = [/binds a second seat/i, /second reader is that seat/i, /mixed/i, /Codex seat/i,
    /another model family/i, /codex-only/i, /same-family/i];
  const why = [/preset names/i];
  checkRule(roster(), withReason(rule, why),
    'If the preset binds a second seat the second reader is that seat (in mixed the Codex seat of another model family, in codex-only a same-family seat recorded as same-family), because the preset names it.',
    [[/another model family/i, 'the same model family']], [...rule, ...why]);
  for (const [name, second] of [['mixed', 'codex'], ['codex-only', 'codex']]) {
    for (const id of ['axstack-research-code-sol', 'axstack-explore-execution-sol']) {
      expect(preset(name).find((role) => role.id === id), `${name} ${id}`).toMatchObject({ provider: second, modelClass: 'sol' });
    }
  }
  expect(preset('mixed').find(({ id }) => id === 'axstack-explore-codebase-terra')).toMatchObject({ provider: 'codex' });
  expect(preset('codex-only').find(({ id }) => id === 'axstack-explore-codebase-luna')).toMatchObject({ provider: 'codex', modelClass: 'luna' });
});

test('a mixed Neon seat is a third reader and never a default', () => {
  const concepts = [/Neon seat/i, /third reader/i, /same condition/i];
  checkRule(roster(), (text) => prohibits(text, /never by default/i, ...concepts),
    'A mixed Neon seat joins as a third reader on the same condition, never by default.',
    [[/never by default/i, 'by default']], concepts);
});

test('no second seat: the driver re-checks and labels an unconfirmed claim unverified', () => {
  const rule = [/leaves the second seat unbound/i, /claude-only/i, /web/i, /codex-only/i, /requirements/i,
    /re-runs/i, /decisive source or search check/i, /itself/i, /unverified/i];
  const why = [/unchecked claim/i, /visible/i];
  checkRule(roster(), withReason(rule, why),
    'Where the preset leaves the second seat unbound (every claude-only class, web in codex-only, requirements everywhere), the driver re-runs the decisive source or search check itself and labels what it cannot confirm `unverified`, because an unchecked claim must stay visible.',
    [[/re-runs/i, 'trusts'], [/`?unverified`?/i, 'verified']], [...rule, ...why]);
  for (const name of ['mixed', 'codex-only', 'claude-only']) {
    expect(preset(name).filter(({ id }) => /^axstack-research-requirements-/.test(id)), name).toEqual([]);
  }
  for (const [name, id] of [['claude-only', 'axstack-research-code-sol'], ['claude-only', 'axstack-explore-execution-sol'],
    ['claude-only', 'axstack-explore-codebase-luna'], ['claude-only', 'axstack-research-web-sol'], ['codex-only', 'axstack-research-web-sol']]) {
    expect(preset(name).find((role) => role.id === id)?.model, `${name} ${id}`).toBeNull();
  }
});

test('a failed optional second reader falls back to the driver re-check', () => {
  const rule = [/second reader/i, /fails/i, /leaves the claim/i, /driver re-check/i];
  const why = [/lost seat/i, /gap/i];
  checkRule(roster(), withReason(rule, why, unmask),
    'A second reader that fails as an optional seat leaves the claim to the same driver re-check, so that a lost seat never hides a gap.',
    [[/driver re-check/i, 'reviewer vote']], [...rule, ...why]);
});

for (const path of ['skills/axstack/references/role-roster.md', 'skills/axstack/references/routing.md',
  'skills/axstack/references/parallel-first.md']) {
  test(`research and Scout readers replace pairs and floors: ${path}`, () => {
    const rule = [/research and Scout readers/i, /follow/i, /instead/i];
    const why = [/sized per claim/i];
    checkRule(read(path), withReason(rule, why),
      'Research and Scout readers follow the roster reader rule instead, because they are sized per claim.',
      [[/\binstead\b/i, 'as well as the floors']], [...rule, ...why]);
    expect(read(path)).not.toMatch(/sized mixed research fan-out|research pairs and branch floors|research pairs\/branch floors/i);
  });
}

test('Scout brief can name several repositories', () => {
  const rule = [/brief/i, /name several repositories/i];
  const why = [/one Scout/i, /spans/i];
  checkRule(scout(), withReason(rule, why),
    'Each Scout brief can name several repositories, so that one Scout covers work that spans them.',
    [[/several repositories/i, 'one repository']], [...rule, ...why]);
});

test('each repository has its own content identity named by every claim', () => {
  const rule = [/each (?:named )?repository/i, /own content identity/i, /every claim/i, /names? the repository/i];
  const why = [/trace/i];
  checkRule(scout(), withReason(rule, why),
    'Pin each named repository to its own content identity and make every claim name the repository and identity it came from, so that each claim can be traced.',
    [[/every claim/i, 'the summary']], [...rule, ...why]);
});

test('seats read authorized local checkouts or results come through owning Stream Drivers', () => {
  const rule = [/seats read checkouts on this host/i, /authorized/i, /otherwise|elsewhere/i, /collects results/i,
    /owning Stream Drivers?/i];
  const why = [/another host/i];
  checkRule(scout(), withReason(rule, why),
    'Seats read checkouts on this host that the driver is authorized to read and otherwise the driver collects results through the owning Stream Driver, because a seat cannot reach another host.',
    [[/owning Stream Drivers?/i, 'a remote seat']], [...rule, ...why]);
});

test('a changed identity invalidates only the claims of that repository', () => {
  const rule = [/changed (?:content )?identity/i, /invalidates only/i, /claims/i, /that repository/i];
  const why = [/unchanged repositories/i, /reusable/i];
  checkRule(scout(), withReason(rule, why),
    'A changed identity invalidates only claims that depend on that repository, so that claims from unchanged repositories stay reusable.',
    [[/invalidates only/i, 'invalidates all']], [...rule, ...why]);
});
