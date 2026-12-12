# Saved New-chat default (opt-in)

Run these commands from the installed Axstack skill directory (containing
`scripts/` and `systemd/`). `bun scripts/sync-default.js --help` lists all inputs
and writes; it is a thin wrapper over `axstack-quota default --json`. Dry-run is
the default. `--apply` changes only the global saved `defaultModelSelection`;
existing chats, dispatch roles and provider settings are untouched. Manual New chat
may retain a draft model choice; project overrides still win and their IDs are
listed. There is no per-start hook or guarantee that a client has refreshed.

## Inputs

The live path reads the one enabled `cliproxy` source from settings, using its URL
and management key in memory. The literal masked key `••••••` resolves only
`secrets/usage-limit-source-<base64url(sourceId)>.bin` beside the settings file;
unsafe, missing or malformed keys degrade the hub with a sanitized reason. Like
T3 `makeCliproxyApi`, it GETs `v0/management/auth-files`, then POSTs `api-call`
envelopes for Anthropic `/api/oauth/usage` or Codex `/backend-api/wham/usage`, with
hub-side `$TOKEN$` substitution. HTTPS is required except loopback, redirects are
refused, requests time out after 15 seconds, and at most 32 accounts are queried.

Readings pass through a private cache (`$XDG_CACHE_HOME` or `~/.cache`, then
`axstack/quota.json`; 0600 file, new directories 0700, symlinks refused anywhere on
the path, atomic). Updates run under a sibling `.lock` directory and re-read holds
from disk. Account metrics use fixed window labels and SHA-256 account keys.
The cache excludes emails, credentials and upstream errors. A cache file naming
`--settings`, `--threads` or `--usage-file` is refused. A reading under 90 seconds old is
reused (`--no-cache` skips that); a failed seat or a down hub falls back to its last
reading for six hours, marked stale. A successful hub inventory prunes seats it no
longer lists.

For Google the enabled Antigravity instance runs `agy usage --json` with its
T3 usage home and a ten-second timeout. Only agy handles login credentials.
Google pacing uses native weekly and optional five-hour buckets.
The `3p-*` buckets describe other labs. A failed probe uses the last good reading
for up to six hours. Without one Google is unknown. Supplying `--usage-file`
bypasses both live probes.

Catalogs come from existing T3 `caches/<instanceId>.json` beside `userdata` for the
enabled `antigravity`, `codex` and `claudeAgent` instances. A target needs its model
and option listed on an enabled, installed, ready instance; otherwise it is excluded
by name. The script never refreshes providers.

## Policy

Each account paces its aggregate weekly window and any applicable 5h window; a
hub seat without a 5h window needs the hub's verified weekly-only corroboration,
and a malformed reading only degrades its seat:
headroom is elapsed-window percentage minus used percentage (an untimed or invalid
reset earns remaining minus 50), and the worse window wins. Scoped model windows
never replace the weekly window; a scoped Opus window at 100% blocks the seat. A
pool averages remaining over known seats and headroom over viable seats (under 99%
used), minus five when that evidence is stale. Duplicate identities count once.
States: `exhausted` (manual hold or no viable seat), `unknown` (no telemetry),
`throttled` (viable 5h mean under 10% left), `reserve` (under 10% left and behind
pace), `behind` (headroom below -10) or `ok`.

The default follows the `axstack-owner` role: `gemini-4-neon` high or
`gpt-6.3-astra` high, best headroom first. Only pools within 3 points of the top
headroom compete, then weight times remaining decides. Any eligible current
default (`ok`, `unknown` or `behind`) stays until the other leads by 10 points;
an `exhausted`, `throttled` or `reserve` one leaves at once. Opus high is used only
when both labs are blocked or below -20 headroom; a catalog gap holds instead.
When every pool is unknown nothing is written. Effort ceiling is high, and Sonnet
is never selected. `axstack-quota pick` paces `axstack-driver` and `axstack-author`
the same way across Astra, Opus and Neon high, with Astra first inside the band;
`--lab` pins one lab. `axstack-council` (alias `--council`) returns Fable high,
or Opus high on a closed gate or catalog gap, plus Neon and Astra high, and needs
two labs. Every pick carries `target` for `delegate_task` and `modelSelection` for
`t3_thread_launch`. `axstack-quota hold --lab LAB
--until ISO` marks a lab exhausted until then; `clear-hold` removes it.

