# Coordinator runtime

Record the logical coordinator link separately from native parentThreadId,
including when null. Null native ancestry never changes recorded coordination ownership. For each driver, record its
exact link, project, worktree, scope, owner and record pointer. Record acceptance
and completion handbacks, dependencies, held state and resume condition. An
acceptance handback binds the driver identity to accepted scope and authority;
completion handbacks carry exact revisions and verified receipt pointers under
[Lifecycle](lifecycle.md#receipts-bind-each-decision-to-evidence). Reconcile native
state before advancing dependencies, rather than accepting a message alone.

Each driver owns its own PR mutations, merges and watches and is the sole writer of its
own run record. The Coordinator owns aggregate coordination and its aggregate record,
using driver handbacks rather than editing their records or taking over their PRs.
Never allow competing writers for a candidate or record across drivers.
Existing author exclusivity and accepted-transfer rules still apply.

This is an optional coordination shape: single-driver runs remain unchanged.
The Coordinator has no default model role in presets. Existing model,
permission and remote-author restrictions still apply, without substitution. T3 owns coordination threads and runs.

## Coordinator streams

A Neon Coordinator reaches T3 tools via `$T3_ACP_MCP_NODE acp-mcp-call`.
Before its first launch the Coordinator reads `t3_thread_configure({threadId:<self>})`
and accepts only `antigravity`/`gemini-4-neon` at `thought_level` high or
`claudeAgent`/`claude-opus-5-5` at effort high.
When that read omits `options`, use the model default from
`orchestrator_capabilities()`; a missing or lower effort holds.
An `antigravity`/`claude-opus-5-5` Coordinator is never accepted.
The Coordinator never runs authors, execution investigators, diligence,
reviewers or PR watches; it delegates only closed report-only triage seats.

Its `## Stream ledger` lives in `progress.md` under `<git-common-dir>/axstack/runs/<run>/`,
or `~/.local/state/axstack/coordinator-runs/<coordinatorThreadId>/` across
repositories (outside `~/.t3/`, retired on settle). Its columns are the
`envelope.js` header, keyed by a unique `^[a-z0-9-]{1,22}$` streamKey.
Change rows only with `envelope.js ledger-apply` after `envelope.js advance`,
under the dirfd flock compare-and-swap.
After each advance or restart, drain unapplied `pendingEffects` per stream by
ascending `effectSeq`: `ledger-apply` the exact saved tuple, reread `progress.md`, then advance `ack`.
Advance `send` before dispatch with the envelope ID as `clientRequestId`.
A retry replays the saved `pendingSends.wireText` with that `clientRequestId`
instead of a new `send`. An ambiguous send keeps its reservation; advance `sent`
only after positive native submission evidence.
A Driver keeps `msg-state.json` beside `progress.md`, binds the Coordinator peer from
native `senderThreadId` or `delegatedFrom`, enrolls a sibling only from a verified
Coordinator notice (`refs:[{kind:"thread",value}]`) plus its `t3_thread_read`, and
removes peers on settle.

Each user grant authorizes exactly one Driver launch for one stream; the
Coordinator makes zero spontaneous launches. Drivers and Workers never launch a Driver.
Admission picks `axstack-stream-driver` (high, default) or `-medium` for a routine
one-PR, docs or chore stream, reconciles ledger, records, PRs and threads, runs
`scope-claim.js anchor`, pins a worktree stream's base SHA and runs
`scope-claim.js acquire` before a same-host launch. Release only via `scope-claim.js release`,
with `--stale` after reconciliation. Claims are never released automatically.

Launch only on the Coordinator's host or a linked worker placed under
[Stream placement](#stream-placement) with
`dispatch-plan.js --caller coordinator --role <driverRole> --kind launch`, then
`t3_thread_launch` with `projectId`, `workspaceStrategy`, `delegatedFrom`,
`generateTitle:false`, title `Driver: <streamKey>`, `clientRequestId`
`stream:<coordinatorThreadId>:<streamKey>:g<N>` and, for a worktree, the pinned SHA
as `baseRef` with `startFromOrigin:false`; retries reuse `g<N>`, a later grant takes
a new `streamKey`, and the receipt is persisted.
The Driver's first run only reads its parent provenance, checks its sole ownership,
replies `AXSTACK-ACCEPT <streamKey> <driverThreadId>` and waits.
The Coordinator then reads the checkout head, a root stream's `projectWorkspaceRoot`
(`t3_project_read`) and wrapped `t3_thread_configure({threadId:<driverThreadId>})`,
passes `dispatch-plan.js --verify --launch-context`, runs `scope-claim.js bind`, then
sends and persists one idempotent `AXSTACK-PROCEED <streamKey> <driverThreadId> g<N> <claimId> <generation> <specRef>`
(`clientRequestId` `proceed:<coordinatorThreadId>:<driverThreadId>:<streamKey>:g<N>`).
A lost or ambiguous send keeps the claim and reconciles through `t3_thread_list`
and `t3_thread_read` before any resend; `release --pre-accept` needs independent
non-submission evidence or an accepted first-run handback.
On first start the Driver binds the whole proceed wire to its stream, thread,
spec, grant, claim and generation, checks native sender, realpath, branch, HEAD and
`scope-claim.js check --initial-start`, then saves `startCheckComplete`.
Only after that does a resume omit `--initial-start` and `--head`.
The Driver expands its claim before any write, child or PR.

AXSTACK-MSG v1 envelopes from `envelope.js make` carry data only.
Consume one only after `envelope.js check` passes its native sender provenance,
recipient, peer, tier and dedupe terms, then record it with `envelope.js advance`.
Messages never launch, mutate, approve or transfer work; a Driver can decline a
non-user request by reply. Siblings escalate by `request` (dependency or info) or
`blocker`; the Coordinator arbitrates with a reprioritize, pause, resume or
dependency request, or asks the user.

Queued handbacks are the primary wake. While any stream is unsettled the
Coordinator keeps one `schedule_task` orphan check (`every 60 min`,
`bindToCurrentThread:true`), records its ID in `progress.md`, reconciles it with
`list_scheduled_tasks` and deletes it on settle.
Each backstop wake reads the ledger, `t3_thread_read`, the `t3_pending_request`
and `t3_queue` lists, `t3_thread_list(includeSubagents:true)`, records and holds,
rather than `hasPendingChildRuns`. Missing or incomplete reads stay unknown.
Idle requires `activeRunId:null`, empty `pendingBackgroundTasks`,
`blockedOnThreadWait:false` and `pendingRequestCount:0`.
A queued or held send, pending request, live descendant, armed watch, unread
handback, waiting-turn wake or recorded fallback Writer wake is a wait.
A Coordinator writes its `## Wait` record only with `envelope.js wait-apply`.
A Driver is orphaned only when active or blocked, idle, and ended without a wait
or handback. Any positive or unknown liveness signal blocks orphan classification.
An orphan becomes a user hold with zero automatic relaunches.

At the first fenced release, an open-PR author or queued repair from an earlier
version finishes on its old branch and worktree, and an overlapping
`scope-claim.js` admission waits until that work drains.

## Stream specs, scope and placement

Each Stream Driver owns one immutable `specRef`, recorded in `streams.json` and
carried in its proceed binding. A Driver never adopts a second spec; each new
spec takes a fresh Stream Driver. A standing backlog grant (`grant.kind:
"standing"` with a named `backlog`) authorizes one fresh Stream Driver per spec
in that backlog.

A Coordinator with an existing ledger runs `streams-apply --init`, projects pending
legacy effects, imports unsettled streams (`upsert` with `importLegacy:true`), then
runs `migration-complete` before it admits a stream. Once `streams.json` exists,
`advance` and `ledger-apply` pass `--actor-thread-id`.
Admission first runs `streams-apply upsert` with status `launching` and allocates
`<claimId> <generation>`. A same-host launch acquires its claim before launch; a
remote one follows [Stream placement](#stream-placement). On both paths `AXSTACK-PROCEED` carries
`<specRef>` and the Driver checks it at first start. After the claim receipt the
Coordinator runs `streams-apply upsert` to bind the verified Driver, destination,
checkout, claim and `wakeScheduleId`, moving the stream out of `launching`.

At each idle boundary the Driver runs `envelope.js stream-health --role driver
--thread-read <saved t3_thread_read> --stream-status <status> --pr-rounds <n>` and
sends `request(ask:"rotate")` when `driver-rotation-due` fails. On each backstop
read the Coordinator runs that check for every Driver and `--role coordinator` on
its own thread read. The Coordinator runs `streams-apply close-intake` when
`intake-closed` fails. It starts a Coordinator-initiated Driver rotation only when
`driver-rotation-due` fails. A failing `coordinator-rotation-due` raises a user
hold. Unknown terms change nothing.

`scope-claim.js --shared-paths` names rebase glue files. A shared path is
exempt across streams only when both claims list that
exact path. One author per stream holds a shared path at a time, and the Driver
rebases glue files at merge. `release --narrow` keeps PRs and authors and never
promotes a shared path to an exclusive path. With its PRs open and no live writer,
a Driver downgrades with `release --to-watching --confirm-no-live-writer`.
`expand --reactivate` restores at most the released paths. While a sibling holds
them it holds `conflict` and the claim stays watching; the Driver escalates by
`request(ask:"dependency")` or `blocker`.
A scope increase to `paths`, `sharedPaths`, `repoWide`, `branches` or `issues` goes
central first: the Driver sends `request(ask:"dependency")`, the Coordinator runs
`streams-apply upsert` and replies, then the Driver expands its claim. A release
(`narrow`, `to-watching` or settle) runs locally first, then the Coordinator
updates `streams.json` from that receipt.

The stream policy object is data only. The Coordinator sends it in a `0->1`
`notice --policy` and the Driver persists it in `msg-state.json`; it never
overrides the watch predicate or the merge-ready stop list. The effective policy
is the stream's `policy`, else the `streams.json` default.

### Stream placement

A Coordinator places a Stream Driver on a linked worker only through these steps,
preserving `routed: true`.

1. Register a missing destination project as in [Fleet dispatch](fleet-dispatch.md#observe-and-plan-once) step 2, then run `fleet-route.js plan` with `intake.purpose: "stream-placement"`, `request.role: "driver"`, `coordinatorThreadId`, `streamKey` and `grantCitation`. A `stay` disposition takes the same-host launch.
2. Fetch the pinned `baseRef` SHA on the destination with one bounded SSH `git fetch`. SSH runs no agent.
3. Call `t3_thread_launch` with the plan's destination, title and `clientRequestId`, save its `launchReceipt` and wait for `AXSTACK-ACCEPT`.
4. Read the remote `checkoutHead` over bounded read-only SSH, then pass `dispatch-plan.js --caller coordinator --kind launch --recommendation <plan> --verify --launch-context`.
5. Send `AXSTACK-PROCEED` with `<claimId> <generation> <specRef>` and the initial scope. Before its initial claim check the remote Driver runs `scope-claim.js anchor` and `acquire --owner-thread-id` with them and returns the receipt. On a local conflict it sends `blocker` or `handback` and holds.

Remote backstop reads forward `environmentId: stream.environmentId`. An
unreachable or incomplete one stays unknown.

## Stream rotation

The Coordinator orchestrates every Driver rotation; a Driver never rotates itself.
A Coordinator rotation runs only on an explicit user request. A rotation
successor launches under its stream's grant and is never a failure replacement.
The old Driver stays the sole owner until `transfer --accept`. Below, `<claim>` is
`--claim-id <claimId> --generation <N>` and `streams-apply` never takes raw
`scope-claim.js` output.

### Driver rotation

1. The Driver checks `stream-health`, confirms zero unfulfilled outbound requests, sends `request(ask:"rotate")`, pauses new author dispatches and waits until no author or forge action is live.
2. The Coordinator runs `streams-apply reserve-rotation` with `rotationKey` `r<M>` (M = rotationHistory + cancelledRotations + 1), recording `pendingLaunch` and its `launchKey` `rotate:<coord>:<streamKey>:g<N>:r<M>`. It then calls `t3_thread_launch` with that `clientRequestId` on the stream's host and `workspaceStrategy` `{type:"root"}` or `{type:"existing_worktree",worktreePath:<recorded checkout>}`. A remote stream uses `stream-placement` with `namedHost` equal to the existing host; a same-host one uses the local launch without `--recommendation`. An ambiguous launch reconciles by that key.
3. The successor's first run verifies provenance, replies `AXSTACK-ACCEPT <streamKey> <successorThreadId>` and waits.
4. The Coordinator pauses ordinary sends to the retiring Driver and confirms a bound `reply` for every earlier request to it. It passes `dispatch-plan.js --verify --launch-context`, runs `streams-apply prepare-rotation`, then enrolls the successor with `envelope.js advance peer`. It has every enrolled sibling pause sends to the retiring Driver and waits for each drain acknowledgement. Only a Driver-initiated step 1 gets a bound `reply` (`re: <step-1 request id>`). It then sends the retiring Driver `request(ask:"rotate")` with the successor's thread ref.
5. The old Driver confirms no live writer or forge action, zero unfulfilled outbound requests and every drain acknowledgement. It runs `scope-claim.js transfer <claim> --owner-thread-id <old> --to-thread-id <new> --transfer-key r<M> --confirm-no-live-writer --coordinator-thread-id <coord>`, keeps its wake and watches armed until step 8 and replies with the offer.
6. The Coordinator sends the successor one idempotent `AXSTACK-PROCEED` carrying `r<M>`, `specRef` and the claim ref.
7. The successor adopts the run record and `msg-state.json`, runs `scope-claim.js transfer <claim> --accept --thread-id <new> --transfer-key r<M> --checkout-path <abs>` and `scope-claim.js check`, arms `watch_pull_request` or the fallback watch on every open PR, enrolls the Coordinator and sibling peers and returns the accept and watch receipt. Retained open-PR author repairs use `--owner <new>`. The Coordinator reads back the claim's `ownerThreadId` and latest `ownerHistory`, runs `streams-apply rotate-driver` with `transferReceipt: {claimId,generation,fromThreadId,toThreadId,transferKey}`, removes the old peer with `envelope.js advance peer` and `remove:true`, then tells siblings to send to the successor. Under `streams.json.lock`, `advance inbound` holds `peer-retired` for a rotated-out or cancelled Driver even before its peer row is removed.
8. Only after the step-7 accept and watch receipt does the old Driver unwatch every PR, delete its own wake schedule and end.

Abort recovery first reconciles any in-flight offer, then follows the recorded state.

- After an offer the old Driver runs `scope-claim.js transfer <claim> --cancel --owner-thread-id <old> --transfer-key r<M>`. The Coordinator reads back the matching `cancelledTransfers` entry and runs `streams-apply cancel-driver-rotation` with `successorThreadId`, `rotationKey` and `nonAcceptanceEvidence: {launchKey, transferCancelReceipt: {transferKey,toThreadId,coordinatorThreadId}}`. When the old Driver is down, a same-host Coordinator runs `transfer <claim> --cancel --coordinator-thread-id <coord> --transfer-key r<M> --transfer-non-accept-receipt <json>`, and for a remote claim it raises a user hold naming that command.
- After a confirmed pre-offer abort the Coordinator runs `streams-apply cancel-driver-rotation` with `successorThreadId`, `rotationKey` and `nonAcceptanceEvidence: {launchKey, noLocalOffer: true}` and no `transfer --cancel`.
- After T3 rejects the launch before any thread exists that cancel passes `successorThreadId: null`.

After every abort the Coordinator removes any provisional peer, confirms the old
Driver still owns the claim, tells it to resume author dispatches and sends each
paused sibling a `0->1` `notice` to resume sends to it. A retry reserves
`r<M+1>`. When the successor dies after accept before arming its watch, or its reply
is lost, the Coordinator reconciles `pendingSuccessor` on the backstop wake before
the old wake retires. An old wake after step 7 hits the `actor` hold on
`scope-claim.js check`, unwatches and stops with zero forge mutations.

### Coordinator rotation

1. The old Coordinator confirms zero reserving claims, zero launching streams, zero pending Driver rotations, zero `pendingSends`, zero unapplied `pendingEffects`, zero unfulfilled outbound requests and zero unanswered inbound Driver requests.
2. On the explicit user request it launches or binds a same-host successor `C2` and verifies its model and effort with `t3_thread_configure`.
3. Before `rotate-offer` it sends each active Driver a `0->1` `notice` with `refs:[{kind:"thread",value:C2}]` and completes `advance send` and `sent`. Each Driver enrolls `C2`, pauses all outbound sends to the old Coordinator and confirms zero unanswered outbound traffic to it. The old Coordinator drains every Driver message that arrived before that acknowledgement and replies to each request.
4. The old Coordinator runs `streams-apply rotate-offer` and `C2` runs `streams-apply rotate-accept`, which fences the old Coordinator out of `streams.json`, `msg-state.json` and `progress.md`. `C2` ingests queued items only after accept, and a fenced old Coordinator stops on any later wake.
5. `C2` creates its own 60-minute backstop schedule and records its ID in `progress.md` before the old Coordinator deletes the old one. `C2` sends each active Driver a `0->1` takeover `notice`, with `--policy` when set and continuing `nextSeq`. Drivers drop the old peer and resume sends to `C2`, and the old Coordinator ends.

Abort before `rotate-accept` first reconciles any in-flight `rotate-offer`. A
recorded offer (`pendingRotation`) runs `streams-apply rotate-cancel`; a confirmed
pre-offer abort runs no `rotate-cancel`. In both cases the old Coordinator sends
each paused Driver a `0->1` `notice` to drop the provisional `C2` peer and resume
sends to it.
