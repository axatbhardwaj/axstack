# T3 runtime

## Placement and ownership

A standing owner hands each job to [one Commander](lifecycle.md#one-commander-per-job), so that the main thread stays short.

This thread owns the task. Reuse matching drivers even from another project
or linked host via `t3_thread_list` and `t3_thread_read`. Align shared
contracts and infrastructure with owners first, because streams clash.

Check `axstack load --json`, `t3_environment_links`, project availability,
tools, host policy, thermals and sustained CPU/RAM/I/O pressure and
flag gaps before placing, because hosts must qualify.
Place eligible read-only workers by [placement](worker-placement.md) and
keep writers on their driver's host, because remote writers lack transfer proof.
Keep own-PR outside reviewers on their driver's host too, because `axstack pr facts`
reads their finished runs from that host's T3.

Use `delegate_task` for **every child**, including stream drivers. Reserve
`t3_thread_launch` with destination and `modelSelection` for explicitly
requested top-level chats.
Never create child checkouts in shell, retry ambiguous launches or use
native agents or provider CLIs.

## Preflight and binding

1. Call `orchestrator_capabilities` before first delegation and again only on
   error or user-named provider change. Save them privately.
2. Run `axstack quota status --json` once per local batch and reuse the
   90-second cache, because pools throttle repeated calls.
3. Run `axstack dispatch` with actual inputs and an absolute parent `CAPS` path:

   ```sh
   axstack dispatch --role axstack-author --purpose performance --capabilities "$CAPS" --json
   axstack dispatch --role axstack-reviewer --author-lab openai --round 1 --capabilities "$CAPS" --json
   ```

   Pass a stated `--purpose performance` or `investigation` to a driver or
   author, `complex` to an author, `peer` to a peer-mode reviewer and
   `maintenance` with `--tokens` to a sweeper, because dispatch ignores task text.
   Planning uses `--council --phase P` with separate proposals and judges.
   A race (`--race standard|budget`) holds all slots on any gap, because a
   partial race is not independent. Rerun it before each launch.

   Exit 1 is an error and 2 a hold. Read reasons and flag missing models
   without swaps.
4. Pass `delegateArgs`, environment and project IDs, authorized `runtimeMode`
   and `task`; on local return `launch-check.js compare` and on fail `task_cancel`,
   `verify-cancel` and `decision-record.js record` open by task ID, because
   bindings drift. Plans neither launch nor authorize.

### Outside review

The lane sets how many reviewers outside every writing lab must approve.

| Lane | What it covers | Outside reviews |
| --- | --- | --- |
| Fast | Ordinary docs or only a version number | 1 |
| Normal | Everything else | 2 preferred and 1 accepted |
| Sensitive | Sign-in, secrets, keys, money, what a person approves, migrations, production settings, security, releases, live effects and every change to Axstack's own repository | 2 unless Axat waives one for that PR |

The [lane vote](../../axstack-plan/SKILL.md#lane-vote) picks the lane. Sensitive
files, effects and the reviewer can only raise it. The author never decides and
only Axat can lower it for one PR, because an author underrates their own risk.

1. Accept one review on normal work only when the second cannot run because of
   quota, an outage or a missing model. A reviewer who disagrees or has not
   finished is available. Note the missing seat in T3 and never on the forge.
   Sensitive work waits for the second seat. For a waiver pass Axat's own
   message as `pr facts --waiver LINK`, because nobody else can give it.
2. Before assigning authors run a dispatch plan for each seat with the planned
   writing labs. Prefer `--lab` on author dispatch when the purpose allows it
   and honor pinned purposes such as `complex`. If the lane's reviews cannot
   run, replan the author binding or report the gap, because eligibility must be
   settled before work begins.
3. On every reviewer dispatch repeat `--author-lab` for each author, integration
   and repair lab, including discarded race writers. Use `--purpose peer` for
   peer reviews. Pass the same `--round`, `--security` and `--after-council`,
   because all seats share one budget. The model running the chat never
   matters, because only a writing lab can bias a review.
4. Add `--exclude <first-review-lab>` to the second dispatch, because each seat
   needs a distinct lab. Rerun the plans at review time with actual writing
   labs and current capabilities and quota, because eligibility can change.
5. Launch fresh high-effort read-only delegates in parallel on the driver's
   host with the same immutable review packet, `requestLine`, `replyLine` and
   round, because `axstack pr facts` reads finished runs from that host's T3.
   Withhold each review from the other reviewer until all finish, because seeing
   another verdict can bias the review. Give each reviewer one request with the
   `requestLine`, have its final message start with `replyLine` (and start any
   later message with it too if anything wakes the reviewer afterwards), and
   start a fresh reviewer instead of asking a second question, because a thread
   with more than one user message does not count. Verify the completed T3
   thread IDs and name them in `evidence.reviews` before sharing findings,
   because a plan cannot prove execution.

## Roles

| Binding | Use |
| --- | --- |
| `axstack-owner` | Interactive session and final trade-offs. No child args. |
| `axstack-driver` | Own an assigned stream in a worktree. Require grants for children. |
| `axstack-author` | One scoped candidate with `isolation:"worktree"`. Pin labs via `--lab`. |
| `axstack-reviewer` | One high-effort [outside review](#outside-review). |
| `axstack-scout` | Read-only maps as the Council scouting panel. Pass `--tokens`. Hold when unavailable. |
| `axstack-verifier` | Browser and device use Astra medium. Video uses Astra high. Supply `--mode browser`, `device` or `video`. |
| `axstack-sweeper` | Scheduled collection and triage within job grants at medium effort. |

For [Council](../../axstack-council/SKILL.md) recovery the
owner verifies three completed proposals, three judgments and round history in T3 before
`--after-council` on `dispatch`, because plans and PR text
cannot prove completion. Reuse verified completions on restart, because a
restart is no new evidence. Later rounds have no limit, so that count alone
never holds work.

## Brief and return

Spawn drivers for jobs with a ticket map using `axstack fleet brief --spec ID`
after ticket-check passes, so that grants are explicit. Give a job without a
ticket map the plain brief in [One Commander per job](lifecycle.md#one-commander-per-job),
because `axstack fleet brief` requires a spec and checked map.
Each child verifies quoted authority at its source with `t3_thread_read`,
because prompts can drift.
Narrow grants with `--parent-brief`, because children inherit limits.
Commit the required base before a local launch, because T3 clones the parent commit.
Include scope, evidence, checks, limits and a private output path, because
children see only the task. Supply owned immutable local documents with SHA-256, not a PR.
Keep secrets and private data out of tasks.

Workers stay in scope and return proof, gaps and SHA without delegating,
pushing, publishing or merging, because grants are bounded.
Children return pending PR waits to their parent in `wait=`, because only
the root watches PRs.
Drivers coordinate children and forge actions only by explicit brief.
Each driver's last line uses `axstack-status/1` (using a no-space task name and
revision such as `<task>@1` for `spec=` when the job has no spec), so that
parents can read state.
Hold for the owner only with `consent`, `credential` or `irreversible` and
resolve all else from a source, a script or standing consent, because other
holds are automatable.

## Completion and restart

Orchestrators and drivers wake only on delegate completion, a relayed PR
event, an owner message or the backstop timer, because polling wastes quota.
On each wake take one snapshot of runs including grandchildren, heads, CI,
quota and load for `axstack fleet facts --snapshot FILE`, because state drifts.
Only the root watches PRs and relays events down each hop once per ID, so that
wakes stay unique.

Follow delegate `next` without polling. Cancel unwanted tasks with
`task_cancel`. Reconcile runs, effects and ownership before retrying after
restart, because stop notices can leave T3 children running.
Refresh backstop `streams.json` from live T3 ownership, because lists age.
Inspect awaited builds, pushes and PRs before returning. Follow
`t3_thread_wait` for standalone work without callbacks. Keep a wake path.
