# Concepts

Axstack provides lean engineering skills, a seven-role quota-paced routing model, and deterministic CLI checks. T3 Code is the only active runtime. Start with [Getting started](getting-started.md); use [Guides](guides.md) for task journeys and [Workflows](workflows.md) for policy.

## Orchestrator and drivers

Your interactive T3 thread is `axstack-owner`. It scopes work, owns user holds, and coordinates delivery.

- **One Commander per job:** A standing owner hands each job to one Commander (`axstack-driver`), which runs the job's workers and returns one result, so that the main thread stays short. Small bounded tasks, lasting workers and consent limits follow [One Commander per job](../skills/axstack/references/lifecycle.md#one-commander-per-job).
- **T3 children by default:** Delegated workers, reviewers, verifiers, and drivers run as T3 child threads through `t3-code` MCP `delegate_task`. Writers receive `isolation:"worktree"` so each candidate has an exclusive checkout.
- **Standalone threads only when explicit:** Top-level drivers use `t3_thread_launch` only after an explicit user request (for example, an explicit standalone stream or cross-host placement selected via `axstack load --json`). Every other top-level launch, including using `t3_thread_launch` as an author fallback when worktree isolation is unavailable, requires an explicit user request.
- **No harness-native subagents:** Never use harness-native subagent tools for delegated work; keep all delegation visible in T3 Code.

## Phases

The core delivery flow is:

```text
plan → implement → review → merge
```

- `axstack-plan` settles scope, observable acceptance, and executable tasks for substantial work.
- `axstack-implement` runs strict TDD in an isolated author worktree, gets one cross-lab review at the exact SHA, checks PR gates, watches CI, and auto-merges eligible own PRs.
- `axstack-review` runs exact-SHA peer PR review or bounded codebase improvement analysis.
- Direct entry skills (`axstack-debug`, `axstack-perf`, `axstack-research`, `axstack-explain`, `axstack-publish`, `axstack-anatomy`, `axstack-teach`, `axstack-cleanup`, `axstack-council`, `voa`) need no planning ceremony.

## Seven roles plus Council

Axstack maps all work to seven deterministic roles plus a multi-lab Council, with a hard `high` effort ceiling enforced in code (`low`, `xhigh`, `max` and `Ultrafast` targets are banned; scoped models such as `Sonnet` serve only designated seats):

| Role | Responsibility |
| --- | --- |
| `axstack-owner` | Human-facing interactive T3 thread, New-chat default, VOA, and Dependabot owner contract. |
| `axstack-driver` | Autonomous stream driver (the Commander of a job) coordinating implementation, review, and PR lifecycle. |
| `axstack-author` | Worktree-isolated code writer and repair owner (keep one author lab per PR when possible). |
| `axstack-reviewer` | Single cross-lab `high` reviewer excluding every authoring/repair lab on the diff. |
| `axstack-scout` | Read-only codebase scouting panel: the Council scout phase (`Luna`, `Haiku` and `Helium` medium proposals, three blind judges; `--tokens` up to `80000`). |
| `axstack-verifier` | Headed browser (Ardia CLI on `io`; Playwright for anonymous byte checks) and Android/iOS (`agent-device`) verifier (`Astra medium`; `Astra high` for video). |
| `axstack-sweeper` | Scheduled fleet sweeps, VOA collectors, triage, and auto-merger (`medium` tier). |
| `axstack-council` | Planning phases, requested comparisons and automatic stall recovery (`--council --phase P`): 3-lab blind proposals, always followed by 3 blind `high` judges. |

See [Seven roles plus Council](workflows.md#seven-roles-plus-council) for exact bindings and pacing rules.

## Quota pacing and dispatch

`axstack quota` computes symmetric, remnant-guarded weekly `quotaPressure` across live Claude, OpenAI, and Google pools:

- Claude and OpenAI usage comes from the configured CLIProxyAPI hub; native Google usage is read cache-only from T3 Code's published `<t3Base>/caches/<instanceId>.json` file with zero CLI probes (`gemini-weekly` and `gemini-5h` only; `3p-*` buckets are ignored).
- A private `0600` cache (`~/.cache/axstack/quota.json`) serves fresh hub reads for 90 seconds and native Google `t3-cache` readings for 390 seconds, persists sanitized probe-failure provenance so failed seats never pollute the healthy-seat mean, and preserves unexpired historical blocking states for up to 6 hours.
- `axstack dispatch` wraps `axstack quota pick`, validates the target against saved T3 `orchestrator_capabilities`, forces `isolation:"worktree"` for writers, blocks same-lab review, and enforces [review recovery](workflows.md#review-recovery) caps.

## Holds and stop paths

A hold stops only the affected action when authority, provider availability, cross-lab independence, or verification evidence is missing.

- `axstack pr facts` checks the driver’s explicit `--effect` evidence, sensitive paths and repository stops across both rename endpoints, Merge Queue safety, `--merge` method, commit hygiene, PR body length, reviewer limits, PR feedback, and outside T3 reviewer runs.
- Sensitive globs call for enhanced review. Explicit repository limits still block. The driver investigates unknown deployment effects, using Council if stuck. Merges or promotions to staging or higher and live effects on any branch require human consent.
- Helpers report `pass`, `fail`, `unknown`, or `n/a` and exit `2` on holds; they never merge, dispatch, or grant aggregate authority.

## T3 runtime boundary

Read [t3-runtime.md](../skills/axstack/references/t3-runtime.md) before dispatch, thread reads, or recovery. Save `orchestrator_capabilities` once per thread before the first `delegate_task`.

- Check child questions via `t3_pending_request_list(childThreadId)`; never answer trust or permission prompts for a worker.
- Antigravity's `"background tasks stopped"` server-restart notice does not kill server-side T3 `delegate_task` children; verify child state via T3 reads before retrying.
- Get every checkout from T3, including disposable ones, and keep build output inside it, because T3's storage cleanup removes only worktrees that belong to a thread. Never point `CARGO_TARGET_DIR` or similar elsewhere, so that cleanup deletes the output too. Keep heavy builds off `/tmp` tmpfs, because it can exhaust memory. [Implement](../skills/axstack-implement/SKILL.md#1-start-or-resume) covers other projects and handmade checkouts.
