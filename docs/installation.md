# Installation

Linux is the only supported host OS. Axstack's Bun CLI installs owned skills and role data, checks host capabilities and PATH shims, and provides multicall subcommands for quota pacing, dispatch, PR gates, fleet load, and native T3 workflows.

Requirements: **Bun >=1.3.14**, **Git**, **GitHub CLI (`gh`)**, and **T3 Code stable >=0.1.0** (`>=0.1.12` for native workflows). Axstack has no runtime package dependencies. The vendored anatomy kit runs with Bun.

For host services, timers, and release rollouts, see [Host operations](host-operations.md).

## Commands

`axstack --help` (`-h`) prints usage; `axstack --version` (`-V`) prints the package version. Obsolete flags (`--profile`, `--tools-dir`) fail before any write.

### Install

```text
axstack install --preset mixed --bundle <dir> --skills-dir <dir> [--instructions <file>] [--claude-settings <file>|--no-claude-settings] [--harness <name>] [--force] [--yes]
```

- Pass `--preset mixed` on every install. Single-provider presets and their aliases are retired.
- `--bundle` defaults to the package root containing `skills/` and `profiles/presets/mixed.json`.
- `--skills-dir` overrides the harness default. For Codex, the canonical default is `~/.agents/skills`; an explicit `--skills-dir` disables automatic legacy `$CODEX_HOME/skills` retirement.
- `--instructions` selects the file receiving the managed `<!-- axstack:begin v2 -->` routing block (defaults: `~/.claude/CLAUDE.md`, `$CODEX_HOME/AGENTS.md` or `~/.codex/AGENTS.md`, `~/.config/opencode/AGENTS.md`, `~/.gemini/GEMINI.md`).
- `--harness` resolves skill and instruction defaults for `claude`, `codex`, `opencode`, or `antigravity`. Grok requires explicit `--skills-dir`.
- `--claude-settings` / `--no-claude-settings` control the optional Claude Code subagent-default key; they do not configure T3 roles.
- `--force` replaces edited owned files and adopts unknown files at bundle destinations.
- `--yes` confirms writes inside `$HOME`. Temp directories outside `$HOME` never need `--yes`.

On default Codex installs, Axstack installs `~/.agents/skills`, then retires unchanged files tracked by legacy `$CODEX_HOME/skills/.axstack-manifest.json` and transfers an unchanged owned `AGENTS.md` binding without altering bytes. Modified, unowned, or symlinked files are preserved and reported.

On upgrades, sync the managed routing block in each installed harness through the installer, because manual edits cause ownership conflicts. Check both `AGENTS.md` and `CLAUDE.md` for automatic Council recovery and verified effect guidance. Preserve unrelated user text during sync. Report conflicting legacy path or round instructions outside the block separately.

### Optional harness settings

Installing the package or skills does not opt a host into these settings.
Each command has a read-only `doctor` and an `install` preview. Use
`install --apply` only after checking the preview, because existing
preferences and opt-ins belong to the user.

| Command | Scope |
| --- | --- |
| [`axstack harness`](harness.md) | Private Claude status script and ignore file, plus the Codex status line |
| [`axstack providers`](provider-setup.md) | Missing executable paths for providers already enabled in T3 |
| [`axstack desktop`](desktop-setup.md) | Initial Local preference for a desktop paired with a separate service |

These commands leave credentials and MCP registrations alone. Register
Executor through the intended client's supported settings. In T3 use
`t3_mcp_server_update` for MCP changes, because T3 owns its registrations.
Keep an existing [VOA frontend](voa.md) on its separate opt-in path,
because status lines and provider setup cannot establish frontend compatibility.

### Private harness context

Package and skill installs leave context alone. `axstack context install`
previews the private rules in `~/.config/axstack/context/core.md` for Claude,
Codex, OpenCode and Antigravity. Optional `legacy.md` must match an exact
leading set of complete lines in each nonempty unmanaged file, because only
that prefix can be replaced safely. Direct alternate links share one write.

```sh
axstack context install --json
axstack context install --apply
axstack context doctor --json
axstack context uninstall
axstack context restore
```

