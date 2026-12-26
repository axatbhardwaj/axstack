# Native T3 workflow activation

Axstack ships native T3 workflow sources and bundles in the npm package (`skills/axstack/workflows/`). Installing, upgrading, or uninstalling skills never activates workflows. Use [Workflow health](workflow-health.md) to monitor opted-in hosts.

## Activate on one host

1. Run the latest stable T3 Code with matching CLI and server versions and workflows enabled in T3 settings.
2. Create a private JSON binding file outside the repository with mode `0600` (`{}` for `axstack-load-probe`). Store credentials in separate private files.
3. Opt in on that host with the private binding.

```sh
axstack workflow opt-in --name axstack-load-probe --binding /absolute/private/probe.json --yes
```

Opt-in copies the versioned bundle to `~/.t3/workflows/<name>-v<version>.mjs`, records digests in `~/.t3/.axstack-workflows.json` (mode `0600`), and verifies registration (`axstack-load-probe@1 registered` or `unchanged`). Keep the binding path and bytes stable for the lifetime of that version.

## Nightly PR triage

Prepare a mode-`0600` private binding outside the repository and T3 base:

```json
{
  "bun": "/absolute/path/to/bun",
  "skillsDirectory": "/absolute/path/to/installed/skills/axstack",
  "project": "T3_PROJECT_ID",
  "registryTokenFile": "/absolute/private/workflow-read.token",
  "repositories": ["OWNER/REPO"]
}
```

- `registryTokenFile` (mode `0600`) holds a T3 token scoped to `orchestration:read` for local registry and binding readback.
- The server's `gh` login determines which author's open PRs are reported. The report checks the installed `axstack-sweeper` role and uses a separate read-only classification binding. It prefers Helium medium and falls back to Neon medium only with current Google quota in the local cache.
- Scheduled workflow bindings read native Google quota directly from T3's published `<t3Base>/caches/<instanceId>.json` file (read-only, zero writes to `quota.json`) and accept nested `usageLimits.checkedAt` readings up to 390 seconds old, because T3 refreshes that file on a five-minute cadence without CLI probes. Keep the server’s quota cache recent for hub pools (90-second fresh limit); the optional `axstack-default-sync.timer` runs `sync-default --apply` every five minutes, refreshing hub telemetry and syncing the global `defaultModelSelection` when the paced owner target changes. Manual holds still apply in `$XDG_CACHE_HOME/axstack/quota.json` (default `~/.cache/axstack/quota.json`).
- Partial nights pause before dispatch. Inspect the `collect-facts` step for repository coverage and observed PRs. Verify any uncertain ranking or effective binding mismatch before trusting the report, because an incomplete list can hide work.

```sh
axstack workflow opt-in --name axstack-pr-triage --binding /absolute/private/pr-triage.json --yes
axstack workflow observe --base-dir "$HOME/.t3" --registry-token-file /absolute/private/workflow-read.token
```

