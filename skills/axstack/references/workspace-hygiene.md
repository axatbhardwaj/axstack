# Workspace hygiene for driver-owned T3 runs

For remote nonwriters, apply [host-qualified retrieval and retirement](fleet-dispatch.md#retrieval-and-retirement).
Resolve task status on origin and thread/run/settlement on the actual destination.
Archive and read back exact evidence on origin before retiring only the owned
T3-created reviewer checkout. Bind host/environment/path and candidate/base SHA;
never use an origin filesystem path as a destination path. Unknown liveness,
ownership or user takeover preserves that resource. Validation precedes deletion
in separate sequential calls; preserve unknown ignored artifacts.

This is a prompt contract, not a cleanup daemon. Follow [T3 runtime](t3-runtime.md)
for native identities, terminal run evidence and schema. Dispatched workers never
sweep or remove another session. A scheduled pass with recorded cleanup authority
acts as its lane's driver; read-only observers only report leftovers. Uncertain
ownership, liveness or evidence holds only the affected resource.
Record each decision and native readback in the private run record.

## Shared Git metadata

Workers never write the repository's shared Git metadata (`.git/config`,
`.git/hooks`, `.git/info`, or worktree git files).
Use per-command `-c` overrides instead.
Driver Git commands in a worktree a worker has written must pass
`-c core.hooksPath=/dev/null -c core.fsmonitor=false`.

Run installed helpers from trusted cwd: --repo/-C and --no-env-file block peer .env; Git scrub covers inherited GIT_* only.
Never start Bun in a peer checkout; if required there use `bun --config=<empty-file> --no-env-file`.

## Safe deletion

Use [scratch.js](../scripts/scratch.js) for command scratch. Repository commands
must explicitly select the repository, because the helper's cwd is empty:
`bun <installed-axstack>/scripts/scratch.js run -- bun --cwd=<repo> run test <test-path>`.
The `--cwd=` form is required because the spaced `bun --cwd <repo>` form prints help and exits 0, a false green.
For Git and other tools use their explicit repository/cwd option or absolute paths.
Check JSON `child.exitCode` and `child.signal`; helper exit 0 only means measured.
Record its JSON paths in the dispatch receipt; inspect declared roots with
`plan --root <root>` and consult `--help` for effects and cleanup responsibilities.
Evidence files still go to the private `<run>/evidence/<key>/` folder.

Run each cleanup as a single command.
Never use `rm -f` or chain cleanup commands.

Every shell deletion targets a literal absolute path or a `${VAR:?}`-guarded expansion, only inside the worker's own evidence folder, `TMPDIR`, or worktree.
Before deleting helper scratch by literal absolute path, require every term in `plan --root <recorded-root>` to pass for that exact recorded root, including ownership and path terms.
Never use a bare `$VAR`, a glob on a variable, `/`, `HOME`, or a shared root as a deletion target.
Prefer `git clean -- <exact prefix>` or tool-native cleanup. A safety prompt that
still appears is a hold; agents do not answer it.

## Project preflight

Hosts can delete author worktrees at merge through `storageCleanup.worktreeOnMerge`.
`t3_project_read` cannot read `storageCleanup.worktreeOnMerge`.
Evidence never lives in a worktree and belongs in private `<run>/evidence/<key>/`.
A missing merged or closed author worktree is expected, not a hold.
Automatic deletion cannot replace evidence readback or salvage. Do not change
project settings without recorded host-mutation authority.

## Settlement

