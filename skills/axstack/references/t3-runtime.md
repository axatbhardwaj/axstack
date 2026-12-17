# T3 runtime

## Placement and ownership

Keep the current thread responsible for the request. Before placing a stream,
use `t3_thread_list` across projects and linked environments. Read matching
drivers with `t3_thread_read`. Reuse the driver for the same work even when
contacted from a different project,
because a new thread can compete with work already in progress. Coordinate
shared contracts and infrastructure with their current owner first.

For a new driver, check `axnet-load --json`, linked destinations via
`t3_environment_links`, project availability, required tools, host policy,
thermal limits and sustained CPU, RAM and I/O pressure. Keep workers with
their driver. If a target
is unavailable, name the gap before attempting host-bound work.

Use `delegate_task` for **every child**, including stream drivers. Only an
explicit request for a separate top-level chat uses `t3_thread_launch`. Use
the selected destination and `modelSelection` for that standalone chat.
Never create a child's checkout in a shell, launch a replacement after an
ambiguous response, or switch to native agents or a provider CLI.

## Preflight and binding

1. Call `orchestrator_capabilities` once before the first delegation in the
   thread. Refresh after an error or user-named provider change. Save the
   destination's capabilities object with its providers array privately.
2. Run `axstack-quota status --json` **once before each dispatch batch**
   for a bulk refresh across pools. Let dispatch reuse the 90-second cache.
   Never force a refresh per seat, because repeated probes can throttle a pool.
3. Run `axstack dispatch` with that capabilities file and the actual role
   inputs. Examples with the parent's absolute `CAPS` path:

   ```sh
   axstack dispatch --role axstack-author --purpose performance --capabilities "$CAPS" --json
   axstack dispatch --role axstack-reviewer --author-lab openai --round 1 --capabilities "$CAPS" --json
   ```

   Pass a stated `--purpose performance` or `investigation` to a driver or
   author, `complex` to an author, `peer` to a peer-mode reviewer and
   `maintenance` with `--tokens` to a sweeper, because dispatch never parses
   tasks. Planning uses `--council`.

   Exit 1 means bad input or an error. Exit 2 holds that role. Read
   the reason and exclusions. Report unavailable models without substitution.
4. Use the returned `delegateArgs` (per seat for council), preserving role,
   isolation, provider instance, model and options. Add observed environment
   and project IDs to `target`, an authorized `runtimeMode`, a short title
   and a self-contained `task`. Check the destination and the actual binding
   on return. A plan never starts a thread or expands permissions.

## Roles

| Binding | Use |
| --- | --- |
| `axstack-owner` | Interactive session and final trade-offs. No child arguments. |
| `axstack-driver` | Own an explicitly assigned stream in a worktree. Include authority for its own children where needed. |
| `axstack-author` | Write one bounded candidate with `isolation:"worktree"`. Pin a required lab with `--lab`. |
| `axstack-reviewer` | Read independently at high effort. Repeat `--author-lab` for every writer and repair lab. |
| `axstack-scout` | Read-only maps, logs and tracker facts. Use Astra medium for every context size. Hold when unavailable. |
| `axstack-verifier` | Browser and device use Astra medium. Video uses Astra high. Supply `--mode browser`, `device` or `video`. |
| `axstack-sweeper` | Scheduled collection and triage at medium effort within the job's permissions. |

[Council](../../axstack-council/SKILL.md) uses `--council` for three blind
high seats. For recovery the
owner verifies three completed proposals and round history in T3 before
`--after-council` on both `dispatch` and `pr facts`, because plans and PR text
cannot prove completion. Reuse verified completions on restart, because a
second panel cannot renew recovery.

## Brief and return

Children start with only the task. Include the goal, base and candidate SHA
or file digest, permitted paths, known evidence, test commands, limits, and
a private output location. T3 worktrees start from the parent commit. Verify
the required base is committed and available before dependent work. For local
documents, provide an owned immutable copy and SHA-256 without inventing a PR.
Never share credentials or private data through the prompt.

Assigned workers do their own work, stay in scope and return proof, gaps and
any commit SHA. They never dispatch, push, publish, merge or own PR watches.
A delegated driver may coordinate its assigned children and own forge
actions only within an explicit driver brief. Respect runtime limits on child actions and return pending PR waits to
the parent.

## Completion and restart

Follow each delegate's returned `next` and completion notification. Never
poll running delegates. Cancel unwanted tasks with `task_cancel`. Read the
latest runs after a restart, because Antigravity's “background tasks stopped”
notice does not kill server-side T3 children. Reconcile actual effects and
ownership before retrying. For a configured stream backstop, refresh
its bound `streams.json` from live T3 ownership, because frozen prompt lists
miss new streams and orphan work.

Finish and inspect every awaited build, push and PR command before ending
a driver turn. For standalone work without a callback use `t3_thread_wait`
and follow its returned instructions. For pending PR checks use the owning
thread's native PR watch. Keep a wake path for unfinished work.
