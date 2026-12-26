# Axstack workflows

T3 Code is the only active runtime. It owns threads, runs, worktrees, delegated tasks, and native workflow/schedule state. Axstack adds no external daemon or runtime database beyond two opt-in stateless systemd user timers (`axstack-default-sync` and `axstack-single-server`). Workflow code may observe state, add holds, and wake owners, but never grants authority.

## Seven roles plus Council

Every role is subject to a code-enforced `high` effort ceiling. `low`, `xhigh`, `max` and `Ultrafast` targets are banned in `quota-pick.js` and `dispatch.js`. Scoped models serve only their designated seats, because a narrower model must not take a general role: `Sol 6.2` for authors and research proposals, `Sonnet 5.6` for research proposals, `Haiku 5.5` for maintenance sweeps and scout or budget research proposals (up to `80000` tokens), `Luna 6` for scout proposals, `Terra 6.1` for budget research proposals and `Helium` for discovery proposals, budget race authors and read-only classification of collected facts.

| Role ID | Default / Paced Binding | Pacing Rule (`axstack quota pick`) | Guardrails |
| --- | --- | --- | --- |
| `axstack-owner` | `gemini-4-neon` (`high`) | Pace `Neon high` ↔ `GPT-6.3 Astra high` ↔ `Opus 5.6 medium`, excluding any lab below `0.60x` `quotaPressure`. Opus wins inside the `0.06` scaled band. Keep the incumbent until a challenger leads by the `0.20` scaled margin. | Human-facing T3 threads, New-chat default, VOA and the Dependabot owner contract. The scheduled Dependabot owner uses Opus high when it selects Opus. |
| `axstack-driver` | `gpt-6.3-astra` high ↔ `claude-opus-5-6` medium ↔ `gemini-4-neon` high | `quotaPressure`-paced across pools. Astra wins a tie inside the `0.06` scaled band. `--purpose performance` or `investigation` prefers Neon. A `--lab` pin requires the selected lab. | Autonomous stream driver. Defaults to T3 child (`delegate_task`). A standalone thread requires an explicit user request. |
| `axstack-author` | `gpt-6.2-sol` ↔ `claude-opus-5-6` ↔ `gemini-4-neon` (all `high`) | Routine authors pace `Sol 6.2 high`, `Opus 5.6 high` and `Neon high`, and `Sol 6.2 high` wins the `0.06` scaled tie-break. `--purpose complex` pins one `Astra 6.3 medium` author and holds instead of substituting. `--purpose performance` or `investigation` paces `Astra 6.3 high`, `Opus` and `Neon` with `Neon` preferred. Optional `--lab` pin holds instead of substituting. `--purpose planning` is rejected: plan with `--council`. | Writers always get `isolation:"worktree"`. Keep one author lab per PR when possible. |
| `axstack-reviewer` | Cross-lab `high` | Best-paced of `{Neon, Astra 6.3, Opus 5.6}` at `high`, excluding every `--author-lab` and `--exclude` lab, given as a lab or complete model ID (providers, lists and proxies exit `1`). Holds with exit `2` without `--author-lab` unless `--purpose peer`, even with `--exclude`. `Astra 6.3` wins inside the `0.06` scaled band, or `Neon` after an OpenAI writer or with `--purpose peer`. OpenAI and Google writers leave only `Opus`. Never selects `Sol`. | One binding per dispatch. The [lane](../skills/axstack/references/t3-runtime.md#outside-review) sets how many are needed. |
| `axstack-scout` | Scouting panel (installed seat `gpt-6-luna` `medium`) | `--role axstack-scout --tokens N` returns the Council scout phase: `Luna 6`, `Haiku 5.5` and `Helium` medium proposals plus three blind high judges. Holds on any missing seat or above `80000` tokens. | Read-only call paths, callers, invariants and test gaps. |
| `axstack-verifier` | `gpt-6.3-astra` (`medium`) | Pinned `Astra 6.3 medium` for `--mode browser` or `device`; `Astra 6.3 high` for `--mode video`. Holds if unavailable, exhausted, throttled or in reserve. | Headed browser (Ardia CLI on `io`; Playwright for anonymous byte checks) and Android/iOS (`agent-device` on `iosatellite`). |
| `axstack-sweeper` | `gemini-4-neon` (`medium`) | First healthy of `Neon medium` → `Opus 5.6 medium` → `Astra 6.3 medium` for existing automation. `--purpose maintenance --tokens N` pins `Haiku 5.5 medium` up to `80000` tokens and holds above it. | Scheduled sweeps, VOA collectors, triage, auto-merger, and general maintenance sweeps. |
| `axstack-council` (`--council --phase P`) | Phase proposals plus judges `Fable 5.2` (or disclosed `Opus 5.6`), `Neon` and `Astra 6.3` (all `high`) | See [Council phases](#council-phases). Any missing proposal or judge holds. | Always 6 calls: blind proposals, then anonymized A/B/C forced rank `#1/#2/#3`, objections with evidence and the strongest idea (no 1–10 scores). `--judge` is a compatible alias. |

### Council phases

`--phase` defaults to `spec`. Discovery proposals use `medium`; decisions and recovery use `high`.

| Phase | OpenAI | Anthropic | Google |
| --- | --- | --- | --- |
| `scout` | `gpt-6-luna` | `claude-haiku-5-5` | `gemini-helium` |
| `research` | `gpt-6.2-sol` | `claude-sonnet-5-6` | `gemini-helium` |
| `research --budget` | `gpt-6.1-terra` | `claude-haiku-5-5` | `gemini-helium` |
| `alignment`, `tickets` | `gpt-6.3-astra` | `claude-opus-5-6` | `gemini-4-neon` |
| `spec`, `recovery` | `gpt-6.3-astra` | `claude-fable-5-2` | `gemini-4-neon` |

Discovery proposals and budget races require `gemini-helium` medium on native Antigravity. If it is unavailable, dispatch holds. Existing scoped `gemini-4-hydrogen` pins require the exact model in the catalog.

A dispatch plan is never completed calls. Validate the finished panel with `axstack dispatch --council --phase P --evidence FILE`, because only supplied evidence proves each seat, judgment, digest and anonymous packet. It exits `0` valid, `2` held with every error and `1` for unreadable input. `axstack dispatch --help` lists the evidence format.

## Quota pacing and dispatch

### `axstack quota`

```sh
axstack quota status [--json]
axstack quota pick --role <id> [--author-lab LAB]... [--exclude LAB]... [--lab LAB] [--purpose performance|investigation|peer|complex|maintenance] [--tokens N] [--mode browser|device|video] [--security] [--catalog-dir DIR] [--json]
axstack quota pick --council [--phase P] [--budget] [--tokens N] [--catalog-dir DIR] [--json]
axstack quota rebalance --threads <file.json> [--cooldown-mins 180] [--threshold 0.40] [--record] [--json]
axstack quota default [--dry-run | --apply] [--settings FILE] [--catalog-dir DIR]
axstack quota hold --lab <claude|openai|google> --until <ISO>
axstack quota clear-hold --lab <claude|openai|google>
```

- **Telemetry sources:** Claude and OpenAI seats are read from the configured CLIProxyAPI hub (masked keys resolved in memory, never printed); native Google seats are read cache-only from T3 Code's published `<t3Base>/caches/<instanceId>.json` file (`usageLimits.checkedAt`, `gemini-weekly` and `gemini-5h` only—`3p-*` third-party buckets are ignored) with zero CLI probes or extra Google auth.
- **Cache and resilience:** `~/.cache/axstack/quota.json` (`0600`, `version: 1`, hashed keys, no emails or secrets) serves fresh hub reads for **90 seconds** and native Google `t3-cache` readings for **390 seconds**, persists probe-failure and inventory provenance so failed seats stay excluded from the healthy-seat mean (`partial: true`), and preserves unexpired historical blocking states for up to **6 hours** without supplying numeric `quotaPressure`.
- **Pacing:** `quotaPressure = 1.68 * remaining / max(hoursToReset, 16.8)` on the aggregate weekly window (untimed fallback `remaining / 50`), keeping five-hour session limits isolated to `throttled` (`< 10%`) and viability. Pools enter `behind` below `0.80x` and `reserve` below `10%` weekly remaining. A role or `--purpose` preference, then pool weights, break ties only inside the inclusive `0.06` scaled band (`leader - p <= 0.06 * max(1, leader)`). Owner incumbent switches require a `0.20` scaled lead (`p - kept >= 0.20 * max(1, kept)`), and rebalance defaults to decimal `--threshold 0.40` (legacy integer thresholds exit `1`). Measured pools outrank `unknown` pools in general ranking, with two explicit exceptions: an `unknown` owner incumbent stays until a measured challenger reaches `>= 1.20x`, and `axstack-sweeper` prefers `ok`, then `unknown`, then `behind`.
- **Security:** In `quota pick` and `dispatch`, use `--security` for owner or driver security work, so that Opus binds at high effort.
- **Output:** `pick` emits both `target` (for `delegate_task`) and `modelSelection` (for `t3_thread_launch`), plus a `reason` starting `preference`, `pacing`, `pin` or `incumbent` with no account identifiers. `rebalance` is read-only by default and plans idle-only switches (`t3_thread_configure`) respecting cooldown and `quotaPressure` lead unless an emergency pool block overrides.

### `axstack dispatch`

```sh
axstack dispatch --role <id> [--author-lab LAB]... [--lab LAB] [--exclude LAB]... [--purpose P] [--tokens N] [--mode browser|device|video] [--round N] [--security] [--after-council] [--capabilities FILE] [--json]
axstack dispatch --council [--phase scout|research|alignment|spec|tickets|recovery] [--budget] [--tokens N] [--capabilities FILE] [--json]
axstack dispatch --council [--phase P] [--budget] --evidence FILE [--json]
axstack dispatch --race standard|budget [--round N] [--security] [--after-council] (--capabilities FILE | --catalog-dir DIR) [--json]
axstack dispatch --race standard|budget --evidence FILE [--json]
```

`axstack dispatch` is read-only (no cache writes). It validates the picked target against saved T3 `orchestrator_capabilities` and provider catalogs, enforces `isolation:"worktree"` on writers, blocks same-lab review, checks the shared review budget, and exits `2` on any hold.

#### Read-only classification

Run `axstack dispatch --classify facts.json --capabilities caps.json --json` with current T3 capabilities and a normalized observation file.

```json
{"kind":"status","coverage":"complete","ambiguous":false,"facts":[{"id":"build","state":"pass"}]}
```

Use `status`, `monitoring`, `triage` or ordinary `sweep` after collection. Supply one row per observation with a unique ID and state `pass`, `fail` or `pending`. Keep gaps explicit and hold any uncertain result for verification, because missing coverage can hide work.

The command returns a target only. Native Helium medium takes priority over Neon medium. Both require the same fresh measured Google quota and available medium effort. Missing evidence or a blocked pool exits 2. Classification grants no action authority. VOA collection, PR auto-merge and scheduled sweeper fallback order stay unchanged.

#### Competing writers (`--race`)

Race only when plausible alternatives exist and one check can tell them apart. Never race deployments, messages, credentials or other external effects. `standard` binds `Astra 6.3` medium and `Neon 4` medium authors. `budget` binds `Sol 6.2` high and `Helium` medium authors. Neon and Helium medium bind only under the race-author scope, so that a routine author never drops to medium. Both modes add a fresh read-only high cross-challenge from each writing lab against the other candidate, an `Astra 6.3` medium verifier, and an `Opus 5.6` high review binding outside both writing labs. Hold an own PR race if the reviews its [lane](../skills/axstack/references/t3-runtime.md#outside-review) needs cannot run, because discarded race writers also count against eligibility.

Pass current T3 `--capabilities` before each launch, because a cached catalog alone cannot establish delegation rights. A catalog directory alone supports offline planning. If both are supplied, every slot must satisfy both. Missing model data, missing settings or unknown quota holds the race. Each slot uses the shared `quota-pick` model ID and effort policy. Any gap holds every slot with a fixed code (`catalog`, `capability`, `instance`, `policy`, `unavailable`, `pool <state>`), because a partial race is not independent. Review caps (`--round`, `--security`, `--after-council`) hold before any usage is read. Only the two authors get `isolation:"worktree"` delegate args. Rerun the command before each `delegate_task`, because pools can change between launches. A plan never launches, selects or approves.

`--evidence FILE` takes `{ format: "axstack-race-evidence/1", plan, evidence }`, where `plan` is the recorded command output. It checks offline, without probing providers or writing, that the plan matches the canonical table for `--race MODE` with no altered or hidden fields, and that the evidence names fresh visible-ASCII run IDs, canonical absolute worktree paths, heads that differ from the base, both cross-challenges, and a verifier record with commands, observed effects, private links and explicit (possibly empty) limits. Exit `0` valid, `2` held, `1` malformed. A recorded review is optional pre-review evidence. Obtain the lane's fresh approvals at the final head before merge, because candidate review evidence does not cover the integrated revision. The owner verifies actual runs and real paths against T3 history, because a lexical check cannot.

Repeat `--author-lab` for every known writing lab on every review dispatch, because each writing lab must be excluded. Use `--exclude` for the first reviewer's lab on the second plan. For peer PRs use `--purpose peer` on both and disclose missing human provenance, because distinct reviewer labs cannot establish independence from unverified writers. Authored review holds without writing provenance.

## T3 runtime boundary

Load [t3-runtime.md](../skills/axstack/references/t3-runtime.md) before dispatch, thread reads, or recovery, and save `orchestrator_capabilities` once per thread before the first `delegate_task`.

- **T3 children by default:** All delegated workers—including drivers, authors (`isolation:"worktree"`), reviewers, scouts, and verifiers—run via `t3-code` MCP `delegate_task`. Never use harness-native subagent tools.
- **Standalone threads only when explicit:** Top-level drivers use `t3_thread_launch` only after an explicit user request. Every other top-level launch, including using `t3_thread_launch` as an author fallback when worktree isolation is unavailable, requires an explicit user request.
- **Workflow steps:** A packaged workflow's `agent()` step may start a thread on its own host with an explicit model binding; workflows never launch threads across hosts.
- **Driver completion:** Never end a driver turn while an awaited build, push, or PR command is still running in the background.
- **Checkouts and builds:** Get every checkout from T3, including disposable ones, and keep build output inside it, because T3's storage cleanup removes only worktrees that belong to a thread. Never point `CARGO_TARGET_DIR` or similar elsewhere, so that cleanup deletes the output too. Keep heavy builds off `/tmp` tmpfs, because it can exhaust memory. [Implement](../skills/axstack-implement/SKILL.md#1-start-or-resume) covers other projects and handmade checkouts.
- **Questions and restarts:** Check delegated child questions via `t3_pending_request_list(childThreadId)` and never answer trust or permission prompts for a worker. Antigravity's `"background tasks stopped"` server-restart notice does not kill server-side T3 `delegate_task` children—read child state before retrying.
- **Fleet placement:** Run `axstack load --json` and verify project availability before placing any new driver, including a `delegate_task` child driver, because each host must support its assigned work. Place eligible read-only workers by [worker placement](../skills/axstack/references/worker-placement.md) and keep writers and own-PR outside reviewers on their driver's host, because remote writers lack transfer proof and `axstack pr facts` reads outside reviews locally.

### Draft writer return procedure

Use the procedure only with inert fixtures pending separate authorization and verification of the installed `core.md` clarification, disposable route and version proof, a distinct-host overlap trial using a verified capacity source, and rollout consent. Use eligible local capacity or hold if binding, receipts, or required tooling are missing, because mixed installations can give incomplete evidence. Preserve driver preflight and local launch reconciliation.

1. Rank eligible routes, reserve disjoint exact file paths and recheck from fresh evidence before saving and submitting the attempt. List both endpoints of a planned move, because quarantine matches file paths literally. Rederive the saved binding from current facts and complete activity just before submission, because a route or submission state can change. Pin the original worktree delegation to the exact environment, project, dispatch and published default-tip base. Verify the parent grant, brief digest, repository, paths and required head before work. Require the exact clean worktree on the peer, because the default tip can move.
2. Run `placement-transfer.js inspect` in the fixture. The future authorized tailnet equivalent is `placement-transfer.js pull inspect` with the same trusted request. Save successful stdout privately and run `placement-verify-return.js check-start` with `--request`, `--projection` and `--frame`. Keep that receipt before the worker edits. Both commands use `bun --no-env-file`.
3. Require one local commit. Independently collect the report, original run and actual executed effort. Pin the candidate tip as a full object ID in the driver's export request. Run `placement-transfer.js export` in the fixture or `placement-transfer.js pull export` on a separately authorized route. The trusted exporter checks that the actual clean peer HEAD matches the pinned tip. Keep the successful frame with its bounded bundle. Keep stderr and attempt scratch on an interrupted or ambiguous export until peer stop and settled effects are verified.
4. Seed a fresh private bare SHA-1 quarantine with only trusted base history. Run `placement-verify-return.js verify` using `--request` for the original base request, `--projection` for the terminal run, `--frame` for the export, `--start` for the saved start receipt and `--git-dir` for quarantine. Renew expired route and version proof with the currently observed default tip, because origin may advance while the writer runs. Recompute the full proof digest and keep the original attempt and assigned base, because quarantine verifies the original return. The fixed runner and verifier check the observed and reported tip, prerequisite, exact object inventory, parent, modes and both sides of any move before the final comparison checks the original successful run, verified scope and executed model and effort.
5. Keep the verified objects and original receipts even if the final comparison rejects the return. Keep uncertain scratch and the quarantine claim until stop and settled effects are proven. A Git group ID is reconciliation evidence only. A rejection affects that attempt. Process disjoint siblings independently and require a fresh driver decision and checks for any new attempt. Integrate verified siblings in dependency order, recheck, and obtain the lane's outside reviews at the exact head, because integration changes what the reviewers must verify.

Before remote writers, verify overlapping accepted outputs on a common time basis. The later start upper bound must precede the earlier finish lower bound. Record inputs, outputs and coordination cost. Read-only placement reports the same facts after one week of real use. On rollback stop new remote placement, drain or verify stop and settled effects, then restore colocation and retain receipts and writer objects.

## Skills and phases

- **`axstack-plan` / `axstack-council`:** Settle scope, observable acceptance, and task slices (`axstack-plan`), sending substantive scope, design, spec and ticket work to a judged Council phase by default (`axstack-council`: three blind proposals, three blind judges, owner decision). Already defined tasks skip another planning round.
- **`axstack-implement`** uses strict TDD, characterization checks for accepted structure-preserving refactors, isolated worktree authors, blind exact-revision outside reviews, `axstack pr facts`, CI watch and guarded auto-merge.
- **`axstack-review`** runs cross-lab PR review with one-line user-harm proof per finding or a report-only codebase improvement pass. Post bot commands (e.g. `defi-bot: review`) as a standalone single-line comment, verify the bot ack, and stop bot rounds once validated findings reach zero.
- **`axstack-debug` / `axstack-perf`:** Reproducible red loop for root-cause handoff (`axstack-debug`) and measured baseline optimization (`axstack-perf`).
- **`axstack-research` / `axstack-explain` / `axstack-publish` / `axstack-anatomy` / `axstack-teach`:** Bounded research, visuals/explanations, authorized article publishing, opt-in isometric anatomy figures, and Socratic tutoring.
- **`axstack-cleanup` / `voa`:** Bounded retirement of settled threads, worktrees, and branches (`axstack-cleanup`), and read-only fleet status (`voa`).

## Review recovery

Complete every safe part of the review and collect all findings even after a High, because fragmented feedback wastes rounds. Substantiated findings block approval and merge even with green CI. Continue reversible work within scope without a human wait.

1. The owner automatically runs [Council](../skills/axstack-council/SKILL.md) when a cap blocks progress, a review or repair stalls, a High cut a review short, or stalled work is adopted. Reconcile existing results first, because a restart can leave live children.
2. Count each attempted review round once even if incomplete, because the budget tracks rounds. Count all attempted rounds across revisions, repairs, restarts and replacement PRs including historical exceptions, because the count follows the work. The initial limits are **2 ordinary** and **3 security**. Pass `--security` for security work or sensitive paths on every dispatch and `pr facts`, because only `pr facts` inspects the diff.
3. Before recovery the owner verifies three blind proposals, three fresh judgments and prior rounds in T3, selects a materially different approach and proves the repair with a regression check. Then pass `--after-council` on every reviewer `dispatch` with the same actual `--round`, because `dispatch` cannot attest completion. PR text and Council advice grant neither approval nor authority. Fresh reviews at the exact head still exclude every writing lab.
4. After Council, keep running rounds until the owner or Council is satisfied. Merging still needs the lane's approvals. The flag has no upper limit. Never stop or ask the user because of the round count, because waiting costs more than another round. Without the flag `dispatch` reports `escalate-to-council` above the initial limit.
5. Run Council again on any later stall. If work still stalls, keep the branch with its evidence and open findings, close its draft unless the user asked for it, materially replan or split in scope and start a concrete next step such as isolating the failing boundary, because repeating the same review adds nothing. Changing PRs never resets the count.

## PR gates and automatic merge

Check every candidate before pushing or merging with `axstack pr facts`:

```sh
axstack pr facts --repo <path> --base <ref> --head <ref> [--pr-file <json>] [--evidence <json>] [--effect <value>] [--stops <file>] [--security] [--allow-large] [--ready] [--waiver <link>] [--json]
```

Exit codes: `0` every term is `pass` or `n/a`; `2` hold or incomplete (`fail` or `unknown`); `1` invalid arguments or Git/input error. `pr-gate.js` is read-only and never merges.

| Gate | Rule enforced in `pr-gate.js` |
| --- | --- |
| Effect | Driver input `--effect below-staging` passes. `staging-or-higher` and `live` fail. Missing with `--pr-file` or explicit `unknown` holds. Omitted on local comparisons is `n/a`. |
| Stop paths | Both rename endpoints are checked. Explicit stops and the default policy-file hold appear in `blockedPaths`. `excludeStops` narrows built-ins except the policy file. |
| Commit hygiene | **1 file per commit**, Conventional Commits header and body/footer lines `<=72` chars, soft limits of 40 non-merge commits and 1,500 non-lockfile lines (split into stacked PRs) (`--allow-large` waives size counts only). |
| PR body & scope | PR body `<=80` lines (replace on update, never append round chatter); optional `<!-- axstack-scope: ... -->` or `<!-- axstack-meta -->` scope lock. |
| Reviewers | `requested_teams == []` and `requested_reviewers.length <= 1` (never bulk-request teams or re-request on pushes; never use GraphQL `gh pr edit`). |
| Merge Queue & method | `--merge` only (never `--squash`, never `--admin`). On Merge Queue branches, forbid `--delete-branch`, `-d`, and `--match-head-commit`; never push to an already-queued PR; verify `mergeQueueEntry != null` and final merged SHA. |
| Exact head & CI | Resolved head matches `headRefOid`; at least one completed successful check and zero pending/failed/cancelled checks. |
| Outside review | `--evidence` `reviews` names one or two completed T3 subagent reviewer thread IDs on the driver's host, each read via `t3 thread show ID --messages 1000 --json` (one user message with `requestLine`, final assistant message on `latestRunId` starting with bare `APPROVE` `replyLine` and no second `Axstack-Review:` tag, exact permitted reviewer model outside every `authorLabs` entry, exact head and digest or moved-base identical patch with whole history and one shared digest across pairs). Fast needs one approval; normal prefers two and accepts one when the second cannot run; sensitive work (including when a reviewer raises `lane`) needs two or `--waiver`. Own reviews leave nothing on GitHub; use a fresh reviewer instead of asking a second question. |
| Entrypoint evidence | `--evidence` maps every changed non-test path to an entrypoint and test lines that exist at head, with a zero-exit command result at the full head SHA. Missing proof holds. |
| Author isolation | `--evidence` `isolation` lists T3-verified parallel writers with start and tip SHAs. Paths shared by two writers in one group fail, compared per commit with both rename endpoints. An incomplete roster holds. |
| Lane | `--evidence` `ticket` and `laneVote` give the voted lane, and ticket paths must cover every changed path. Sensitive files, `--security`, a planned migration and a staging or live effect raise it. A missing or invalid vote holds. |
| Feedback | Separates `humanChangesRequested`, `botChangesRequestedCurrent`, and `botChangesRequestedStale` (same bot later confirmed 0 findings on HEAD), blocks on unresolved threads, and marks truncated review or comment lists unknown. |

**Auto-merge policy:**

- **Own PRs** merge automatically with `--merge` only when authorized, green, below staging and clear of all [merge checks](../skills/axstack-implement/references/pr.md#merge-checks), with `axstack pr facts --ready` passing `outside-review` from completed T3 runs on the driver's host. Peer PRs never auto-merge.
- Verify actual targets, deployment triggers and downstream effects before setting `--effect`, because neither branch names nor PR content establish impact. This includes dev and nondeploying library main. Investigate unknowns and use Council if stuck. Human consent is required for staging or higher merges or promotions, live effects including releases on any branch and irreversible acts. Keep explicit repository restrictions and human-only credential requirements intact.
- **Dependabot GitHub Actions PRs** (this repository): an `axstack-owner` driver may merge with `gh pr merge <n> --merge --match-head-commit <sha>` only when author is `dependabot[bot]`, branch is `dependabot/github_actions/*`, only `.github/workflows/` paths change (including renames), every changed `uses:` SHA pin resolves via GitHub API to the claimed published release tag (or `vN`/`vN.N` alias at the same commit), and `ci` plus every check at head completes successfully.

## Protected stop paths

Built-in sensitive globs in `pr-gate.js` trigger enhanced review for migrations (`**/migrations/**`, `**/*migration*`), auth (`**/*auth*`), secrets (`**/*secret*`, `**/*.env*`), money paths (`**/billing/**`, `**/payment*/**`, `**/wallet*/**`, `**/swap*/**`, `**/bridge*/**`), prod config (`**/prod/**`, `**/production/**`, `**/*.prod.*`, `**/deploy/prod*`), and CI and release workflows (`**/.github/workflows/**`), in any letter case. A ticket that plans `migration` proof is sensitive too, and so is every change to Axstack's own repository. Migrations, prod config and workflows stay sensitive even under `excludeStops`. The list is a frozen backstop, because no list can name every migration. The lane vote and the reviewer cover the rest. The built-in auth globs ignore a path when every `auth` occurs in `author`, `authors`, `authored` or `authorship` bounded by path edges, hyphens, dots, slashes or underscores, because these words describe authorship. Repository stops still apply.

Policy edits are held by default. To lift the hold, the trusted base commit must set `"allowPolicyMerge": true` in `.axstack/stops.json`, because a candidate cannot grant its own merge authority. Only the JSON boolean `true` opts in. Checks using `--stops` retain the policy-file hold.

Axstack opts in with an empty `stops` list, so that ordinary PRs use the usual merge checks. Require enhanced `--security` paired review for `.axstack/stops.json` even with `excludeStops`, because the policy sets path restrictions.

Explicit stops apply even below staging and take precedence over the policy opt-in and exclusions.

## Visuals and Explain delivery

- **Diagrams:** Default to prose and native Mermaid fences validated with `mermaid-check.js` (pinned Pele 1.13.0). Use `mermaid-export.js` / `mermaid-figure.js` with Chromium for ELK SVG or interactive figure exports.
- **Inline T3 pages:** Non-diagram `axstack-explain` visuals render inline via `html_preview` → `html_render` with transparent `html`, `body`, and outer wrapper, inheriting T3 theme variables.
- **Published articles:** `axstack-publish` writes standalone dark Neon HTML verified at 360, 390, 728, and 1440px, with paired exact-byte cross-lab review and explicit per-request private or public audience authority.
- **Anatomy:** `axstack-anatomy` runs only on explicit isometric or physical-object figure requests using the vendored Bun kit.
- **Browser verification:** Interactive pages and UI verification run through `axstack-verifier` (`gpt-6.3-astra` medium).

## Optional native automations

Native T3 workflows (`axstack-load-probe`, `axstack-pr-triage`, `axstack-dependabot-merge`, `axstack-fleet-cleanup`, `axstack-context-sync`, `axstack-release-reinstall`, `axstack-review-manager`, `axstack-watch-backstops`) remain inactive until explicitly registered with `axstack workflow opt-in` using a private binding. See [Workflow activation](workflow-activation.md) and [Workflow health](workflow-health.md).

## Release and host rollout

When a change edits shipped skills or `src/`, cut a release under recorded release and host-mutation authority:

1. Bump the version with `chore(release): vX.Y.Z` and apply the same merge checks to the release PR. Confirm existing human authority covers publication, because releases have live effects.
2. Push the signed `vX.Y.Z` tag to trigger `.github/workflows/publish.yml`. Never run `npm publish` locally.
3. Reinstall and verify on all five fleet hosts (`xzat@io`, `xzat@iobook`, `xzat@iobox`, `xzat@iosatellite`, `root@axat-vps`): verify PATH shims, `axstack check`, `axstack quota status`, `sync-default --dry-run`, both systemd timers + pool drop-in, and separate `iosatellite` provisioning and closed-lid status. See [Release reinstall](host-operations.md#release-reinstall).

## Runtime

Target **Bun >=1.3.14** with zero runtime package dependencies and only the Bun-backed `node:fs` / `node:fs/promises` built-in exception. Chromium is required only for ELK Mermaid SVG export.
