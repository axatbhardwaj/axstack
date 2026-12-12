# PR facts and merge checks

Use the installed CLI from a trusted directory. Pass the actual repository
path, base and candidate commit IDs. Save the private forge snapshot separately.

```sh
axstack pr facts --repo "$REPO" --base "$BASE" --head "$HEAD" --json
axstack pr facts --repo "$REPO" --base "$BASE" --head "$HEAD" --pr-file "$PR" --json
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

Check both ends of renames. Stop automatic merge for migrations, authentication,
secrets, money paths, production configuration and repository restrictions.
Use the base revision's `.axstack/stops.json`. Its `stops` list adds globs.
`excludeStops` only narrows built-ins and cannot exempt explicit stops or that
policy file. Inspect actual effects outside matching paths too. An uncertain
classification holds the merge. A specific clearance applies only to its
authorized PR and revision and cannot override a repository user-merge rule.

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
Pass `--security` for security work. A detected stop path also permits a
third review round in facts.

All open change requests block. A stale bot request needs a later clean
review from the same bot at this head. Stale classification alone clears
nothing. Use only separately authorized resolution with an explanation
and read back the result. Never dismiss a human decision by inference.

## Merge checks

Require a non-draft open mergeable own PR, current base in head history,
accepted scope, independent approval at this revision, complete passing
acceptance, green required CI at head, repository approvals, resolved
feedback and no holds, vetoes or stop paths. Missing, skipped required or
stale checks block. Verify protections and deployment policy from the actual
target. Never bypass them. Observe-only work ends with a report.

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
