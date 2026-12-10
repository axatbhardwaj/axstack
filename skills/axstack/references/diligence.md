# Diligence

Never dispatch diligence for peer review. Its code/design-only blocking bar
and bounded follow-ups are defined in [Peer mode](../../axstack-review/SKILL.md#peer-mode-colleague-pr).

## Scope verdict

Every authored PR review returns `Scope: PASS|FINDINGS|UNKNOWN` in its receipt
at the same head and base as its verdict, because the reviewer already holds the diff and the intent.
The Scope verdict performs every PR check under [shared checks](#separate-diligence-and-shared-checks):
each changed line against the accepted intent and exclusions in both directions,
the PR body, commits and author receipt against the diff, author evidence and
red/green logs, and the full-suite failure rules, so that folding the dispatch keeps its coverage.
It applies the finding rubric below and reports observed evidence, findings and
limitations; the fold replaces a dispatch, not diligence coverage.
Keep the authored mode's mapped reviewer, non-author/non-owner session independence and checkout rules.

The driver classifies each PR before review and the reviewer rechecks the risk
class against the diff, so that a missed risk path still gets a second reading.
A risk PR touches the [merge-risk list](../../axstack-watch/references/readiness.md),
changes merge, dispatch or authority rules, or carries a driver or reviewer flag
for a security, data-loss or major-design concern, because those changes can break merges or data.
An unknown risk classification counts as risk, because a guess must fail safe.
Risk classification sets review depth only and leaves merge authority unchanged.

For an ordinary PR, Scope evidence is `APPROVE` with `Scope: PASS` at the same
head and base, because that reviewer already performed every PR check.
A release PR or a risk PR requires both `APPROVE` with `Scope: PASS` and a
separate `axstack-diligence` `PASS` at the same head and base, because an independent second reading earns its cost there.
`Scope: FINDINGS` returns to the responsible package or integration author in
the same round and that author's existing session and worktree, and blocks
merge-ready. `Scope: UNKNOWN` holds merge-ready with the reason recorded for
driver disposition; a disposition never converts unknown evidence into a pass.
A missing or stale Scope receipt never counts as Scope evidence.
Every head or base change invalidates the Scope receipt and requires fresh
review and Scope evidence, including unchanged-head base retargets, except under
[carry-over](../../axstack-watch/references/readiness.md#review-carry-over), because the verdict read one exact head and base.

## Separate diligence and shared checks

Dispatch `axstack-diligence` only for a release PR, a risk PR or the outside-PR
checks below, because an ordinary PR gets these checks in its Scope verdict.
Read the [T3 runtime boundary](t3-runtime.md) before dispatch.
Dispatch it with async `delegate_task` in the driver worktree,
using a pinned brief and private evidence paths. Explicit non-repository
research/article diligence uses [Local artifacts](local-artifacts.md) with
local shared isolation and independently reopened sources, without a fake Git repo.
It is read-only, never authors or edits, and returns `PASS`, `FINDINGS`, or `UNKNOWN`
with locations, observed evidence, and limits. A stale or missing receipt is
not a pass. Keep its first pass independent of other reviewers and workers.

The recorded owning watch thread merges under the
[watch predicate](../../axstack-watch/SKILL.md#5-state-readiness-precisely).
Diligence never merges.

Load [Finding severity](../../axstack-review/SKILL.md#finding-severity) for the shared rubric.
Diligence returns `FINDINGS` for any `medium` or `high` mismatch except validated `Pre-existing` items.
Diligence returns `PASS` with the low and validated `Pre-existing` items listed
when only low mismatches or validated `Pre-existing` items remain.
Diligence returns `FINDINGS` to contest a `Pre-existing` tag that lacks evidence or hits an exclusion.
Keep diligence `UNKNOWN` unchanged.

For a PR, compare every changed line with the accepted intent and exclusions:
is it intended and in scope? Check that no contract, rule, or obligation was
silently weakened or dropped by rewording. Compare the PR body, commit messages,
and author receipt with the diff: numbers, IDs, versions, test counts, sizes,
paths, and stale references. Bind the result to the exact head and base.

For research, reopen cited sources for answer-changing claims before the
driver folds verified claims. For a draft spec, compare it with Align decisions
before user approval: flag anything dropped, added, or softened. For a draft spec,
check readability alongside completeness using the
[shared format](../../axstack-spec/references/format.md#readability-review).
For tickets,
map every spec acceptance item to a capability's acceptance.
For release preparation, compare the release PR body with the merged PRs.

Retain the full output of every full-suite run as a named log in the dispatch's
private evidence folder.
For an unattributed full-suite failure, report `UNKNOWN` and return the failure to the driver.
Never report `PASS` for an unattributed full-suite failure.
The driver records the disposition of each full-suite failure in the run record.
Report an attributed failure with its retained output normally.
An observed full-suite failure still fails the suite, including when attributed or reported `UNKNOWN`.
No reruns are required.

`FINDINGS` identifies a medium or high mismatch for the driver to resolve at the owning phase;
it does not edit the artifact or create another review round by itself.
