# Native workflow health

Run `axstack workflow health --input -` (or pass a saved file path) with a zoned ISO timestamp `at` and one observation per opted-in host in `hosts`. The helper is read-only and stateless. Exit codes: `0` complete facts (including operational failures), `1` invalid input, `2` incomplete facts.

## Collect one observation per host

Run `axstack workflow observe` locally or over bounded noninteractive SSH on every opted-in host:

```sh
axstack workflow observe --base-dir "$T3_BASE" \
  --registry-token-file "$T3_REGISTRY_TOKEN_FILE"
```

- Reads active runs via `t3 workflow list` / `show` (up to 12 owned active runs per host) and reads only required columns of `workflow_triggers` and `workflow_runs` from `userdata/statev2.sqlite` in read-only mode (capped at 1,001 entries per table, plus newest schedule-key lookups when capped).
- Uses the optional `orchestration:read` bearer token in `--registry-token-file` against loopback `workflows.subscribe` for native loader diagnostics; omit it when unavailable.
- On SSH transport failure, keep an explicit row with `"reachable": false`. Omit or set `null` for any individual unavailable field. Add `host` and `policies` to each observation and set `at` after collection.

| Field | Read-only source |
| --- | --- |
| `host`, `evidence` | Bound host label and observation source reference. |
| `manifest`, `catalog` | Opt-in manifest (`~/.t3/.axstack-workflows.json`) and shipped [catalog.json](../skills/axstack/workflows/catalog.json) (defaults to packaged catalog when omitted). |
| `t3` | Live `serverVersion`, `cliVersion`, and `environment` (`userdata/environment-id`). |
| `registry` | `workflows.subscribe` snapshot (`workflows` and `definition.problem`); absent leaves loader diagnostics `unknown`. |
| `activeRuns`, `shows` | `t3 workflow list --status <running\|waiting\|paused> --json` (500-entry cap cannot prove absence) and `t3 workflow show --json <run-id>`. |
| `policies`, `agents` | Per-`name@version` trigger/timing bindings and optional active-step native thread health (`healthy` or `wedged`). |
| `journal` | Read-only SQLite export (`triggers`, `runs`, `complete`, and optional `latestScheduledAt` when capped). |

For the triggerless `axstack-load-probe`, a successful readback with an `axstack-watchdog-` slot key within the past hour also proves registration when separately authorized:

```sh
t3 workflow start axstack-load-probe --base-dir "$T3_BASE" --key "$PROBE_SLOT_KEY" --input null --json
```

## Trigger bindings

- **On-demand (`"kind": "on-demand"`):** Supply a positive `progressTimeoutMs` when active runs exist (native `ask`, `sleep`, or `wait` counts as progress).
  - `axstack-release-reinstall@13`: on-demand on `axat-vps` (see [Release reinstall](host-operations.md#release-reinstall)).
  - `axstack-watch-backstops@2`: on-demand on opted-in hosts (`progressTimeoutMs: 14400000`); do not bind a due-slot trigger.
- **Scheduled (`"kind": "scheduled"`):** Supply `intervalMs`, stable `firstDueAt`, and exact native `triggerId` (without version).
  - `axstack-fleet-cleanup@11`: `intervalMs: 1800000`, `triggerId: "axstack-fleet-cleanup/every:1800000"`.
  - `axstack-context-sync@1`: `intervalMs: 300000`, `triggerId: "axstack-context-sync/every:300000"`.
  - `axstack-pr-triage@2`: `intervalMs: 86400000` (fixed UTC offset), `triggerId: "axstack-pr-triage/daily:02:00:all"`, `firstDueAt` at the first eligible `02:00` in server timezone.
- Allow the first two intervals after activation before flagging a miss. Scheduled active runs are stale after four slot intervals; a confirmed `wedged` agent is stale regardless of age.

## Status sweep

On every `voa` status sweep, collect `axstack workflow observe` across opted-in hosts and pipe the JSON into `axstack workflow health --input -` following [watchdog-prompt.md](../skills/axstack/workflows/watchdog-prompt.md). No separate watchdog schedule is needed.

## Context sync pauses

A paused `axstack-context-sync@1` run fails the `pausedRuns` check for its
host, because sync failed on two consecutive runs or its binding is missing
or changed. Later ticks end `skipped` while it stays paused, so that one run
carries the alert.

1. On that host run `axstack context doctor --json` and `axstack context sync --json`.
2. Reconcile: publish wanted local edits to `main` of the bound repository or drop them, or fix the binding.
3. Run `t3 workflow resume <run-id>`. The resumed run syncs again and completes once the hold is gone.
4. Or run `t3 workflow cancel <run-id>`. The next tick pauses again if sync still fails.