## Idle threads

`axstack-quota rebalance --threads threads.json --json` returns an advisory
plan. Supply a JSON array of fresh `t3_thread_read` summaries from one environment,
because list rows can omit pending requests. The caller adds `role` from known
run ownership (`axstack-owner` or `axstack-driver`), because ordinary chats can
also have a `Driver:` title. A read supplies neither role nor environment.
The caller can add `environmentId` for pass-through. A switch includes
`threadId` and `to.modelSelection` for `t3_thread_configure`.

Only top-level threads with unique IDs qualify. Delegated child drivers,
waiting parents, worker titles and `Needs you:` notices stay put. Missing
lifecycle fields also skip the thread. Eligible reads have all of these values:

- `status` is `idle` or `completed`. Both `pendingRequestCount` and the length
  of the `pendingBackgroundTasks` array are zero.
- `activeRunId`, `parentThreadId` and `relationshipToParent` are null.
- `pinned`, `settled`, `archived`, `snoozed` and `blockedOnThreadWait` are false.
  A supplied `pinnedModel` must also be false.
- `providerInstanceId` and `model` match native Neon, Astra or Opus.
  Sol and third-party Antigravity models stay put.

A normal move requires measured headroom on both sides, a 20-point lead
and three hours since the recorded plan. Exhausted, throttled and reserve
pools can move immediately to a healthy lab. Read-only planning checks holds
again after probing. Status, rebalance and default JSON report `sources.hub`
and `sources.agy` independently. A live probe paired with a cached reading
has `source: "mixed"`. Probe errors and cache warnings appear when present.

The command never changes threads. Only `--record` writes the quota cache.
It records planned switch times by thread ID and prunes history older than
seven days. A record gives no proof of a switch. Use `--now` only with
`--usage-file` and specify a separate fixture `--cache-file` when recording
snapshots, because a fixture clock can expire real holds and cooldowns.
Missing required flags exit 1 before probing or writing.

## Run or enable

First inspect a dry-run, including any hold and project overrides:

```bash
bun scripts/sync-default.js
bun scripts/sync-default.js --apply
```

`--usage-file` accepts an array of T3 `UsageLimitSourceSnapshot` objects and
Antigravity snapshots (`kind: "antigravity"` with `groups[].buckets[]`).
`--catalog-dir` selects provider caches; `--cache-file` selects the quota cache.
`--now <ISO>` is fixture-only and requires `--usage-file`. Settings symlinks are
refused. Apply creates a sibling lock directory and unique temporary file, preserves
mode, fsyncs, compares current bytes/inode/mode before atomic rename, then reads
back. A non-cooperating writer still has a small compare-to-rename race. An existing
lock holds; after a crash inspect ownership/process state before manually removing
that exact lock.

The five-minute user timer is a separate explicit opt-in. It runs one bounded
process, never an agent. It is not enabled by the installer. After accepting its
writes, install the shipped units:

```bash
mkdir -p ~/.config/systemd/user
cp systemd/axstack-default-sync.{service,timer} ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now axstack-default-sync.timer
journalctl --user -u axstack-default-sync.service -n 20
# Stop future updates:
systemctl --user disable --now axstack-default-sync.timer
```

Exit 2 means held; inspect the sanitized reason. Systemd may show that bounded
run as failed and will try again at the next timer tick. No automatic retry loop,
provider failover, account routing, or live service upgrade is included.

## Titles

On **T3 server >=0.1.3** paste [the short instructions](thread-title-instructions.txt)
into global Settings → Threads → title instructions, or use the supported
`server.updateSettings` patch containing only `threadTitleInstructions`.
Preserve `textGenerationModelSelection`.
This script never writes title settings; 0.1.0 does not support that field.
Do not upgrade or restart T3 as part of enabling this script.

These are best-effort generation instructions; deterministic child titles come
from [runtime naming guidance](t3-runtime.md). Supply `Worker: <dispatch-key>`,
`Reviewer: <dispatch-key>`, `Researcher: <dispatch-key>` or `Subagent: <dispatch-key>`
explicitly, with a first message. Regeneration and empty-then-human-fed threads
can invoke generation again; preserve the complete prior title and `Needs you:`.
Verify New chat selection, settings watcher refresh and title regeneration on the
actual supported client/server before claiming live behavior.
