import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { checkRule, prohibits, reasonOf, requires, sentences } from './prose-contract.js';

const skill = readFileSync(`${import.meta.dir}/../../skills/axstack-scout/SKILL.md`, 'utf8');
const compact = skill.replace(/\s+/g, ' ');
const has = (text, ...concepts) => sentences(text).some((sentence) =>
  concepts.every((concept) => concept.test(sentence)));

// These are agent instruction contracts. Each check removes and inverts the
// accepted instruction in memory, then accepts an equivalent rewording.
const rules = [
  ['single lookup stays in chat',
    (s) => requires(s, /single factual lookup/i, /(?:stays?|remains?) in (?:the current )?chat/i),
    'A single factual lookup remains in the current chat.', [/\b(?:stays?|remains?)\b/i, 'dispatches']],
  ['only driver or owner dispatches',
    (s) => requires(s, /only/i, /driver or (?:PR )?owner/i, /dispatch/i),
    'Only a driver or PR owner dispatches Scout.', [/only/i, 'Any worker, author, or reviewer']],
  ['workers request exploration',
    (s) => requires(s, /workers?, authors? and reviewers?/i, /request/i, /driver/i),
    'Workers, authors and reviewers request exploration from their driver.', [/request/i, 'dispatch']],
  ['useful concerns and whole-repository search',
    (s) => requires(s, /facets/i, /useful independent concerns/i, /observed capacity/i, /whole repository|entire repository/i, /each facet/i),
    'Split facets by useful independent concerns within observed capacity, with each facet searching the entire repository.', [/whole repository|entire repository/i, 'one directory']],
  ['base seat per facet in each preset',
    (s) => requires(s, /each facet starts with/i, /`axstack-explore-codebase`/, /Sonnet high in mixed/i,
      /Sol high in codex-only/i, /Haiku 5\.5 medium in claude-only/i),
    ['Each facet starts with `axstack-explore-codebase`: Sonnet high in mixed, Sol high in codex-only, Haiku 5.5 medium in claude-only.',
      'Each facet starts with one `axstack-explore-codebase` seat bound to Sonnet high in mixed, Sol high in codex-only and Haiku 5.5 medium in claude-only.'],
    [/starts with/i, 'ends with']],
  ['bound second seat in mixed and codex-only',
    (s) => requires(s, /second seat/i, /`axstack-explore-codebase-terra` \(Sol high\) in mixed/i,
      /`axstack-explore-codebase-luna` \(Luna xhigh\) in codex-only/i),
    ['The second seat is `axstack-explore-codebase-terra` (Sol high) in mixed and `axstack-explore-codebase-luna` (Luna xhigh) in codex-only.',
      'A facet that needs a second seat gets `axstack-explore-codebase-terra` (Sol high) in mixed and `axstack-explore-codebase-luna` (Luna xhigh) in codex-only.'],
    [/second seat/i, 'base seat']],
  ['seats are sized under the reader rule',
    (s) => requires(s, /size seats under/i, /Research and Scout readers/i)
      && reasonOf(s).some((why) => /one cited reading/i.test(why)),
    ['Size seats under Research and Scout readers, because most facets settle on one cited reading.',
      'Before dispatch size seats under the Research and Scout readers rule, because one cited reading settles most facets.'],
    [/size seats under/i, 'ignore']],
  ['same-family agreement',
    (s) => prohibits(s, /not cross-family corroboration|never cross-family corroboration/i, /Sol/i, /Luna/i),
    'Sol and Luna agreement is not cross-family corroboration.', [/not cross-family corroboration/i, 'cross-family corroboration']],
  ['required unavailable holds without substitute',
    (s) => requires(s, /unavailable or rejected required seat/i, /holds? Scout/i, /without substitution/i),
    'An unavailable or rejected required seat holds Scout without substitution.', [/holds? Scout/i, 'lets Scout continue']],
  ['first launch rejection stops siblings',
    (s) => requires(s, /first (?:dispatch|launch)/i, /provider\/model\/effort/i, /rejection/i, /stops? siblings/i),
    'The first launch for each provider/model/effort must run before siblings, and its rejection stops siblings.', [/stops? siblings/i, 'starts siblings']],
  ['uncertain dispatch is reconciled',
    (s) => requires(s, /reconcil/i, /uncertain dispatch/i, /natively/i, /before proceeding/i),
    'Before proceeding with Scout, reconcile an uncertain dispatch natively.', [/before proceeding/i, 'after proceeding']],
  ['not found has bounded evidence',
    (s) => has(s, /not found in <scope>/i, /exact search command/i, /scope/i, /content identity/i),
    'A not-found claim says not found in <scope> and includes the exact search command, scope, and content identity.', [/content identity/i, 'general opinion']],
  ['identity includes dirty tracked and untracked content',
    (s) => requires(s, /content identity/i, /HEAD SHA/i, /git diff --binary HEAD/i, /SHA-256/i, /untracked/i, /non-ignored/i),
    'Content identity pins HEAD SHA, SHA-256 of git diff --binary HEAD, and path and SHA-256 for each untracked, non-ignored file.', [/untracked/i, 'ignored']],
  ['claim cap and labels',
    (s) => requires(s, /each seat report/i, /at most (?:about )?15 claims/i, /verified/i, /inference/i, /unverified/i),
    'Each seat report has at most about 15 claims, each labeled verified, inference, or unverified.', [/at most/i, 'at least']],
  ['reconcile per claim without averaging',
    (s) => requires(s, /driver/i, /per claim/i, /never averages?|without averaging/i),
    'The driver reconciles per claim without averaging.', [/never averages?|without averaging/i, 'by averaging']],
  ['answer-changing absence recheck',
    (s) => has(s, /driver/i, /re-runs?|rechecks?/i, /answer-changing not-found claim/i),
    'The driver rechecks an answer-changing not-found claim before relying on it.', [/rechecks?/i, 'trusts']],
  ['reuse bound to full identity',
    (s) => requires(s, /reuse/i, /only/i, /content identity/i, /unchanged/i, /untracked file contents/i),
    'Reuse findings only when content identity, including untracked file contents, is unchanged.', [/unchanged/i, 'changed']],
  ['seat is read-only and writes only private evidence',
    (s) => requires(s, /each|every/i, /seat/i, /read-only/i, /writes? (?:only|solely) to/i, /private evidence folder/i),
    'Every seat is read-only and writes solely to its private evidence folder.', [/read-only/i, 'write-capable']],
  ['compact summary and saved seat reports',
    (s) => requires(s, /return|deliver/i, /compact summary/i, /driver/i, /store|save/i, /seat reports/i, /run(?:'s)? evidence folder/i),
    'Deliver a compact summary to the driver and save seat reports in the run evidence folder.', [/compact summary/i, 'verbose transcript']],
  ['ordinary chat starts a run with run-init',
    (s) => requires(s, /Scout call/i, /ordinary chat/i, /creates? a run|starts? a run/i, /run-init/i),
    'A Scout call in ordinary chat starts a run using run-init.', [/run-init/i, 'manual setup']],
  ['no mandatory gate for other phases',
    (s) => prohibits(s, /no mandatory gate/i, /Scout/i, /other phases/i),
    'Scout imposes no mandatory gate on other phases.', [/no mandatory gate/i, 'a mandatory gate']],
];

for (const [name, accepts, rewording, [direction, inversion]] of rules) {
  test(`Scout contract: ${name}`, () => {
    for (const text of [rewording].flat()) checkRule(compact, accepts, text, [[direction, inversion]]);
  });
}

test('Scout contract: scaling by facets has no fixed ceiling', () => {
  checkRule(compact,
    (s) => prohibits(s, /no fixed facet ceiling(?: and require no worker for every possible concern)?/i, /use/i),
    'Use no fixed facet ceiling.', [[/no fixed facet ceiling/i, 'a fixed facet ceiling']]);
});

test('Scout trigger is a semantic agent-facing evidence description', () => {
  const description = skill.match(/^description:\s*(.+)$/m)?.[1];
  expect(description).toBeDefined();
  expect(description).toMatch(/evidence/i);
  expect(description).toMatch(/agent/i);
});