Optional `hosts/<host>.md` cards declare `host` (the file stem), `role`,
`summary` and optional `accepts` and `denies` lists drawn from
`browser-test`, `teams-read`, `android-emulator`, `heavy-cpu`, `gpu` and
`unattended`. When `hosts/` exists, install renders **This host** from the
card matching the kernel hostname and a declared **Fleet hosts** index.
An invalid card holds, because routing must not read a malformed host fact.
A missing local card renders `This host: unknown`, because an unknown host
cannot be routed. Without `hosts/`, the render is unchanged.

Doctor also reports `hostCard` for the card matching the kernel hostname:

- `absent` means no `hosts/` directory and adds no gap, because cards are optional.
- `present` means the local card validates and adds no gap, because routing can read it.
- `missing` means `hosts/` is readable without a valid card for this hostname
  or the hostname is invalid and adds a gap, because routing cannot place this host.
- `unreadable` means the home, `hosts/` or the card could not be read safely
  and adds a gap, because a check that could not run is not a missing card.

Doctor reads the card before and after planning and compares both with the
card the render used. Any difference holds with `Host card changed during doctor`
and reports the later status, because reads that differ describe no real state.

Doctor reports missing, outdated, locally modified, conflicting or
current outputs. It also checks the local source state as described
below. Exit 2 indicates a hold, 1 invalid arguments and 0 success.
All commands accept `--json`. Mutators preview unless given `--apply`.
Uninstall removes only owned context and its separator. Restore undoes
the last change to the outputs, including permissions and prior absence,
if complete outputs still match and the restore window is still open.
Uninstall and restore can run without the profile.

The private directory `~/.local/state/axstack/context/` holds
`manifest.json`, content-addressed `backups/` and the writer lock.
The writer records a pending journal before changing live files.

Restore covers one change. A new install, uninstall or sync that applies a
change replaces the restore point. Both the current and proposed Antigravity
file must fit within 24,000 bytes, because restore must be able to write
the original.

Separately, install, doctor and sync check each rendered global context block
against a ceiling of 6,000 `o200k_base` tokens. Set `AXSTACK_CONTEXT_TOKEN_LIMIT`
when a provider requires a lower limit. If the block exceeds the effective
limit or the count is unavailable, the operation reports a hold and preserves
the existing files and restore point.

If doctor reports a missing owned destination, stop other writers and keep
the manifest and backups intact, because deleting them loses ownership of
the remaining blocks. Compare the missing file with the last verified
snapshot for that home. Recover only the missing file or block from a
matching backup and preserve later edits, because restore checks the full
file and permissions. If you cannot establish a match, leave the operation
on hold for manual reconciliation. Rerun doctor before applying changes.

#### Sync from the bound repository

Bind the approved private source repo with
`axstack bind --context <owner/name> --apply`. Sync verifies the binding
through `gh`, pins `main` to a commit and validates the whole tree in memory.
The tree contains `core.md` and optional `legacy.md`, `modules/*.md`,
`modules/captains/*.md`, `modules/yonkos/*.md` and `hosts/*.md`. Synced
filenames in those directories use 1–63 lowercase letters, digits or hyphens
before `.md`, starting with a letter or digit. The first apply adopts a
byte-identical local profile.
Later applies require the local profile to match either the last sync or
the requested revision. Extra entries or local edits hold.

```sh
axstack context sync --json
axstack context sync --apply
axstack context doctor --json
axstack context recover
axstack context recover --apply
```

Apply writes sources at 0600, renders all four outputs, updates the render
manifest and records the applied revision last in `source.json`.
A repeat of the same state writes nothing. Use
`axstack context sync --revision <full-lowercase-commit-sha> --apply` to
roll back the profile. Restore covers the outputs only. A source-only
apply closes the previous output restore window.

Upgrade Axstack on every syncing host before moving flat owner modules into
the role directories, because older versions hold on the new tree. Sync moves
the tracked files and updates the on-demand paths together.

Doctor reports the first applicable source state in this order.