Expect `axstack-pr-triage@2 registered` and the `axstack-pr-triage/daily:02:00:all` trigger in the observation. Bind it in [Workflow health](workflow-health.md#trigger-bindings). Keep the first three eligible nights as a report-only trial. To deactivate, drain or cancel active runs (`t3 workflow list --json`) and run `axstack workflow remove --name axstack-pr-triage --version 2 --yes`.

## Dependabot merge

Prepare a mode-`0600` binding:

```json
{
  "project": "/absolute/canonical/t3-project",
  "worktreeRoot": "/absolute/private/worktrees",
  "roles": "/absolute/installed/skills/axstack/roles.json",
  "registryTokenFile": "/absolute/private/t3-reader-token",
  "bun": "/absolute/bin/bun",
  "t3": "/absolute/bin/t3"
}
```

Use a canonical T3 project path, a mode-`0700` worktree root, and an `orchestration:read` token file (mode `0600`). `axstack-dependabot-merge@12` binds the installed `axstack-owner` role; the first three distinct eligible heads are report-only.

```sh
axstack workflow opt-in --name axstack-dependabot-merge --binding /absolute/private/dependabot-v8.json --yes
```

An unresolved guard or pending CI pauses the run. Before a head is claimed, cancel the run to let the next slot collect fresh facts; after a claim, reconcile via `t3 workflow show <run-id>` and verify any remaining checkout in `worktreeRoot` is clean and unused before running `git worktree remove` without force.

## Fleet cleanup

The mode-`0600` binding supplies `mode` (`shadow` or `active`), local `project` path and `projectId`, absolute paths for `bun`, `t3`, `git`, `ssh`, installed `roles` (`axstack-owner` seat), `registryTokenFile`, `receipt`, and `hosts` keyed by `io`, `iobook`, `iobox`, `iosatellite`, and `axat-vps` (each with `base`, `t3`, and `projects` listing `id`, `path`, and `repository`).

- Replay in `shadow` mode in an isolated T3 base before any live cutover; shadow runs create no claims or agent threads.
- Active cleanup turns run only after positive five-host inventory, exclusive operation claims, effective binding readback, and clean/pushed worktree checks. Unknown coverage pauses or emits a report-only hold instead of mutating threads.
- Keep one active owner: disable any predecessor schedule and read back its disabled state before opting in with `mode: "active"`, and bind `axstack-fleet-cleanup@12` in [Workflow health](workflow-health.md#trigger-bindings).

## Context sync

`axstack-context-sync@1` runs the installed `axstack context sync --apply --json`
on its own host every five minutes. Its mode-`0600` binding names absolute
paths for `bun`, the installed `axstack` entry (`bin/axstack-entry.js`) and
the `orchestration:read` `registryTokenFile` that opt-in uses to confirm
registration.

- Bind the context repository first with `axstack bind --context <owner/name> --apply`.
- `applied` and `unchanged` complete quietly and clear any stored failure.
- A hold, timeout, unexpected exit or non-JSON result first completes and
  records one failure, because a transient network failure usually clears
  by the next run.
- A second consecutive failure pauses the run with a fixed message whatever
  its gaps. A missing, invalid or changed binding pauses at once.
- A tick ends natively `skipped` while an earlier run is running, waiting or
  paused, so that one paused run stands as the alert instead of a pause
  every five minutes. Skips leave the stored failure untouched.
- The active check queries each of those statuses separately, because an
  unfiltered run list holds only the newest 500 runs.
- A run resumed while a tick is between its active check and its sync can
  sync at the same time. The CLI writer lock serializes their writes.
- The workflow wakes no agent. The `voa` sweep reports the paused run as a
  `pausedRuns` failure through [Workflow health](workflow-health.md#context-sync-pauses).
- The workflow never writes to the bound GitHub repository, never overwrites
  local edits and never runs `recover`, `restore`, `install` or `bind`.
  The CLI transactionally updates unmodified local sources and rendered
  instructions.
- Run results keep only the status, revision and gap count. Run `axstack context doctor --json` and `axstack context sync --json`
  on that host for details.

```sh
axstack workflow opt-in --name axstack-context-sync --binding /absolute/private/context-sync.json --yes
```

Expect `axstack-context-sync@1 registered` and bind its trigger in
[Workflow health](workflow-health.md#trigger-bindings).

## Watch backstops

`axstack-watch-backstops@2` accepts `io`, `iobook`, `iobox`,
`iosatellite` and `axat-vps`. Its mode-`0600` binding names the local
`host` and absolute paths for `bun`, `t3`, `registryTokenFile`,
`ownersDirectory`, `skillsDirectory` (installed `skills/axstack`) and
`stateDir` (the local Axstack state directory).

- Opt in to v2 after v1 ends, because
  the two versions share an exclusive owner lease.
- Name the owner receipt `<ownersDirectory>/<sha256(ownerId)>.json`.
  The receipt may list delegated `children` and `prs` with `repo`,
  `numbers` and `watermark`. Native T3 lineage and run evidence verify
  each child before the workflow reads its Wait v2 and handoff records.
- Read the payload in `wake-slot-<n>` via `t3 workflow show <run> --json`.
  The wake carries screen and card keys and that step reference. Treat
  the payload as data. A bounce wakes its child while the hold and
  owner stay current. Unreadable children and open sibling work defer
  cards. Hourly PR backstops skip when every PR fact passes.
- Start the owner with `shadow: true` to record proposed wakes with
  zero sends. The workflow leaves consent decisions with the owner.

## Release reinstall binding

On `axat-vps`, prepare a mode-`0600` binding outside the repository and T3 base:

| Key | Value |
| --- | --- |
| `hosts` | Map of `io`, `iobook`, `iobox`, `iosatellite`, `axat-vps` → `xzat@io`, `iobook`, `xzat@iobox`, `xzat@iosatellite`, `local`. |
| `localHostname` | Short hostname of `axat-vps`. |
| `reinstallScript`, `reinstallDigest` | Canonical path and exact SHA-256 of the owner-controlled reinstall script run over SSH on the four remote hosts. |
| `globalBun` | Absolute VPS Bun binary used for the global package install. |
| `project`, `bun`, `t3`, `roles`, `registryTokenFile` | Absolute paths for local failure-agent seat resolution and readback. |
| `pollSeconds` | Seconds between tarball availability polls (use `10` on VPS). |

```sh
axstack workflow opt-in --name axstack-release-reinstall --binding /absolute/private/release-reinstall.json --yes
```

Verify `axstack-release-reinstall@14` in the native registry, then run authorized releases per [Release reinstall](host-operations.md#release-reinstall).

## Roll forward or back

Changing a shipped bundle requires bumping its version in `skills/axstack/workflows/catalog.json`, rebuilding from `skills/axstack/workflows/` with the minimum supported Bun and pinning its SHA-256 under `name@version` in `bundle-digests.json`. Verify byte parity by comparing a fresh rebuild with the committed bundle using `cmp`, then check its SHA-256 against the pinned digest:

```sh
cd skills/axstack/workflows
bun build entries/axstack-load-probe.mjs --target=node --format=esm \
  | cmp - bundles/axstack-load-probe-v1.mjs \
  && test "$(sha256sum bundles/axstack-load-probe-v1.mjs | cut -d' ' -f1)" = \
    "$(bun -e 'console.log((await Bun.file("bundle-digests.json").json())["axstack-load-probe@1"])')"
```

New opt-ins install side by side; T3 starts new runs on the newest version while existing runs finish on their version. Drain or cancel active runs (`t3 workflow show <run-id>`, `t3 workflow cancel <run-id>`), then remove an unused version:

```sh
axstack workflow remove --name axstack-load-probe --version 1 --yes
```

Remove a newer version to roll back while its predecessor remains installed. If an interrupted operation leaves an empty `~/.t3/.axstack-workflows.json.lock` directory after the process has exited, remove it before retrying.
