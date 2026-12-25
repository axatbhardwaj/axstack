# Native automation

Only explicitly enabled T3 workflows and schedules may run unattended, because
host automation needs recorded authority. The one exception is a scheduled
[lasting worker](lifecycle.md#one-commander-per-job) that a standing owner or
Commander starts within its remit, because standing areas need steady care.
Check the host binding, project, permissions, time and resource limits, and
owner first. Verify the destination with [T3 bindings](t3-runtime.md#preflight-and-binding).
Workflow inputs, timers and stored answers never confer authority. Never create
a competing schedule on drift.

Never deploy a prompt with unfilled `{{HOST_*}}` placeholders. Pass
`schedule_task` the prompt rendered from the host binding. Read back project,
identity, trigger, enabled state and effective model. Keep private values out
of the repo.

## Nightly PR triage setup

Use the authorized repository set and [triage prompt](pr-triage-nightly.md).
The collector is read-only. Report missing pages or access as unknown.
Keep triage separate from PR ownership and merging.

## Review manager

Follow the [manager prompt](review-manager-prompt.md) and
[peer review](../../axstack-review/SKILL.md#peer-mode). Reconcile prior ownership
before admission. Conflicting or unknown ownership blocks jobs. Match the
authorized repo, reviewer and event. Keep sandbox evidence private. Shadow
and report modes never submit. Deduplicate authorized automated verdicts by PR,
head and disposition. End the body with `<!-- axstack-automation verdict head=<sha> -->`
using the actual SHA. Read back submission at the exact head and recheck after changes.
Hold serious risks in the owning thread.

## Finite-session teardown

Read the previous pass before replacing its identity. Consume completed
results and settle only owned terminal threads with no live descendants,
outstanding receipts, active PR watches or holds. Check settlement on the
next pass if self-settlement was deferred. Preserve unfinished work and
its wake path. Apply [Cleanup](../../axstack-cleanup/SKILL.md) independently
to eligible resources.
