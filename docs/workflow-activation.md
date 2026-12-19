# Native T3 workflow activation

Axstack ships native T3 workflow sources and bundles in the npm package (`skills/axstack/workflows/`). Installing, upgrading, or uninstalling skills never activates workflows. Use [Workflow health](workflow-health.md) to monitor opted-in hosts.

## Activate on one host

1. Run T3 Code `>=0.1.12` (CLI and server versions matching) with workflows enabled in T3 settings.
2. Create a private JSON binding file outside the repository with mode `0600` (`{}` for `axstack-load-probe`). Store credentials in separate private files.
3. Run conformance on that host and opt in using its private receipt (a T3 version change, different environment, or failed receipt holds opt-in until conformance passes again):

```sh
axstack workflow refresh-conformance --binding /absolute/private/conformance.json --out /absolute/private/receipt.json
axstack workflow opt-in --name axstack-load-probe --binding /absolute/private/probe.json --conformance /absolute/private/receipt.json --yes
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
- Keep the server’s quota cache recent, because nightly reports never probe Google. Each Google observation must be at most 390 seconds old (five minutes between syncs plus 90 seconds of cache reuse). A recent cache fetch alone is insufficient. The optional `axstack-default-sync.timer` can refresh the cache. Changing live defaults is unnecessary. Manual holds still apply in `$XDG_CACHE_HOME/axstack/quota.json` (default `~/.cache/axstack/quota.json`).
- Partial nights pause before dispatch. Inspect the `collect-facts` step for repository coverage and observed PRs. Verify any uncertain ranking or effective binding mismatch before trusting the report, because an incomplete list can hide work.

```sh
axstack workflow opt-in --name axstack-pr-triage --binding /absolute/private/pr-triage.json --conformance /absolute/private/receipt.json --yes
axstack workflow observe --base-dir "$HOME/.t3" --conformance /absolute/private/receipt.json --registry-token-file /absolute/private/workflow-read.token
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

Use a canonical T3 project path, a mode-`0700` worktree root, and an `orchestration:read` token file (mode `0600`). `axstack-dependabot-merge@10` binds the installed `axstack-owner` role; the first three distinct eligible heads are report-only.

```sh
axstack workflow opt-in --name axstack-dependabot-merge --binding /absolute/private/dependabot-v8.json --conformance /absolute/private/receipt.json --yes
```

An unresolved guard or pending CI pauses the run. Before a head is claimed, cancel the run to let the next slot collect fresh facts; after a claim, reconcile via `t3 workflow show <run-id>` and verify any remaining checkout in `worktreeRoot` is clean and unused before running `git worktree remove` without force.

## Fleet cleanup

The mode-`0600` binding supplies `mode` (`shadow` or `active`), local `project` path and `projectId`, absolute paths for `bun`, `t3`, `git`, `ssh`, installed `roles` (`axstack-owner` seat), `registryTokenFile`, `receipt`, and `hosts` keyed by `io`, `iobook`, `iobox`, `iosatellite`, and `axat-vps` (each with `base`, `t3`, and `projects` listing `id`, `path`, and `repository`).

