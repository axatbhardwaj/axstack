# Axstack

For the four Markdown skills in T3 Code, see `native/README.md` in this repository.
The rest of this page describes the installed v12 package.

Axstack helps AI agents take a request through implementation, independent review and delivery in T3 Code. You set the goal and limits. A **driver** coordinates the work and checks the result.
[Jump to installation](#quick-start).

```mermaid
---
title: Delivery
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: GitHub uses the default layout for this narrow flow.
    accTitle: From request to delivery
    accDescr: The driver confirms findings before repair. A changed commit needs new proof, verification and fresh review. For more than a small fix the driver closes the ordinary draft and returns to the branch. Missing evidence or consent holds the same revision until the driver rechecks the gates.
    A[Driver scopes request] -->|Brief| B[Author builds or repairs]
    B -->|Commit, proof| C[Driver verifies]
    C -->|Revision| D[Fresh reviewers]
    D -->|Report| E[Driver confirms findings]
    E -->|Defect| B
    E -->|Approvals and local CI| F[Check draft PR]
    F -->|GitHub CI| G[Driver checks gates]
    G -->|Fix| B
    G -->|Hold cleared| F
    G -->|All clear| H[Merge and verify]
```

## One request from start to finish

> Fix CSV export so a name like “Lee, Jo” stays in one column. Keep the existing headers and row order.

Suppose you've authorized delivery through a pull request (PR) to a development branch that deploys nothing.

1. **Scope.** Read the exported file with a CSV reader and compare every field and row with the input. After the [risk vote](#review-and-recovery), the driver checks reviewer availability before assigning an author.
2. **Build.** In a separate checkout the author runs the check. It reads one extra column. The author fixes quoting, reruns the check and returns the commit and results.
3. **Review.** The driver verifies the change, checks PR facts before pushing and gives reviewers the same revision and proof. A reviewer tries `Jo "JJ" Lee`. The round trip loses the quotes.
4. **Repair.** The driver confirms the failure. The author adds that case, shows it fail, fixes escaping and shows both cases pass with the original headers and row order. The driver rechecks, updates the branch and sends the new revision and prior finding to **fresh reviewers**.
5. **Deliver.** After local continuous integration (CI) and outside review pass, the driver opens a short draft PR with each requirement, implementation and test result. GitHub runs CI.
   - **Missing evidence or consent.** The driver reports the hold and rechecks the gates once the missing item arrives.
   - **Change required.** The author repairs the code. The driver verifies the new commit, refreshes proof and PR facts, and gets fresh reviews and CI results. Earlier approvals cover only the earlier revision.
   - For more than a small fix, the driver closes the draft and returns to the branch. A user-requested draft stays open until the user agrees to close it.
6. **Finish.** After the [merge checks](#when-can-the-driver-merge) pass, the authorized driver merges, verifies the commit on the target and checks the CSV again. The driver reports the PR and proof, preserves evidence and retires only owned, settled resources. Shared or unmerged work stays.

Follow [Implement](skills/axstack-implement/SKILL.md) for the full procedure and [Cleanup](skills/axstack-cleanup/SKILL.md) for how to tell when a checkout is safe to remove.

## Who does what

**T3 Code** runs the threads, creates checkouts, wakes parents on completion and owns schedules. **Skills** give agents instructions for each phase. **CLI checks** report facts and plans.
For example, `axstack dispatch` checks available models and quota. It neither starts a worker nor grants permission.

```mermaid
---
title: One job
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: Keep the delegation path readable with GitHub's default renderer.
    accTitle: One driver per job
    accDescr: A standing owner briefs one driver. The driver starts authors and reviewers directly, checks their results and reports to the owner.
    O[Standing owner] -->|Job brief| D[Driver]
    D -->|Build| A[Author]
    A -->|Change and proof| V[Driver verifies]
    V -->|Request review| R[Reviewers]
    R -->|Findings or approval| C[Driver checks results]
    C -->|Result and gaps| P[Owner checks]
```

A **standing owner** is a long-lived project thread. It assigns one driver (Commander) per job. The driver starts each allowed worker directly.
Use T3's `delegate_task` for every child. Never use harness-native subagent tools, because T3 tracks the work and its checkout.
Workers inside a job start nobody. Delegation never expands permission.

```mermaid
---
title: On demand
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: GitHub uses its default layout for this single column.
    accTitle: Optional workers
    accDescr: The driver starts verifiers, scout panels or Council seats only as needed and checks their results.
    D[Driver] -->|As needed| W[Verifier, scout panel or Council seats]
    W -->|Evidence or advice| V[Driver checks]
```

```mermaid
---
title: Schedules
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: Keep scheduled work separate on narrow GitHub pages.
    accTitle: Scheduled collection
    accDescr: A T3 schedule runs a sweeper that reports to the schedule owner.
    S[T3 schedule] -->|When due| T[Sweeper]
    T -->|Triage report| O[Schedule owner]
```

An ordinary chat can handle a bounded task directly. A standing owner can start the three risk votes before a job exists.
Owners and authorized drivers can start lasting watchers with a stop condition. [Scheduled work](skills/axstack/references/automations.md) stays within its grant.

| Role | Job | Limit |
| --- | --- | --- |
| `axstack-owner` | Decide trade-offs | Stays within user consent |
| `axstack-driver` | Coordinate and integrate | Needs grants for children and PR actions |
| `axstack-author` | Build one change | Assigned files only, no push |
| `axstack-reviewer` | Challenge the change and proof | Read-only, one revision |
| `axstack-scout` | Map code and test gaps | Read-only scouting panel |
| `axstack-verifier` | Check browser, device or video evidence | Agreed target and actions only |
| `axstack-sweeper` | Collect and triage on a schedule | Only within the scheduled job |
| `axstack-council` | Compare independent answers | Advises, never approves |

See [job ownership](skills/axstack/references/lifecycle.md#one-commander-per-job) and [T3 role bindings](skills/axstack/references/t3-runtime.md#roles).

### What travels with a job

```mermaid
---
title: Inputs
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: GitHub can show the author's inputs with its default layout.
    accTitle: What a local author receives and returns
    accDescr: A brief and isolated checkout reach the author. Shared rules are optional. Parent chat and uncommitted edits stay behind. The driver receives the commit and evidence.
    P[T3 starts a child] -->|No chat or uncommitted edits| B[Job brief and isolated checkout]
    B -->|Plus optional shared rules| A[Author builds and tests]
    A -->|Commit and evidence| D[Driver]
```

- **Brief.** Include the goal, limits, allowed actions, sources, revision, checks and private evidence path. For CSV, include the example name and row order constraint.
- **Checkout.** T3 creates the local author's isolated Git worktree from the parent commit. The child inherits neither the parent's conversation nor its uncommitted edits.
- **Optional shared context.** `axstack bind` can bind a private repository of lasting rules. [Context sync](src/context.js) previews by default and can render local agent instructions. Delegation never copies the parent's context automatically.
- **Evidence.** Return base and final commits, paths, contributing labs (model makers), commands, results, evidence locations, risks and checkout status. The driver verifies the combined result and sends the owner a summary with links.

See [Brief and return](skills/axstack/references/t3-runtime.md#brief-and-return) and [verification on real targets](skills/axstack-implement/references/verification.md).

## Choosing a path

Start with the [smallest useful phase](skills/axstack/references/routing.md). A bounded request like the CSV fix goes straight to Implement under the usual checks.
For unclear or substantial work, use [Plan](skills/axstack-plan/SKILL.md) to settle gaps in the goal, scope, acceptance checks and tickets. Approving a plan gives no permission to build.

- **[Council](skills/axstack-council/SKILL.md)** compares options. Three models from separate
  labs propose answers independently. Three fresh judges
  from three labs rank anonymous proposals and explain objections. The owner decides.
- **[Arena](skills/axstack-council/SKILL.md#arena)** replaces the usual comparison for a first
  system design or a material redesign. After the need is accepted and researched, three proposals
  face three independent challenges before three fresh judges weigh them. This happens before drafting.
- Use a **[prototype](skills/axstack-plan/SKILL.md#prototype)** only on request or when cheaper checks
  can't settle a question that could change the design or acceptance criteria. Run it in isolation
  before the first decision it could change. It proves no delivered requirement.

## Review and recovery

Before work starts, three small models from three labs [vote](skills/axstack-plan/SKILL.md#lane-vote) on the same summary. Is the change needed? How risky is it? A majority must see a need.
The risk level, called a **lane**, sets the number of outside approvals.

| Lane | Vote | Outside approvals |
| --- | --- | --- |
| Fast | All three vote fast | One |
| Normal | Other combinations | Two preferred, one if the second cannot run |
| Sensitive | Any sensitive vote or required escalation | Two unless Axat, the maintainer, explicitly waives one for that PR |

Sensitive paths, actual effects and reviewers can only raise the lane. The author never chooses it. Sign-in, money, migrations, production settings, releases and every change to Axstack itself are sensitive.
For normal work, quota, an outage or a missing model can make a second reviewer unavailable. A pending review or disagreement doesn't count as unavailability.

[Outside reviewers](skills/axstack/references/t3-runtime.md#outside-review) come from distinct labs
outside **every** lab that wrote, integrated or repaired the change. Even labs whose competing patches were discarded count.
They work independently at high effort on the same base, head commit, diff and planned PR proof. Each [finding](skills/axstack-review/SKILL.md#candidate-review) names the trigger, location and user harm.

```mermaid
---
title: Repairs
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: GitHub's default layout keeps the two repair paths side by side.
    accTitle: How a confirmed finding gets fixed
    accDescr: The driver checks whether recovery is due. Council helps change a stalled approach. The author proves the repair and the driver requests fresh review.
    A[Driver confirms defect] -->|Check recovery triggers| B{Recovery due?}
    B -->|Yes| C[Council advises]
    C -->|New approach| D[Author repairs]
    B -->|No| D
    D -->|Failing then passing check| E[Driver verifies new commit]
    E -->|Updated proof| F[Fresh outside reviewers]
```

[Recovery](skills/axstack-implement/SKILL.md#3-publish-and-review) starts on a stall, an early stop for a high-severity finding or unresolved findings after two rounds (three for security or sensitive paths).
Count attempts across restarts and replacement PRs. Verify Council's six completed runs, change approach and prove the repair before fresh review. Council never resets the count or grants approval.
Continue until the required approvals are in. Run Council again if work stalls.

### When can the driver merge?

`axstack pr facts` reports on the checkout and supplied evidence. A passing report and green CI cannot approve or perform a merge. The driver runs `axstack pr facts --ready`.
After `ready: pass`, the driver marks the PR Ready and requests its authorized human reviewer in the same step. The driver needs a fresh pass before merging.

The driver can auto-merge authorized own PRs below staging after all [merge checks](skills/axstack-implement/references/pr.md#merge-checks)
pass, including current CI, proof, approvals, resolved feedback and repository protections. The driver verifies deployment triggers and downstream effects. Unknown effects or explicit stops block merging.
Peer PRs never auto-merge. This repository has a separate opt-in [Dependabot workflow](docs/workflow-activation.md#dependabot-merge) for eligible GitHub Actions updates. Staging or higher, live changes including releases on any branch, irreversible actions and messages to people require [human consent](skills/axstack/references/contracts.md).

[PR facts](skills/axstack-implement/references/pr.md) also checks both sides of renames, commit format, PR body length and reviewer requests. Use the required merge method (`--merge` for direct GitHub merges).
A queue entry still needs monitoring until the merged commit is verified.

## Prerequisites

Axstack supports Linux hosts only. You need **Bun >=1.3.14**, **Git**, **GitHub CLI (`gh`)**, and **T3 Code stable >=0.1.0** (`>=0.1.12` for native workflows) on `PATH`. Nightly and prerelease T3 builds are unsupported.

## Quick start

**Editor (optional).** We use [Zed](https://zed.dev/) to read files and diffs. Any editor works.
T3 Code manages threads, checkouts, delegation and review. Axstack supplies the skills and CLI checks.

Install the CLI and skills, then verify the host. This example uses Codex.

```sh
bun add --global axstack
export PATH="$HOME/.bun/bin:$PATH"
axstack install --harness codex --preset mixed --yes
axstack check --harness codex
axstack quota status
```

Installation enables **no automation**. [Native workflows](docs/workflow-activation.md) require explicit
opt-in with a private binding. The two optional systemd user timers, `axstack-default-sync` and
`axstack-single-server`, stay disabled until enabled separately.

Reload skills in T3 after installation. `axstack check` verifies local binaries, PATH shim drift, and owned instructions. It does not prove live provider auth or schedule activation. See [Installation](docs/installation.md) for all harnesses, flags, upgrades, and uninstall.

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

Open your repository in T3 Code. Invoke skills with `$skill` in Codex or `/skill` in Claude.

```text
$axstack-implement Fix CSV export so "Lee, Jo" stays in one column. Keep the headers and row order.
```

To inspect the author's work, [open](https://zed.dev/docs/reference/cli) the exact checkout T3 created with `zed /path/to/checkout` (some [Linux packages](https://zed.dev/docs/linux) use `zeditor`).
For a committed change, select the commit in [File History](https://zed.dev/docs/git#file-history) to see that file's diff.

See [Getting started](docs/getting-started.md) and [Guides](docs/guides.md) for full journeys.

## Skills (13 v2 phase skills, 16 principles)

| Layer | Skill | What it does |
| --- | --- | --- |
| Plan | [axstack-plan](skills/axstack-plan/SKILL.md) | Settle scope, observable acceptance, and executable tasks. |
| Plan | [axstack-council](skills/axstack-council/SKILL.md) | Compare proposals, challenge system designs and recover stalled work. |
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

[Dispatch](docs/workflows.md#quota-pacing-and-dispatch) paces model use against quota and caps effort at
`high`. Use T3 children for delegated work. Standalone top-level chats require an explicit request.
[Explain](skills/axstack-explain/SKILL.md) defaults to native Mermaid for diagrams and checked inline
T3 pages for other visuals. Scoped models can only fill designated roles.

## Documentation

[Axstack VOA](docs/voa.md) provides offline reports and rollback for the retired [Axstack Now desktop frontend](https://github.com/axatbhardwaj/axstack/tree/main/voa-now).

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