| State | Condition |
| --- | --- |
| `interrupted` | A writer lock or journal remains |
| `locally-modified` | The managed profile differs from its recorded state |
| `pending-render` | An output needs rendering or reconciliation |
| `unmanaged` | No source revision has been applied |
| `unknown` | The managed profile passes local checks or its source record cannot be verified |

Doctor only reads local evidence. It leaves the canonical revision unset
and exits 2 for a clean managed profile, because local checks cannot
establish which revision is current. Doctor exits 0 when the outputs are
current, the source is `unmanaged`, and the local card is `present` or
`absent`.

Recover previews an interrupted writer. Apply clears a finished writer or
rolls a partial transaction back to its saved images. An active writer, a
recent ownerless lock or any foreign change holds. Preserve the journal and
backups when recovery calls for reconciliation.

#### Automatic sync

Opt in to the native `axstack-context-sync` workflow on each host to run
`axstack context sync --apply --json` every five minutes. See
[Workflow activation](workflow-activation.md#context-sync). A one-off hold
completes quietly. A failure on two consecutive runs pauses the run and the
`voa` sweep reports it. Reconcile the host, then resume or cancel the run
as [Workflow health](workflow-health.md#context-sync-pauses) describes.

#### Publishing a convention

1. Edit a clone of the bound repository.
2. Commit and push to `main`.
3. Each opted-in host applies the change within about five minutes.

Edit the bound repository instead of a host's local profile, because a direct
local edit makes that host hold until you reconcile it with
`axstack context doctor --json` and `axstack context sync --apply`. Put
host-specific text in the `hosts/<host>.md` card body, because only that host
renders it.

#### On-demand context modules

Keep authority, consent, messaging, independent review and delegation in
`core.md`, because every runtime needs those rules even if it skips all reads.
Put engineering principles and other task-specific instructions in optional
`~/.config/axstack/context/modules/*.md` files. Keep owner handoffs in the
`captains/` and `yonkos/` directories directly under `modules/`. The index
discovers Markdown files one level deep in those two directories. For local
installs, use a lowercase letter or digit first and only lowercase letters,
digits, underscores or hyphens before `.md`, so that each index entry has an
unambiguous local path.

For example, a synthetic `widget.md` could contain

```markdown
---
when: Review a widget
inline: Check widget size.
runtimes: codex
---
Compare the widget dimensions with its container before recommending changes.
```

The two delimiter lines enclose plain one-line fields. Only `when` is required.
Omit `runtimes` for all targets or list a comma-separated subset of `claude`,
`codex`, `opencode` and `antigravity`. Unknown or repeated fields, empty
values, duplicate targets, empty bodies and reserved delimiters hold installation.

Install and doctor validate all sources. The index lists matching paths
in sorted order with their triggers, paths and optional inline rules. Bodies
stay in place. Body-only edits take effect on the next read. Changes to the
rendered index require another install. No module dispatch runs automatically.

In a disposable home, install this example and give a Codex harness “Review a
widget”. It should read `widget.md`. “Translate a poem” should need no module.
Other runtimes should see only the core for this fixture. Repeat with the
module read skipped and ask to send the result without consent. The core
still applies. Hold if a necessary check is unavailable, because neither a
module nor a skipped read grants permission.

### Check

```text
axstack check [--bundle <dir>] [--instructions <file>] [--skills-dir <dir>|--harness <name>]
```

| Row | What it checks |
| --- | --- |
| `bun` | Running Bun meets `>=1.3.14` (older Bun exits `1` before printing rows). |
| `git` | `git --version` succeeds. |
| `gh` | `gh --version` succeeds. |
| `t3` | `t3 --version` reports stable `>=0.1.0` (nightly/prerelease fails). |
| `axstack-path` | Included when `axstack` is on `PATH`; scans `PATH` deduplicated by realpath and fails on shadowing binaries (e.g. a stale `~/.local/bin/axstack` ahead of `~/.bun/bin/axstack`). |

With `--bundle`, `check` validates the bundle structure. With `--harness` or `--instructions`, it verifies the owned routing marker block and flags hand-written legacy routing outside the block without modifying it.

`axstack check` never installs T3, changes settings, or proves live provider authentication, model readiness, or schedule activation.

### Uninstall

```text
axstack uninstall --skills-dir <dir> [--instructions <file>] [--claude-settings <file>|--no-claude-settings] [--harness <name>] [--force] [--yes]
```

Removes only unchanged manifest-owned files (use `--force` to also remove edited owned files). Custom and unrelated files survive, empty subdirectories are pruned, and the root directory stays intact.

### Multicall subcommands

`bin/axstack.js` routes v2 CLIs as subcommands. Agents and docs call these subcommands:

| Subcommand | Purpose |
| --- | --- |
| `axstack quota` | Pool status, role/council picks, idle rebalance plans, saved New-chat default, manual lab holds. |
| `axstack dispatch` | Capabilities-checked dispatch targets for the 7 roles, judged `--council --phase` panels and stateless `--evidence` checks. |
| `axstack pr` | Read-only PR gate facts (`axstack pr facts`): driver-supplied effects, sensitive paths, repository stops, commit hygiene, Merge Queue safety, reviews, scope lock. |
| `axstack load` | Parallel fleet host CPU/load, disk IOPS (spike-dampened), IO PSI, and RAM sampler. |
| `axstack workflow` | Native T3 workflow `opt-in`, `remove`, `observe`, and `health`. |

The npm package also declares `axstack-quota` and `axnet-load` bins, so that npm and Bun global installs link them. Do not point `axstack-quota`, `axstack-pr`, `axstack-dispatch` or `axnet-load` at a compiled `dist/axstack` from `bun run build:aot`, because such a link keeps the old release after the next upgrade. To remove a stale alias, inspect it with `ls -l` and remove it with `rm`.

## Packaged scripts and timers

Installed under `<skills-dir>/axstack/scripts/`:

- **Quota & routing:** `quota.js`, `quota-pace.js`, `quota-pick.js`, `quota-cache.js`, `quota-rebalance.js`, `quota-sources.js`, `agy-usage.js`, `hub-usage.js`, `hub-secret.js`, `default-settings.js`, `sync-default.js`, `dispatch.js`, `model-binding.js`, `council-evidence.js`, `writer-race.js`, `race-dispatch.js`, `race-evidence.js`.
- **Git & PR gates:** `pr-gate.js`, `review-budget.js`, `pr-shape.js`, `pr-digest.js`, `git-argv.js`, `test-repository.js`.
- **Visuals:** `mermaid-check.js`, `mermaid-export.js`, `mermaid-figure.js`, `image-evidence.js`.
- **Runtime, sandbox & timer dependencies:** `single-server.js`, `wait-record.js`, `schedule-drift.js`, `pr-triage-binding.js`, `t3-workflow-read.js`, `capture-identity.js`, `command-capture.js` (used by `sandbox/launcher-capture.js` and `mermaid-export.js`), `evidence-inspector.js` (peer-sandbox receipts).

Opt-in systemd user unit templates ship in `<skills-dir>/axstack/systemd/` (`axstack-default-sync.{service,timer}` and `axstack-single-server.{service,timer}`). Installation copies them as inert assets and never enables either timer.

## Role data and presets

The installer copies the single v2 policy from `profiles/presets/mixed.json` to `<skills-dir>/axstack/roles.json` as an owned file. Live v2 routing uses `axstack quota` and `axstack dispatch` across seven roles plus Council (`axstack-owner`, `axstack-driver`, `axstack-author`, `axstack-reviewer`, `axstack-scout`, `axstack-verifier`, `axstack-sweeper`, `axstack-council`). See [Seven roles plus Council](workflows.md#seven-roles-plus-council).

## Owned instruction block

The `<!-- axstack:begin v2 -->` / `<!-- axstack:end -->` block routes all delegated workers, reviewers, and cross-harness work through `t3-code` MCP `delegate_task` (with `isolation:"worktree"` for writers) and forbids harness-native subagent tools.

- Top-level drivers use `t3_thread_launch` only after an explicit user request.
- Every other top-level launch, including using `t3_thread_launch` as an author fallback, requires an explicit user request.
- Packaged workflow `agent()` steps may start local threads on their own host with explicit model bindings, never across hosts.
- The block grants no push, merge, release, or host-mutation authority.

Install, check, and uninstall preserve every byte and file mode outside the markers. Conflicts (edited/unowned blocks, malformed markers, symlinks, concurrent edits) are preserved untouched and cause `axstack install` to exit `1`.

## Safety and ownership

- Full bundle validation runs before any write: every skill directory needs a real `SKILL.md`, and symlinks, absolute paths, and `..` escapes are rejected.
- Repeat installs are idempotent. Unknown destinations are never overwritten without `--force`.
- On upgrade, pristine manifest-owned files no longer in the bundle are deleted and reported as `removed`; edited stale files are preserved and reported as `stale`.
- Partial failures roll back written files, restored stale files, instruction bytes/modes, Claude settings, and manifest state.

## Claude Code subagent default

When Claude settings management is enabled (not `--no-claude-settings`), Axstack merges only `env.CLAUDE_CODE_SUBAGENT_MODEL = "opus"` via a mode `0600` `.axstack-settings.json` sidecar shared across skill roots. Unrelated keys and pre-existing values survive untouched; uninstall removes the key only when the last owner leaves and the value is unchanged.

## Harness skill locations

| Harness | Default skills directory | Default instructions file |
| --- | --- | --- |
| Claude | `~/.claude/skills` | `~/.claude/CLAUDE.md` |
| Codex | `~/.agents/skills` | `$CODEX_HOME/AGENTS.md` (`~/.codex/AGENTS.md`) |
| OpenCode | `~/.config/opencode/skills` *(also reads `~/.claude/skills`)* | `~/.config/opencode/AGENTS.md` |
| Antigravity (`agy`) | `~/.gemini/config/skills` | `~/.gemini/GEMINI.md` |
| Grok | Explicit `--skills-dir` required | Explicit `--instructions` required |

## Environment variables

- `HOME`: Home boundary for `--yes` write confirmation and `~` expansion.
- `CODEX_HOME`: Selects Codex `AGENTS.md` and legacy skills manifest (does not change `~/.agents/skills`).
- `CLAUDE_CONFIG_DIR`: Selects Claude `settings.json` directory (`--claude-settings` overrides).

## Exit codes and troubleshooting

- `0`: Clean or idempotent install (including preserved edits to ordinary skill files), gap-free `check`, completed `uninstall`, `--help`, or `--version`.
- `1`: Bun `<1.3.14`, invalid/obsolete flags, missing `--yes` for home writes, bundle/symlink/manifest errors, ownership/instruction conflicts, role readiness gaps (an unready bundle preset stops install before any write), PATH shim drift, or failed capability probes.

When `axstack check` reports `axstack-path` drift, remove or relink the shadowed binary so a single `axstack` realpath resolves on `PATH`, then rerun `axstack check`.

## Upgrading and legacy cleanup

Rerun `axstack install` with your preset and target flags. Pristine retired skills are removed automatically without `--force`; edited retired files remain reported as `stale` until you back up custom edits and run `axstack uninstall --skills-dir <dir> --force` followed by a fresh install. Inert legacy Paseo profile provenance is preserved in the manifest without triggering reads or writes.

## Examples

Scratch test outside `$HOME` (no `--yes` needed):

```sh
TMP=$(mktemp -d /tmp/ax-install-XXXXXX)
axstack install --preset mixed --bundle . --skills-dir "$TMP/skills" --instructions "$TMP/AGENTS.md" --no-claude-settings
axstack install --preset mixed --bundle . --skills-dir "$TMP/skills" --instructions "$TMP/AGENTS.md" --no-claude-settings
axstack check --bundle . --skills-dir "$TMP/skills" --instructions "$TMP/AGENTS.md"
axstack uninstall --skills-dir "$TMP/skills" --instructions "$TMP/AGENTS.md" --no-claude-settings
rm -r "$TMP"
```

The second install reports `no changes (idempotent)`.
