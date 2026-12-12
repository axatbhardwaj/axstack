# Native automation

Only explicitly enabled T3 workflows and schedules may run unattended.
Read the applicable host binding, project, permissions, time and resource
limits, and existing owner first. Use [T3 bindings](t3-runtime.md#preflight-and-binding)
and confirm the actual destination. Workflow inputs, timers and stored
answers never confer authority. Never create a competing schedule on drift.

Before `schedule_task`, fill the packaged prompt `{{HOST_*}}` placeholders
from the host binding. Never deploy a prompt with unfilled `{{HOST_*}}`
placeholders. `schedule_task` uses the rendered packaged prompt. Read back the
project, identity, trigger, enabled state and effective model. Keep private
values out of the repository.

## Nightly PR triage setup

Use the authorized repository set and [triage prompt](pr-triage-nightly.md).
The collector is read-only. Report missing pages or access as unknown.
Keep triage separate from PR ownership and merging.

## Review manager

Follow the [manager prompt](review-manager-prompt.md) and
[peer review](../../axstack-review/SKILL.md#peer-mode). Reconcile prior
ownership before admitting work. A conflicting or unknown owner blocks a new
job. Match the authorized repository, reviewer and event. Keep sandbox
evidence private. Shadow and report modes never submit. For an authorized
automated verdict, deduplicate by PR, head and disposition, ending the body
with `<!-- axstack-automation verdict head=<sha> -->` using the actual SHA.
Read back submission at the exact head. Recheck after changes. Hold serious
risks in the owning thread.

## Finite-session teardown

Read the previous pass before replacing its identity. Consume completed
results and settle only owned terminal threads with no live descendants,
outstanding receipts, active PR watches or holds. Check settlement on the
next pass if self-settlement was deferred. Preserve unfinished work and
its wake path. Apply [Cleanup](../../axstack-cleanup/SKILL.md) independently
to any eligible resources.
