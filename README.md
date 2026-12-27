# Axstack

Quota-paced engineering workflows for AI agents on T3 Code, from planning to a reviewed, merged PR.

```text
plan → implement → review → merge
```

Axstack pairs seven quota-paced roles plus a 3-lab Council with deterministic CLIs (`axstack quota`, `axstack dispatch`, `axstack pr`, `axstack load`) and lean phase skills. T3 Code is the only active runtime. Start at the phase you need.

## Why Axstack

| Failure mode | How Axstack responds |
| --- | --- |
| Wrong thing built | `axstack-plan` settles scope and acceptance; `axstack-council` runs 3 blind lab proposals, then 3 blind `high` judges, for the owner's decision. |
| Weak or self-approved review | Strict TDD runs first, then blind `high` reviewers from outside labs inspect the exact revision and give a one-line user-harm proof per finding. [Council recovery](docs/workflows.md#review-recovery) applies. |
| Unsafe or noisy PR merges | `axstack pr facts` checks actual effect evidence, sensitive paths, explicit repository stops across renames, Merge Queue safety, `--merge`-only policy, commit hygiene, PR body caps, and reviewer limits. |
| Wasted quota or idle sprawl | `axstack quota` paces Claude, OpenAI, and Google pools with a strict `high` effort ceiling; work defaults to T3 child threads (`delegate_task`) with worktree isolation for writers. |

## Prerequisites

Axstack supports Linux hosts only. You need **Bun >=1.3.14**, **Git**, **GitHub CLI (`gh`)**, and **T3 Code stable >=0.1.0** (`>=0.1.12` for native workflows) on `PATH`. Nightly and prerelease T3 builds are unsupported.

## Quick start

Install the CLI and skills, then verify the host (Codex example):

```sh
bun add --global axstack
export PATH="$HOME/.bun/bin:$PATH"
axstack install --harness codex --preset mixed --yes
axstack check --harness codex
axstack quota status
```

Reload skills in T3 after installation. `axstack check` verifies local binaries, PATH shim drift, and owned instructions; it does not prove live provider auth or schedule activation. See [Installation](docs/installation.md) for all harnesses, flags, upgrades, and uninstall.

### CLI environment

The installed `axstack` command, its quota alias, and binaries built with
`bun run build:aot` ignore working-directory `.env` files. If you relied on
one, pass the command's flags or export the supported variables in your shell.
For VOA, both forms accept an absolute state directory. The flag takes precedence.

```sh
axstack voa list --state-dir /absolute/path/to/state --json
AXSTACK_VOA_DIR=/absolute/path/to/state axstack voa list --json
```

When invoking a JavaScript entry directly with Bun, pass `bun --no-env-file`
before the script path to disable Bun's automatic `.env` loading.

### First task

Open your repository in T3 Code. Invoke skills with `$skill` in Codex or `/skill` in Claude:

```text
$axstack-implement Fix the empty-state message in the existing list view within one PR, preserve list behavior, and verify the displayed result.
```

See [Getting started](docs/getting-started.md) and [Guides](docs/guides.md) for full journeys.

## Skills (13 v2 phase skills, 16 principles)

| Layer | Skill | What it does |
| --- | --- | --- |
| Plan | `axstack-plan` | Settle scope, observable acceptance, and executable tasks *(ships in lean-skills branch)*. |
| Plan | `axstack-council` | Judged phases (scout, research, alignment, spec, tickets, recovery): three blind proposals and three blind judges, on request or automatically on stalls. |
| Build | [axstack-implement](skills/axstack-implement/SKILL.md) | Strict TDD build, isolated worktree author, cross-lab review/repair loop, and own-PR watch/merge. |
| Build | [axstack-debug](skills/axstack-debug/SKILL.md) | Reproduce with a failing check, isolate root cause, and hand off a bounded repair. |
| Build | [axstack-perf](skills/axstack-perf/SKILL.md) | Route measured performance work to debug, review, or implement. |
| Verify | [axstack-review](skills/axstack-review/SKILL.md) | Exact-SHA cross-lab PR review or bounded codebase improvement pass. |
| Operate | [axstack-cleanup](skills/axstack-cleanup/SKILL.md) | Retire eligible settled T3 threads, worktrees, and local branches. |
| Operate | [axstack-publish](skills/axstack-publish/SKILL.md) | Publish one checked Explain HTML article under explicit private or public authorization. |
| Operate | [voa](skills/voa/SKILL.md) | Fleet-wide read-only status across T3 threads, GitHub, and Linear. |
| Understand | [axstack-research](skills/axstack-research/SKILL.md) | Answer one bounded question with source links and explicit limitations. |
| Understand | [axstack-explain](skills/axstack-explain/SKILL.md) | Explain a system with Mermaid diagrams or checked inline T3 pages, separating facts from gaps. |
| Understand | [axstack-anatomy](skills/axstack-anatomy/SKILL.md) | Build an explicit isometric or physical-object figure with the vendored Bun anatomy kit. |
| Learn | [axstack-teach](skills/axstack-teach/SKILL.md) | Run a Socratic tutoring loop with adversarial review and inline visuals. |
| Principles | [16 `principle-*` skills](skills/axstack/references/routing.md#principles-index) | On-demand operating, architecture, and verification principles (`user-invocable: false`), loaded by trigger from phase skills and routing. |

## How work stays controlled

- **T3 children by default:** All delegated workers—including drivers and worktree-isolated authors—run through `t3-code` MCP `delegate_task`. Never use harness-native subagent tools. Standalone top-level threads via `t3_thread_launch` require an explicit user request.
- **Seven roles plus Council:** `axstack-owner`, `axstack-driver`, `axstack-author`, `axstack-reviewer`, `axstack-scout`, `axstack-verifier`, and `axstack-sweeper`, plus `axstack-council`. Effort is capped at `high`; `low`, `xhigh`, `max` and `Ultrafast` targets are banned in code, and scoped models such as `Sonnet` serve only their designated Council or role seats.
- **Outside review by lane.** Three small models vote on whether work is fast, normal or sensitive. Sensitive work needs two reviewers from different labs outside every writing lab. Normal work prefers two and accepts one, and fast work needs one. Files, effects and reviewers can only raise the lane.
- **Guarded auto-merge.** Authorized own PRs below staging merge with `--merge` after green CI, the approvals its lane needs, resolved findings and all other gates. Sensitive paths trigger enhanced review. Explicit repository stops remain binding. Staging or higher and live effects including releases require human consent. Peer PRs never auto-merge. See [PR gates and automatic merge](docs/workflows.md#pr-gates-and-automatic-merge).
- **Visual defaults:** Diagram-led explanations default to prose and native Mermaid; non-diagram visuals default to checked inline T3 pages; `axstack-publish` writes standalone HTML; `axstack-anatomy` runs only on explicit isometric/physical-object requests.
- **Opt-in host automation:** Installation enables no workflow or timer. Native T3 workflows require explicit opt-in with a private binding; the two stateless systemd user timers (`axstack-default-sync`, `axstack-single-server`) remain disabled until explicitly enabled.

## Documentation

[Axstack VOA](docs/voa.md) is optional. Run `axstack voa --help` for offline reports and verified Axstack Now desktop installation.

| Page | Use it for |
| --- | --- |
| [Getting started](docs/getting-started.md) | Install, verify `axstack check`, and run a first bounded task. |
| [Concepts](docs/concepts.md) | Orchestrator/drivers, seven roles plus Council, pacing, holds, and T3 boundary. |
| [Guides](docs/guides.md) | Practical journeys for planning, fixes, reviews, debugging, visuals, and releases. |
| [Workflows](docs/workflows.md) | Role policy, quota pacing, PR gates, stop paths, visual rules, and release flow. |
| [Installation](docs/installation.md) | CLI subcommands, harness paths, safety guarantees, upgrades, and troubleshooting. |
| [Host operations](docs/host-operations.md) | T3 host setup, timers, `axstack load`, private previews, and 5-host release reinstall. |
| [Workflow activation](docs/workflow-activation.md) | Native T3 workflow opt-in, bindings, and roll forward/back. |
| [Workflow health](docs/workflow-health.md) | Read-only observation and health checks for opted-in native workflows. |
| [Skill writing](docs/skill-writing.md) | Authoring concise, self-contained skills and behavioral checks. |

## Development

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
TMPDIR=$(mktemp -d /tmp/ax-XXXXXX) bun run test:all
git config core.hooksPath .husky
```

Keep `TMPDIR` on an owned `0700` directory outside `$HOME` when running tests. Regenerate `bun.lock` with the minimum Bun in `package.json.engines` (`1.3.14`). Development tooling is excluded from published tarballs by `package.json.files`.

## License

[MIT](LICENSE) © 2026 Axat Bhardwaj.
