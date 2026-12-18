#!/usr/bin/env bun
import { readFileSync } from 'node:fs';

export const TERMS = ['pagination', 'head-base', 'checks', 'reviews', 'threads', 'merge-method', 'rulesets', 'merge-queue'];

const help = `Usage:
  bun skills/axstack/scripts/forge-collect.js collect --repo OWNER/NAME --pr N [--json]
  bun skills/axstack/scripts/forge-collect.js collect --input FILE [--json]

Read one pull request read-only and name its first real merge blocker.
--repo, --pr  Live mode. Runs read-only gh api calls in this order:
              1. gh api graphql: repository.pullRequest(number) with head, base,
                 body, reviewDecision, autoMergeRequest, mergeQueueEntry,
                 reviewRequests, reviews, comments, reviewThreads and the last
                 commit's statusCheckRollup contexts (first 100 of each).
              2. gh api repos/OWNER/NAME (allow_merge_commit, allow_squash_merge,
                 allow_rebase_merge).
              3. gh api repos/OWNER/NAME/rules/branches/BASE?per_page=100
                 (rulesets active on the base branch).
              4. gh api graphql again for headRefOid, baseRefOid and baseRefName
                 after collection.
--input FILE  Offline mode. Reads the saved responses of those calls (- for stdin):
              {pullRequest: <response 1>, repository: <response 2>,
               rules: <response 3>, recheck: <response 4>}
              A failed REST call is saved as {"httpStatus": 403}.
--json        Emit compact JSON (default: indented JSON).
--help        Show this help.

Output: {schemaVersion: 1, tool: "forge-collect", mode: "collect",
  terms: [{term, state, evidence}], blockers: [term], prFile, grantsAuthority: false}
prFile is the --pr-file JSON that pr-gate.js facts accepts, unchanged schema.
Author labs are not forge facts, so prFile omits authorLabs.
Terms, in this fixed order (state pass|fail|unknown|n/a):
  pagination    Every connection read reports hasNextPage false.
  head-base     The re-read head, base and base branch match the first read.
                A moved head or base, or a missing re-read, is unknown.
  checks        Every check completed with success, neutral or skipped and at
                least one succeeded. Pending is unknown.
  reviews       reviewDecision is not CHANGES_REQUESTED or REVIEW_REQUIRED.
  threads       No unresolved review thread.
  merge-method  A merge commit (gh pr merge --merge) is allowed by repository
                settings, pull_request allowed_merge_methods, merge_queue
                merge_method and the absence of required_linear_history.
  rulesets      Required status checks succeeded and every active rule type is
                one this collector evaluates. update and unknown types are unknown.
  merge-queue   An enabled queue with auto-merge has a live entry that is not
                UNMERGEABLE.
blockers lists every fail or unknown term in that order. The first is the real
blocker, because an unproven term blocks a merge as much as a failed one.
Freshness: facts describe one collection. Any hasNextPage true, a rules page of
100 entries, or HTTP 403/404 on settings or rules makes the affected term
unknown, never pass. Classic branch protection is not read.
Effects: live mode calls only the gh api endpoints above with GET and GraphQL
queries. No writes, no files, no state. Offline mode reads FILE only.
Output never grants authority: exit 0 means no term failed on these facts.
Exit 0: every term passes. Exit 1: invalid arguments or input.
Exit 2: one or more fail or unknown terms.`;

function options([mode, ...argv]) {
  if (mode !== 'collect') throw Error('expected collect; see --help');
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json') args[key] = true;
    else if (['--repo', '--pr', '--input'].includes(key)) {
      const value = argv[++i];
      if (!value || (value.startsWith('-') && value !== '-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  const live = '--repo' in args || '--pr' in args;
  if (live === '--input' in args) throw Error('use either --input or --repo with --pr');
  if (live && !(/^[\w.-]+\/[\w.-]+$/.test(args['--repo'] ?? '') && /^[1-9]\d*$/.test(args['--pr'] ?? ''))) {
    throw Error('expected --repo OWNER/NAME and --pr N');
  }
  return args;
}

function readInput(file) {
  const value = JSON.parse(readFileSync(file === '-' ? 0 : file, 'utf8'));
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error('expected a JSON object');
  return value;
}

/** Evaluate saved forge responses into ordered terms, blockers and a pr-gate --pr-file object. */
export function collect(_responses) {
  const terms = TERMS.map(term => ({ term, state: 'unknown', evidence: { reason: 'not collected' } }));
  return { terms, blockers: blockersOf(terms), prFile: {} };
}

const blockersOf = terms => terms.filter(({ state }) => state === 'fail' || state === 'unknown').map(({ term }) => term);

export function main(argv) {
  try {
    if (argv.join(' ') === '--help' || argv.join(' ') === 'collect --help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    if (!args['--input']) throw Error('live mode is not implemented');
    const result = collect(readInput(args['--input']));
    const output = { schemaVersion: 1, tool: 'forge-collect', mode: 'collect', ...result, grantsAuthority: false };
    console.log(JSON.stringify(output, null, args['--json'] ? 0 : 2));
    return result.blockers.length ? 2 : 0;
  } catch (error) {
    console.error(`forge-collect: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
