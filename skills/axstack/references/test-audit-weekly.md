# Weekly test audit

Run only in the activated T3 project and within its repository, test-path
allowlist, finite budget and explicit edit and PR authority. Check the
[scheduled binding](automations.md) and prior pass before admission. Reconcile
existing audit PRs and T3 work. Skip overlapping or open work. Use forge history
to choose the next allowed owner boundary and never recycle a closed unmerged
proposal.

Follow [test improvement review](../../axstack-review/SKILL.md#improvement-discovery).
Pin base and run the suite. A failing or flaky baseline stops edits. Mark each
declaration retain, fix, consolidate or delete. For every removal identify
its location, detectable failure, command and keeper or obsolescence proof.
For a weak assertion prove sensitivity by removal and inversion, restore
the original bytes, then check equivalent rewording. Retain uncertain tests.

Route accepted changes through [Implement](../../axstack-implement/SKILL.md).
Limit edits to tests. Preserve coverage thresholds, snapshots, CI and skip
settings. Verify every non-test path remains unchanged. Require the same
green suite and independent review before publication. The owner opens at
most one PR per week. If no candidates qualify, report only. Never publish
after budget exhaustion.

Report coverage, changes, evidence and holds in T3. Follow
[finite-session teardown](automations.md#finite-session-teardown) on every
exit, including a skipped or empty week.
