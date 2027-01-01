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

Only `route` needs model cards. Run `python3 build_model_cards.py --fetch`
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

Live reads run `quota.mjs status --json --no-cache` and never store a
reading. The script needs `HOME` to find its settings. Without it,
status and move planning hold on unknown pools. Run `quota.mjs status --json` without
`--no-cache` to keep the series of readings going. You can save the
complete report, including nulls, and pass it to several commands with
`--quota-json FILE`. The CLI rejects a report if a pool’s lab differs from
its key. The report supplies its own clock. Never reuse it in a later
pass. A pool with an unread account starts no moves.

## Commands

```sh
build/axstack route --config paths.json --strength coding_bugfix --tier standard
build/axstack status --config paths.json
build/axstack candidates --config paths.json --threads threads.json \
  --state history.json --include-ordinary-chats
build/axstack candidates --config paths.json --pressure-only --gate
```

- `route` ranks eligible models by strength, cost and quota. It reports
  the card source, snapshot date and host decision. Use `--router-json FILE`
  instead of direct inputs for a saved prediction. See Route roles below.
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

`route` recommends one seat from the cards and a single quota report.
Use dispatch for launch checks, live capabilities, review rounds and panels.
A saved report works without Node for model selection.

| Role | Selection |
| --- | --- |
| Driver (default) | Prefer Astra high. `--purpose performance` and `--purpose investigation` prefer Neon high. |
| Owner | Prefer Opus medium. For a new owner, consider pools below 0.60× pressure only if no eligible pool meets that floor. |
| Author | Prefer Sol high. Performance and investigation use Astra high for OpenAI and prefer Neon high. `--purpose complex` requires Astra medium. |
| Reviewer | Prefer Astra high, or Neon high for peer review or an excluded OpenAI lab. |
| Verifier | Browser and device require Opus medium. `--mode video` requires Astra high. |
| Sweeper | Take the first eligible `ok` pool in Neon, Opus, Astra order, then the best paced eligible `behind` pool. Both use medium effort. `--purpose maintenance --tokens N` requires Haiku medium and holds above 80000. |
| Scout | Rank individual medium proposal seats. With `--tokens N`, hold above the panel limit of 80000. Without a count this is an advisory shortlist. Dispatch requires a count and a complete panel with judges. Council has no single-seat route. |

Only reviewers accept `--purpose release`. Blood can recommend one
independent reviewer for a mandatory installation or release review.
It cannot plan a Council, reduce review counts, verify recovery or
authorize a launch, installation or release.

Repeat `--author-lab` for every writer, including labs that edited the
change during integration, repairs or discarded attempts. Only
`--purpose peer` allows you to omit the writer. Repeat `--exclude` for
prior reviewers and any other labs to skip. Both flags are reviewer-only
and accept lab names or complete writer model IDs.
The older `--exclude-lab` declares a writer and retains its aliases.

`--lab claude|openai|google` pins an eligible lab. A routine sweep must
already have picked it. Scout rejects pins.
`--security` sets frontier scoring and raises coordinating Opus to high.
Scout keeps medium even with that scoring override.

For new assignments, `route` uses the weekly percentage remaining or
the session percentage if lower. It skips missing, unknown, stale or
throttled pools, pools with no viable accounts and pools with a manual
hold or a reported historical block.

- Above 10%, normal role rules apply.
- At 5–10% inclusive, `route` reserves the pool for independent review
  when no eligible pool above 10% can fill the seat. This covers a sole
  reviewer for our own change and mandatory peer or release reviews.
  An optional second review cannot use the reserve. With `--exclude`,
  only `--purpose peer` and `--purpose release` can use it.
- Below 5%, `route` skips the pool. Positive balances are for emergencies
  only. Zero means exhausted.

For paced choices, the role preference wins within the picker's scaled
0.06 band, then task fit (strength, index and cost), then weighted quota
share and stable lab order. Pressure sets the band.
The reported `score` and `selected_score` still include the pressure bonus,
so a lower reported score can rank first. Fixed sweeps ignore scores.

`--allow-expanded-models` widens only routine unpinned driver, owner and
author recommendations beyond the dispatch table. Extended efforts require
that opt-in too. These exploratory choices still need dispatch validation.

## Council and review in Node

Plan a recovery Council from the repository root using current T3 capabilities.
Choose the corresponding phase for other work.

```sh
node runtime/allocation/dispatch.mjs --council --phase recovery --capabilities FILE --json
```

For catalog-based planning, `node runtime/allocation/quota.mjs pick
--council --phase recovery --catalog-dir DIR` also checks the roster.