- Replay in `shadow` mode in an isolated T3 base before any live cutover; shadow runs create no claims or agent threads.
- Active cleanup turns run only after positive five-host inventory, exclusive operation claims, effective binding readback, and clean/pushed worktree checks. Unknown coverage pauses or emits a report-only hold instead of mutating threads.
- Keep one active owner: disable any predecessor schedule and read back its disabled state before opting in with `mode: "active"`, and bind `axstack-fleet-cleanup@10` in [Workflow health](workflow-health.md#trigger-bindings).

## Watch backstops

`axstack-watch-backstops@2` accepts `io`, `iobook`, `iobox`,
`iosatellite` and `axat-vps`. Its mode-`0600` binding names the local
`host` and absolute paths for `bun`, `t3`, `registryTokenFile`,
`ownersDirectory`, `skillsDirectory` (installed `skills/axstack`) and
`stateDir` (the local Axstack state directory).

- Opt in to v2 with a fresh conformance receipt after v1 ends, because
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
| `conformance` | Optional per-host map. Supply `{ "binding": "/absolute/private/config.json", "out": "/absolute/private/receipt.json" }` only for hosts with authorized disposable fixtures. Omitted hosts skip the refresh. |
| `pollSeconds` | Seconds between tarball availability polls (use `10` on VPS). |

```sh
axstack workflow opt-in --name axstack-release-reinstall --binding /absolute/private/release-reinstall.json --conformance /absolute/private/receipt.json --yes
```

Verify `axstack-release-reinstall@11` in the native registry, then run authorized releases per [Release reinstall](host-operations.md#release-reinstall).

## Roll forward or back

Changing a shipped bundle requires bumping its version in `skills/axstack/workflows/catalog.json`, rebuilding from `skills/axstack/workflows/` with the minimum supported Bun, pinning its SHA-256 under `name@version` in `bundle-digests.json`, and verifying byte parity with `bun run test tests/workflows/native-bundle.test.js`:

```sh
cd skills/axstack/workflows
bun build entries/axstack-load-probe.mjs --target=node --format=esm > bundles/axstack-load-probe-v1.mjs
```

New opt-ins install side by side; T3 starts new runs on the newest version while existing runs finish on their version. Drain or cancel active runs (`t3 workflow show <run-id>`, `t3 workflow cancel <run-id>`), then remove an unused version:

```sh
axstack workflow remove --name axstack-load-probe --version 1 --yes
```

Remove a newer version to roll back while its predecessor remains installed. If an interrupted operation leaves an empty `~/.t3/.axstack-workflows.json.lock` directory after the process has exited, remove it before retrying.

## Prepare the conformance binding

`axstack workflow conformance` spins up an isolated loopback T3 base and deletes its scratch state on exit. Replace placeholders in a private mode-`0600` binding using approved disposable fixtures:

```json
{
  "providers": {
    "settings": "/absolute/private/testing-provider-settings.json",
    "secrets": [{"source": "/absolute/private/provider-slot.bin", "name": "{{PROVIDER_SLOT_FILENAME}}.bin"}]
  },
  "seats": {
    "claude": {"instanceId": "{{CLAUDE_INSTANCE}}", "model": "{{CLAUDE_MODEL}}"},
    "codex": {"instanceId": "{{CODEX_INSTANCE}}", "model": "{{CODEX_MODEL}}",
      "options": [{"id": "reasoningEffort", "value": "high"}]}
  },
  "forge": {
    "repo": "{{DISPOSABLE_SCRATCH_REPO}}",
    "absentRepo": "{{ABSENT_REPO}}",
    "config": "/absolute/private/testing-gh-hosts.yml",
    "opened": {"existing": 1, "fresh": 2},
    "cases": {
      "missingChecks": {"number": 3},
      "failedJob": {"number": 4, "name": "{{NON_REQUIRED_CHECK_NAME}}"},
      "failingStatus": {"number": 5},
      "retarget": {"number": 6, "base": "{{CURRENT_BASE}}", "previousBase": "{{OLD_BASE}}"},
      "lateReview": {"number": 7, "greenAt": "{{UTC_TIME_CI_WENT_GREEN}}"}
    }
  },
  "ssh": {
    "host": "{{SSH_READ_TARGET}}",
    "identity": "/absolute/private/testing-ssh-key",
    "knownHosts": "/absolute/private/testing-known-hosts"
  },
  "linear": {
    "clientFile": "/absolute/private/executor-client.json",
    "endpoint": "{{EXECUTOR_HTTPS_ENDPOINT}}",
    "tool": "linear_app.{{ACCOUNT_PATH}}.list_issues"
  },
  "update": {"version": "{{DISPOSABLE_T3_RELEASE}}", "channel": "nightly"}
}
```

- For root-run Claude fixtures that require the sandbox flag, add top-level `"isolatedEnv": {"IS_SANDBOX": "1"}` (only that key/value is accepted).
- For an authenticated IPv4 loopback Executor listener, set `linear.endpoint` to `http://127.0.0.1:<port>/mcp` and `"loopback": true`; omit `loopback` for HTTPS.
