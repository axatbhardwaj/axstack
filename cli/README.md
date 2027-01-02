# Axstack CLI

Build from this directory with Blood 0.0.26 and Clang 16 or newer.
The offline tests also need Python 3 and Node on PATH.

```sh
mkdir -p build
blood build --release -o build/axstack
blood check
blood lint
BLOOD_NO_VERDICT_CACHE=1 blood test
python3 -m unittest discover -s tests -v
```

## Cards and paths

Model cards are optional for `route`. Run `python3 build_model_cards.py --fetch`
to create the ignored `model_cards.json` here, or use `--snapshot FILE`
with a local snapshot. [Priors](https://mypriors.com/) and the benchmark
publishers provide the data. Check their reuse terms before republishing
any scores or generated cards. The test cards use invented scores.

Pass a JSON file with `--config FILE`. For example, adapt these paths to
your checkout and omit entries you do not use.

```json
{
  "node": "/usr/bin/node",
  "quota_script": "/opt/axstack/runtime/allocation/quota.mjs",
  "load_script": "/opt/axstack/runtime/fleet/load.mjs",
  "cards": "/opt/axstack/cli/model_cards.json"
}
```

Flags `--node`, `--quota-script`, `--load-script` and `--cards` override
the file. All config paths and Node and script flags must be absolute.
The CLI has no default config or runtime paths. Each script has 45 seconds
and can write up to 1 MiB each to standard output and standard error.
The CLI reports only the kind of failure it recognises. Run the script
directly to see its own message.

Live `status` and `candidates` reads run `quota.mjs status --json --no-cache` and never store a
reading. The script needs `HOME` to find its settings. Without it,
status and move planning hold on unknown pools. Run `quota.mjs status --json` without
`--no-cache` to keep the series of readings going. You can save the
complete report, including nulls, and pass it to several commands with
`--quota-json FILE`. The CLI rejects a report if a pool’s lab differs from
its key. The report supplies its own clock. Never reuse it in a later
pass. A pool with an unread account starts no moves.

## Commands

```sh
build/axstack route --config paths.json --strength coding_bugfix
build/axstack status --config paths.json
build/axstack candidates --config paths.json --threads threads.json \
  --state history.json --include-ordinary-chats
build/axstack candidates --config paths.json --pressure-only --gate
```

- `route` shows the launch decision and host advice. Give `--strength`
  or use `--router-json FILE` for the main task and host placement.
  The output lists ignored scoring hints such as tier and probabilities.
  Use `--strength other` when no task type fits.
- `status` shows whether quota is readable and which pools are hot.
  Hot entries can include percentages. Quiet pools have no balance
  row. Each pool in the report has a quota outlook.
- `candidates` only plans moves. It never switches a thread. Without
  `--include-ordinary-chats` there are no moves. See Planner inputs for
  how to protect managed owners and drivers.
- `candidates --pressure-only` checks pools without reading chats. Repeat
  `--exclude-destination LAB` in either mode to rule out receiving labs.
  Chats can still move away from those labs.
- Only `candidates record` writes history. Run it **after verifying a switch**.
  Supply `--now` with a timezone or configure the quota script for its clock.
  `record` keeps only the history fields it knows and leaves a `.lock` file
  next to the history file.

```sh
build/axstack candidates record --config paths.json --state history.json \
  --environment env-1 --thread chat-1 --from google --to claude
```

## Route roles

`route` recommends a model and effort or shows the reason for a hold.
It starts nothing and grants no permission. It does not check live T3
models or the review round. Run the usual checks before launching.

Node runs one script beside `quota_script`. Install the matching release
if the script is missing. Owners and scouts need no task type and reject
`--cards`.
For now `route --quota-json FILE` holds without reading live quota.
Saved reports still work without Node for `status` and `candidates`.

| Role | Decision |
| --- | --- |
| Driver (default) | The launch helper can change an open choice on task scores. |
| Owner | The dispatcher chooses the owner. |
| Author | The launch helper respects the writing lab and purpose. |
| Reviewer | The launch helper checks writer and reviewer exclusions. |
| Verifier | The launch helper uses `--mode browser`, `device` or `video`. |
| Sweeper | The launch helper requires `--tokens N` for `--purpose maintenance`. |
| Scout | The dispatcher requires `--tokens N` and returns all proposals and judges or a hold. |

Only reviewers accept `--purpose release`. It selects an independent
reviewer for a mandatory installation or release review. It grants no
authority to install or release.

Repeat `--author-lab` for every writer, including labs that edited the
change during integration, repairs or discarded attempts. Only
`--purpose peer` allows you to omit the writer. Repeat `--exclude` for
prior reviewers and any other labs to skip. Both flags accept lab names
or complete model IDs. Only reviewers take `--exclude`. Authors can use
`--author-lab` to continue existing work. Only reviewers can use the older
`--exclude-lab` alias for `--author-lab`.

Use `--lab claude|openai|google` to pin an owner, driver or author.
`--security` applies the launch path's security rules.

The launch helper (`launch.mjs`) and dispatcher (`dispatch.mjs`) apply
the same quota and eligibility rules used for launches. Only drivers
can change models on scores. The `cards` entry in `--config` goes only
to drivers. Pass `--cards FILE` to require a specific file for any of
the five launch helper roles. Leave out both `--cards` and the `cards`
entry in `--config` to let the helper use its usual file for drivers. A cards file older than 30 days is refused for
a driver from `--config` and for all five launch helper roles with
`--cards`. Rebuild the file or remove the `cards` entry from `--config`.
The reason explains how the task affected the decision. A supplied
purpose gets its own explanation.

`--tier standard` remains accepted. The launch path chooses the effort.
Omit other tiers, `--allow-expanded-models` and `--allow-extended-effort`.
They are refused. Use the model and effort the launch path recommends.

## Route host selection

Set `node` and `load_script` for host selection, even with saved load
(`--load-json FILE`) or capability alone (neither load flag).
`route` runs `load.mjs --holds --json` without contacting any host.
With `--live-load`, it probes only if that check succeeds.

Just before choosing a host, `route` checks holds again. It resolves
aliases, drops unresolved names and limits both `eligible_hosts` and
the final choice to the loader’s current `offerable` list. Each held
host appears separately with its hold reason and source. If hold
state is unknown, `route` offers no host.

## Quota outlook

`status`, `candidates` and `candidates --pressure-only` return one
`quota_outlook` entry per pool. Each entry names the `lab` and shows
`weekly_reset_at`, `burn_rate_per_hour` in weekly percentage points,
`projected_exhaustion_at` and `pressure_estimated`.

When `runs_out_before_reset` is true, `reason` is `runs-out-before-reset`.
Otherwise the reason is null. False means no early run-out is projected.
Null means unknown. A pool can run out before the earliest reset even
when the resets are too far apart to show a common time. Measured zero
burn gives false if every reset is known. A missing reset leaves the
warning unknown. The warning alone never wakes or moves a chat.
Whole percentages can make slow use look like zero, and shifting reset
times on idle accounts can repeatedly restart the series.

## Planner inputs

Every chat must be idle for at least 60 minutes, even in an emergency.
Use `--min-idle-mins` to wait longer. The default cooldown after a switch
is 180 minutes, or 30 minutes for a blocked pool.
Both planning and `--pressure-only` work without `--state`. Without it,
the planner applies no cooldown after a switch. If you supply `--state`,
the file must exist or the command exits 1. Only `record` can create it.
Each key must have two nonempty parts without outer spaces, split at the first
`::` in `environment::thread`. Use this once to start a new file safely.

```sh
(set -C && printf '%s\n' '{"history":{}}' > history.json)
```

T3 omits `role`. Leave it out for ordinary chats. Any nonempty role
protects the chat, including spaces and unexpected types. Only an
absent role, null or the exact empty string passes this check.

These tags protect a chat anywhere in the title, regardless of case.
The planner intentionally skips ordinary chats that merely mention a tag.

`[CPT]` `[YK]` `[LKT]` `[VOA]` `[INS]` `[SCT]` `[ELD]` `[CRW]` `[CMD]` `[VCT]`
`[DVR]` `[SQ]` `[REV]` `[RVW]` `[CNL]` `[JOB]` `[WRK]` `[RES]` `[SUB]` `[AUD]`

A complete tag has both brackets and no extra characters inside, even
spaces or invisible characters. Unknown tags, `[ CMD ]` and `[CMD` do
not protect the chat.

Use `--protected FILE` as the main guard by ID, even after a rename.
The protected file accepts an array of entries or `{"protected":[...]}`.
Each entry needs a nonempty `threadId`. Omit `environmentId` to match
that thread in every environment. The planner trims both IDs.

Supply `queuedRunCount` and `pendingRequestCount` as nonnegative integers,
`scheduled` as a boolean and `activeRunId` as a string or explicit null
for no run. You must also copy `latestRunId` from the single-thread read
because list rows omit it. It must be a nonblank string. The plan returns
it unchanged in `expect` for the check before a switch.
If a safety value is unknown and all other checks pass, the planner
skips the row with
`missing-safety-fields` and lists the names in `missing_fields`.

Copy `title`, `settledAt` and `snoozedUntil` from T3 as sent, including
nulls. The title must be a nonblank string. A null time means clear.
T3 may omit `pinned`, `blockedOnThreadWait`, `pendingBackgroundTasks`,
`parentThreadId`, `relationshipToParent` and `archivedAt` when clear.
The two parent fields may also be null. A non-null `delegatedFrom` or
`movedTo` blocks a move, as does `readOnly` or `waitingForInput` set
to true. Both flags must be booleans when present. The current model
requires its own driver's exact `providerInstanceId` (Claude uses
`claudeAgent`, OpenAI `codex` and Google `antigravity`).

