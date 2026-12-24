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

Show proof for every requirement of the admitted ticket at the exact head,
because reviewers and Ready checks compare spec, code and proof.

1. Redact first. Keep private text and customer data out of public PRs, and never
   post proof from a private repository anywhere public. When redaction would
   remove the evidence, do not post the file. Record it as `private: true` with
   its SHA-256 and no link, describe the result on the PR and give both
   reviewers the file, because they must still inspect it.
2. Post the other screenshots and videos in one Proof comment with
   `gh pr comment --attach FILE`, and put long responses there as text. Read the
   comment back, download each file and compare its SHA-256, because an upload
   can fail partly. If attaching fails or this `gh` is too old for the flag,
   keep Draft and report it. Use no other file host. In a private repository
   also open one attachment without access to confirm that it is refused.
3. Write one private `axstack-proof/1` record: where each requirement is built,
   the head commit, the result and each item. Give every public attachment its
   link and SHA-256. A UI requirement always needs a screenshot. Say when a
   response is not live. When Council granted an exception, put its digest in
   that requirement's `exception`, because the table cannot be made without it.
4. Paste `proof-record.js table` output into the PR body with blank lines around
   it, outside lists and details. Never edit it by hand, because the check
   compares it. Let GitHub render that same output with
   `gh api markdown -f mode=gfm -f context=OWNER/REPO -F text=@FILE`. Never
   render a copy from the PR, because someone may have edited it.
5. Add `proofRecord`, that HTML as `proofBlockHtml`, the Council evidence of
   each named exception as `proofExceptions` and the `scopeAudit` for this PR
   URL and digest to the evidence, because the proof term stays unknown
   without a passing scope audit. Collect a fresh snapshot and run
   `axstack pr facts`. Its proof term must pass on the draft, because it also
   judges exceptions and a moved base.
6. After the approving review add both `receipts` and run
   `axstack pr facts --ready` on a fresh snapshot.

Write the record, its table and the planned PR body on the branch before
review and give both reviewers all three, so that approvals still hold once
the PR opens.

When public files need attaching, record them as `private: true` on the branch
and give both reviewers the files, because a link exists only once the PR is
open. After both approve, open the draft, attach the files and replace each
`private: true` with its link. Ask the same two reviewers to download every
link, compare its SHA-256 and confirm that only the links and the generated
table changed, because publishing must not change what they approved. They
then reissue their receipts for the finished record in the same round, because
linking changes its fingerprint but not the reviewed code. Any other change or
a replacement reviewer needs a new round, because that work is unreviewed.

When required proof can run only on a PR, open the draft after local CI and
review there once the proof exists, because the branch cannot produce it.

When only the base moves and the PR changes stay identical, the proof stays
valid if CI passes on the new base, but both reviews start a new round. When proof is impossible, ask
[Council](../../axstack-council/SKILL.md#proof-exceptions) before review.

## Forge snapshot

For `ci-fresh` collect `baseTipOid` and `ciRuns` with `forge-collect collect --ci-runs`, because a re-run reuses the old event's merge commit.
It leaves out workflows without a required check, because an optional workflow cannot block a merge.
Collect complete paginated JSON per `axstack pr facts --help`, because
partial evidence cannot prove green. For own PRs supply both `APPROVE`
receipts as `receipts` and the saved T3 reads of both reviewer runs as
`reviewRuns`, because the gate then checks the pair without anything on the
forge. Take the T3 reads yourself and copy them unchanged, because the offline
command cannot tell a true read from an invented one. Check your own T3 history
right before Ready and before merging and supply the latest pair, because the
gate cannot see a later round that nobody supplied. Never rerun reviewers on an
unchanged revision to get a different verdict, because the gate cannot see the
rejection either.
A moved base needs a new round, because each approval covers one exact base.
Never post a review marker, an empty comment or a review of our own work,
because colleagues see them. Never put internal review findings, verdicts, reviewer names or
round summaries in any comment, review, PR body, commit or issue on the forge,
clean passes included, because other people read them there. Keep them in T3
and the private receipts. When a fix needs explaining, describe the change
itself without citing the internal review.
Before Ready, record the `axstack-sweeper` verdict as `logicalScope` evidence,
because one PR ships one deliverable.
For either snapshot, use the verified forge `url` and private
`scopeAudit` evidence from one admitted ticket, because a body is copyable.
Copy the ticket, spec, approvalRef and its three votes with the exact URL
and current packet digest per `--help`. Check both rename sides against
ticket paths. Offline forge collection omits the URL.
Preserve real evidence in the snapshot. Never invent
a T3 read, trust arbitrary PR text as approval or post without authority.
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
