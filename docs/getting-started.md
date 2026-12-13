# Getting started

Linux is the only supported host OS. Install Axstack, check your host, and run one bounded task in T3 Code. For the mental model, read [Concepts](concepts.md); for task journeys, see [Guides](guides.md).

## Prepare your host

Ensure these executables are on `PATH`:

- **Bun** `>=1.3.14`
- **Git**
- **GitHub CLI (`gh`)**
- **T3 Code** stable `>=0.1.0` (`>=0.1.12` for native T3 workflows; nightly and prerelease builds are unsupported)

Enable the provider instances you plan to use inside T3 Code (`claudeAgent`, `codex`, `antigravity`). See [Host operations](host-operations.md) for host setup and timers.

## Install and check

Install the CLI and skills (Codex example using the recommended `mixed` policy):

```sh
bun add --global axstack
export PATH="$HOME/.bun/bin:$PATH"
axstack install --harness codex --preset mixed --yes
axstack check --harness codex
axstack quota status
```

Installation copies owned skills and role data, updates the managed routing block without touching unrelated text, and includes the vendored anatomy kit. Reload skills in T3 after installation. See [Installation](installation.md) for other harnesses, custom paths, upgrades, and uninstall.

`axstack check` exits `0` when no gaps exist and reports:

| Row | Meaning |
| --- | --- |
| `bun` | Running Bun meets `>=1.3.14`. |
| `git` | `git --version` succeeds. |
| `gh` | `gh --version` succeeds. |
| `t3` | `t3 --version` reports stable `>=0.1.0`. |
| `axstack-path` | Present when `axstack` is on `PATH`; fails on duplicate shadowing binaries (PATH shim drift). |

With `--harness` or `--instructions`, `check` also verifies the owned routing marker block. Any reported gap exits `1`; see [Exit codes and troubleshooting](installation.md#exit-codes-and-troubleshooting).

`axstack check` verifies local binaries and installed ownership only—it does not prove live provider authentication, model access, or schedule activation.

### Visual defaults

- Diagram-led explanations default to Markdown with native Mermaid fences in chat.
- Non-diagram visuals in `axstack-explain` default to checked inline T3 pages.
- Standalone HTML is the default for `axstack-publish` articles.
- Use `axstack-anatomy` only on an explicit isometric or physical-object figure request.

## First bounded task

Open your repository in T3 Code. Use `$skill` in Codex or `/skill` in Claude:

```text
$axstack-implement Fix the empty-state message in the existing list view. Keep this to one PR, preserve list behavior, and verify the displayed result.
```

The driver delegates implementation to an isolated worktree `axstack-author` using strict TDD, runs one cross-lab `axstack-reviewer` per round at the exact head and base, checks deterministic gates with `axstack pr facts`, and auto-merges eligible own PRs once CI is green. Sensitive paths get enhanced review. The driver [recovers stalled work](workflows.md#review-recovery) automatically and verifies actual effects. Explicit repository stops remain binding. Staging or higher and live effects including releases require human consent.

Continue with the [Small fix guide](guides.md#small-fix) or [Workflows](workflows.md).
