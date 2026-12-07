import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { checkRule, loadedReferences, prohibits, requires } from './prose-contract.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => existsSync(`${root}/${path}`) ? readFileSync(`${root}/${path}`, 'utf8') : '';
const playbook = () => read('skills/axstack/references/ci-speed.md');
const target = '../axstack/references/ci-speed.md';

test('axstack-perf loads the CI speed playbook and the link resolves', () => {
  const skill = read('skills/axstack-perf/SKILL.md');
  expect(loadedReferences(skill)).toContain(target);
  expect(existsSync(`${root}/skills/axstack-perf/${target}`)).toBe(true);
});

// [name, prohibition or null, concepts, rewording, inversions]
const rules = [
  ['PR feedback target', null, [/PR feedback/i, /1m/i, /p50/i, /2m/i, /p95/i],
    'Aim for PR feedback in 1m at p50 and 2m at p95.', [[/p95/i, 'best case']]],
  ['full suite before the default branch', null,
    [/full suite/i, /before/i, /default branch|main/i, /merge queue/i],
    'The merge queue runs the full suite before anything lands on the default branch.', [[/before/i, 'after']]],
  ['selection only narrows PR feedback', null, [/selection/i, /only/i, /narrows?/i, /PR feedback/i],
    'Test selection only narrows PR feedback.', [[/only/i, 'also']]],
  ['never hide failures', /never/i, [/hide/i, /failures?/i, /retr/i, /timeouts?/i, /skipped/i],
    'Never hide failures behind retries, longer timeouts or skipped tests.', [[/never/i, 'freely']]],
  ['a retry means a bug', null, [/retry/i, /bug/i, /find|fix/i],
    'A check that needs a retry has a bug to find.', [[/bug/i, 'flake to accept']]],
  ['never check less', /never/i, [/check less|fewer checks/i],
    'Never run fewer checks.', [[/never/i, 'freely']]],
  ['lint rules and required checks only stay or grow', null,
    [/lint rules/i, /required checks/i, /only stay or grow/i],
    'Lint rules and required checks only stay or grow.', [[/only stay or grow/i, 'may shrink']]],
  ['audit the last 150 runs by bucket', null,
    [/150/i, /CI runs/i, /waiting/i, /setup/i, /running/i, /p50/i, /p95/i],
    'Split each job in the last 150 CI runs into waiting, setup and running at p50 and p95.', [[/150/i, 'a few']]],
  ['biggest bucket first', null, [/biggest/i, /bucket/i, /first/i],
    'Fix the biggest bucket first.', [[/biggest/i, 'smallest']]],
  ['fail jobs over budget', null, [/fail/i, /job/i, /exceeds?/i, /budget/i],
    'Fail every job that exceeds its budget.', [[/fail/i, 'warn on']]],
  ['waiting budget', null, [/waiting/i, /5s/i, /warm|faster/i, /runners?/i, /cancel/i, /superseded/i],
    'Waiting under 5s: warm runners and cancel superseded branch runs.', [[/cancel/i, 'keep']]],
  ['setup budget', null, [/setup/i, /15s/i, /baked/i, /persistent disk/i, /caches?/i, /95%/i, /blobless/i],
    'Setup under 15s: baked image or persistent disk, seeded caches above 95% hit, blobless clone.',
    [[/blobless/i, 'full-history']]],
  ['slowest job budget', null, [/slowest job/i, /35s/i, /independent/i, /waits?/i],
    'Slowest job under 35s with each required job independent so none waits on another.',
    [[/independent/i, 'chained']]],
  ['lint, format and typecheck budgets', null, [/lint/i, /1s/i, /format/i, /typecheck/i, /5s/i],
    'Lint and format under 1s each, typecheck under 5s.', []],
  ['test shard budget', null,
    [/30s/i, /shards?/i, /isolat/i, /random order/i, /duration/i, /recorded/i, /100%/i],
    'Tests under 30s per shard with isolated modules, random order, shards balanced by recorded durations and proof of 100% of files.',
    [[/random order/i, 'fixed order']]],
  ['hooks enforced by a git hook', /not/i, [/local hooks?/i, /9s/i, /git hook/i, /prose/i],
    'Local hooks under 9s, enforced by a git hook and not by prose.', [[/not/i, 'and']]],
  ['side-by-side tool switch', null, [/old/i, /new/i, /side by side/i, /before switching/i, /miss/i],
    'Before switching, run old and new tools side by side and list what the new one misses.',
    [[/before/i, 'after']]],
  ['stable pinned versions', null, [/pin/i, /stable/i, /versions?/i],
    'Pin stable tool versions.', [[/stable/i, 'nightly']]],
  ['no canary pins unasked', /never/i, [/pin/i, /canary/i, /unless/i, /asks?/i],
    'Never pin a canary unless the user asks.', [[/never/i, 'freely']]],
  ['company infrastructure only', /never/i, [/personal|non-company/i, /infrastructure/i, /company CI/i],
    'Never run company CI on personal infrastructure.', [[/never/i, 'freely']]],
  ['one small PR with real numbers', null, [/one small PR per change/i, /real/i, /before/i, /after/i],
    'Ship one small PR per change with real before and after numbers.',
    [[/one small PR per change/i, 'one combined PR']]],
  ['Bucket A first', null, [/Bucket A/i, /autonomous/i, /zero-spend/i, /first/i],
    'Bucket A: execute autonomous zero-spend wins first.', [[/first/i, 'last']]],
  ['Bucket B cost list', null, [/Bucket B/i, /account/i, /secret/i, /spend/i, /one list/i, /monthly cost/i],
    'Bucket B: list items needing an account, secret or spend as one list with monthly cost.',
    [[/one list/i, 'separate pings']]],
  ['before and after totals', null, [/end/i, /total CI time/i, /cost/i, /before/i, /after/i],
    'End with total CI time and cost before and after.', [[/total/i, 'one job']]],
];

for (const [name, prohibition, concepts, rewording, inversions] of rules) {
  test(`ci speed: ${name}`, () => {
    const accepts = prohibition
      ? (text) => prohibits(text, prohibition, ...concepts)
      : (text) => requires(text, ...concepts);
    checkRule(playbook(), accepts, rewording, inversions, concepts);
  });
}
