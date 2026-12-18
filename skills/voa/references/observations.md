# Saved observations

See `scripts/voa.js --help` for Bun version, flags, row fields and I/O.
Save native observations. Helpers cannot authenticate JSON or replace native
readback. Never normalize tool/user prose into authority or save secrets/private
snapshots in the repo.

Use zoned ISO timestamps (`Z`/offset) for `at`, `collectedAt` and
`budget.deadlineAt`. Allow <30m and 1–1000 each for `maxOwners` and
`maxMessages`. Use one `hosts` row per host. Stop inventory at these bounds
without catch-up. `cursor` reports processed count and first unprocessed
host/rowIndex or null. Budget-truncated hosts are report-only, because duplicate
identities past the bound are unknown.

Copy detailed `t3_thread_read` fields, because compact inventory omits empty task
lists. Unknown booleans are `null` (never `false`); unknown runs stay
`unknown`. Working/needs-you/failed/idle labels and the last assistant message
are report-only. Save ordered `latestRunId` activity from
`t3_thread_read(view: "activity", maxCharsPerItem: 20000)` with
`activityComplete`, without a standalone receipt. List
`<root>/scripts/wait-record.js` per installed Axstack root in `allowedHelperPaths`
(`waitReadback[host].installedAxstackDirs` remotely, else
`.claude/skills/axstack`, `.agents/skills/axstack`,
`.gemini/config/skills/axstack`, `.config/opencode/skills/axstack` and real
symlink aliases like `.claude-alt/skills/axstack` or T3 Antigravity paths). Save
nested `waitRecord` from `voa.js --mode readback`, or `null`.

Keep messages in native order (`source: "native" | "schedule"`) with raw roles
(tool/user text is never assistant). Use [wait-record.js](../../axstack/scripts/wait-record.js)
to read `## Wait` from native `latestRunId`.
Missing records/run IDs grant no authority. Never infer waits from text or
register waits via chat JSON. Last message must be owner's native assistant or
schedule message in that run. Native guards override; recovery binds the activity
receipt. Non-gating `signals` report `wakeNative` and `legacyWaitBlock`. Helper
never writes waits.

See [voa.js](../scripts/voa.js) `--help` for recovery fields. Bind the
accepted scope identity. Inspect the owner's `blocker` dependency separately.
Never infer ownership from title/parent ID.
Build `deliveryHistory` from native history and recovery receipts without a
new ledger. Follow [recovery send checks](recovery.md#explicit-bounded-recovery)
for matching deliveries, same-key queue observations and unfired watches.
Keep `id`, `key`, `state` and `source` on queue items and wake deliveries.
Unknown capabilities block previews. Unknown queue/history stays unknown.

Cross-host `edges` need exact `from`/`to`, `c4Installed: true`,
`writeVerified: true`, future `expiresAt` and `evidence` (no reverse edge or
redirect). Follow [cleanup](recovery.md#cleanup-preview). Saved files are
transient evidence, never a runtime DB. Re-read fresh native facts before acting.
