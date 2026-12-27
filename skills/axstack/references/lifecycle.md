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

## One Commander per job

A standing owner, a long-lived thread the user has made responsible for a
project or area such as a Captain or Yonko, hands each job to one Commander
(`axstack-driver`) and gets one result back, so that the main thread stays
short. Where review or workflow rules say owner for a PR or stream, they mean
the thread running that work, which is the Commander when one is assigned.

- **Job.** A job is one outcome such as a Council, an implementation or an
  investigation, so that one coordinator owns it end to end.
- **One brief.** The owner sends one brief with the outcome, limits, sources,
  allowed actions and expected return, so that the job starts clear. A job
  without a spec or ticket gets a plain brief naming the workers it may start,
  because it has no ticket map to check.
- **One purpose.** The Commander exists only for that outcome and picks,
  starts, retries, checks and cleans up every worker for the job directly,
  because one coordinator keeps job state together.
- **Quiet main thread.** Worker messages stay with the Commander and the owner
  hears only the result, a user decision, a blocker or a pull request wait to
  watch and relay, so that chatter stays off the main thread.
- **One-screen result.** Return one screen with the answer, proof, who
  disagreed, unknowns and links to the workers, so that the owner can judge
  the job at a glance.
- **Owner check.** The owner stays responsible and checks the deciding facts
  itself before reporting to the user or merging without repeating the whole
  job, because a summary alone cannot verify the outcome.
- **Parallel jobs.** Run independent jobs side by side with one Commander each
  and never give one job two Commanders, so that parallel work never collides.
- **Small work.** Skip a Commander for an ordinary chat doing one bounded task
  or an owner answering questions, reading status or running a few commands,
  because a Commander costs more than the work. Outside lasting workers, an
  owner starts no group of workers except the three
  [lane votes](../../axstack-plan/SKILL.md#lane-vote) before a job exists,
  because the lane sets the checks.
- **No deeper layers.** Workers inside a job start nobody, because deeper
  chains hide failures.
- **No wider permission.** Commanders and lasting workers keep only the
  permission their owner grants, and production deploys, releases, live
  changes, messages to people and anything irreversible still need user
  consent, because delegation never widens authority.
- **Lasting workers.** Standing owners and Commanders may start lasting
  specialist or watcher workers, including scheduled ones, without asking first
  and put owner, scope and a checkable stop condition such as a date, an event
  or a count of clean passes in each brief or schedule, because standing areas
  need steady care without unowned workers piling up. When a Commander finishes,
  its lasting workers move to the owner who gave it the job or stop, so that
  none outlive their owner.
- **Lasting worker jobs.** Reuse existing coverage and keep each lasting worker
  watching or maintaining one area without running a second copy of a job,
  because one Commander still owns each job. When one finds a job it hands it
  to its owner or starts or reuses one Commander if its brief allows, because
  the one-Commander and consent rules still apply.

## Check context fit

Before writing or activating changed context or sending a task handoff,
measure the exact proposed rendered unit in private scratch, because a
partial draft can fit while the actual update exceeds its cap. From the
shared `axstack` skill directory run
`bun scripts/context-budget.js <project|handoff|principle|playbook> FILE...`.
Supply all files that make up that one unit, because the limit is 1,500
`o200k_base` tokens per project context, 750 per handoff, 500 per principle
(including frontmatter) and 1,500 per playbook. Set `AXSTACK_CONTEXT_TOKEN_LIMIT`
for any verified tighter provider ceiling, so that both limits apply.

Require exit 0 on the exact bytes that will be written, activated or sent.
On overflow, unavailable measurements or stale input hold the update and
report the affected unit, limit and count if known. Keep the prior content
active and the current owner accountable, because missing coverage cannot
release an obligation. Replace resolved detail with authorized source links
or reconcile stale data and measure again. Preserve unresolved commitments
and apply the cap to the whole unit, because truncation or splitting can
hide a pending action.
