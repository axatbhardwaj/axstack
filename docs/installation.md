# Installation

Linux is the only supported host OS.

Axstack's Bun CLI installs owned chat skills plus one selected role snapshot and
checks host capabilities. T3 Code is the only supported active runtime.
Installation activates no workflows. The CLI leaves agent dispatch and T3
settings to T3.

Requirements: Bun >=1.3.14, Git, `gh`, and a running
T3 Code stable `0.1.0` or newer. The driver is a T3 thread
with the `t3-code` MCP. See the [T3 runtime boundary](../skills/axstack/references/t3-runtime.md).
Axstack has no runtime package dependencies. Filesystem access uses Bun-backed
`node:fs` and `node:fs/promises`. Vendored anatomy code runs with Bun;
installation has no tool network or Git step and adds no Node.js runtime requirement.

For project setup, remote access, and provider runtimes, see
[Host operations](host-operations.md).

## Commands

`axstack --help` (alias `axstack -h`) prints usage; `axstack --version`
(alias `axstack -V`) prints the package version. An empty invocation prints help.
`--help` or `-h` also works after a command. `--profile` is obsolete and rejected;
use `--preset` to select role data.

### Install

```text
axstack install --preset <mixed|codex-only|claude-only> --bundle <dir> --skills-dir <dir> [--tools-dir <dir>] [--instructions <file>] [--claude-settings <file>|--no-claude-settings] [--harness <name>] [--force] [--yes]
```

- `--preset` is required. `codex` and `claude` are aliases for the canonical
  `codex-only` and `claude-only` names. Axstack never infers a preset from the
  harness, available tools, provider credentials, subscriptions, or quota.
- `--bundle` defaults to the package root and contains `skills/` plus
  `profiles/presets/*.json`.
- `--skills-dir` is required unless a verified harness default resolves it.
  Codex defaults to the shared `~/.agents/skills` root; an explicit override
  remains authoritative and disables automatic legacy Codex-root retirement.
- `--tools-dir` defaults to `~/.axstack/tools`. It must not overlap a skills
  root or pass through a symlink. Home writes require `--yes`, including the
  default tools directory.
- `--instructions` selects the instruction file that receives Axstack's owned
  marker block. `--harness claude` defaults to `~/.claude/CLAUDE.md`;
  `--harness codex` defaults to `$CODEX_HOME/AGENTS.md` or `~/.codex/AGENTS.md`;
  `--harness opencode` defaults to `~/.config/opencode/AGENTS.md`;
  `--harness antigravity` defaults to `~/.gemini/GEMINI.md`.
- `--harness` may resolve the documented `claude`, `codex`, `opencode`, or
  `antigravity` skill directory. Grok remains explicit-path only. OpenCode also
  reads `~/.claude/skills`, so its own directory is only needed for the owned
  routing block; Antigravity (IDE and `agy` CLI) reads `~/.gemini/config/skills`
  only.

For a default Codex install, Axstack first installs and verifies the canonical
`~/.agents/skills` copy. It then retires only unchanged files owned by the
legacy `$CODEX_HOME/skills/.axstack-manifest.json`. Modified, missing, unowned,
or symlinked content is preserved or refused and reported; an instruction
conflict preserves the complete legacy install. An unchanged owned Codex
`AGENTS.md` binding is transferred to the canonical manifest without changing
the instruction bytes. Other harness ownership, settings, and inert profile
provenance remain untouched. Repeated installs verify the same canonical
preset and converge without duplicate skill entries.

If retirement leaves only the legacy manifest's Claude-settings ownership,
first confirm its `files` map is empty and it has no instruction or profile
conflict. Then finish that owner with
`axstack uninstall --skills-dir "${CODEX_HOME:-$HOME/.codex}/skills" --yes`;
the settings sidecar preserves the value while any other install still owns it.

- `--claude-settings` and `--no-claude-settings` control the existing Claude
  Code subagent-default transaction. They do not configure T3 roles.
- Install with `--force` can replace edited owned assets and take ownership of
  unknown files at bundle destinations. Other unrelated paths stay untouched.
- `--yes` confirms writes under the user's home directory. Tests use temporary
  homes and fixtures only.

