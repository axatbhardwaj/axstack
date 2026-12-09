# Shared lifecycle and receipts

Follow [Parallel-first delivery](parallel-first.md) for ready-work dispatch,
package/integration ownership and internal milestones in every phase.

Phases load through [Standing contracts](contracts.md).
Driver settlement follows [Workspace hygiene](workspace-hygiene.md).
Delegated or resumable work uses a driver-owned [Run record](run-record.md)
binding state and receipts to exact revisions.
For a logical Coordinator coordinating project drivers, follow
[Coordinating multiple drivers](t3-runtime.md#coordinating-multiple-drivers).

## Roster (compact)

- Driver: current chat; owns scope, decisions, cross-PR dependencies,
  external-tracker mutations and integration coordination; never candidate source.
- Owner: driver for loop PRs; `axstack-owner` for standalone watch/review without
  a live driver. PR-scoped publication is within user authority.
  Own PRs default to automatic merge under watch §5's predicate.
- Author: exactly one writer per candidate; accepted fixes return to their
  package or integration owner.
  One PR can assemble several isolated package candidates with one integration
  writer; workers launch no recursive teams.
- Reviewers: first peer review = two configured roles with the same brief and isolated first
  pass. Peer follow-up uses one reviewer under [Peer mode](../../axstack-review/SKILL.md#peer-mode-colleague-pr);
  authored = one eligible role from author provenance. Peer reviewers each use a
  separate driver-made detached checkout and private per-attempt evidence folder.
  Authored reviewers use native
  `isolation:"worktree"`, verify their own worktree differs from the driver's,
  and check out and verify the exact candidate SHA and base inside it, with
  a private per-attempt evidence folder. Owner and author never review.
- Automation review manager: see
  [Review automation health](#review-automation-health).
- Auditor (`axstack-auditor`): report-only; never edits, merges, activates, or
  audits itself.

Dispatch useful independent ready work before waiting; record concrete serial
exceptions under Parallel-first. Fanout stays dependency- and capacity-driven
within host/spending limits, without redundant workers. [PR shape](pr-shape.md) covers
theme/size; queue dependencies under [PR chains](pr-chain.md).

For supported non-repository report-only workflows, use
[Local artifacts](local-artifacts.md) for owned shared delegates and SHA-256
receipts. The reviewer checkout row above applies to code candidates; article
review retains independent source/fact and exact-byte UI/design checks.
Brainstorm candidates and applicable judges retain independent report-only
arena duties and conditional rounds; this grants no engineering authority.
Null identity does not waive engineering isolation or authorize remote artifacts.

## Ownership

The PR owner is accountable for candidate, fixes, evidence, monitoring.
Peer code stays read-only.
Missing or idle sessions never transfer ownership.
Owned work enters review via the revision-bound
[candidate-publication boundary](candidate-publication.md).

## Native handoff and resume

Preparation completion/watch expiry writes a record. Ordinary resume
reconciles it, keeps the current owner, and launches no native handoff.
Only an explicit user request to transfer ownership enters this branch.
A Coordinator-orchestrated Stream Driver rotation follows [Stream rotation](coordinator-runtime.md#stream-rotation) instead.

A forked thread starts as an observer.
Before resuming inherited work, the forked thread reconciles the live original
driver and writers.
Apply the ownership rules below before any dispatch or write.

1. Reconcile the [Run record](run-record.md) with T3 threads, runs, Git revisions,
   forge state, pending receipts and scheduled-task expiries; live owners and
   current attempt identities beat stale state.
2. Load [T3 runtime](t3-runtime.md) for native resume and transfer. Keep the same
   owner, author, attempt and worktree on ordinary resume; never guess tools,
   roles, paths or fallback models. Capability discovery is not execution proof.
3. Missing capability holds transfer with the current owner retained; read-only
   reconciliation may continue. Record the recipient and pending receipt before
   launch; reconcile exact-title thread inventory and Git worktrees before retry
   to block duplicates.
4. Launch is not ownership. Record the recipient's explicit acceptance receipt
   before changing ownership; current owner remains accountable until then. A
   prior owner seeing a different valid accepted owner stops.

Complete record: goal, authority, intent, IDs, revisions, evidence, pending
receipts/timers, unresolved decisions, next action, and transfer status.

## Receipts (bind each decision to evidence)

Store receipt references, not raw output, in the [Run record](run-record.md).

- Session receipt: actual projectId, threadId/runId or taskId/childThreadId/childRunId, attempt key and checkout path, requested provider/model and
  role; reuse on resume.
- Acceptance receipt: sender/recipient, accepted scope/authority, timestamp,
  and ownership session receipt.
- Review receipt: mode, provenance, reviewer, PR/head/base branch/base SHA,
  verdict (`APPROVE | REQUEST_CHANGES | INCOMPLETE`), coverage, limitations and
  findings. Changed code needs a new receipt. Codebase: revision/scope,
  `COMPLETE | INCOMPLETE` coverage, no PR verdict.
- Submission receipt: actual commit, review, remote confirmation; ambiguity
  requires external lookup before retry.
- Audit receipt: scope, evidenced PASS/FAIL/UNKNOWN counts/denominators and
  proposals. Only an authorized sanitized summary publishes.

Before ending a waiting turn or closing its condition, follow
[Waiting-turn and closing records](run-record.md#waiting-turn-and-closing-records).

## Execution tracking

Follow [T3 runtime](t3-runtime.md) for native completion, questions, launch
recovery and run-watch waits. Never status-check running delegate_task children on scheduled wakes.
Delegated notifications wake the driver; a launched
writer sends its marker with `t3_thread_send` using `mode: queue` to the recorded driver thread.
Delegated completion requires persisted `task_status` before `t3_thread_read`, terminal `completed`, `result_available`, `hasPendingChildRuns:false`, and final `AXSTACK-DONE`.
Delegated author completion requires delegated terminal checks plus candidate checks: non-empty diff, clean tree and named red/green logs.
Only prototype authors use the no-red/green-log completion exemption in
[Spec prototypes](../../axstack-spec/references/prototype.md).
A delegated repair uses a stable clientRequestId with `t3_thread_send(childThreadId, mode:queue, clientRequestId)` to the same author in the same worktree and branch, records the returned taskId and verifies the existing candidate head.
Repairs never repeat fresh checkout step 1.
Launched fallback writer completion requires `AXSTACK-DONE` plus terminal `t3_thread_wait` on the recorded run and candidate checks: non-empty diff, clean tree, and named red/green logs.
Completion must match the current attempt key and candidate SHA; an older attempt never completes a newer one.
Process the whole delivery before advancement, validating sender, scope,
authority, revisions and artifacts. Deduplicate by native task/thread/run identity.
A question marker stays incomplete; failure, interruption, permission prompts
and refusals hold with preserved evidence. Receipt messages alone are progress.

For a delegated child, detect questions with `t3_pending_request_list(childThreadId)`.
Never rely on `hasPendingQuestion` alone.
Codex `request_user_input_async` does not set it.
Use `t3_pending_request_read`, then confirm the request is still pending with
`t3_pending_request_list(childThreadId)`, then answer once within existing authority
using `t3_pending_request_respond`; a second ask holds.
Independent review rounds require fresh `delegate_task` calls.
Only author continuation and an answer to a child's own question use the same child.
Providers without a question tool (grok) and launched writers keep
the `AXSTACK-QUESTION` marker route.

Healthy unchanged passes are silent.
An explicitly invoked phase dispatches its configured roles through T3 and
closes with the lifecycle close-out; in-chat execution covers only ordinary
reading, writing and local checks.

For a required change with an empty base-to-head diff or missing named artifact,
retain the incomplete state, return to the same author once, and hold on repeat.
Dispatch each unblocked dependent after verifying scope, authority, owner,
revisions and dependencies in the same driver turn; record why others are not
ready. An unreachable predecessor holds. Update one `Next:` line on each
transition with owner, last receipt time, next action and hold; reconcile it for
status questions. Stale receipts remain evidence only.

End a driver turn with an unsettled launched thread only while the bound run watch is armed; each wake reconciles unsettled launched-fallback Writer runs.
Use terminal `t3_thread_wait` and the recorded watch as the runtime contract
requires, re-arming waits on timeout; sleep or poll loops are forbidden. Delete the watch by exact ID and
verify absence once nothing remains unsettled. After each delegated completion,
verify the driver's HEAD and status unchanged before advancing. Input acceptance,
run start, effective configuration, terminal success and verified advancement
are distinct evidence. Detect completed-but-unadvanced work, failed runs,
unresolved launch receipts and stalls through native state. Idle is not complete; never duplicate a writer. Reconcile
thread/run identity mismatches rather than borrowing identities. Retain a
user-taken-over thread without cleanup commands.

At [run checkpoints](../../axstack-cleanup/SKILL.md#run-checkpoints), the driver invokes
[axstack-cleanup](../../axstack-cleanup/SKILL.md) inline to batch eligible cleanup,
including reviewer worktree retirement, preserving and reading back evidence first
with every existing per-resource guard; it never delegates cleanup mutation.
In repository mode, bounded read-only evidence analysis may use existing
research/exploration roles; the driver
rechecks ownership and preservation before every mutation.
T3 supplies timer-driven lifecycle wakes through native schedules and workflows.
Tracking grants no merge, release, model-substitution, or scope authority.

## Host-qualified fleet receipts

Fleet nonwriters use [Fleet dispatch and receipts](fleet-dispatch.md) in addition
to the local lifecycle. Origin taskId and destination environment/thread/current
run are separate identities; remote local-child IDs may be null. Keep exact
recommendation/config/catalog evidence, requested/effective settings and qualified
artifact/checkout paths. Read task_status on origin and terminal/question facts
on destination before advancement. Current completed/result_available with no
children/questions and an exact final marker is required; an old summary cannot
complete a provider continuation. Driver-only forge/cleanup ownership is unchanged.

## Deadline (one rule for every owned timer)

The default 24-hour deadline covers standalone task-owned timers. Stop them at
deadline and preserve remaining work; the review automation has no task-owned
deadline. Follow the [applicable diligence gate](diligence.md#applicable-diligence-gate).
Merge-ready requires applicable review receipt(s) and current diligence evidence
at the exact head and base: same cross-provider reviewer's `APPROVE` plus
`Scope: PASS` for eligible small non-risk-path work, otherwise separate diligence
`PASS`; CI/tests alone are insufficient. `Scope: FINDINGS` or `Scope: UNKNOWN`
blocks merge-ready, and any head or base change requires refreshed receipts.
Merge-ready differs from merged.

## Review automation health

The native review manager uses fresh finite T3 pass threads from its dedicated
lane project on a 30-minute T3 scheduled task (`everyMs:1800000`). It admits
actionable PR events
within measured host capacity; waiting PRs remain covered without reserving slots.
Bounded PR jobs use driver-made detached checkouts and settle after descendants.
T3 owns review manager schedules and runtime state. See
[Review manager](automations.md) for binding, capacity and schedule health.

## Audit hook (close-out and meaningful checkpoints)

Auditing is enabled for every substantive run by default, except small-path runs.
Small-path runs dispatch audit only on request, on a material deviation or
after repeated repairs. Dispatch follows [Close-out](#close-out) or a
material-deviation/repeated-repair checkpoint.
Never dispatch audit on every small run. Record the small-path trigger or its
absence in the run record; non-zero counts alone do not require a small-path
audit. An `axstack-audit` run is
excluded; it launches no children.
For supported nonrepo report runs, keep the originating workflow and inherited
auditor roles in [Local artifacts](local-artifacts.md); standalone audit uses
workflow audit and never audits itself. Conditional advice uses that matrix
and the standing advised-hold/escalation rules, without waiving parent prerequisites.
Load [axstack-audit](../../axstack-audit/SKILL.md). Accepted proposals
require a regression scenario and unchanged holdout checks; they change
nothing without tested independent review.

## Close-out

Close-out requires the [close-out acceptance table](run-record.md#close-out-acceptance).

PRs merge by forge state; close out: (1) settle every T3 worker run and archive eligible threads. Settle each worker thread with `t3_thread_organize` only if needed and read back `settled: true`, because a finished task does not count. For merged or closed PR authors, follow the [native/manual read-first path](t3-runtime.md#native-pr-links-and-watches); (2) compact record with counts and denominators—user
interventions/deviations from plan/repairs; (3) `axstack-auditor`: for small-path runs, settle
when an audit-hook trigger applies. Otherwise record `not triggered` with the counts
(`counts zero` when all are zero). All other substantive runs settle
non-zero/requested, else `counts zero`. A base auditor preflight rejection
(no delegated task started) records `auditor: UNKNOWN (unlaunchable)` with the
attempted route and error as the archive receipt; no substitution. A launched
auditor task must settle; (4) release merged run worktrees and branches;
use `axstack-cleanup`, remove the run's own scheduled tasks under
[Workspace hygiene](workspace-hygiene.md), and close selected external-tracker tickets;
(5) mark the
[Run record](run-record.md) `Archived`. `Archived`—one each:
settlement receipt; compact record path; close-out acceptance table; auditor decision plus settlement
receipt, `counts zero`, small-path `not triggered` with counts, or the unlaunchable UNKNOWN archive receipt; scheduled-task,
release, and ticket receipts; archive timestamp.
`active`/receipt-incomplete record: close-out pending, never done. One-step
lookups exempt.
