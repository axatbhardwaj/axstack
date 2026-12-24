# T3 runtime

## Placement and ownership

This thread owns the task. Reuse matching drivers even from another project
or linked host via `t3_thread_list` and `t3_thread_read`. Align shared
contracts and infrastructure with owners first, because streams clash.

Check `axstack load --json`, `t3_environment_links`, project availability,
tools, host policy, thermals and sustained CPU/RAM/I/O pressure and
flag gaps before placing, because hosts must qualify.
Place eligible read-only workers by [placement](worker-placement.md) and
keep writers on their driver's host, because remote writers lack transfer proof.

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

### Paired review

1. Before assigning authors for an implementation or artifact that requires
   paired review, run both dispatch plans below with the planned writing labs
   and actual coordinator model, because the writing labs constrain both seats.
   Prefer `--lab` on author dispatch when the purpose allows it. Honor pinned
   purposes such as `complex`. If either seat is unavailable, replan the author
   binding or hold and report the gap before work begins. Keep running turns on
   their current binding, because eligibility must be settled before delegation.
2. On both reviewer dispatches repeat `--author-lab` for every author,
   integration and repair lab, including discarded race writers. Use
   `--purpose peer` for peer reviews. Pass the same actual `--round` and applicable
   `--security` and `--after-council` flags, because the pair shares one budget.
   If the coordinator model is a reviewer model (Neon, Opus or Astra), add
   `--exclude <coordinator-model>` with its full model ID to both commands.
   The flag excludes the whole lab. With the current three-lab reviewer pool,
   authored work then needs a single writing lab matching the coordinator's lab,
   because excluding a second lab leaves only one reviewer. If the coordinator
   model is outside the pool, verify the exact model differs on both plans
   without excluding its lab, because that lab can still supply a different model.
3. Add `--exclude <first-review-lab>` to the second dispatch, because each seat
   needs a distinct lab. At review time rerun both plans with actual writing
   labs and current capabilities and quota, because eligibility can change.
   Before launching either, verify two available high-effort bindings with
   distinct models and labs. Hold and report a gap if either is unavailable,
   because one review cannot complete the pair.
4. For own work count the round from your own T3 history and put the
   `bindingLine` of `axstack pr review --round N` in both prompts, because the
   gate accepts only a pair bound to one round and revision.
   Launch both fresh read-only delegates in parallel on the same immutable
   review packet and round. Give each a private result path and withhold the
   other result, because seeing another verdict can bias the review. Verify
   both actual T3 bindings and distinct completed run IDs against their
   receipts before sharing findings, because a plan cannot prove execution.

## Roles

| Binding | Use |
| --- | --- |
| `axstack-owner` | Interactive session and final trade-offs. No child args. |
| `axstack-driver` | Own an assigned stream in a worktree. Require grants for children. |
| `axstack-author` | One scoped candidate with `isolation:"worktree"`. Pin labs via `--lab`. |
| `axstack-reviewer` | One high-effort seat in the [review pair](#paired-review). |
| `axstack-scout` | Read-only maps as the Council scouting panel. Pass `--tokens`. Hold when unavailable. |
| `axstack-verifier` | Browser and device use Astra medium. Video uses Astra high. Supply `--mode browser`, `device` or `video`. |
| `axstack-sweeper` | Scheduled collection and triage within job grants at medium effort. |

For [Council](../../axstack-council/SKILL.md) recovery the
owner verifies three completed proposals, three judgments and round history in T3 before
`--after-council` on both `dispatch` and `pr facts`, because plans and PR text
cannot prove completion. Reuse verified completions on restart, because a
restart is no new evidence. Later rounds have no limit, so that count alone
never holds work.

## Brief and return

Spawn drivers with `axstack fleet brief --spec ID` after ticket-check passes,
so that grants are explicit.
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
Each driver's last line uses `axstack-status/1`, so that parents can read state.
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
