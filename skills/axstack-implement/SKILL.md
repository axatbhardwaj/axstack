---
name: axstack-implement
description: Build this change or take over, fix or watch my PR.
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

For interrupted work or uncertain ownership or effects select the matching
[playbook](../axstack/references/routing.md#select-a-playbook), because current
authority and unfinished obligations determine the next safe action.

Follow [parallel delivery](../axstack/references/parallel-first.md) and
[T3 dispatch](../axstack/references/t3-runtime.md). Prefer one theme per PR
and one writing lab across authorship, integration and repairs, because each
writing lab reduces review capacity. Before assigning authors, plan the
[outside reviews](../axstack/references/t3-runtime.md#outside-review) with the
proposed writing labs, because the assignment must leave enough reviewers.
Race authors only when one check separates plausible alternatives and the
lane's reviews can still run, because even discarded race writers count.
Give each `axstack-author` an isolated worktree, exclusive files and an
acceptance test. Identify the integration
writer and agree on interfaces before dependent edits.

Get every checkout from T3, including disposable ones for builds, reviews and
tests, because T3's storage cleanup removes only worktrees that belong to a
thread. Keep the isolation that dispatch returns, because the launch check
rejects any other. Local workers with `shared` isolation use their driver's T3
worktree. When a task needs a separate checkout dispatch an `axstack-author` or
`axstack-driver`, because only those roles get `isolation:"worktree"`. Keep build
output inside the worktree and never point `CARGO_TARGET_DIR` or similar
elsewhere, so that cleanup deletes it with the other ignored files. Keep heavy
builds off tmpfs such as `/tmp`, because tmpfs can exhaust memory.

For another project on the same host ask its owner thread to delegate the work
or use a linked host, because T3 refuses to delegate there. If a handmade
checkout is still unavoidable remove it yourself once its work is pushed,
because T3's cleanup skips checkouts that belong to no thread.

## 2. Build and verify

- Use the matching T3 completion without extra polling, timers or
  replacement runs, because native waits already wake the caller.
- Before each custom wait, verify the original handle and record
  a fixed deadline and a
  [recovery plan](../axstack-debug/SKILL.md#command-waits) for
  job status and effects, because replies can get lost. Never
  infer that a job is running or finished from a process name or
  command line search, because the waiting shell can match itself.
  Wait on the verified handle and preserve the job's exit status,
  because PIDs can be reused and a wrapper can mask failure.
- Inspect the job after 10 minutes without observable progress and
  continue only while healthy within budget, because quiet work
  can be waiting for input. Never kill on silence or expiry alone,
  because the job may still be healthy.
- On expiry, lost identity or a missing reply, stop waiting and
  check the job and destination independently even if one check
  fails, because a failed job can still write. Count only effects
  verified against the original run, because old output can remain
  at the destination. Hold on uncertainty and retry
  only with permission after confirmed exit and proof of no effect,
  because a lost reply can hide a completed write.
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
- Open every principle whose condition applies to your change and skip the
  rest, because each met condition adds its own check while unrelated
  principles bloat context:
  - Designing behavioral test coverage, fixing brittle mock-heavy tests or
    auditing slop tests:
    [principle-test-behavior-not-implementation](../principle-test-behavior-not-implementation/SKILL.md).
  - Changing a module boundary, interface or shared contract:
    [principle-independent-requirements](../principle-independent-requirements/SKILL.md).
  - Validating untrusted input, parsing raw payloads or enforcing fail-closed
    error handling:
    [principle-boundary-and-type-discipline](../principle-boundary-and-type-discipline/SKILL.md).
  - Retiring superseded internal APIs, removing compatibility shims or
    migrating callers off a legacy path:
    [principle-outcome-oriented-execution](../principle-outcome-oriented-execution/SKILL.md).
  - Changing writes, retries, locks, temp state or partial-failure recovery:
    [principle-crash-safe-and-isolated](../principle-crash-safe-and-isolated/SKILL.md).
  - Changing a user interaction or UI behavior:
    [principle-visible-effects](../principle-visible-effects/SKILL.md).
  - Hitting a recurring defect or a second failed fix on the same issue:
    [principle-attack-the-premise](../principle-attack-the-premise/SKILL.md).
- Each author returns base and final SHA, changed paths, actual writing labs,
  commands and results, evidence locations, remaining risks and clean-tree
  status. Integrate exact commits in dependency order. Verify ancestry and
  the combined result. Recheck after any edit, including cosmetic ones.

## 3. Publish and review

Keep own work on a pushed branch until it is finished, because people do not
review drafts. Before opening its PR, pass the repository's local CI such as
`scripts/ci push`, or its own lint, build and test commands when it has none,
and get the lane's review approvals with every finding fixed, so that the draft
opens on reviewed work. List skipped local checks in the PR body, because only
GitHub will run them.

Then open the PR as a short draft with its [proof](references/pr.md#proof)
for what needs a PR: GitHub CI, attached files and the Ready check. If those
need more than a small fix, close the draft and return to the branch, because
a parked draft hides its state. Link any feedback from people in the next PR,
so that it is not lost. Report a blocked draft at once with its owner and next
step, because nobody else watches drafts. Open a PR earlier only when the user
asks for one or required proof can run only on a PR, because nothing else
needs it. Keep a draft the user asked for open until they agree to close it,
because they may be using it.

Use [PR facts](references/pr.md) before pushing. Resolve scope and commit
problems first. Only the authorized driver publishes an exact candidate.
Compare the expected old remote tip and check queue membership immediately
before pushing. Never push into a queue entry. Read back the remote SHA,
PR URL, target and check state. Link the PR in T3 immediately on creation,
adoption or push. Investigate an ambiguous write before retrying.

Run the blind [outside reviews](../axstack-review/SKILL.md#candidate-review) in
parallel on the driver's host at the verified base and head on the branch,
because race judging is pre-review evidence and `axstack pr facts` reads
finished runs from that host's T3. Give each reviewer one prompt containing the
`requestLine` and planned PR body, so that their approvals carry over to the PR
while every reviewed input stays identical. Use a fresh reviewer instead of
asking a second question whenever anything changes, because a run asked twice
does not count. Include weekly test audits before publication when
review is required. Route reconciled findings to the writer and refresh proof,
reviews and facts when the change itself changes, because prior approvals apply
only to the reviewed revision. When only the base moves and the change is
identical, rerun CI and nothing else.

Automatically run [Council](../axstack-council/SKILL.md) at an unresolved cap,
stalled review or repair, early High stop or adoption of such work, because
repeating a failed approach wastes rounds. Count each attempted review round
once even when incomplete, because the budget follows the round.
Include exceptions across repairs, restarts and replacement PRs, because
history follows the work. After the cap of 2 rounds (3 for security
or sensitive paths) continue only after completed Council and a changed
approach with regression proof.

Then keep running rounds until you or Council are satisfied. Never stop, hold
or ask the user because of the round count, because waiting costs more than
another round. Merging still needs the lane's approvals. Run Council again
on any later stall. If it still stalls, keep the branch with its evidence and
findings, close its draft unless the user asked for it, replan or split
within scope and start the next safe action autonomously, because another
identical pass adds nothing. Report the true round total.

Require `axstack pr facts --ready` to print `ready: pass` before marking a PR
Ready and again before merging, because green CI cannot show that each
requirement works. A new commit needs new proof. Mark the PR Ready and
request its authorized human reviewer in the same step, so that a Ready PR
always has someone asked to read it. Never request a person on a draft,
because it is not ready to read. If a person must review and none is
authorized, ask the user at once, because only the user can name one.

## 4. Watch and repair

On each wake read every term `pr-digest.js wake` lists, per
[PR facts](references/pr.md). For pending checks or reviews the owning
parent calls `watch_pull_request` and ends the turn. A delegated child
returns its URL, head and pending checks and reviews.
Let the v2 backstop relay child status and holds, because it posts only
changes. Never leave an awaited build, push or PR command running. Use
`unwatch_pull_request` at handback.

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
