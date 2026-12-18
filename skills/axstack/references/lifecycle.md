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
