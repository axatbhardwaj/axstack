# T3 runtime

## Placement and ownership

The current thread owns the request. Find drivers across projects and linked
environments with `t3_thread_list` and `t3_thread_read`. Reuse matching drivers
and coordinate shared contracts and infrastructure with owners first, because
streams can compete.

Check `axnet-load --json`, `t3_environment_links`, project, tools, host policy,
thermal limits and sustained CPU, RAM and I/O pressure before placement.
Keep workers with their driver. Flag unavailable targets before host-bound work.

Use `delegate_task` for **every child**, including stream drivers. Only an
explicit request for a separate top-level chat uses `t3_thread_launch` with
the selected destination and `modelSelection`.
Never create a child's checkout in a shell, launch a replacement after an
ambiguous response, or switch to native agents or a provider CLI.

## Preflight and binding

1. Call `orchestrator_capabilities` before first delegation and again only on
   error or user-named provider change. Privately save destination capabilities
   including providers.
2. Run `axstack-quota status --json` once per batch and reuse the 90-second
   cache, because per-seat refreshes can throttle pools.
3. Run `axstack dispatch` with actual inputs and an absolute parent `CAPS` path:

   ```sh
   axstack dispatch --role axstack-author --purpose performance --capabilities "$CAPS" --json
   axstack dispatch --role axstack-reviewer --author-lab openai --round 1 --capabilities "$CAPS" --json
   ```

   Pass a stated `--purpose performance` or `investigation` to a driver or
   author, `complex` to an author, `peer` to a peer-mode reviewer and
   `maintenance` with `--tokens` to a sweeper, because dispatch never parses
   tasks. Planning uses `--council --phase P` with separate proposals and judges.
   A race (`--race standard|budget`) holds all slots on any gap, because a
   partial race is not independent. Rerun it before each launch.

   Exit 1 signals error and 2 a hold. Read reasons and exclusions. Report
   unavailable models without substitution.
4. Preserve `delegateArgs` role, isolation, provider instance, model and
   options. Add observed environment
   and project IDs to `target`, an authorized `runtimeMode`, a short title
   and a self-contained `task`. Check the destination and actual binding on
   return. Plans neither launch nor authorize.

## Roles

| Binding | Use |
| --- | --- |
| `axstack-owner` | Interactive session and final trade-offs. No child arguments. |
| `axstack-driver` | Own an explicitly assigned stream in a worktree, with authority for its children where needed. |
| `axstack-author` | Write one bounded candidate with `isolation:"worktree"`. Pin a required lab with `--lab`. |
| `axstack-reviewer` | Read independently at high effort. Repeat `--author-lab` for every writer and repair lab. |
| `axstack-scout` | Read-only maps as the Council scouting panel. Pass `--tokens`. Hold when unavailable. |
| `axstack-verifier` | Browser and device use Astra medium. Video uses Astra high. Supply `--mode browser`, `device` or `video`. |
| `axstack-sweeper` | Scheduled collection and triage at medium effort within the job's permissions. |

For [Council](../../axstack-council/SKILL.md) recovery the
owner verifies three completed proposals, three judgments and round history in T3 before
`--after-council` on both `dispatch` and `pr facts`, because plans and PR text
cannot prove completion. Reuse verified completions on restart, because a
second panel cannot renew recovery.

## Brief and return

Spawn drivers with `axstack fleet brief --spec ID` after ticket-check passes,
so that grants are explicit.
Each child verifies quoted authority at its source with `t3_thread_read`,
because prompts can drift.
Narrow grants with `--parent-brief`, because children inherit limits.
Commit the required base before launch, because T3 clones the parent commit.
Include scope, evidence, checks, limits and a private output path, because
children see only the task. Supply owned immutable local documents with SHA-256.
Keep secrets and private data out of tasks.

Workers return proof, gaps and SHA without delegating, pushing, publishing
or merging.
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
children avoid duplicate wakes.

Follow delegate `next` without polling. Cancel unwanted tasks with
`task_cancel`. Reconcile runs, effects and ownership before retrying after
restart, because Antigravity stop notices can leave T3 children running.
Refresh backstop `streams.json` from live T3 ownership, because lists age.
Inspect awaited builds, pushes and PR results before returning. Follow
`t3_thread_wait` for standalone work without callbacks. Keep a wake path.