Expect three families. The [two-family rule](../native/skills/axstack-observe/SKILL.md#two-eligible-families)
requires one below 5% by quota alone and two eligible above 10%. For example,
4.99% session remaining binds even with 95% weekly. Verify both roles for
each family, including the omitted one. Keep the same roster for proposals
and fresh high-effort judges. Follow any capability reread request before
launch. Never shrink a failed panel.
If model eligibility changes between proposals and judging, replan the
entire Council. This applies even to three families when the Fable gate
closes and dispatch still offers judges.

Even a clean, recent legacy hub cache can hide distinct subscriptions.
A restored-only read can still serve a complete three-family Council.
Withhold the smaller roster until the decision itself has a complete fresh
observation checked against disk and holds. A previous status refresh or
cache rewrite cannot prove this. Use the next normal fresh read after the
90-second hub cache expires. `quota.mjs pick --no-cache` skips hub reuse
on its own planning read. Dispatch has no such flag. Keep T3's published
Google reading, disk checks and holds. Never add probes.

The owner verifies either panel size with
`verifyCouncilRecord(record, plan, ownerActivity)` in
[`council-record.mjs`](../runtime/allocation/council-record.mjs).
Derive the plan independently from the work and both original selections.
Reconcile all coordinator and child T3 activity, actual bindings, ordered
packet reads, outputs and objections. Council `--evidence FILE` checks
three-family records offline. Recorded race comparisons are offline too.
Neither establishes live eligibility or approval.

### Later review rounds

Count PR and release rounds separately. Multiple seats count as one
round. Keep counting across revisions, transfers and restarts. Supply
the actual `--round`. The cap is two rounds, three with `--security`.
Preserve the strictest lane. For **each** later round add `--after-council`
in the owner's process. The CLI alone holds. Use
`dispatch(parseArgs(argv), options)` in [dispatch](../runtime/allocation/dispatch.mjs)
for reviewers and both race modes, or `planLaunch(argv, options)` in
[launch](../runtime/allocation/launch.mjs) for single roles including named
models. Set `options.recovery` to `{ work, record, reconcileOwner }`.

- Bind `work` to the real `workId`, fresh `requestId`, `requestedAt`,
  `location` and `target` (base, head and digest for PRs, full candidate
  for releases). Supply the recovery Council `record` separately.
- In `reconcileOwner(actual)`, independently verify the exact invocation,
  including purpose, selection, writers and exclusions. Return
  `{ invocation, custody, rounds, council }` from original sources. Page T3
  across coordinators, children and handoffs. Reject prior request use
  across processes because the replay guard is process-local. For round
  five include rounds one through four for that purpose in order. Keep
  each target, every attempt (even failed launches without threads), all
  runs, exact requests, follow-ups and replies. A follow-up invalidates
  the review. Give malformed or wrong-target verdicts no credit. Record
  dated, sourced resolutions for invalid, incomplete, superseded or
  dissenting replies and dispositions for attempts without credit.
- For `council.proposals` and `council.judges` retain each stage's original
  in-memory quota result `g` and its pools. Supply the actual raw accounts,
  inventory, holds, settings, effective catalogs and validity times alongside
  it. Verify both launches against activity and capability rereads. Hold
  if originals are missing. Clones, claims and digests cannot replace them.
  An explicit null in the original reduction evidence can support only
  a full panel when both raw and effective selections agree on all
  bindings and meet their deadlines.
  See the [recovery examples](../tests/runtime-allocation-review-recovery.test.mjs).

### Independent release review

Use `--role axstack-reviewer --purpose release` with `--author-lab` for
every writer and `--exclude` for other exclusions. Within the cap, the
flags alone select a reviewer. For a reduced review pass
`options.releaseReview`. Beyond the cap **always** pass both
`options.releaseReview` and `options.recovery` to either Node entry point.

Beyond the cap, even an ordinary release review can stall on a cached
hub reading for either reviewer. Wait for the next direct observation
after the 90-second hub cache expires.

1. `releaseReview({ flags, selection })` checks the actual selection and
   returns the independently frozen candidate. For recovery, `work.target`
   must match its purpose, review ID, location, window, source, artifact,
   destination, proof, rollback and full writer history, including discarded work.
2. After preflight, `reconcileOwner(actual)` verifies the operation, lab,
   binding, reduction, pins and any launch task or named model. Return
   each release round's original candidate and all replies in order.
   Supply `{ at, sourceRef }` for each attempt and reply except a clean,
   fresh approval of the exact current candidate and its final reply.
   Include `unresolvedObjections: []` only after resolving objections from
   both PR and release work. A preflight hold consumes nothing. Successful
   recovery consumes the request once.

Assign the exact `result.delegateArgs.task` before
`result.releaseReview.validUntil` (exclusive). Keep both outside approvals
unless the current release qualifies for one, regardless of Council size.
Only a reduced plan returns `verifyReleaseReview(seat, ownerActivity, asOf)`.
Use independent T3 history through the decision to verify a fresh high-effort
approval outside all writers on that exact candidate. Earlier approvals
never transfer. Neither the own PR fallback nor installation alone qualifies.
Keep all other gates. Verification grants no live authority.
See the [release examples](../tests/runtime-allocation-release-review.test.mjs).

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
