# Whole-task intake routing and fleet receipts

## Intake boundary (CR-3)

Route only new user-started tasks at intake before the first worker dispatch.
If a task needs something only another fleet host has (headed display, device,
wallet, local data), route the whole task at intake with `fleet-route.js` plan.
If the plan stays local for a host-bound task, hold and name the needed host to the user.
Cross-host `t3_thread_launch` is only that one intake hand-off, never remote
workers, subagents or replacement launches. Same-clientRequestId lost-reply recovery below
reconciles that hand-off; it never authorizes another thread.
Scheduled work, status requests and follow-up work must stay local.
The driver must honor an explicit named host (pilot) as the user's placement request.
The driver must use the routed marker to prevent second routing and mid-task hand-off.
Never require per-dispatch routing inside a task; all authors, reviewers and
advisers run locally on its chosen host. C3a below remains an optional legacy
nonwriter contract, pending a separate CR-8 retirement proposal. C3b stays disabled.

`intakeRouting` must gate only the automatic decision, with missing meaning false.
An explicit named host (pilot) runs with the switch off under the user's
explicit request and needs no existing support record.
An explicit named host (pilot) ignores `intakeSupport`, including malformed
values; all other pre-launch, staffing and sole-driver checks still apply.
From a successful named-host pilot outcome, the driver must write a support
record for the launching host and provider in `fleet-routing.json`, with
`supported:true` and evidence.
On pilot failure, the driver must remove the named destination host from the
pool list and write no support record.
For unnamed automatic hand-offs, read `intakeSupport`: missing = unsupported,
stay local and record `routing unsupported`. A standing grant is usable only when the
active T3 runtime accepts it as the user's explicit request for this one thread.
Neither this contract nor a helper grants that authority.

## Observe and plan once

1. Record the exact task text, scope identity and content (inline or a
   destination-readable ref), authority, grant citation, origin environment,
   thread ID/title and a task-unique launch key. Record `routed:false` only at
   the original intake. A received routed task preserves `routed:true`.
   For an unknown named host, report `routing unknown host` and the supplied
   name to the user, then stay local with staffing checks. An unknown name is
   never replaced with another destination silently.
2. Save native environment links, destination environment/project reads,
   fully paginated project lists and exact destination catalog bytes. The
   driver must clone a missing repo through T3 and a failed clone makes the
   host ineligible. Continue to the next host, else stay local. Refresh the
   saved reads after cloning; an attempted clone is never proof of a project.
