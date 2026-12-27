# Host operations

Use this page when operating T3 hosts. Installing Axstack writes owned skills and role data only—it never enables services, timers, previews, or workflows. Record authority and actual readback for every host change.

## T3 setup

- **Worktree cleanup:** Hosts may enable `storageCleanup.worktreeOnMerge`. A missing merged or closed author worktree is expected, not a hold; keep private evidence outside worktrees.
- **Checkouts and builds:** Get every checkout from T3, including disposable ones, and keep build output inside it, because T3's storage cleanup removes only worktrees that belong to a thread. Never point `CARGO_TARGET_DIR` or similar elsewhere, so that cleanup deletes the output too. Keep heavy Cargo, Gradle or container builds off `/tmp` tmpfs, because it can exhaust memory. [Implement](../skills/axstack-implement/SKILL.md#1-start-or-resume) covers other projects and handmade checkouts.
- **Tailnet access:** Connect every T3 client through a Tailscale route (`t3 serve --tailscale-serve`, paired via `t3 pair`), never an SSH route. SSH routes can spawn duplicate `t3 serve` instances and cause `state-dir-owned` update failures.
- See [Harness skill locations](installation.md#harness-skill-locations) for skill roots.

## Runtime preflight and timers

Inside any driver thread, save `orchestrator_capabilities` once before the first `delegate_task`. Missing capabilities hold only the affected operation.

Installation enables no workflow or timer. Axstack ships two opt-in stateless systemd user timers under `~/.agents/skills/axstack/systemd/`:

- `axstack-default-sync.timer` (5-minute cadence): updates global `defaultModelSelection` via `sync-default.js` (`axstack quota default --apply`).
- `axstack-single-server.timer` (1-minute cadence): kills duplicate `t3 serve` trees via `single-server.js`.

Neither timer launches agents or keeps workflow state.

## Saved New-chat defaults

`sync-default.js` runs `axstack quota default`, pacing `axstack-owner` across `gemini-4-neon` high, `gpt-6.3-astra` high and `claude-opus-5-6` medium at or above `0.60x` `quotaPressure`, with Opus first inside the `0.06` scaled band and a `0.20` scaled incumbent lead.

Preview without modifying T3 settings (dry-run is the default):

```sh
bun ~/.agents/skills/axstack/scripts/sync-default.js --dry-run
```

`--apply` writes only global `defaultModelSelection` in `~/.t3/userdata/settings.json` via a sibling lock and atomic rename (refuses symlinks, preserves project overrides, and writes nothing when every pool is `unknown`).

Enable under recorded host-mutation authority:

```sh
mkdir -p ~/.config/systemd/user
cp ~/.agents/skills/axstack/systemd/axstack-default-sync.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now axstack-default-sync.timer
systemctl --user list-timers axstack-default-sync.timer
```

Verify any per-host service drop-in (such as pool/path overrides) separately on each host rather than assuming it exists.

## Single T3 server

`single-server.js` checks once per minute for this user's `t3 serve` processes targeting `--base-dir` (default `$HOME/.t3`).

- Keeps the unique process holding an open fd to `<base>/userdata/server-owner.sqlite`, falling back to `server-runtime.json` only when no fd holder is found.
- Holds without killing if multiple holders exist, environment/fd reads fail, a newer duplicate is within `--grace-seconds` (default `120`), or the script's own PID/ancestor is in the victim set.
- Otherwise snapshots descendants and SIGKILLs each duplicate server then its children, leaving the keeper untouched.

Preview without killing or notifying:

```sh
bun ~/.agents/skills/axstack/scripts/single-server.js --dry-run
```

Enable under recorded host-mutation authority:

```sh
mkdir -p ~/.config/systemd/user
cp ~/.agents/skills/axstack/systemd/axstack-single-server.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now axstack-single-server.timer
systemctl --user list-timers axstack-single-server.timer
```

Optionally set `AXSTACK_SINGLE_SERVER_NOTIFY` in a service drop-in to pipe kill reports and persistent-hold alerts (youngest duplicate aged 600–780s) to a host command via `sh -c`. Disable with `systemctl --user disable --now axstack-single-server.timer`.

## Fleet host placement

Use `axstack load --json` before placing any new driver across the fleet (`io`, `iobook`, `iobox`, `iosatellite`, `axat-vps`):

```sh
axstack load --json
```

- Samples `/proc/loadavg`, `/proc/meminfo`, `/proc/pressure/io`, and 0.25s `/proc/diskstats` read-only across all hosts in the OS inventory (`~/.config/haoshoku/fleet.json`).
- Ranks eligible routing-pool hosts by priority (`iobox > iosatellite > axat-vps > iobook > io` default), then by the share of each host's own limits in use.
- Each host has its own load cap by default, compared with its raw weighted load per CPU. The disk IOPS, I/O stall and memory limits follow separate host ceilings, so a load cap never loosens them:

  | Host | Load cap per CPU | Disk IOPS | I/O stall | RAM kept free |
  |---|---|---|---|---|
  | `iobox` | 90% | 2000 | 25% | 2 GiB |
  | `iosatellite` | 90% | 2000 | 25% | 2 GiB |
  | `axat-vps` | 75% | 1500 | 18.75% | 25% + 2 GiB |
  | `iobook` | 75% | 1500 | 18.75% | 25% + 2 GiB |
  | `io` | 50% | 1200 | 15% | 40% + 2 GiB |

- `--max-load <n>` turns every load cap off and `--ceiling <host=pct>` turns that host's load cap off. Those hosts compare load divided by the ceiling with `--max-load` (0.8 when not given). `--priority` changes only the order.
- Brief disk IOPS spikes above the scaled `--max-iops` cutoff do not block headroom when weighted IO PSI is below 5% and IOPS are below 3× the limit.
- Use `delegate_task` for child drivers. Place eligible read-only workers by [worker placement](../skills/axstack/references/worker-placement.md) and keep writers on their driver's host, because remote writers lack transfer proof. The placement check is per driver. Account for host capabilities (browser testing through the Ardia CLI on `io`, device testing on `iosatellite`, heavy builds, laptop thermals, and project availability).
- For read-only placement keep unsupported routes local on eligible capacity or hold the assignment, because mixed versions can lack binding or transfer proof. On rollback stop new remote placement and drain attempts or verify stop and settled effects before restoring colocation, because peers can outlive a policy change. Retain receipts and writer objects, because reconciliation needs both.

### Private routing pool

Axstack reads `~/.config/axstack/fleet-routing.json`. Only an absent file
permits read-only fallback to `~/.config/haoshoku/fleet-routing.json`.
A malformed, unreadable or non-regular pool stops the command before probes.
Both default paths reject symlinks from `.config` through the file, including
dangling links. An explicit `--routing <path>` skips both defaults and
allows an intentional symlink. Both `--fleet` and `--routing` require regular
UTF-8 JSON files. A single invalid host name rejects the entire pool.
The command never migrates files. Once the Axstack file exists, later
changes to the legacy file have no effect on default routing.

Before upgrading, check each host for symlinks in both default pool paths
from `~/.config` through the files, because a linked default stops placement.
For a trusted dotfiles link, supply its intended pool with `--routing` in
every caller before upgrading or pause the migration. Keep the link intact.

After retiring the old pool writer in step 4 below, compare both paths
with the recorded baseline, because custom pools and opt-ins may differ.
Keep existing Axstack policies and explicit overrides intact. If the Axstack
file is absent, stage an exact byte copy of the inspected regular file in a
private temporary file (mode `0600`) inside the owner-controlled Axstack
directory. Compare it with the original using `cmp` and install it atomically
without replacement (for example with `ln -T` followed by removing the
temporary name), so that a concurrent policy change cannot be overwritten.
Leave the legacy file in place for older installations.

## Private PR previews

Run PR previews only on `axat-vps` behind a private tailnet endpoint backed by a loopback-only service, with one named systemd user unit per PR. Confirm the route points to that exact loopback port, capture rendered verification evidence, and tear down both unit and route after settlement.

## Optional native automations

Native T3 workflows (`axstack-load-probe`, `axstack-pr-triage`, `axstack-dependabot-merge`, `axstack-fleet-cleanup`, `axstack-context-sync`, `axstack-release-reinstall`, `axstack-review-manager`, `axstack-watch-backstops`) remain disabled until explicitly opted in. See [Workflow activation](workflow-activation.md) and [Workflow health](workflow-health.md).

When rendering any host schedule prompt checked by `schedule-drift.js`, substitute every `{{HOST_*}}` token from the private host binding; never deploy a prompt with an unfilled placeholder.

## Handing off an existing shared profile

This is a one-time migration. The routine release workflow below does not
coordinate the change of writer. The operating system still owns installed
software, transport, service readiness and the host inventory.

1. **Record the baseline.** Inventory each package entry point, enabled
   harness, provider registration, workflow opt-in, timer and pool override.
   Identify every writer of the legacy routing pool, including Haoshoku
   setup and scheduled deployments. Check the [pool paths](#private-routing-pool)
   and record each host's active path, explicit overrides and SHA-256 digest.
   Take private snapshots of instruction bytes, permissions and alias targets.
   Preserve the prior verified package and installer for rollback. Keep the
   original profile, overrides and optional templates outside the package,
   because these files may contain personal instructions.
2. **Stage the release.** Verify the published version and registry integrity
   before installing a canary, because a version string alone cannot identify
   the artifact. Update the owned skills and routing block for each installed
   harness. Stage the [context sources](installation.md#private-harness-context),
   exact legacy prefix and [optional settings](installation.md#optional-harness-settings).
   Defer the routing pool copy to step 4. Keep the existing context writer active.
   Run `axstack context install --json` without `--apply`. A successful preview
   must account for every target and preserve all text outside that prefix.
   Before first activation, `axstack context doctor --json` reports missing
   managed blocks. Any other unexpected state stops expansion.
3. **Verify every installation.** Repeat on the remaining hosts only after
   the canary passes, because mixed versions complicate recovery. Check
   `axstack --version`, PATH aliases, `axstack check` for each harness, live
   catalogs and role picks, quota, timer state, pool overrides and existing
   workflow registrations against the baseline. Run only the applicable
   settings doctors. Verify the effective pool digest against each host's
   baseline before retirement. Verify existing desktop and private integration opt-ins
   separately. A skipped check does not verify a requested binding.
4. **Retire the old writer.** Deploy the installer-only Haoshoku path after
   every host passes, because a remaining legacy writer can replace active
   context. Verify every installed CLI copy and default setup path. In
   disposable homes, check that retired commands refuse writes and repeated
   setup leaves user files untouched. Include a control that rewrites the
   same bytes, because content hashes alone miss duplicate writes.
   Stop or redirect all legacy pool deployments and confirm retirement
   on every host before making any [pool copy](#private-routing-pool).
   Compare the new and recorded digests before routing new work. Maintain
   future policy changes in Axstack or the chosen explicit override.
5. **Activate.** After verifying retirement everywhere, repeat the preview
   and run `axstack context install --apply`, then `axstack context doctor`.
   Confirm one replacement per destination, preserved aliases, routing,
   overrides and file modes. Repeat apply must leave current files untouched.
   Verify each host's effective pool path and digest against the baseline.

On drift, failed checks or overlapping writers, stop expansion and keep
both writers idle, because further changes can replace the last restore
point. Preview `axstack context restore` for each activated home and apply
only when the outputs still match. Reconcile later edits against private
snapshots before retrying. Verify restored bytes and permissions before
returning to the previous installer and verified package. Recheck aliases,
overrides, routing, timers and opt-ins before resuming the old writer.
When restoring legacy routing, remove only an unchanged pool copy created
by this migration, because later policy edits need manual reconciliation.

## Release reinstall

After tag-triggered npm publication (`.github/workflows/publish.yml`), verify npm serves `vX.Y.Z`, then start `axstack-release-reinstall` on `axat-vps` when its [private binding and opt-in](workflow-activation.md#release-reinstall-binding) are active:

```sh
t3 workflow start axstack-release-reinstall --key vX.Y.Z --input '{"version":"vX.Y.Z"}' --json
```

Record the run ID and reconcile via `t3 workflow show <run-id> --json`:

- **Running / waiting:** keep a one-shot check (~30 min) bound to the release driver.
- **Paused / unreadable:** hold in the driver thread listing outstanding hosts from the journal; resume after restoring access. For a failed install, retry with a fresh key (e.g. `vX.Y.Z-2`).
- **Cancelled with stale lease:** verify the installer exited, then clear `t3 workflow store delete release-reinstall:release:<version>:<host>` and `t3 workflow store delete release-reinstall:host:<host>`.
- **Completed with five receipts:** record per-host installed version, PATH shim cleanliness (`axstack check`), `axstack quota status`, `sync-default --dry-run`, both timers' active/enabled states and pool drop-in, VPS global Bun package, and `iosatellite` provisioning plus closed-lid verification state separately.

### Manual reinstall and rollback

When the workflow is dormant (or after reconciling its host claims), reinstall manually across `xzat@io`, `xzat@iobook`, `xzat@iobox`, `xzat@iosatellite`, and `root@axat-vps`:

1. On the four SSH hosts, pipe the owner-controlled reinstall script to `bash -s -- X.Y.Z`, because it verifies the package and installs the CLI shim plus Claude and Codex. Then run `axstack install --preset mixed --harness H --no-claude-settings --yes` for both `opencode` and `antigravity`, so that all four harnesses receive the release.
2. On `axat-vps`, stage the verified package and run `env -u CLAUDE_CONFIG_DIR bun bin/axstack.js install --preset mixed --harness H --yes` from it for `claude`, `codex`, `opencode` and `antigravity` (add `--no-claude-settings` for the last two), because the shadow Claude settings are symlinked. Update the global CLI with `bun add -g axstack@X.Y.Z`, so that both CLI paths resolve to the release.
3. From the current checkout, run `ssh xzat@HOST bash -s -- probe HOST X.Y.Z < skills/axstack/workflows/release-reinstall-host.sh`, because the SSH hosts have no checkout. On `axat-vps` run `bash skills/axstack/workflows/release-reinstall-host.sh probe axat-vps X.Y.Z /absolute/path/to/bun`. Require `AXSTACK done`, because the probe checks all four skill trees against that version’s retained package even after rollback.
4. Verify on all five hosts: `which -a axstack` / `axstack check` (zero PATH shim drift), `axstack --version`, `axstack quota status`, `sync-default --dry-run`, `axstack-default-sync.timer`, `axstack-single-server.timer`, pool drop-in, and separate `iosatellite` provisioning and closed-lid status.
5. For an authorized rollback, drain or cancel active runs and repeat these steps for the target version on all five hosts, so that no harness keeps the newer release.
