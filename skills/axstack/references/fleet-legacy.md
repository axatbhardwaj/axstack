# Legacy fleet nonwriter boundary (C3a)

Before dispatch, the driver must capture capability, project, settings and access
through native forwarded APIs on the selected destination, following
[Fleet dispatch and receipts](fleet-dispatch.md). Origin catalogs and caller
assertions alone cannot establish destination readiness. Preserve exact catalog
bytes/digest, explicit observation/evaluation times, config digest and recommendation.

Child settings readback uses native task status and thread reads.
Unavailable effective fields remain unknown; the driver must not invent an API,
readiness or effective settings. Use advertised dispatch/thread facts, keep requested
and effective values separate, and hold any required unobserved field.

For ambiguous submission, reconcile the exact clientRequestId/attempt and remote task
before any retry. Unknown liveness prohibits replacement. A confirmed not-submitted
failure may exclude that route and recompute from current facts; it never permits
model or permission substitution. No hidden SSH agent or new top-level thread is
an execution fallback. A new thread requires an explicit user request, including
only the runtime-accepted standing grant for a whole-task intake hand-off in [T3 runtime](t3-runtime.md).

The driver must read task_status on the origin and terminal/thread facts on the
actual destination for the latest run. Pending children or an unanswered question
prevent success even after a completed turn. Read the native pending-question list
with `t3_pending_request` action `list` on that destination; the older
`t3_pending_request_list` spelling in [T3 runtime](t3-runtime.md) is not an advertised callable tool.

The remote author coordinator remains DISABLED: C3b's all-refs-unchanged pilot
failed because of T3 checkpoint refs. Drivers must not enable or rerun the pilot
under C3a. Direct remote worktree authors remain ineligible on T3 v0.1.5;
local isolated authors remain the fallback even when overloaded.

Remote nonwriters use native `delegate_task` with exact selected target.environmentId,
projectId, providerInstanceId, model, target.options and runtimeMode. Remote reviewers
use T3 `isolation:"worktree"`; never make their child checkouts in the shell.
Use no raw agent CLI over SSH. SSH is restricted to telemetry and authorized
artifact/commit transport. Follow host-qualified archive/readback/retirement in
[Fleet dispatch and receipts](fleet-dispatch.md#retrieval-and-retirement).
Only the driver publishes, links, watches or merges PRs.
