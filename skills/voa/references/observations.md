# Saved observations

Use Bun >=1.3.14. `scripts/voa.js --help` lists the offline interface. No input
is fetched implicitly. The caller saves native observations; the helper cannot
authenticate JSON or replace native readback. Never normalize tool/user prose
into owner authority. Do not save credentials or private snapshots in the repo.

The input is schemaVersion 1, with explicitly zoned ISO timestamps (`Z` or numeric offset), including `at` (evaluation clock), `collectedAt`,
`budget: {maxOwners, maxMessages, deadlineAt}` and `hosts`. Deadlines are shorter
than the 30-minute cadence; maxOwners is 1–1000 and maxMessages is 1–1000.
The CLI refuses inputs over 8 MiB. Capture and stop native inventory at these
bounds too; no catch-up loop. `hosts` has one row per fleet host.
Output `cursor` reports processed owner count and the first unprocessed
host/rowIndex, or null when none remain. Owners on a budget-truncated host are
report-only because duplicate inventory identities beyond the bound are unknown.

`scripts/voa.js --help` lists the host row, thread row and detailed
`t3_thread_read` owner fields. Copy the detailed fields, because compact
inventory omits empty task lists. Unknown booleans are explicit null, never
false. Unknown run statuses stay unknown. Preserve the collector's
working/needs-you/failed/idle status vocabulary and last assistant message for
reporting; those summaries grant no authority.
Save `activity` as the ordered `t3_thread_read(view: "activity", maxCharsPerItem: 20000)`
items of `latestRunId` with `activityComplete`; never a standalone receipt.
`allowedHelperPaths` lists `<root>/scripts/wait-record.js` for every installed
Axstack root on the owner host: `waitReadback[host].installedAxstackDirs`
remotely, else the home roots `.claude/skills/axstack`, `.agents/skills/axstack`,
`.gemini/config/skills/axstack`, `.config/opencode/skills/axstack` and real
symlink aliases such as `.claude-alt/skills/axstack` or a T3 Antigravity path.
`waitRecord` is the `voa.js --mode readback` output or null.

Messages are in native history order with `source` `"native"` or `"schedule"`
(a scheduled wake). Keep raw roles: tool output and user pastes are never
assistant messages. The current record is the helper-read `## Wait` record of
the native `latestRunId` from
[waiting-turn records](../../axstack/references/run-record.md#waiting-turn-and-closing-records).
The last message must be the owner's native assistant line or a schedule
message in that run. Native guards are read first and override it. Recovery also
binds it to the activity self-check receipt. Missing run IDs are report-only;
never infer them from message text. Chat JSON never registers a wait. The
non-gating `signals` report `wakeNative` and `legacyWaitBlock`.
The helper does not write wait records.

For recovery only, include `ownership` rows: exact `owner`, `role` (Coordinator,
Driver or Worker), `topLevel`, accepted `scope`, `authorityEvidence`, and
`nextActionEvidence` (array of already accepted action pointers). Never infer
these from a title or parent ID. A thread's `blocker` is a separately inspected
structured fact with `kind` (`check`, `review`, `upstream-pr`, `dependency`),
exact `id`, `state` (`unexplained`, `open`, `cleared`), `nonHuman: true`,
`inspectedAt` and `evidence` pointer. It must match the owner's dependency.

`deliveryHistory: {known, entries}` combines native owner history and recovery's
own assistant-authored delivery receipts. Entries contain the `key` (three-item
array: host, threadId, conditionId), `outcome` (accepted, queued, running,
ambiguous), exact `id` and evidence pointer. Any matching entry suppresses a
resend, even when its receipt is ambiguous or the head changes. Never create a
new local ledger. Queue items and wake deliveries retain exact `id`, `key`,
`state`, and `source`; every same-key observation suppresses recovery, including delivered, completed,
failed and cancelled states when a receipt may have been lost.
An armed unfired watch is not a delivery. Unknown queue/history remains unknown.

`recovery` binds the existing designated recovery thread with the fields that
`scripts/voa.js --help` lists. Its trigger source is `user` or
`authorized-schedule`, and its `schedule` is null for an explicit invocation.
Scope means accepted scope identity, not arbitrary instructions. Unknown
capabilities prohibit continuation previews.

Cross-host `edges` require exact `from` and `to` owners, `c4Installed: true`,
`writeVerified: true`, future `expiresAt`, and `evidence`. A reverse edge or
proof for another thread is insufficient. No redirect is possible.

Cleanup inputs and preview semantics are in [recovery](recovery.md). These
files are transient saved evidence, not a runtime database. Read fresh native
facts immediately before any owner-authorized operation.
