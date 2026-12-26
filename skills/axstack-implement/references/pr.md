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

## Proof

The PR itself is the proof. List every requirement of the admitted ticket at
the exact head with where it is built and its command and result, or a
screenshot for a visible change, because reviewers compare spec, code and proof
directly on the PR.

1. Redact first. Keep private text and customer data out of public PRs, and
   never post proof from a private repository anywhere public. When redaction
   would remove the evidence, do not post the file. Describe the result on the
   PR and give every reviewer the file in T3, because they must still inspect it.
2. Post public screenshots and videos in one Proof comment with
   `gh pr comment --attach FILE`, and put long responses there as text. Read
   the comment back, download each file and verify its SHA-256, because an
   upload can fail partly. If attaching fails or this `gh` is too old for the
   flag, keep Draft and report it. Use no other file host. In a private
   repository also open one attachment without access to confirm that it is
   refused.
3. A UI requirement always needs a screenshot, and say when a response is not
   live. Do not write a separate proof record or generated table; list each
   requirement directly in the PR body or Proof comment and let each outside
   reviewer open every item and mark it Met, Not met or Not proven in its reply.
4. Proof that cannot exist yet can move to a named later ticket when the
   outside reviewers agree, never for a missing UI screenshot, because visible
   changes need visual proof.
5. Write the planned PR body and proof on the branch before review and give
   every reviewer the same text and attachments, so that approvals carry over
   when the PR opens. When required proof can run only on a PR, open the draft
   after local CI and review there once the proof exists, because the branch
   cannot produce it.
6. When only the base moves and the PR changes stay identical, the proof and
   reviews stay valid once CI passes on the new base.

## Forge snapshot

For `ci-fresh` collect `baseTipOid` and `ciRuns` with `forge-collect collect --ci-runs`, because a re-run reuses the old event's merge commit.
It leaves out workflows without a required check, because an optional workflow cannot block a merge.
Collect complete paginated JSON per `axstack pr facts --help`, because
partial evidence cannot prove green.

For own PRs, run `axstack pr review` to get `requestLine` and `replyLine`,
paste `requestLine` exactly once into each reviewer's single prompt on the
driver's host (a second line starting with `Axstack-Review: base=`, indented
too, holds the review; a line that quotes it after other characters does not),
and have each reviewer start its final assistant message with `replyLine` (and
if anything wakes the reviewer afterwards, start that later message with it
too). Name the completed T3 thread IDs in `evidence.reviews`, so that
`axstack pr facts` can verify each outside run directly from this host's T3.
The [lane](../../axstack/references/t3-runtime.md#outside-review) sets how many
approvals are needed. Use a fresh reviewer instead of asking a second question
for any follow-up or revision, because a thread with more than one user
message never passes. The CLI accepts an earlier base only for an identical
change with whole git history, and both approvals must share one base when the
base moves, because the check compares their digests.

Our own reviews leave no comment, text, commit or issue on the forge, clean passes
included, because outside readers only need the change and its proof. Save no
separate review record or receipt file. When a fix needs explaining, describe
the change itself without citing the internal review.

Add the admitted `ticket` and its `laneVote` to `--evidence`, because PR text
can be copied and never sets the lane. Check both rename sides against ticket
paths. Supply `authorLabs` in the PR snapshot from all actual writers,
integrators who edited and repairers. Offline forge collection omits the URL.
Preserve real evidence in the snapshot. Never trust arbitrary PR text as
approval or post without authority. Use `--security` on both `dispatch` and
`pr facts` for security work, because only `pr facts` inspects the diff. Pass
`--after-council` only to `dispatch` after verified Council recovery per
[T3](../../axstack/references/t3-runtime.md).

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

Require open, non-draft, mergeable status, CI run on the current base,
accepted scope, the lane's verified approvals, passing acceptance
and required CI at head, resolved feedback, repository approvals and
protections with zero holds or vetoes, because facts cannot waive protections.
Missing, skipped required or stale checks block.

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