T3 can omit both `pullRequestCount` and `pullRequests` when there are
no links. Before planning, replace `pullRequests` with all pages of
`list_thread_pull_requests` without a state filter, with each pull request
listed once by host, repository and number. Set `pullRequestCount`
to the total number of entries. Every `watching` must be false, even on
closed links. An `openPullRequestCount` above the total blocks a move.

T3 has not been observed to send `pinnedModel`. The planner checks
`pinnedModel` and `blockedOnThreadWait` as booleans when present.

Each `hot` entry lists `allowed_destinations`. When the list is empty,
`no_destination_reason` is `no-healthy-destination`,
`all-destinations-excluded`, `source-partly-unread` or `pressure-estimated`.
An estimated pressure on either side rules out a move based on a lead.
Blocked pools and low five-hour balances can still trigger moves.
Older reports omit the estimate flag. A missing or null flag keeps
the previous lead check.
The gate, plan and `status` set `should_wake`
only when some hot pool has an allowed destination. Chat eligibility
is checked separately.

## Exit codes

Normally 0 means success, 1 means an input or runtime error and 2 means
a hold.

If `route` needs a host and all capable hosts are held or unavailable,
it returns the selected model with `hold_device` and exits 2. The same
applies when hold state is unknown, including when `node` or
`load_script` is missing or an older loader rejects `--holds`.
A route that needs no host keeps its usual status and exit code.
An explicit `--live-load` with a missing or broken Node or load script
path exits 1 without probing.

Without `--gate`, hot and quiet checks
both exit 0. With `--gate` (requires `candidates --pressure-only`), start
the agent only on 0. The JSON is unchanged.

| Gate exit | Meaning |
| --- | --- |
| 0 | A hot pool has an allowed destination |
| 1 | Error |
| 2 | Unknown quota |
| 3 | No pool is hot or none has an allowed destination |