Diagram-led explanations default to prose and native Mermaid fences in chat.
Non-diagram layouts default to checked inline T3 pages.
Use Anatomy only on an explicit
isometric or physical-object figure request. The driver authors ordinary inline
HTML and chat Mermaid, with an optional specialist author. Anatomy keeps
delegated authorship. Every visual receives independent review through the
selected preset's explanation reviewer.
Repeat installs leave unchanged files untouched. Legacy tool copies are
released by ownership on upgrade and uninstall; retained copies report why.

## Packaged scripts

Run these with Bun from the installed `<skills-dir>/axstack/scripts/` directory:
`resolve-models.js` (model IDs), `pr-digest.js` (PR discovery), and
`archive-evidence.js` (evidence archive).
`single-server.js [--base-dir <dir>] [--proc-root <dir>] [--grace-seconds N] [--dry-run]` removes
duplicate `t3 serve` process trees while keeping the ownership-lock holder,
otherwise the recorded runtime pid.
The opt-in systemd user unit files ship in `axstack/systemd/`;
installation copies them as assets and never enables the timer.
See [Single T3 server](host-operations.md#single-t3-server) for activation.

## Role presets

The selected bundle input is one of:

```text
profiles/presets/mixed.json
profiles/presets/codex-only.json
profiles/presets/claude-only.json
```

Each has exactly `{ "version": 1, "roles": [...] }` and lists all role IDs
for that preset. The mixed Scout Sol high seat replaces the Luna role ID used in
the single-provider presets. Installation writes `<skills-dir>/axstack/roles.json` as
`{ "version": 1, "preset": "<selected preset>", "roles": [...] }` and records
its ownership hash like every other installed skill asset. There is no second
role store and no T3 configuration merge.

### Check

```text
axstack check [--bundle <dir>] [--instructions <file>] [--skills-dir <dir>|--harness <name>]
```

The capability report has four rows; `gh stack` is required only for preexisting
legacy native-stack operations, which probe `gh stack --help` separately:

| Row | What it checks |
| --- | --- |
| `bun` | The `bun` row reports the already-validated running version, because Bun below 1.3.14 exits 1 before any row is printed. |
| `git` | `git --version` succeeds. |
| `gh` | `gh --version` succeeds. |
| `t3` | `t3 --version` succeeds and reports a stable release >=0.1.0; nightly and other prerelease builds fail. |

For an old, nightly, prerelease or malformed T3 version, install or update T3 Code
from its stable channel, ensure the stable `t3` executable is on PATH, and rerun
`axstack check`. Check only probes capabilities; it never installs T3 or changes
its update channel or settings.

`--bundle` additionally validates the bundle and reports its skill-file count
and preset names; it does not compare every installed skill's bytes.
MCP readiness is a separate driver preflight: save `orchestrator_capabilities`
inside a T3 thread and follow its advertised schema.
With an instruction target, it separately reports whether the marker block is
owned, missing, unowned, edited, or bound to a different path. Hand-written
legacy routing outside the owned block is reported for manual migration and
preserved byte for byte.

Check does not prove MCP readiness, provider/model availability, schedule
activation, or mobile delivery. Effective permission, skill reload, task
execution, and end-to-end compatibility also require their own runtime receipts.

### Uninstall

```text
axstack uninstall --skills-dir <dir> [--instructions <file>] [--claude-settings <file>|--no-claude-settings] [--harness <name>] [--force] [--yes]
```

By default, uninstall removes only unchanged Axstack-owned files whose current
bytes match the manifest. Uninstall with `--force` can remove edited owned files.
Custom, unknown, and unrelated files survive. Directories
are pruned only when empty, and the target root is never removed.

Legacy tool release drops only this skills root's ownership. It removes an
unchanged real copy only at its recorded SHA with no other owners and no
tracked, untracked or ignored edits. Otherwise it reports why the copy stays.
Edited or unowned legacy records stay intact; failed manifest writes restore owners.

## Environment variables

- `HOME` defines the absolute home boundary used for write confirmation and
  default paths; tilde expansion requires a known absolute home.
- `CODEX_HOME` selects the Codex configuration directory containing `AGENTS.md`
  and the legacy skills manifest; it does not change the shared skill default.
- `CLAUDE_CONFIG_DIR` selects the directory containing `settings.json` for
  Claude settings management; `--claude-settings` overrides that file.

## Exit codes and troubleshooting

The setup CLI uses exit 0 for successful commands and exit 1 for failures.
For every command (install, check, uninstall, help and version), Bun below
1.3.14 exits 1 before argument parsing or any capability report.

- Install exits 1 for argument or validation errors: an unknown command or flag,
  missing flag value, obsolete `--profile` or `--tools-dir`, conflicting Claude settings flags,
  Bun below the floor, missing or invalid preset, unresolved skills target,
  malformed bundle or manifest, unsafe path or
  symlink, overlapping roots, or a refused home write without `--yes`.
- Install exits 1 for ownership or transaction failures: an unknown destination
  without `--force`, conflicting instruction-path binding, Claude settings/sidecar conflict,
  concurrent edit, filesystem failure, or failed recovery.
- Install exits 1 for an instruction conflict that was preserved. Resolve the
  reported block conflict manually before retrying.
- Install exits 1 if the selected roles are not ready, including preserved edited
  role data or unsupported role bindings. Inspect the reported readiness gaps.
- Install exits 1 for a legacy retirement failure after a canonical Codex install;
  that canonical install can already be complete. Preserve the reported assets
  and resolve the retirement error before retrying.
- Check exits 1 for any reported gap: a failed capability row,
  non-owned instruction binding, or legacy routing outside the
  owned block. Check exits 1 for argument, bundle-validation, and filesystem errors.
- Uninstall exits 1 for argument, validation, ownership-binding, home-confirmation,
  or transaction errors; preserved user edits are reported without failing.

Install exits 0 for a clean or idempotent result, preserved edits to ordinary
owned skills. Check exits 0 when there are no gaps.
Uninstall exits 0 on completion, including preserved user edits and retained
legacy tool copies. Help and version exit 0 when the Bun floor is met.

Start with the reported path and reason. Choose an explicit skills path
when a default cannot resolve. Use `--yes` only for intended home writes, and
`--force` only after deciding to replace the specific asset. Back up edited files
before changing ownership. An incomplete rollback reports manual recovery needs;
repair those before retrying. If `check` is green but a role cannot run, perform
its T3 capability, authentication, model, effort and permission preflight.

## Owned instruction block

The deterministic `<!-- axstack:begin v1 -->` / `<!-- axstack:end -->` block
contains the target-derived Axstack entry path and model-free routing prose. It
also routes every subagent, delegated worker, reviewer, and cross-harness dispatch
through the `t3-code` MCP. It forbids harness-native subagent tools. The current
T3 thread is the driver. Use async `delegate_task` for every delegated role, including authors with
`isolation:"worktree"` in their own SHA-pinned worktrees.
Top-level drivers use `t3_thread_launch` only after an explicit user request.
A Coordinator uses `t3_thread_launch` only for one Stream Driver per stream or its
rotation successor, on its host or a linked worker, each on an explicit user grant.
Cross-host `t3_thread_launch` is only one intake hand-off or one Coordinator stream
placement, never remote workers, subagents or failure replacements.
Preserve existing accepted authorization within its exact scope.
A packaged workflow's `agent()` step can start a thread on its own host for
its own run with explicit model binding. Drivers can start packaged workflow
runs. Workflows must not launch threads across hosts.
Every other top-level launch, including an author fallback, requires an explicit user request.
Use `t3_thread_launch` as a rare author fallback only when worktree isolation
is unavailable and after an explicit user request, and record each use in the
run record. The standing block
authorizes delegated writers and worktrees within approved scope;
it grants no blanket top-level launch permission;
it grants no push, merge, release, or host mutation.
The [runtime reference](../skills/axstack/references/t3-runtime.md) owns the dispatch
and receipt protocol.

Create, update, repeated install, check, and uninstall preserve every byte and
the file mode outside the markers. The manifest binds the canonical instruction
path and exact block hash while retaining older file/profile hash semantics.
Uninstall removes only an unchanged owned block plus the recorded separator;
the instruction file itself remains. Edited or unowned blocks, malformed or
duplicate markers, symlinks, concurrent edits, and legacy Haoshoku routing text
are preserved or refused with an explicit report. Combined failures roll back
skills, instruction bytes and modes, Claude settings, and manifest state; any
failed recovery is reported as incomplete.

`axstack install` exits with status 1 when the selected instruction block is in
conflict and was preserved, so scripts can detect that routing was not
installed. A clean or idempotent install exits 0; preserved edits to ordinary
owned skill files keep their existing non-failing install semantics.

## Safety and ownership behavior

The complete bundle is validated before writes:

- every skill directory contains a real `SKILL.md`;
- bundle and destination symlink/escape checks pass;
- each preset is a real JSON file with version 1, a non-empty `roles` array,
  the filename's selected identity supplied by the caller, and the same role-ID
  set as its peers (except for the mixed Scout counterpart and mixed-only Opus/Neon seats);
- every role has valid preserved fields; in each single-provider preset, the
  unavailable adviser and round-2 seat explicitly permit `model: null`;
- no preset carries the retired `axstack-research-x` or
  `axstack-arena-candidate-grok` seat;
- obsolete runtime configuration flags fail before mutation with migration
  guidance.

Reinstalls are idempotent. Unknown files are never silently overwritten or
adopted. Edited owned files keep their previous ownership baseline unless
`--force` explicitly replaces them. Owned files the bundle no longer ships
are stale: a pristine stale copy (on-disk bytes still match the manifest
hash) is deleted, dropped from the written manifest, and reported as
`removed`; an edited or already-missing stale copy is left alone, keeps its
manifest hash, and stays reported as `stale`. Only manifest-owned paths are
ever deleted, through the same ownership-hash guard uninstall uses. The stale
plan is validated read-only before any write, and each deletion re-checks
its target through that guard immediately before removal, so a copy edited
during the run is preserved rather than deleted. Partial failures restore overwritten files, restore removed stale
files with their prior bytes and mode,
remove files created by that run, restore Claude settings/sidecar state, and
leave the prior manifest intact. An incomplete rollback reports exact manual
recovery needs.

Manifest validation covers version, owned file shape, safe relative paths, and
symlink rejection. The role snapshot is ordinary owned data. Invalid or edited
destination roles are preserved and reported rather than treated as permission
to rewrite them.

## Role behavior after installation

The runtime reads `roles.json` from the installed shared root `skills/axstack/`.
A new run records the selected preset plus all role IDs. Class rows resolve
at run start; each role snapshot records class, exact ID, source, and time.
An active run and resume reuse that snapshot after a later preset install unless
the user explicitly changes it and accepts the resulting evidence invalidation.

The `claude-only` preset assigns `axstack-auditor`,
`axstack-research-requirements`, `axstack-research-code`, `axstack-research-web`,
`axstack-explore-execution` to the Claude Sonnet class at medium effort. `mixed`
keeps the auditor and `axstack-explore-execution` on the Sonnet class at high
effort; the mixed auditor resolves the class without an exact pin. Mixed
`axstack-research-requirements`, `axstack-research-code` and `axstack-research-web`
pin Antigravity `claude-sonnet-5-5` high and `axstack-explainer` pins Antigravity
`claude-opus-5-5` medium, each in `full-access` mode with `failover: "claude"`.
These are the Wave 2 bindings; their quota failover stays dormant, as described below.
In `mixed`, each Scout facet starts with `axstack-explore-codebase` (Sonnet high),
and the driver adds its second seat `axstack-explore-codebase-terra` (Sol high)
only for a doubtful answer-changing claim, because a second reading pays off on a
doubtful claim. Both are class-resolved from saved T3 capabilities. `codex-only`
starts each facet with `axstack-explore-codebase` (Sol high) and adds
`axstack-explore-codebase-luna` (Luna xhigh) as a same-family second seat on the
same condition. `claude-only` keeps only the
Haiku medium seat pinned to `claude-haiku-5-5`; its Luna role has an explicit
null model. An unavailable or rejected required seat holds Scout without substitution.
The `-sol` research-code, explore-execution and auditor seats use Sol high
in `mixed` and `codex-only`.
Their role IDs remain unchanged. `claude-only` records intentional absences.
A dispatched second seat runs independently on one brief, so that one reading
cannot anchor the other. The driver reconciles the findings per claim.
The canonical rule is [Research and Scout readers](../skills/axstack/references/role-roster.md#research-and-scout-readers).

The mixed checker uses the Claude Sonnet class at low effort, resolved from
saved capabilities. Mixed Neon seats (`axstack-advisor-neon`, `axstack-arena-judge-neon`,
`axstack-arena-candidate-neon`, `axstack-research-web-neon`,
`axstack-research-code-neon`, `axstack-explore-codebase-neon`, and their `-high`
variants) bind the exact Antigravity
`gemini-4-neon` model with `thought_level` `medium` or `high`, alongside the
mixed Opus author (`claude-opus-5-5`, medium), planner and arena candidate (`claude-opus-5-5`, high).
Single-provider presets configure the checker and never ship the mixed-only
Opus or Neon seats. Their
unavailable adviser and round-2 seat remain explicit same-provider
`model: null` roles, which do not make installation unready;
Align and Spec still hold until both Codex and Claude advisers can return independent
receipts. Every brainstorm runs a light arena across configured families.
Use judges only for Rung 2 hard-to-reverse choices: mixed runs one panel that needs Fable,
Astra and Neon, so that the driver sees three independent readings; elsewhere
round 1 needs escalation Fable and holds without it, because those presets keep two rounds; round 2, if invoked,
needs Neon and Astra; a required seat that is unavailable
holds that round.
In released Wave 1 (v0.92.0), every Claude seat stays on `claudeAgent` and the production
quota-signature list is empty, so every quota failure holds without failover.
Wave 2 (v0.93.0) ships in this source, and its rollout applies only after live checks pass and iobox completes
Antigravity sign-in: the three mixed Research roles and the explainer then move to
Antigravity Claude, with one-hop failover to `claudeAgent` on recognized quota exhaustion only.
Wave 2 keeps the production quota-signature list (`QUOTA_SIGNATURES` in `dispatch-plan.js`)
empty, so automated failover stays dormant and every quota failure holds until a follow-up
code change adds a signature verified from a real quota readback ([#786](https://github.com/axatbhardwaj/axstack/issues/786)).
Auth, timeout and refusal failures still hold.
Sign the iobox agent host in to Antigravity before rolling out Wave 2; an unsigned host holds
those four seats. The current chat drives on whatever model runs it; no preset carries a
current-chat driver role. Mixed also installs `axstack-stream-driver` and
`axstack-stream-driver-medium`: Tier-1 Stream Drivers bind `claudeAgent` with
`claude-opus-5-5` at high or medium, launched only by a Coordinator
([Coordinator tiers](concepts.md#coordinator-tiers)). Every other missing, invalid, unsupported, or unavailable role value holds only
the affected work. Run helper examples below from trusted cwd `/`, resolving
`<installed-axstack>` in the installed skill tree. Model resolution
reads the saved T3 capabilities catalog below; missing or malformed catalogs hold.

```text
bun --no-env-file <installed-axstack>/scripts/resolve-models.js --provider <codex|claude|grok|antigravity> --capabilities <saved-json> <--class <class>|--model <id|null>> --effort <level> [--exclude <id>]
```

`--class` resolves a class; `--model` selects an exact ID or an explicitly
configured null role. `--exclude` can repeat to omit recorded IDs; it grants
no substitute-model authority. The resolver prints a JSON binding on exit 0
and reports a resolution hold on exit 1.

A preset model is used as given; class rows resolve to the newest
matching catalog ID. Resume retains the recorded snapshot without re-resolution.
Rejection, timeout, quota, and auth failures hold;
no subscription inference, quota routing, or alternative-model retry applies.
Follow [Provider bindings](../skills/axstack/references/t3-runtime.md#preflight-and-binding)
for fixed provider instances and usage-limit holds.

`modeId` and similar permission fields remain conservative declared intent.
They do not prove effective T3 `runtimeMode`, sandboxing, or permission parity.
Requested provider/model/effort, input acceptance, effective session settings,
and completed behavior are separate evidence classes. Follow the runtime
reference for provider option IDs and configuration read-back.

## Packaged driver helpers

These Bun scripts support the driver; they do not create a workflow runtime.
The [T3 runtime reference](../skills/axstack/references/t3-runtime.md)
owns model/account authority; [Cleanup](../skills/axstack-cleanup/SKILL.md)
owns evidence retirement authority.

### PR digest

```text
bun --no-env-file <installed-axstack>/scripts/pr-digest.js --repo <owner/name> --prs <1,2> --watermark <private-json>
bun --no-env-file <installed-axstack>/scripts/pr-digest.js --input <saved-graphql-json> --watermark <private-json>
```

Use `--repo` and `--prs` for live GitHub reads, or `--input` for a saved response.
`--watermark` reads the prior per-repository JSON; a missing file starts an empty
baseline. The digest uses exit 0 for unchanged data, exit 10 for deltas with a
printed new watermark, and exit 2 for incomplete reads or invalid input.
It never writes the watermark; save only the printed watermark after disposition.
An incomplete read leaves readiness unknown.

### Evidence archive

```text
bun --no-env-file <installed-axstack>/scripts/archive-evidence.js --source-root <absolute-dir> --archive-root <absolute-private-dir> --repo <owner/name> <--pr <number>|--run <id> --task <id>> --head <full-sha> --dispatch <id> --file <relative-path> [--file <relative-path>] [--operation <archive|retire>] [--manifest-hash <sha256>]
```

Choose either `--pr` or both `--run` and `--task`; `--file` repeats for each exact
evidence path. `--head` is a full lowercase commit SHA. The absolute source and
archive roots must be disjoint, real paths; the archive uses private 0700
directories and 0600 files. The default `--operation archive` writes, verifies,
and reports a content-addressed receipt. `--operation retire` requires the exact
`--manifest-hash` from that verified receipt, verifies the source Git HEAD and
classifies its dirt, then removes only matching untracked evidence files.
The helper uses exit 0 for verified completion and exit 1 for invalid input or
failed verification/mutation. Partial retirement reports the removed and pending
paths; preserve the verified archive and reconcile before retrying.

## Claude Code subagent default

The preserved Claude-settings feature manages only
`env.CLAUDE_CODE_SUBAGENT_MODEL = "opus"` when its existing ownership and
availability conditions allow. It does not change the main conversation,
select an Axstack role, force built-in agents, or configure T3.

Axstack merges that one key and preserves all unrelated settings and environment
values. A pre-existing value is preserved and never adopted. Missing Claude,
`--no-claude-settings`, or an unconfirmed home write produces a documented skip.
New settings and ownership files use mode `0600`; existing modes survive.
Malformed JSON, symlinks, or a conflicting saved path fail before mutation.

Ownership remains per key and shared across skill roots through the existing
`.axstack-settings.json` sidecar. A later installation can join ownership
without rewriting the value. Uninstall drops one root and removes the key only
when the last owner leaves and the value remains unchanged. A user edit always
survives.

## Harness skill locations

| Harness | Default directory | Status |
| --- | --- | --- |
| Claude | `~/.claude/skills` | documented upstream |
| Codex | `~/.agents/skills` | documented upstream |
| OpenCode | `~/.config/opencode/skills` | documented upstream |
| Antigravity IDE / `agy` CLI | `~/.gemini/config/skills` | documented upstream |
| Grok | explicit `--skills-dir` only | auto-discovery unverified |

Prefer explicit paths and current upstream CLI guidance. Installing files does
not prove that a running harness reloaded them.

## Runtime preflight

Installation creates no production schedule. Use [Host operations](host-operations.md#runtime-preflight-and-schedules)
for activation and live checks; [Chat-run PR watch](workflows.md#chat-run-pr-watch)
owns watch authority and stop conditions.

## Upgrading and legacy cleanup

Run the ordinary install command again with the chosen preset. An ordinary
upgrade removes pristine retired skill copies without `--force`, drops their
manifest entries, and reports them as removed. Edited or already-missing
retired copies retain their recorded stale entries. Custom and unknown assets
remain preserved unless an explicit force install adopts a bundle destination.
Installation rewrites `roles.json` as one owned snapshot; roles absent from the
selected preset leave that snapshot when the destination is safe to update.
Edited role data is preserved and reported as not ready rather than silently
rewritten.

To deliberately discard edited retired copies, back up other edited owned assets,
run `axstack uninstall --skills-dir <dir> --force` for the chosen skills root,
then reinstall with the ordinary install command. Force uninstall also removes
other edited owned assets in that root.

Inert legacy Paseo profile provenance never authorizes configuration
reads or writes, path-binding refusal, readiness checks, uninstall mutation,
runtime fallback, or timer cleanup. Preserve those manifest records for audit.
Full ownership transfer follows the [T3 runtime contract](../skills/axstack/references/t3-runtime.md)
and requires explicit recipient acceptance.

## Examples

```sh
axstack install --preset mixed --bundle ./bundle --skills-dir /tmp/ax-skills --tools-dir /tmp/ax-tools --instructions /tmp/AGENTS.md
axstack install --preset mixed --bundle ./bundle --skills-dir /tmp/ax-skills --tools-dir /tmp/ax-tools --instructions /tmp/AGENTS.md
axstack check --bundle ./bundle --skills-dir /tmp/ax-skills --instructions /tmp/AGENTS.md
axstack uninstall --skills-dir /tmp/ax-skills --instructions /tmp/AGENTS.md
```

The second install should report no changes. These scratch examples do not
activate T3 threads or schedules.
