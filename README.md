# Axstack

Axstack helps AI agents take a request through implementation, independent review and delivery in T3 Code. You set the goal and limits. A **driver** coordinates the work and checks the result.
[Jump to installation](#quick-start).

```mermaid
---
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: GitHub uses the default layout for this narrow flow.
    accTitle: From request to delivery
    accDescr: The driver scopes a request, assigns an author and checks the proof. Outside review and local checks precede a pull request. The driver merges only when authorized and all checks pass.
    A[Your request] -->|Goal and limits| B[Driver checks scope]
    B -->|Brief and base commit| C[Author builds and tests]
    C -->|Commit and proof| D[Driver checks the change]
    D -->|Exact revision| E[Outside approvals]
    E -->|Local checks pass| F[Draft pull request]
    F -->|Checks and consent| G{All gates clear?}
    G -->|Yes| H[Merge and verify]
    G -->|No| I[Report the hold]
```

## One request from start to finish

> Fix CSV export so a name like “Lee, Jo” stays in one column. Keep the existing headers and row order.

Suppose you've authorized delivery through a pull request (PR) to a development branch that deploys nothing.

1. **Scope.** The driver defines a round-trip check. Read the exported file with a CSV reader and compare
   every field and row with the input. After the [risk vote](#review-and-recovery), the driver checks that
   independent reviewers are available before assigning an author.
2. **Build.** In a separate checkout, the author runs the check against the old exporter.
   It reads one extra column. The author fixes quoting, reruns the check and returns the commit and results.
3. **Review.** The driver verifies the change, checks PR facts before pushing the branch and gives outside
   reviewers the same revision and proof. A reviewer tries `Jo "JJ" Lee`. The round trip loses the quotes.
4. **Repair.** The driver confirms the failure. The author adds that case, shows it fail, fixes escaping
   and shows both cases pass with the original headers and row order. The driver repeats the checks,
   updates the branch and sends the new revision and prior finding to **fresh reviewers**.
5. **Deliver.** Once local continuous integration (CI) and outside review pass, the driver opens a short
   draft PR with each requirement, its implementation and test results. GitHub runs CI. If a required
   check is missing, the driver holds the merge and reports what needs to run.
6. **Finish.** After the [merge checks](#when-can-the-driver-merge) pass, the authorized driver merges,
   verifies the commit on the target and checks the exported CSV again. The driver reports the PR and
   proof, preserves the evidence and retires only owned, settled resources. Shared or unmerged work stays.

Follow [Implement](skills/axstack-implement/SKILL.md) for the full procedure and [Cleanup](skills/axstack-cleanup/SKILL.md) for how to tell when a checkout is safe to remove.

## Who does what

**T3 Code** runs the threads, creates checkouts, wakes parents on completion and owns schedules. **Skills** give agents instructions for each phase. **CLI checks** report facts and plans.
For example, `axstack dispatch` checks available models and quota. It neither starts a worker nor grants permission.

```mermaid
---
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: Keep the delegation tree readable with GitHub's default renderer.
    accTitle: Who starts each thread
    accDescr: A standing owner assigns one job to one driver. The driver starts the author and reviewers directly. Each returns to the driver.
    O[Standing owner] -->|One job brief| D[Driver]
    D -->|Build| A[Author]
    D -->|Review| R[Reviewers]
```

A **standing owner** is a long-lived thread responsible for a project. It assigns one driver (also called a Commander) per job. The driver starts each allowed worker directly via T3's
`delegate_task`. Workers inside the job start nobody. Their results go back to the driver. The owner checks the deciding facts before reporting the result.

An ordinary chat can handle one bounded task directly. A standing owner can start the three risk votes before a job exists. Owners and authorized drivers can also start lasting watchers with a defined
stop condition. Delegation can narrow permissions and can never expand them.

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

- **Brief.** A child gets its task without the parent's chat history. The driver includes the goal,
  exclusions, allowed actions, sources, revision, checks and where to return private evidence.
  For the CSV fix, that includes the example name and the promise to preserve row order.
- **Checkout.** T3 starts a local author's isolated Git worktree at the parent commit.
  Uncommitted edits stay behind. The author can inspect the repository and its instructions there.
- **Optional shared context.** Teams can keep lasting rules in a private repository bound with
  `axstack bind`. [Context sync](src/context.js) can render those rules into local agent instructions.
  It previews by default. A brief must still identify relevant sources because delegation does not
  automatically copy the parent's context into the task.
- **Evidence.** The author returns the base and final commit IDs, changed paths, the labs (model makers) that contributed,
  commands, results, evidence locations, remaining risks and checkout status. The driver checks
  the combined result and sends the owner a summary with proof, open questions and links.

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
| Sensitive | Any sensitive vote or required escalation | Two unless Axat explicitly waives one for that PR |

Sensitive paths, actual effects and reviewers can only raise the lane. The author never chooses it. Sign-in, money, migrations, production settings, releases and every change to Axstack itself are sensitive.
For normal work, quota, an outage or a missing model can make a second reviewer unavailable. A pending review or disagreement doesn't count as unavailability.

[Outside reviewers](skills/axstack/references/t3-runtime.md#outside-review) come from distinct labs
outside **every** lab that wrote, integrated or repaired the change. Even labs whose competing patches were discarded count.
They work independently at high effort on the same base, head commit, diff and planned PR proof. Each [finding](skills/axstack-review/SKILL.md#candidate-review) names the trigger, location and user harm.

```mermaid
---
config:
  flowchart:
    nodeSpacing: 40
    rankSpacing: 40
---
flowchart TB
%% layout-fallback: GitHub's default layout keeps the two repair paths side by side.
    accTitle: How a confirmed finding gets fixed
    accDescr: The driver checks whether recovery is due. Council helps change a stalled approach. The author proves the repair and the driver requests fresh review.
    A[Driver confirms defect] -->|Check round history| B{Stall or cap?}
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

Only authorized own PRs below staging can auto-merge after all [merge checks](skills/axstack-implement/references/pr.md#merge-checks)
pass, including current CI, proof, approvals, resolved feedback and repository protections. The driver verifies deployment triggers and downstream effects. Unknown effects or explicit stops block merging.
Peer PRs never auto-merge. Staging or higher, live changes including releases on any branch, irreversible actions and messages to people require [human consent](skills/axstack/references/contracts.md).

[PR facts](skills/axstack-implement/references/pr.md) also checks both sides of renames, commit format, PR body length and reviewer requests. Use the required merge method (`--merge` for direct GitHub merges).
A queue entry still needs monitoring until the merged commit is verified.

## Prerequisites

Axstack supports Linux hosts only. You need **Bun >=1.3.14**, **Git**, **GitHub CLI (`gh`)**, and **T3 Code stable >=0.1.0** (`>=0.1.12` for native workflows) on `PATH`. Nightly and prerelease T3 builds are unsupported.

## Quick start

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
