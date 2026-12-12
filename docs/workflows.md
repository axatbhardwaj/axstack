# Axstack workflows

T3 Code is the only active runtime. It owns threads, runs, worktrees, delegated tasks, and native workflow/schedule state. Axstack adds no external daemon or runtime database beyond two opt-in stateless systemd user timers (`axstack-default-sync` and `axstack-single-server`). Workflow code may observe state, add holds, and wake owners, but never grants authority.

## Seven roles plus Council

Every role is subject to a code-enforced `high` effort ceiling. `low`, `xhigh`, `max`, `Ultrafast`, and `Sonnet` targets are banned in `quota-pick.js` and `dispatch.js`.

| Role ID | Default / Paced Binding | Pacing Rule (`axstack quota pick`) | Guardrails |
| --- | --- | --- | --- |
| `axstack-owner` | `gemini-4-neon` (`high`) | Pace `Neon high` ↔ `GPT-6.3 Astra high` (keep incumbent until challenger leads by `>=10` pts). Overflow to `Opus 5.5 high` only when both are blocked or behind by `>20`. | Human-facing T3 threads, New-chat default, VOA, Dependabot owner contract. |
| `axstack-driver` | `gpt-6.3-astra` ↔ `claude-opus-5-5` ↔ `gemini-4-neon` (all `high`) | Headroom-paced across pools (`Astra 6.3 high` tie-break within `<=3` pts). Optional `--lab` pin holds instead of substituting. | Autonomous stream driver; defaults to T3 child (`delegate_task`), standalone only on explicit user request. |
| `axstack-author` | `gpt-6.3-astra` ↔ `claude-opus-5-5` ↔ `gemini-4-neon` (all `high`) | Same headroom pacing and optional `--lab` pin as `axstack-driver`. | Writers always get `isolation:"worktree"`. Keep one author lab per PR when possible. |
| `axstack-reviewer` | Cross-lab `high` | Best-paced of `{Neon, Astra 6.3, Opus 5.5}` at `high`, excluding every `--author-lab` and `--exclude` lab. Never selects `Sol`. | One reviewer pass at exact SHA; cap **2 rounds** (3 on stop paths or `--security`). Exits `2` if no other lab remains—never silent same-lab fallback. |
| `axstack-scout` | `claude-haiku-5-5` (`medium`) | `Haiku medium` when `--tokens <= 80000`; auto-promotes to `Opus 5.5 medium` above `80000`. | Read-only grep, file maps, logs, and tracker checks. |
| `axstack-verifier` | `gpt-6.2-sol` (`high`) | Pinned `Sol high` for `--mode browser` or `device`; `Astra 6.3 high` for `--mode video`. Holds if unavailable. | Headed browser (`preview_*`/Playwright) and Android/iOS (`agent-device` on `iosatellite`). |
| `axstack-sweeper` | `gemini-4-neon` (`medium`) | First healthy of `Neon medium` → `Opus 5.5 medium` → `Astra 6.3 medium`. | Scheduled sweeps, VOA collectors, triage, and auto-merger. |
| `axstack-council` (`--council`) | `Fable 5.2` + `Neon` + `Astra 6.3` (all `high`) | Blind parallel `high` seats (requires `>=2` labs; Fable degrades to `Opus 5.5 high` when Fable gate is closed or unavailable). | Default (3 calls): blind proposals → direct owner synthesis. Opt-in `--judge` (6 calls): anonymized A/B/C forced rank `#1/#2/#3`, dealbreakers, and best idea to steal (no 1–10 scores). |

## Quota pacing and dispatch

### `axstack quota` (`axstack-quota`)

```sh
axstack quota status [--json]
axstack quota pick --role <id> [--author-lab LAB]... [--lab LAB] [--tokens N] [--mode browser|device|video] [--catalog-dir DIR] [--json]
axstack quota pick --council [--catalog-dir DIR] [--json]
axstack quota rebalance --threads <file.json> [--cooldown-mins 180] [--threshold 20] [--record] [--json]
axstack quota default [--dry-run | --apply] [--settings FILE] [--catalog-dir DIR]
axstack quota hold --lab <claude|openai|google> --until <ISO>
axstack quota clear-hold --lab <claude|openai|google>
```

- **Telemetry sources:** Claude and OpenAI seats are read from the configured CLIProxyAPI hub (masked keys resolved in memory, never printed); Google Neon seats come from the official `agy usage --json` CLI in T3's hashed usage home (`gemini-weekly` and `gemini-5h` only—`3p-*` third-party buckets are ignored).
- **Cache and resilience:** `~/.cache/axstack/quota.json` (`0600`, hashed keys, no emails or secrets) serves fresh reads for **90 seconds** and stale fallback for **6 hours**. Individual failing accounts drop as partial rather than failing the whole pool.
- **Pacing:** `headroom = 100 * elapsed - used`, taking the minimum of weekly and applicable 5-hour windows. Pool weights break ties only within `<=3` headroom points.
- **Output:** `pick` emits both `target` (for `delegate_task`) and `modelSelection` (for `t3_thread_launch`). `rebalance` is read-only by default and plans idle-only switches (`t3_thread_configure`) respecting cooldown and headroom lead unless an emergency pool block overrides.

