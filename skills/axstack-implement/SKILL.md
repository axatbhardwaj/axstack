---
name: axstack-implement
description: Use to build a scoped change, repair an own PR or watch it through review, checks, merge and cleanup.
---

# Implement and watch

Follow [contracts](../axstack/references/contracts.md). The owning driver
coordinates scope, integration, forge changes and verification. A worker
performs its assigned part and returns. Observation alone grants no repair
or merge authority.

## 1. Start or resume

Read the request or approved spec and linked tickets under
[Plan](../axstack-plan/SKILL.md#intake). Load relevant project glossary terms
when defined, so that code and checks use accepted meanings. Pin exclusions,
checks, owner, base branch and SHA, and existing work. For a watch, read the
PR first and reconcile ownership, queue, checks, feedback, authorship and
prior rounds. Reuse existing drivers across projects. Local requests end at
verified local delivery.

Follow [parallel delivery](../axstack/references/parallel-first.md) and
[T3 dispatch](../axstack/references/t3-runtime.md). Prefer one theme per PR
and one author lab across its changes. Race authors only when one check
separates plausible alternatives. Give each `axstack-author` an isolated
worktree, exclusive files and an acceptance test. Identify the integration
writer and agree on interfaces before dependent edits. Use real disk under
`~/.cache/axstack-worktrees/` for large scratch builds and disposable Git
workspaces, because tmpfs can exhaust memory. Let T3 create child worktrees.

## 2. Build and verify

- For each behavior change, run the smallest meaningful failing check before
  implementing. Show the expected and actual failure at the public boundary.
  Missing modules, fixture errors and setup failures do not count. Make it
  green, simplify and rerun. Use the same sequence for new combined behavior.
- For an accepted structural change, run the same characterization check
  green before and after and compare the affected artifacts. A new behavior
  needs its own red first. For bug fixes rerun both original and minimized
  repros from [Debug](../axstack-debug/SKILL.md).
- Keep changes local to their responsibility, remove unnecessary indirection
  and check every caller. Use repository hooks. Run affected tests, integration
  checks, lint and build. Follow [verification](references/verification.md)
  for real targets. Check paired Android and iOS PRs against the same behavior,
  shared schema, error states and rollout sequence.
- Each author returns base and final SHA, changed paths, actual writing labs,
  commands and results, evidence locations, remaining risks and clean-tree
  status. Integrate exact commits in dependency order. Verify ancestry and
  the combined result. Recheck after any edit, including cosmetic ones.

## 3. Publish and review

Use [PR facts](references/pr.md) before pushing. Resolve scope and commit
problems first. Only the authorized driver publishes an exact candidate.
Compare the expected old remote tip and check queue membership immediately
before pushing. Never push into a queue entry. Read back the remote SHA,
PR URL, target and check state. Link the PR in T3 immediately on creation,
adoption or push. Investigate an ambiguous write before retrying.

Run one independent [Review](../axstack-review/SKILL.md#candidate-review)
per round at the verified head and base alongside CI. Race judging
and evidence never replace it. Include local work and
weekly test audits before publication when review is required. Route findings
to the writer and refresh proof, review and facts on changed inputs.

Automatically run [Council](../axstack-council/SKILL.md) at an unresolved cap,
stalled review or repair, early High stop or adoption of such work, because
repeating a failed approach wastes rounds. Count every attempted round
including exceptions across repairs, restarts and replacement PRs, because
history follows the work. Only after completed Council and a changed
approach with regression proof, extend the cap of 2 rounds (3 for security
or sensitive paths) by one non-renewable +2 window up to 4 ordinary or 5
security total, so that recovery stays bounded. A spent fourth security
round leaves one.

At final exhaustion or continued stagnation keep the PR in Draft, preserve
evidence, materially replan or split within scope and start the next safe
action autonomously, because another identical pass adds nothing. Record
the concrete next test in T3 and retain findings without cycling PRs,
so that limits still apply.

## 4. Watch and repair

On each wake read the actual head, base, check runs, conversations, reviews,
labels, merge state and queue entry. Follow [PR facts](references/pr.md).
For pending checks or reviews the owning parent calls `watch_pull_request`
and ends the turn. A delegated child returns the URL, head, pending checks and
reviews for the parent to watch. Never leave an awaited build, push or PR
command running. Use `unwatch_pull_request` at handback.

- Read failed job logs before editing. Rerun a confirmed infrastructure flake
  once. For `interfaces.lock` drift verify the intended upstream revision,
  regenerate with the repository command and test consumers. Hold shared
  interfaces merges during a dependent wallet-core queue transition.
- Validate feedback against the current change. Post an authorized bot
  trigger as its own single-line comment and verify acknowledgment. Stop
  chasing suggestions once there are zero validated findings. Retry a
  transient `evidence_too_long` or incomplete wave once after correcting input.
- Resolve real defects, protect unrelated work, and re-evaluate on every
  revision. For human decisions or serious risks report the exact hold,
  affected PR URL, impact and resume condition in T3.

## 5. Merge and finish

The owner rechecks [merge conditions](references/pr.md#merge-checks)
and explicit repository limits immediately before merging, because facts
can go stale. Peer, observation and triage work never merges.

Verify the actual merged SHA on the target branch. A failing post-merge
target build pauses further automatic merges until reconciled. Check the
accepted result, update authorized tickets and perform only separately
authorized release steps. Preserve supporting evidence and
[clean up](../axstack-cleanup/SKILL.md) settled resources. Return full URLs,
merged or held status, verification and gaps.
