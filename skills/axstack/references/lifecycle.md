# From intake to handoff

1. **Find the owner.** Read the request, project instructions, selected
   [phase](routing.md) and existing T3 work. Reuse an active driver even across
   projects. On adoption reconcile PR ownership, authority, revisions,
   feedback and spent rounds and resume [recovery](../../axstack-implement/SKILL.md#3-publish-and-review)
   for stalled work, because adoption preserves history.
2. **Work.** Agree on observable success and the smallest useful scope. Follow
   [parallel delivery](parallel-first.md#ready-work). The driver integrates
   results and checks evidence. An assigned worker returns only its part.
3. **Reconcile.** On resume read affected T3 threads before taking new action.
   Match the project, host, checkout, task, actual model and revision against
   Git and the forge. Inspect outstanding commands and existing side effects
   before retrying. Unknown ownership holds replacement. A stale test or review
   needs new evidence for the changed input.
   Use [catch-up](playbooks/catch-up.md) if state needs reconstructing and
   [pause or transfer](playbooks/pause-or-transfer.md) for ambiguous effects,
   holds or handoffs, because resumed work can otherwise drop obligations or
   repeat an action.
4. **Finish.** Verify the requested effect and read back mutations. For an own
   PR follow [delivery](../../axstack-implement/SKILL.md) through its authorized
   endpoint. A queued PR still needs observation. A merged PR still needs any
   agreed acceptance, tracker and release checks. Keep release and host changes
   within their own authorization. Follow [cleanup](../../axstack-cleanup/SKILL.md)
   for owned workers, scratch and refs.
5. **Return.** Report the outcome, proof and remaining risks in T3. If blocked,
   name the exact dependency and continue independent work. Leave the owner
   able to resume from native thread history, Git and the forge. Before a
   waiting stop, build the Wait record ([wait-v2](wait-v2.md)). Run
   `handoff-check.js` before a hold or question reaches a parent, because a
   source may answer.
   Return to the requesting chat after a handoff, because the request still
   needs an accountable answer.

## Check context fit

Before writing or activating changed context or sending a task handoff,
measure the exact proposed rendered unit in private scratch, because a
partial draft can fit while the actual update exceeds its cap. From the
shared `axstack` skill directory run
`bun scripts/context-budget.js <project|handoff|tenet|playbook> FILE...`.
Supply all files that make up that one unit, because the limit is 1,500
`o200k_base` tokens per project context, 750 per handoff, 500 per tenet and
1,500 per playbook. Set `AXSTACK_CONTEXT_TOKEN_LIMIT` for any verified tighter
provider ceiling, so that both limits apply.

Require exit 0 on the exact bytes that will be written, activated or sent.
On overflow, unavailable measurements or stale input hold the update and
report the affected unit, limit and count if known. Keep the prior content
active and the current owner accountable, because missing coverage cannot
release an obligation. Replace resolved detail with authorized source links
or reconcile stale data and measure again. Preserve unresolved commitments
and apply the cap to the whole unit, because truncation or splitting can
hide a pending action.