### `axstack dispatch`

```sh
axstack dispatch --role <id> [--author-lab LAB]... [--lab LAB] [--exclude LAB]... [--tokens N] [--mode browser|device|video] [--round N] [--security] [--capabilities FILE] [--json]
axstack dispatch --council [--judge] [--capabilities FILE] [--json]
```

`axstack dispatch` is read-only (no cache writes). It validates the picked target against saved T3 `orchestrator_capabilities` and provider catalogs, enforces `isolation:"worktree"` on writers, blocks same-lab review, enforces round caps (`<=2`, or `<=3` with `--security`), and exits `2` on any hold.

## T3 runtime boundary

Load [t3-runtime.md](../skills/axstack/references/t3-runtime.md) before dispatch, receipt reads, or recovery, and save `orchestrator_capabilities` once per thread before the first `delegate_task`.

- **T3 children by default:** All delegated workers—including drivers, authors (`isolation:"worktree"`), reviewers, scouts, and verifiers—run via `t3-code` MCP `delegate_task`. Never use harness-native subagent tools.
- **Standalone threads only when explicit:** Top-level drivers use `t3_thread_launch` only after an explicit user request. Every other top-level launch, including using `t3_thread_launch` as an author fallback when worktree isolation is unavailable, requires an explicit user request.
- **Workflow steps:** A packaged workflow's `agent()` step may start a thread on its own host with an explicit model binding; workflows never launch threads across hosts.
- **Driver completion and worktrees:** Never end a driver turn while an awaited build, push, or PR command is still running in the background. Use real-disk scratch worktrees (`~/.cache/axstack-worktrees/`) instead of `/tmp` tmpfs for heavy builds.
- **Questions and restarts:** Check delegated child questions via `t3_pending_request_list(childThreadId)` and never answer trust or permission prompts for a worker. Antigravity's `"background tasks stopped"` server-restart notice does not kill server-side T3 `delegate_task` children—read child state before retrying.
- **Fleet placement:** Run `axstack load --json` (`axnet-load`) before placing any new driver, including a `delegate_task` child driver. Keep workers on that host.

## Skills and phases

- **`axstack-plan` / `axstack-council`:** Settle scope, observable acceptance, and task slices (`axstack-plan`), optionally consulting 3 blind `high` lab proposals (`axstack-council`, `--judge` for Arena ranking).
- **`axstack-implement`:** Strict TDD (meaningful red before green; characterization checks for accepted structure-preserving refactors), isolated worktree author, one cross-lab `axstack-reviewer` at exact SHA, `axstack pr facts` gate check, CI watch, and guarded auto-merge.
- **`axstack-review`:** Exact-SHA cross-lab PR review (1-line user-harm proof per finding, 2-round cap, 3 on stop/security) or report-only codebase improvement pass. Post bot commands (e.g. `defi-bot: review`) as a standalone single-line comment, verify the bot ack, and stop bot rounds once validated findings reach zero.
- **`axstack-debug` / `axstack-perf`:** Reproducible red loop for root-cause handoff (`axstack-debug`) and measured baseline optimization (`axstack-perf`).
- **`axstack-research` / `axstack-explain` / `axstack-publish` / `axstack-anatomy` / `axstack-teach`:** Bounded research, visuals/explanations, authorized article publishing, opt-in isometric anatomy figures, and Socratic tutoring.
- **`axstack-cleanup` / `voa`:** Bounded retirement of settled threads, worktrees, and branches (`axstack-cleanup`), and read-only fleet status (`voa`).

## PR gates and automatic merge

Check every candidate before pushing or merging with `axstack pr facts`:

```sh
axstack pr facts --repo <path> --base <ref> --head <ref> [--pr-file <json>] [--stops <file>] [--security] [--allow-large] [--json]
```

Exit codes: `0` every term is `pass` or `n/a`; `2` hold or incomplete (`fail` or `unknown`); `1` invalid arguments or Git/input error. `pr-gate.js` is read-only and never merges.