Cleanup order is: settled descendants -> evidence readback -> salvage dirty or ignored non-cache content -> t3_thread_organize archive -> exact git worktree remove without force -> git branch -d for local-only branches.
Require terminal run evidence before `t3_thread_organize` settle or archive.
Self-settle is the one exception to terminal-before-settle: T3 returns
`settlesWhenTurnEnds:true` and the next pass verifies `settled: true`.
Apply the guarded unbound pass-end action in
[Finite-session teardown](automations.md#finite-session-teardown).
Record `settle: native` only when no driver settle was issued for that thread;
otherwise retain `settle: manual` even when a later read already shows settled.
These metadata actions do not remove worktrees. Accept matching delegated task
or launched run completion under the runtime contract before settlement.
After the driver accepts a launched writer's (author or repair) or delegated task's completion from terminal run evidence plus a verified receipt or candidate check, in the same driver turn it settles the matching thread with `t3_thread_organize` using `action: settle` as metadata only.
The driver reads back `settled: true` with `t3_thread_read` on the writer thread for launched writers and on the `childThreadId` for delegated tasks.
For delegated authors and launched fallback authors after accepted completion, in the same driver turn settle with `t3_thread_organize` using `action: settle`, read back `settled: true` with `t3_thread_read` and record `settle: manual`.
For delegated authors and launched fallback authors, archive and guarded manual worktree removal wait for PR merge or close.
Never rely on automatic child cleanup.
Delegated author threads stay hidden in the sidebar regardless of settlement; visibility statements below apply to launched writers.
This extends the existing same-turn settle rule: a pinned run-owned child is still settled.
T3's settle clears the pin, including one inherited from the parent at creation. There is no separate unpin step.
Native T3 tools do not show pins, so the read-back stays `settled: true`.
If the user asked to keep a child pinned, hold its settlement with that reason.
A T3 refusal such as `parent_not_active` (the calling driver's own run is not live) puts `held: <error>` in the [run-record `Settle readback` column](run-record.md#compact-template). Never reactivate a parent.
For close-out holds, follow the [run-record acceptance rules](run-record.md#close-out-acceptance).
A missing or failed settle readback never triggers author repair: it holds only that dispatch's next advancement (publication, review routing, merge-ready) until resolved.
Settling never removes, archives or abandons the thread or worktree.
Retain each author worktree and thread unarchived until the PR merges or closes.
For prototype authors only, capture or abandonment replaces that endpoint under
[Spec prototypes](../../axstack-spec/references/prototype.md). A prototype
worktree is removable when remote readback matches the author head, or when
the prototype is abandoned and its tree is clean. Keep the local branch.
Existing terminal, ownership and evidence guards still apply.
Repairs return to the responsible package or integration author in that author's
existing session and worktree.
On forge-confirmed merge or closure, follow [Native PR links and watches](t3-runtime.md#native-pr-links-and-watches)
for same-turn author settlement and its required readback.
A repair turn automatically un-settles the thread, making it visible while working.
The driver settles the thread again after the next accepted repair completion.
Every writer follow-up, including rebase, base update, conflict, body and receipt changes, counts as repair for same-turn settlement and readback.
Immediately before settlement require native state proving the accepted run is current and the latest overall run.
Before settlement verify zero active, pending or queued work and zero unsettled descendants.
After settlement verify exact thread/run identity, current activity and protection state; a mismatch or missing readback holds only that dispatch's next advancement.
These checks are best effort, not atomic; never issue a compensating unsettle.
Successful receipt acceptance is distinct from T3 sidebar settlement metadata.
Cancellation disposition is separate from successful acceptance and requires native terminal cancellation, exact attempt identity, a driver reason and preservation pointers.
Cancellation disposition requires zero live or queued work, zero unsettled descendants, zero user takeover, zero unanswered questions, zero QUESTION or FAILED markers and zero serious-risk holds.
Never cancel solely to make a thread eligible for settlement.
Threads with unaccepted completion, FAILED or QUESTION markers, held, failed or interrupted runs, or anything needing the user stay unsettled and visible.
A fenced author's Turn-1 `AXSTACK-PROOF` is progress, never accepted completion.
Retain a user-taken-over T3 thread and never send cleanup commands to it, including `t3_thread_organize` settle or archive.
Never remove the current driver, current pass, an active or unknown thread, an unsettled descendant, or a resource with ambiguous ownership.
At final settlement, no eligible non-driver thread or worktree remains.
At final settlement include run-owned worktrees in other repositories of the
same project and report each remaining resource as a hold with its reason. Recorded
projectId, threadId/runId, delegated taskId/childThreadId/childRunId, attempt key,
checkout path and revision decide ownership. Idle alone never proves exit.
Before any zero-unsettled claim, cadence relaxation, handback or Close-out, read a fresh fully paginated native inventory of run-owned writers, delegated children and known orphans, including already-settled threads with unconsumed results.
Incomplete inventory or unknown ownership records UNKNOWN and holds only the affected claim or transition.

Read back the durable receipt and evidence manifest before removing source copies or the worktree; missing or differing readback holds removal.
Evidence already outside the checkout needs no copy; read back its receipt and
supporting files. Keep settlement, evidence preservation, thread archival,
worktree removal and branch retirement as separate receipts.
Remove only the exact recorded path with `git worktree remove <path>` without force, then read back `git worktree list --porcelain` to verify absence.
Branches with a remote counterpart are never deleted.
Use exact `git branch -d <branch>` only for a proven run-owned local-only branch whose tip is reachable from the preserved candidate, verified salvage ref, or confirmed remote PR head; unique or unknown commits hold branch deletion.
Never delete the author branch for reviewer cleanup. Verify ref absence; a failed
or uncertain operation preserves the resource and resumes from its last receipt.

## Owned schedule retirement

At Close-out reconcile recorded scheduledTaskIds with `list_scheduled_tasks`:
the owning run must have created each exact per-run watch selected for retirement.
Use `delete_scheduled_task` by exact ID and verify absence via
`list_scheduled_tasks` once nothing remains unsettled. An uncertain result holds
and retains the recorded ID. Cross-run retirement of an owned per-run watch
requires that its run is closed or every watched PR is merged or closed.
Read-only observers report to the driver; they do not remove schedules or worktrees.
Never remove the durable review-manager schedule, its lane resources, or a
user-created schedule through ordinary run settlement. See
[Review manager](automations.md) for scheduled-task health and lane policy.
Schedule deletion is distinct from thread archival and Git worktree removal.

## Preserve before removal

Workers write reports, probes, logs, evidence and scratch to private
`<run>/evidence/<key>/` outside disposable worktrees. Name the exact directory
in the brief and completion receipt. Peer reviewers use separate detached
checkouts and separate evidence folders with no first-pass cross-read. Authors commit
before reporting done; workers never push. The driver publishes under
[candidate publication](candidate-publication.md).

Before removal of an eligible non-author worktree with uncommitted or unpublished content, create a salvage ref, run `git add -A`, commit on that ref, write a `git bundle` into the private run folder, and run `git bundle verify`.
Ignored non-cache files must be explicitly classified and preserved in a verified salvage bundle before removal; unknown files hold the worktree.
Stage each classified ignored file separately with `git add -f -- <exact path>`
on the salvage ref before the commit; known build and dependency caches are
excluded. Verify the bundle includes every classified file's bytes and salvage
commit, beyond the bundle's structural verification.
Record the bundle path, bundle SHA-256, and salvage commit SHA in the receipt before removing the worktree.
A failed bundle verify holds the worktree.
Never salvage an open-PR author worktree before merge or closure.
Pre-PR failed exception: an enrolled author that failed before any PR can lose
only its worktree. First validate read-only every `--pre-pr-failed-receipt` term
in `scope-claim.js --help` except `worktreeRemoved`: enrollment and terminal
identity, outcome, `noPendingWork:true`, `noPr:true` and disposition.
Then run exact `git worktree remove <path>` without force
and read back absence in `git worktree list --porcelain`. Only then add
`worktreeRemoved:true` and run `scope-claim.js release --drop-author-checkout
<path> --drop-reason pre-pr-failed --attempt-key <k> --thread-id <tid>
--proof-run-id <prid> --pre-pr-failed-receipt <json>`. Never run `git worktree prune`.
The thread stays intact; an un-enrolled failed Turn 1 holds its uncertain worktree.
Submodule changes and content outside the worktree hold instead of being salvaged.
Preserve ambiguous source or publication state. Recheck native owner, terminal
run evidence and no-writer proof immediately before archival and removal.
A verified bundle changes preservation classification, not ownership or liveness.

## Driver-start orphan sweep

Drivers sweep only at run start and at close-out, because sweeping on every phase entry repeats inventory work without changing settlement ownership. Dispatched workers never sweep, because only the driver owns the run record. The sweep inventory is fully paginated project-scoped T3 threads plus `git worktree list --porcelain` plus run records.
Use projectId and exact recorded identities, not title substrings or age, to
prove Axstack provenance; include per-run worktrees in other repositories only
when the same project's records identify them. User-created threads and other projects' items are reported, never touched.
Report an unreachable T3 host and continue the phase; hold only its items.
Incomplete inventory holds affected eligibility; it never establishes absence.

Cross-run sweep eligibility for another Axstack run's settled reviewer or merged
or closed author in this project requires all attempts and descendants settled,
every agent inactive, the exact thread quiet for at least 60 minutes,
and fresh native state proving ownership and liveness with durable evidence.
Remove descendants first. Settled reviewer eligibility is independent of whether
its owning run is live. For a merged or closed author, prove its head is
retrievable from the forge (recorded PR head or remote branch); unverifiable state holds. Salvage an
eligible dirty author first under the preservation guards above. Align/Spec
advisers reused between rounds remain until their owning phase approves or stops.
Never archive active or waiting workers, or sweep solely because they are idle.

Record removed and held resources in the private run record, with exact
identities and resume conditions; sweeping drivers also report in chat, because the user reads chat and not the run record.
Cleanup-authorized scheduled passes record their own sweep results in continuity
Open holds. They stay silent when nothing was removed. List live or unsettled
work, user-taken-over threads, unknown provenance, user-created threads and
other-project items in one table with reasons. Age never grants deletion authority.
