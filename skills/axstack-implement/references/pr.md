# PR facts and merge checks

From a trusted directory use installed `axstack pr facts --json` with actual
repo path, base and head SHAs. Save the private forge snapshot separately.
See [`axstack pr facts --help`](../../axstack/scripts/pr-gate.js) for local
checks and snapshot flags.
Exit 1 is error and 2 a failed or unknown term. Exit 0 covers only supplied
terms. Inspect every result, because omitted data can be `n/a` and the CLI
neither queries live state nor authorizes a merge.

## Before push

Use one file per non-merge commit and Conventional Commits within 72
columns. Aim for ~200 lines per commit. Above 40 non-merge commits or 1500
non-lockfile lines, split into PRs stacked on parent branches, one deliverable
behavior each, because reviewers miss defects in big diffs. `--allow-large`
waives only size limits, for justified exceptions.

Check both rename paths for sensitive changes, because they trigger enhanced
review. Honor explicit stops. Policy edits need enhanced review and
`"allowPolicyMerge": true` in base `.axstack/stops.json`, because head is untrusted.

Keep the PR body within 80 lines. Replace stale text and preserve user content.
Start with problem and fix, then proof, limits and a feasible revert. Include
relevant redacted UI evidence. Omit round chatter. Use
`<!-- axstack-scope: src/cart/**, tests/cart/** -->` for optional scope limits.
Compare both rename paths and the actual diff to the accepted scope.

## Forge snapshot

For `ci-fresh` collect `baseTipOid` and `ciRuns` with `forge-collect collect --ci-runs`, because a re-run reuses the old event's merge commit.
Collect complete paginated JSON per `axstack pr facts --help`, because
partial evidence cannot prove green. For own PRs, the driver verifies two
actual `APPROVE` receipts against two distinct completed T3 review runs and
matches each to its own forge marker, because markers can be copied. Each
marker must be in the same highest round and match the exact base, head,
reviewer lab, `scope=full` and digest from `axstack pr review`. Check both
actual high-effort bindings against the coordinator model and all writing
labs, because duplicate sessions cannot establish independence. A passing
`pr facts` term may accept one marker or patch equivalence. Verify the pair
separately, because only approvals at the exact current revision count.
Before Ready, record the `axstack-sweeper` verdict as `logicalScope` evidence,
because one PR ships one deliverable.
For either snapshot, use the verified forge `url` and private
`scopeAudit` evidence from one admitted ticket, because a body is copyable.
Copy the ticket, spec, approvalRef and its three votes with the exact URL
and current packet digest per `--help`. Check both rename sides against
ticket paths. Offline forge collection omits the URL.
Preserve real evidence in the snapshot. Never invent
a marker, trust arbitrary PR text as approval or post without authority.
Use `--security` on both CLIs for security work, because only facts infer
it from matched paths. Follow [T3](../../axstack/references/t3-runtime.md)
for `--after-council`.

All open change requests block. A stale bot request still needs a later clean
review from that bot at this head. Stale classification alone clears nothing.
Use only separately authorized resolution with an explanation and read back
the result. Never dismiss a human decision by inference.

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
accepted scope, both verified exact-revision approvals, passing acceptance
and required CI at head, resolved feedback, repository approvals and
protections with zero holds or vetoes, because facts cannot waive protections.
Missing, skipped required or stale checks block.

Apply the existing Low-only exception solely to arming Merge Queue under its
human approval gate, because queue arming grants no agent merge authority.

- **Direct merge.** Verify the expected head atomically with the supported
  operation and required merge method. Confirm target ancestry.
- **Merge queue.** Use the supported queue operation without
  `--match-head-commit`, `--delete-branch` or `-d`. Verify
  `mergeQueueEntry` is present after enqueue. Auto-merge enabled with no
  entry needs diagnosis. See [push and queue rules](../SKILL.md#3-publish-and-review).
  Check for eviction and confirm the final merged SHA before settlement.
- **Chains.** Merge bottom-up. Never merge a child into an open parent.
  Confirm the reviewed parent is reachable from the integration branch, then
  retarget only direct children and verify unchanged heads and the new base.
  Refresh affected checks and review. Keep branches with any remaining
  consumer. Preserve existing native stacks under their native tooling.
