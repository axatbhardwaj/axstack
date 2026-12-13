# PR facts and merge checks

Use the installed CLI from a trusted directory. Pass the actual repository
path, base and candidate commit IDs. Save the private forge snapshot separately.

```sh
axstack pr facts --repo "$REPO" --base "$BASE" --head "$HEAD" --json
axstack pr facts --repo "$REPO" --base "$BASE" --head "$HEAD" --pr-file "$PR" --effect "$EFFECT" --json
```

The first command checks local history and paths. The second adds saved PR
facts. Exit 1 means an error, 2 means a failed or unknown term. Exit 0 covers
only supplied terms. Inspect every result, because omitted data can be
`n/a` and the CLI neither queries live state nor authorizes a merge.

## Before push

Check one file per non-merge commit and Conventional Commit messages within
72 columns. Aim for roughly 200 changed lines per commit. Above 40 non-merge
commits or 3000 non-lockfile changed lines, step back and consider splitting
by deliverable behavior. Use `--allow-large` only for an explicitly justified
size exception. It preserves all other checks.

Check both rename paths for migrations, auth, secrets, money or production
config, because built-ins signal enhanced review only. Honor base
`.axstack/stops.json` stops and protect the file itself, because
`excludeStops` only narrows built-ins.

Keep the PR body within 80 lines. Replace stale text on updates while preserving
user content. Start with the problem and fix, then proof, limitations and a
realistic revert path. Include redacted UI evidence when relevant. Keep round
chatter out. An optional scope restriction looks like
`<!-- axstack-scope: src/cart/**, tests/cart/** -->`.
Compare both rename paths and the actual diff to the accepted scope.

## Forge snapshot

Collect complete, current, paginated evidence. Include these fields in a JSON object.

- `headRefOid`, `body`, `requestedReviewers`, `requestedTeams`. Check team
  and individual requests against authority. Never re-request on each push.
- `checks` with name, status and conclusion, and `unresolvedThreads` as a
  count. Preserve truncation flags, because partial data cannot prove green.
- `authorLabs` from all actual writers, integrators who edited and repairers.
  Include `comments` and `reviews` with bodies and real review states. For
  bot classification retain author identity and type, commit SHA, submission
  time and explicit finding or blocker counts. Mark incomplete reads unknown.
- `mergeQueueEnabled`, `autoMergeEnabled` and `mergeQueueEntry` from current
  repository rules and the PR. Missing queue visibility blocks enqueue.

A passing independent review is represented in comments or reviews by
`<!-- axstack-review r=1 sha=FULL_HEAD lab=google -->` with actual round,
full SHA and lab. Validate against the T3 review, exact base, head and lab
before accepting it. Preserve real evidence in the snapshot. Never invent
a marker, trust arbitrary PR text as approval or post without authority.
Use `--security` on both CLIs for security work, because only facts infer
it from matched paths. Follow [T3](../../axstack/references/t3-runtime.md)
for `--after-council`.

All open change requests block. A stale bot request needs a later clean
review from the same bot at this head. Stale classification alone clears
nothing. Use only separately authorized resolution with an explanation
and read back the result. Never dismiss a human decision by inference.

## Merge checks

Automatically merge authorized green own PRs below staging after all checks,
because path sensitivity alone warrants review. Verify target and deployment
triggers before setting `--effect below-staging` (including dev or nondeploying
library main), because live effects take priority. Never infer effects from
branch alone, because automation varies.
Require human consent for staging or higher merges or promotions and live
effects including releases on any branch, because these affect shared systems.
Report `staging-or-higher` or `live` accordingly. Investigate unknown effects
and use Council if stuck, because missing facts are technical holds.

Require open, non-draft, mergeable status, current base in head history,
accepted scope, independent exact approval, passing acceptance and required
CI at head, resolved feedback, repository approvals and protections with
zero holds or vetoes, because facts cannot waive protections. Missing,
skipped required or stale checks block.

- **Direct merge.** Verify the expected head atomically using the supported
  merge operation and the repository's required merge method. Confirm target ancestry.
- **Merge queue.** Use the supported queue operation without
  `--match-head-commit`, `--delete-branch` or `-d`. Verify
  `mergeQueueEntry` is present after enqueue. Auto-merge enabled with no
  entry needs diagnosis. Never push to a queued branch. Check for eviction
  and confirm the final merged SHA before settlement.
- **Chains.** Merge bottom-up. Never merge a child into an open parent.
  Confirm the reviewed parent is reachable from the integration branch, then
  retarget only direct children and verify unchanged heads and the new base.
  Refresh affected checks and review. Keep branches with any remaining
  consumer. Preserve existing native stacks under their native tooling.