3. Require reachability, the correct repository project and worktree isolation.
   Require the pinned driver model, a local author and a different-provider
   reviewer, plus advisers when needed. Collect bounded `fleet-sample` telemetry and
   current assignment inventory into the facts directory described in
   [the schema](fleet-route-schema.md#whole-task-intake-plan).
4. Run one `fleet-route.js plan --facts <facts-dir> --now <epoch-ms> --config
   <reviewed-config> --config-digest <run-pin> --json`. It combines recommendation
   and binding evidence. Exclusions, unknown load and local staffing remain
   explicit; the helper performs no native calls, cloning or dispatch.
5. For a remote selection, use `dispatch-plan --kind launch` with that saved
   plan as `--recommendation`, the original `--fleet-input`, the same `--now`
   and digest, `--role axstack-owner` (or the accepted driver role at the same
   exact pins), role snapshot and selected destination catalog. Copy only
   native arguments: environmentId/projectId, modelSelection, runtimeMode,
   delegatedFrom (including title), clientRequestId, title and message. Keep
   `inputs`, terms and fleetBinding as evidence, never native arguments.
   Launch only under the cited explicit user request or accepted standing
   intake grant. Verify the returned thread using `dispatch-plan --verify`
   with native thread reads; unreturned settings or run-start evidence hold.

Skip collection for non-intake, already-routed or disabled automatic decisions once
local staffing is proven. If plan is invoked it still validates the full supplied
facts. An exit-1 input/config error before any launch means stay local only with
independent local staffing proof; otherwise hold. Report the helper error, never
infer a route or silently continue without staffing.

## Acceptance, ownership and outcomes

The origin must remain the owner and owns the task until the destination accepts.
The destination first run must check only acceptance and end with exactly
`AXSTACK-ACCEPT` or `AXSTACK-HANDBACK <reason>`. It checks scope/authority,
readable inputs and local staffing (author, different-provider reviewer and
advisers if needed), then ends without implementation and awaits `proceed`. For a mixed
plan it first checks that the SHA-256 of its installed `skills/axstack/roles.json` equals the
message's `roleSnapshotDigest`, otherwise it hands back.
The origin waits on that exact first run with `t3_thread_wait`, reads its full
untruncated final response and checks exactly one marker. A quoted marker,
both markers or multiple markers is ambiguous and holds.

Only after `AXSTACK-ACCEPT`, record the destination link, send one `proceed`
with a stable `clientRequestId` and stop origin execution. Preserve this send's
receipt and run ID; the destination becomes the sole driver. Both acceptance
and proceed waits must follow the wait tool `next` and hold while active or
unconfirmed. Never infer completion from a timeout. Once proceed is confirmed,
the origin ends; ongoing implementation belongs only to the destination thread.

With no launch call because of unsupported runtime, no eligible host or
pre-launch failure, the origin must stay local. After `AXSTACK-HANDBACK` the
origin must continue locally. Hand-back is terminal for routing: keep the
routed marker and do not try another destination. Every local stay/continue
checks staffing too; a missing author or different-provider reviewer holds.

On error or a lost launch reply, the origin must retry once with the same
`clientRequestId`. The native launch tool documents this retry as safe; the
cross-host pilot must verify it before enabling automatic routing. After that
retry the origin must search the destination by launch key using fully
paginated `t3_thread_list` with `includeSubagents:true`. For one verified match
the origin must wait for its first run. The origin must hold for multiple
matches, incomplete listing, readback mismatch, a run that never starts or a
silent first run without exactly one marker. Zero matches after a launch call,
an uncertain reply or any unresolved identity also holds. Never start a second
driver while the first may exist. Reconcile the exact original attempt before
any further execution; no rerouting, replacement driver or model substitution.

## Mixed driver selection

At an authorized new mixed-preset start, choose the driver once.
Bind plain Neon Medium only when both the five-hour and weekly windows of the
serving Antigravity account show at least 50% remaining, otherwise, including
when either is unknown, bind Opus 5.5 High. Never round up, average accounts or
infer one window from the other.
At intake run the official `agy -p "/usage" --output-format json` once on that
destination, record the capture time and keep only the Gemini Models group with
both raw remaining_fraction values and reset times. Missing, cached, stale,
duplicate, unrelated-bucket, malformed and invalid-reset reads are unknown or fail.
The payload carries no account identity. Same host, binary, `oauth-personal` or a
caller label never establish the serving account. T3 serves Antigravity from a
separate provider home, so without a separately verified serving-account ref the
account term is unknown, the percentages are information only and Opus binds.

Automatic Neon stays held until the reviewed `fleet-routing.json` records
`driverSelection.automaticNeon:true` with proof evidence, and missing means false.
One explicitly authorized pilot start with `pilot.grantCitation` can bind automatic
Neon to produce that proof: both real account-matched windows, effective Neon Medium
on the accepted driver, an eligible worker dispatch, its receipt and a cited finding
in its synthesis. Explicit plain Neon (Medium by default, or High) overrides the
reserve, including unknown quota. Google bindings allow only `gemini-4-neon` with
`thought_level` medium or high. Confirmed exhaustion or an unavailable or unsupported
binding holds the start with its cause, and the driver must never switch models.
A manual thread never launches: a matching binding proceeds, an automatic mismatch
proceeds with disclosure, and an explicit mismatch or disallowed Google binding
holds with the exact picker change. A manual explicit choice may be Neon/Opus (alias or exact
`gemini-4-neon`/`claude-opus-5-5`, on its named instance when given) or an executable
non-Google model with its advertised effort; one the catalog cannot serve
holds with its availability, never an unservable picker target. During a run the driver stays pinned across
threshold crossings: on confirmed exhaustion pause with progress and child
identities preserved, then resume on the same pin after reset. Reconcile uncertain
children before any retry and start no takeover. Global New Chat defaults,
single-provider presets and in-flight runs stay unchanged.

For a fleet hand-off, each destination uses only its own observation and catalog
in `driverSelection`, so a missing observation binds Opus there.
`dispatch-plan --kind launch` binds and verifies the plan-carried binding, not the
owner role model, and a changed identity holds. For a local authorized start, run
`driver-select.js` and pass `--driver-facts`, `--decision` and `--now` to dispatch-plan; a
selected-local stay may instead pass its saved stay plan as `--recommendation` on the origin
catalog. Mixed plans launch only with `--roles` equal to the plan's `roleSnapshot` bytes.
Only `axstack-owner` takes a driver decision. Verify a local launch with the submitted
request, the raw `t3_thread_launch` result and the new thread's first run (the unique ordinal-1 row,
started, on the binding, per the schema's first-run rule); a settings match on another thread or
missing evidence holds. Under run instance pins only a remote with its own snapshot is placed. These reads prove
settings; execution stays unknown unless the run reports its executed model.
When the thread read omits options, add the unmodified read-only
`t3_thread_configure({threadId})` result as `configure` to the `--verify` input.

## Legacy nonwriter dispatch and receipts (C3a)

This contract joins C1 recommendation and C2 sampling to native T3 execution.
It does not deploy a routing switch. Read [T3 runtime](t3-runtime.md) and the
[selector schema](fleet-route-schema.md). The driver owns all native calls,
records and forge actions. Helpers validate explicit saved inputs only: no
network, clock, dispatch, retry, merge, retained state or aggregate permission grant.
Synthetic evidence can pass binding checks; helpers cannot authenticate it.

For supported local non-repository report-only work, apply
[Local artifacts](local-artifacts.md): its discriminated scope, native read/list
null-identity proof and owned folders replace only the repository/checkout terms.
All native execution authority and independent exact-byte review remain required.
Engineering/code review and remote routes retain their existing rules.

## Observe before selecting (legacy C3a only)

1. Record installed Axstack and both T3 versions, directed origin/target link,
   explicit time, exact reviewed config bytes/digest and installed role snapshot.
   Map each environmentId to its configured hostId. Hosts, environments, projects,
   threads and paths are distinct namespaces. Never reuse origin project/thread IDs
   or filesystem paths on a destination by assumption.
2. On origin call `t3_environment_links`; preserve raw output and expiry/access.
   On each eligible destination use forwarded `t3_environment_read`,
   `t3_project_list` (all pages), `t3_project_read` for the actual project and
   `orchestrator_capabilities({environmentId})`. Preserve exact catalog bytes and
   SHA-256. Observe repository identity/workspaceRoot and actual required session
   access there. Authentication occurs on that session host; copy no credentials.
   Discovery is not proof that the provider executes. Unknown catalog, project,
   mode, options, access, link or required session excludes that destination.
3. Keep the model/effort/provider pins from the run; do not re-resolve to another
   model when quota/auth/timeout fails. Unreturned effective fields must stay unknown. Catalog runtimeModes advertise
   provider restrictions; they do not prove effective access. Settings readback must use native task status and thread reads, preserving
   only the fields actually returned. A worker assertion is not native readback.
4. Normalize current driver assignments and the pending batch as below. Sample
   telemetry with C2's bounded command, then recompute C1 for an explicitly
   scoped legacy route using the collector time and current exclusions. Preserve the full
   recommendation JSON bytes and complete replayable input. Unknown inventory
   is unknown, not a claimed zero; pending lower bounds are labelled separately.

### Saved native inventory

Set optional selector input `nativeInventory` to
`{complete, observedAt, evidence, tasks, pending}`. With this field, it is the
inventory source; legacy normalized arrays remain for non-fleet callers.
`complete:true` requires the driver's complete current assignment collection,
including unsettled attempts, descendants and pending submissions. API failures,
pagination gaps, missing ownership or unreconciled launches set complete false.
The helper cannot independently prove that a caller collected every task.

Each tasks entry is `{origin:{environmentId,threadId}, clientRequestId, task,
assignmentRoot?}`. `task` is saved native task_status, with its actual taskId.
For remote tasks use remoteChild.environmentId/threadId even if childThreadId
is null. For local tasks require a nonempty childThreadId before using origin's
environment. Native childRunId is an initial observation, not a final-run pin.
Origin-qualified JSON tuple task identities avoid cross-host ID collisions.
Do not count an unrelated thread just because its ID matches on another host.

A nested entry can name `assignmentRoot:{environmentId,taskId}` for its observed
coordinator task. Both must exist on the same destination; unresolved/conflicting
roots remain unknown. One assignment counts once while any member is active.
This normalization supports evidence reconciliation; it does not enable authors.
Pending entries are `{origin:{environmentId,threadId},clientRequestId,environmentId,
taskId?}`. Update a pending entry with its returned taskId; accepted/nested/terminal
reflections count once. Ambiguous submissions remain pending until reconciled;
remove only confirmed not-submitted failures. Client identity includes the driver
thread, not just its host. Unknown native inventory emits null totals and explicit
pendingLowerBound/reasons/evidence. Balance ranking uses that pending lower bound
while reported totals remain null. Legacy C1 fixtures and 20/35/40 spread remain.

## Bind and submit once

For live use supply `input.nativeDestination` before dispatch-plan binding. Each
read envelope is `{tool,environmentId,args,observedAt,evidence,value}` where args
excludes the forwarding environmentId, and evidence points to the preserved raw
native call/result. environment/project/capabilities are read on the selected
host; links are read on origin. The capabilities envelope uses `valueText` for
exact raw catalog bytes instead of value. For repository scope, project repositoryIdentity.canonicalKey
must match the requested repositoryId. If project-read identity is null/omitted,
`projectList` may carry an ordered array of `t3_project_list` read envelopes on
that same environment. Collect from cursor 0 through native nextCursor:null,
recording actual cursor/limit arguments (native defaults: 0/20, limit at most 100).
Every page must join without gaps, extra arguments or duplicate project IDs.
The selected project's ID and workspaceRoot must equal project-read; every
available canonicalKey must equal repositoryId, including when both reads have
identity. In repository scope, missing identity in both holds; local-artifact
scope instead requires explicit null in both reads. Incomplete pagination and
any conflict hold for either scope.

For observed T3 0.1.5 native Codex/Claude drivers, omitted provider runtimeModes
means no provider restriction: native resolveRuntimeMode and RuntimePolicy
preserve the requested mode. Bind this only with catalog runtimeMode equal to
the request, exactly one selected provider, canRunChildTask:true and an explicit
empty constraints array. Explicit mode restrictions must include the requested
mode. Unknown version/driver omission semantics, missing caller authority,
unavailable providers or restrictions hold. This is preflight support, never
proof of a child's effective mode; terminal receipts still require actual native
readback. Preserve the exact catalog bytes/digest; do not synthesize runtimeModes
or repositoryIdentity in the saved raw reads. Unknown mappings hold rather than guessing.
The pure `inspectDestination` API returns per-term pass/fail/unknown with evidence;
`dispatch-plan` holds on a failed/unknown term. This is supplied binding proof only.

Run existing dispatch-plan with the selected destination catalog, complete input,
recommendation, explicit evaluation time and config pin. Compare its target to the
independently selected host/environment/project/model/options/runtimeMode. Copy only
native supported fields, never inputs or fleetBinding. Call `delegate_task` with
that exact target, full-access, a role-labelled title, stable clientRequestId and
scope. Code reviewers require native isolation:"worktree" and pinned candidate/base;
no shell-created child checkout. Explicit local artifact reviewers instead use
shared isolation and SHA-256 snapshots under [Local artifacts](local-artifacts.md);
artifact writers use only their owned artifact/evidence folders. Other nonwriters
write only their named private evidence directory on that host. Preserve requested arguments and native response.

Record taskId on the origin plus remoteChild.environmentId/threadId. The native
remoteChild schema need not return runId: normalize it from observed task/thread
run facts, preserving the native raw response separately. Do not invent it.
Never top-level launch unless the user explicitly requested a new thread.
No agent execution through SSH; T3 forwarding is the only remote execution route.
Unknown submission/liveness blocks replacement. Reconcile the exact attempt and
clientRequestId against the native remote task before retrying; do not launch a
second task to test absence. Follow native next instructions, without polling.
Confirmed pre-submission rejection may exclude a route and trigger a new current
recommendation at the same model/permission pins; record the exclusion evidence.

## Terminal receipt

Preserve schemaVersion:1, recommendationJSON (exact bytes), configDigest,
attempt (key, exact title, clientRequestId, origin environmentId/threadId/taskId,
candidate/base SHAs for repositories, artifact SHA-256/null base for local artifacts),
requested target/runtimeMode/isolation and native submission. Artifact ownership
and byte readbacks follow [Local artifacts](local-artifacts.md#receipts).
That reference also defines the local-only T3 0.1.5 child-title projection;
the attempt always retains the full exact requested title.
The driver's independent fleetAttempt is the expected run-record identity;
never copy it from an arriving receipt to make a comparison pass.

After native completion wakes origin, read task_status there first. Read actual
destination thread and terminal run with forwarded t3_thread_read/t3_thread_wait,
then `t3_pending_request` action list for that same thread. Save envelopes status,
thread, terminal and questions using the read format above. Preserve raw native
question output; questions.value.requests is a normalized list extracted from that
observed response, not an invented API schema. If extraction is uncertain, omit
it and keep unknown. The native tool currently advertises an opaque result shape.

Normalize remoteChild:{environmentId,threadId,runId} to the current destination run.
Task latestTerminalRunId, thread latestRunId/recentRuns ordinal, terminal runId
(and resultRun when present) and final destination message must identify that
same current completed run. Provider continuation may have a different run from
submission.childRunId; never use lexical ordering of IDs or the original summary.
Require completed/result_available/no pending children/no unanswered questions or
approval. Require exactly one AXSTACK-DONE key/candidate/report marker on both origin's
latestTerminalSummary and the destination's final current-run agent message.
For local artifacts only, T3 0.1.5's deduplicated summary uses the exact
run/byte-bound exception in [Local artifacts](local-artifacts.md#receipts);
never rewrite raw native fields or extend it to remote/engineering receipts.
A completion marker may be followed by the T3
`PR <url>, head <sha>, checks and reviews <state>` trailer. Other trailing text
or additional AXSTACK markers keep the receipt held.
Old summary, null local child, idle, silence and completed turns with live children
remain incomplete. Failed/cancelled/interrupted/waiting never succeed.

Evidence is `{hostId,environmentId,path}` with an absolute destination path.
For isolated review include checkout with those fields, candidate/base and readback:
`{hostId,environmentId,path,candidate,base,evidence}` from exact-SHA checks there.
Never infer local file existence from a remote absolute path.
Requested settings remain separate from effective native status.providerInstanceId,
model/options and thread.providerInstanceId/model/runtimeMode. Missing effective
options or mode is unknown and holds required verification, except for the bounded
T3 0.1.5 initial remote-launch join below.

### T3 0.1.5 initial remote receipt

The remote `readRemoteTask` emitter omits options and returns null childRunId and
latestTerminalRunId. Preserve those raw omissions/nulls. A current family shell
is current thread metadata, not an immutable settings record for an older run.
Never use it to authorize a continuation from an origin summary lacking a run ID.

For the sole initial remote run, optional receipt `nativeFamily` can corroborate
settings and run identity. The driver acquires `orchestration.getThreadFamily`
with exact `{threadId}` on the actual destination using an authenticated native
RPC read with `orchestration:read` scope. This is metadata access, not agent
execution or an alternate worker launch path. Record host/environment identity,
authenticated acquisition provenance, exact request/result, and independently
observed server version. Do not execute an agent through SSH/CLI to obtain it.
Temporary read sessions require their authorized lifecycle and revocation; never
put tokens/tickets into evidence. This contract grants no auth/session authority.

The envelope is `{tool:"orchestration.getThreadFamily",transport:"t3-native-rpc",
environmentId,serverVersion:"0.1.5",args:{threadId},observedAt,evidence,value}`.
`value` is the unmodified native `{snapshotSequence,threads}` response. Retain
raw bytes separately, including any diagnostic/revocation trailer; parse only
the JSON response into a separate file. Never rewrite the raw response as JSON.
The version must also match selected destination versions; observe the family
after thread/wait and no later than receipt evaluation. Missing provenance holds.

Require a unique child with the selected project, exact title/current run,
provider/model/options/mode and delegatedFrom origin environment/thread. Every
returned family member must explicitly have idle/completed status, null active
run/request, zero pending guest input and an empty pendingBackgroundTasks array.
Unknown or live descendants hold even when remote status claims no pending child.

The fallback requires native thread runCount:1, exactly one recentRuns row at
ordinal:1, null local child IDs/childRunIds on status/submission, null origin
latestTerminalRunId, and identical origin/destination final text. Existing
current-run, completed terminal, marker, question and host/path checks still
apply. Explicit status options or run IDs cannot be overwritten by family facts.
T3 remote launch forwards the accepted explicit model selection and uses it for
both thread creation and the initial message; this is the source-backed scope
of the join. More runs or missing counts/ordinals hold. Later continuations need
actual result-run/per-run settings provenance; repeated matching markers or
current family settings are insufficient. Complete native statuses retain their
existing run-ID path. Saved inputs cannot authenticate their own provenance.

`inspectFleetReceipt(receipt,{attempt,recommendation,recommendationJSON,now})`
returns terms, never authority. Existing dispatch-plan --verify can additionally
consume fleetAttempt/fleetReceipt in its saved envelope; save --out to retain
full receiptTerms. Settings-only MATCH checks supplied native thread/task reads
and child identity, never terminal completion. Stable receipt-* / destination-* terms identify the exact
hold and evidence; unknown means incomplete. A passing receipt is no merge grant.

## Retrieval and retirement

The driver retrieves the exact host-qualified report/artifacts and verifies digest
and byte readback on origin before accepting them. For a reviewer, verify candidate
HEAD and pinned base commit on the destination, then verify transported commit IDs
on origin if commits are needed. SSH may transport artifacts/commits or telemetry;
it never invokes agents or bypasses T3 access. Keep origin and destination paths
separately qualified in the run record; verify exact SHA/base, not branch names.

Remote reviewer retirement is driver-only through axstack-cleanup: re-read the
exact destination thread/run/ownership, preserve archive plus digest on origin,
read it back, settle the owned child there and verify settled:true. Retire only
its recorded T3-created disposable checkout after candidate/base, terminal state
and ownership checks. Unknown liveness, changed SHA, user takeover or uncertain
ownership preserves the resource and holds its cleanup. Validate exact literal
path/realpath/owner/no symlink before deletion; validation must succeed in a
separate sequential call before deletion. Preserve unknown ignored artifacts.
Never delete a shared root, use globs/age sweeps or treat an origin path as remote.
Authors stay until merge/close; driver alone owns forge links/watch/publication.

Remote author coordinator is DISABLED after the checkpoint-ref pilot failure;
no C3b pilot or waiver here. Local isolated authors remain eligible even overloaded.
See [Fleet verification](fleet-verification.md) for later authorized C3/C6 live
coverage. C4/C6 personal policy, deployment and live routing are unverified here.