| Gate | Rule enforced in `pr-gate.js` |
| --- | --- |
| Stop paths | Built-in stop globs plus `.axstack/stops.json` checked on **both old and new rename paths**; `excludeStops` applies only to built-ins. |
| Commit hygiene | **1 file per commit**, Conventional Commits header and body/footer lines `<=72` chars, soft limits of 40 non-merge commits and 3,000 non-lockfile lines (`--allow-large` waives size counts only). |
| PR body & scope | PR body `<=80` lines (replace on update, never append round chatter); optional `<!-- axstack-scope: ... -->` or `<!-- axstack-meta -->` scope lock. |
| Reviewers | `requested_teams == []` and `requested_reviewers.length <= 1` (never bulk-request teams or re-request on pushes; never use GraphQL `gh pr edit`). |
| Merge Queue & method | `--merge` only (never `--squash`, never `--admin`). On Merge Queue branches, forbid `--delete-branch`, `-d`, and `--match-head-commit`; never push to an already-queued PR; verify `mergeQueueEntry != null` and final merged SHA. |
| Exact head & CI | Resolved head matches `headRefOid`; at least one completed successful check and zero pending/failed/cancelled checks. |
| Cross-lab review | `<!-- axstack-review r=N sha= lab= -->` matches head SHA, round `<=2` (`<=3` on stop/`--security`), and excludes every lab in `<!-- axstack-author labs=... -->`. |
| Change requests | Separates `humanChangesRequested`, `botChangesRequestedCurrent`, and `botChangesRequestedStale` (same bot later confirmed 0 findings on HEAD). |

**Auto-merge policy:**

- **Own PRs** merge automatically with `--merge` as soon as CI is green, review findings are addressed, and `axstack pr facts` has no hold.
- **Stop at merge-ready** (and tell the user why) when the diff hits any stop path, targets a work deploying/unknown base, or is a peer PR. Peer PRs are never auto-merged.
- **Dependabot GitHub Actions PRs** (this repository): an `axstack-owner` driver may merge with `gh pr merge <n> --merge --match-head-commit <sha>` only when author is `dependabot[bot]`, branch is `dependabot/github_actions/*`, only `.github/workflows/` paths change (including renames), every changed `uses:` SHA pin resolves via GitHub API to the claimed published release tag (or `vN`/`vN.N` alias at the same commit), and `ci` plus every check at head completes successfully.

## Protected stop paths

Built-in stop globs in `pr-gate.js` stop at merge-ready for migrations (`**/migrations/**`, `**/*migration*`), auth (`**/*auth*`), secrets (`**/*secret*`, `**/*.env*`), money paths (`**/billing/**`, `**/payment*/**`, `**/wallet*/**`, `**/swap*/**`, `**/bridge*/**`), prod config (`**/prod/**`, `**/production/**`, `**/*.prod.*`, `**/deploy/prod*`), and `.axstack/stops.json`.

This repository's `.axstack/stops.json` also protects:

- `skills/axstack/sandbox/**` and `skills/axstack/sandbox`
- `tests/workflows/sandbox-*` and `tests/workflows/sandbox-*/**`
- `tests/workflows/prose-budget.json` and `tests/workflows/prose-size.test.js`

Any temporary stop-list lift is strictly PR-scoped and never inherited by later PRs.

## Visuals and Explain delivery

- **Diagrams:** Default to prose and native Mermaid fences validated with `mermaid-check.js` (pinned Pele 1.13.0). Use `mermaid-export.js` / `mermaid-figure.js` with Chromium for ELK SVG or interactive figure exports.
- **Inline T3 pages:** Non-diagram `axstack-explain` visuals render inline via `html_preview` → `html_render` with transparent `html`, `body`, and outer wrapper, inheriting T3 theme variables.
- **Published articles:** `axstack-publish` writes standalone dark Neon HTML verified at 360, 390, 728, and 1440px, with exact-byte cross-lab review and explicit per-request private or public audience authority.
- **Anatomy:** `axstack-anatomy` runs only on explicit isometric or physical-object figure requests using the vendored Bun kit.
- **Browser verification:** Interactive pages and UI verification run through `axstack-verifier` (`gpt-6.2-sol` high).

## Optional native automations

Native T3 workflows (`axstack-load-probe`, `axstack-pr-triage`, `axstack-dependabot-merge`, `axstack-fleet-cleanup`, `axstack-release-reinstall`, `axstack-review-manager`, `axstack-watch-backstops`) remain inactive until explicitly checked with `axstack workflow conformance` and registered with `axstack workflow opt-in`. See [Workflow activation](workflow-activation.md) and [Workflow health](workflow-health.md).

## Release and host rollout

When a change edits shipped skills or `src/`, cut a release under recorded release and host-mutation authority:

1. Bump the version with `chore(release): vX.Y.Z` and merge the release PR once CI and cross-lab review pass.
2. Push the signed `vX.Y.Z` tag to trigger `.github/workflows/publish.yml`. Never run `npm publish` locally.
3. Reinstall and verify on all five fleet hosts (`xzat@io`, `xzat@iobook`, `xzat@iobox`, `xzat@iosatellite`, `root@axat-vps`): verify PATH shims, `axstack check`, `axstack-quota status`, `sync-default --dry-run`, both systemd timers + pool drop-in, native workflow conformance, and separate `iosatellite` provisioning and closed-lid status. See [Release reinstall](host-operations.md#release-reinstall).

## Runtime

Target **Bun >=1.3.14** with zero runtime package dependencies and only the Bun-backed `node:fs` / `node:fs/promises` built-in exception. Docker is required only for peer sandbox review (`skills/axstack/sandbox/`); Chromium is required only for ELK Mermaid SVG export.
