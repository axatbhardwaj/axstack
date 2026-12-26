**Active for eligible read-only workers.** Remote writers stay disabled
(`remoteWriters: false`) pending separate transfer proof. Placement output
is advisory and grants no authority.

# Cross-host worker reservations

Follow the [placement spec][spec] and [join ticket][join]. Verify
parent, grant, brief digest, repository, paths, dependencies, base
and head against reciprocal origin evidence. Read-only roles use
`shared` isolation with immutable objects or verified artifacts.
Preserve checkout, index and refs. Only `axstack-author` uses
`worktree` and delegate role `implementation`. Preserve runtime
bindings and high reviews outside all writing labs. Require policy,
tailnet and reciprocal T3 access, headroom and exact project match.
Keep unpublished or stacked peer inputs local or held. `iobox` and
`iosatellite` originate locally. Unattended `iosatellite` needs
closed-lid AC, SSH and T3. Rank eligible peers before exact local
fallback. Require writer transfer and quarantine verification.

Preserve original fleet, slot, history and probe stamps for at most
120 seconds, because two verification passes outlast 60 seconds.
Keep writer transfer proof within 60 seconds. Pass `--max-age 120`
when `axstack fleet view` feeds placement, so that its 60-second
default keeps no valid observation out. Bind hub quota pools within
90 seconds and native Google `t3-cache` readings within 390 seconds
per batch, because T3 refreshes `antigravity.json` on a five-minute
cadence. Bracket peer observations
with driver send and receive times. Allow an applicable offset
interval at most one second wide and use the oldest plausible expiry.

## Evidence

Call `derivePlacement` in `scripts/placement-reserve.js` with parsed
ranker `evidence`, `driver: {environmentId, threadId}`, trusted driver
`now` in epoch milliseconds (the session guard supplies it) and the independently verified inputs
below. It returns reservations, slot and pool counts, ranker
`evidence` or a `hold`, and always `grantsAuthority: false`.

- Scan unfiltered T3 activity from `afterPosition: -1`. Pair each
  `afterPosition` with raw `read` in `history.pages`. Pin the fresh
  last item (`position = itemCount - 1`), its `itemId` and
  `observedAt` in `history.boundary` (empty uses `-1` and null ID).
  Require contiguous positions and unique IDs. Follow growth to
  the reported end with `hasMore` false. Hold unseen pages and
  repin after relevant growth. Bound the prefix at 100,000 items
  and 2,048 pages of at most 100 items. Retrieve full relevant
  text and hold if a bound prevents proof.
- Preserve original `environmentId`, `threadId` and `runId` in
  `verifiedRuns` and item IDs across wakes. Use completed untruncated
  local `assistant_message` items with `createdBy: agent`,
  `creationSource: provider`, bound `sourceThreadId` and no sender.
  The whole text is a compact `JSON.stringify` object with
  `schema: "axstack-placement/1"`, `kind` and `reservationId`.
  `reserve` pins `scope`, `binding`, `host`, `projectPath`, `label`
  and `writerLabs`. `recheck` pins `reservationItemId`, `outcome`
  (pass or fail) and driver-ms `expiresAt`. `save` pins `recheckItemId`
  and the versioned `attempt`. Limits are 64 Ki UTF-16 code units
  per record and 256 Ki per delegate trace.
- Match actual delegate activity to exact `clientRequestId` and
  standalone `Placement-Original: <marker>` and
  `Placement-Reservation: <id>` lines. Match destination, provider,
  model, options, runtime, role and isolation. Prose carries no
  transition. Foreign claims can conflict only with identified
  reservations. Keep affected charges on malformed, truncated or
  conflicting evidence. Hold unmatched apparent driver records or
  calls and exclude routes with uncertain occupancy after drift.
- `coverage.slots` matches `scope`, `observedAt`, `expiresAt`,
  `limit` and `occupied`. `coverage.pools` matches quota `id` and
  original stamp with fixture concurrency limit and occupied count.
  List matched occupied reservation IDs in `included` and prove the
  remaining `disjoint` count for the same snapshot. Input ranker
  slots have zero `reserved`. Charge overlap once per host, lab and
  actual pool. Preserve quota time, `quotaPressure` and percentage
  checks. Exclude
  stale or unmatched capacity. `forReservation` rechecks only the
  exact route, binding and checkout and credits its own held slot
  in ranking. Reported counts retain that charge. Drivers can race.

### Live capacity

Verify the sole `trustedOrigin` in T3 and pin the project, base and active run. End the
grant on interruption or run change. Match local MCP subagent parentage or remote
`delegatedFrom` without mixed lineage. Take two complete fleet-wide active scans including
all projects and subagents, and capture `axstack quota status --no-cache --json` with
original timestamps and peer clock bounds. Require authenticated direct-directory
and ancestor proof for a null peer checkout, because null leaves identity unknown.

Cap placement at one per host and two fleet-wide. Cap total runs at four per lab and pool
or a tighter verified limit. Charge pending, active and unresolved demand and deduplicate
only exact live peer identities. Hold remote writers. Reservations do not coordinate across
drivers, so concurrent drivers can race.

Supply independently authenticated `classObservations` for routes with required task
classes. Each entry binds `host`, `environmentId`, `clock` and the original `observation`
from `axstack host check --json` under `groups.capability.observation` or from the source
snapshot used by `axstack fleet view`, because card acceptance and summary verdicts
do not establish observed eligibility. Read the host over its existing trusted route
and preserve its clock bounds, observation time and per-fact timestamps.
Use `checkLiveTaskClasses(route, work, localHost, classObservations, now)` before
including a live route. Every required class needs fresh positive facts, including
unattended from either the flag or additional classes. An ineligible control host
can coordinate eligible peers. For unattended iosatellite also require an observed
closed lid and independently verified SSH and T3, because AC alone is insufficient.
Keep the same work requirements from preparation through consumption, because dropping
a class after the recheck can bypass its observed eligibility.

## Submit once and recover

1. Under sole serialized control, check dependencies and disjoint
   paths. Rank and record the reservation before recheck. Save an
   attempt after a fresh authentic pass in the same uninterrupted
   run. A prior run can reserve without a save or closure.
2. Before calling, rederive through a fresh cut-off that includes
   all relevant activity. Refresh changed observations and verify
   trailing growth is irrelevant. Revalidate the pass and require
   direct uninterrupted knowledge of zero earlier calls for either
   marker or key. Consume volatile eligibility before
   `delegate_task`. Replay or same-run resume restores none.
3. On wake or uncertainty make zero new submissions for that save.
   Retain capacity, search complete paginated parent and peer
   history under the original binding, and continue disjoint work.
   Target any drift stop at the original task.

Keep one live guard in memory across prepare, save and immediate direct MCP consumption.
Verify the real `axstack load --placement-evidence FILE --json` invocation and its version
and digest on both rechecks. Use the packaged session guard below for that process.
Use attempt version 2 and local compare/cancel checks for shared local fallback. Retain the
local charge through the batch, because remote reconciliation cannot verify settlement.

For failed rechecks, supply independent `closures` with
`reservationId`, `reservationItemId`, `recheckItemId`,
`throughItemId`, `zeroSubmissions: true` and
`laterSubmissionPossible: false`. Verify complete activity through
closure and zero past or possible later submissions. Any linked
attempt blocks release. Later conflicts keep the charge and the
closed reservation ineligible.

For attempted work, supply `reconciliations` with `reservationId`,
`throughItemId`, driver-ms capture `observedAt` and the receipt
checker's catalog `evidence`. Its clock is current and trusted.
Release requires matched nonlaunch or an original stopped or
terminal run with fresh settled-effects proof and no queued or
pending work. Trusted `verifyNonlaunch` excludes in-flight, queued,
delayed and later starts. Keep earlier linked observations. Live,
completed or ambiguous calls and returned task IDs contradict
nonlaunch across cut-offs. An explicit taskless rejection still
needs independent final proof. Empty search, missing receipt,
parent-only cancel, release claims and keys supply no proof.

Retry only after proven nonlaunch or settled stop with fresh gates,
reservation, attempt, marker and key. Verify original execution,
immutable inputs and scoped return with the final checker and
quarantine for writers. Rejection needs a new decision and checks.

## Driver procedure

Use only the installed package and existing T3 tools, because no private
helper or fixture source is required. Keep captures in a `mktemp -d`
directory, because the CLI rejects files with group or other access.

**Restrictions.** Place only eligible read-only roles (peer reviewers,
read-only verifiers, `axstack-sweeper`, scouts and Council seats) with
`isolation:"shared"`. Keep own-PR outside reviewers on their driver's host,
because `axstack pr facts` reads finished runs from that host's T3. Authors and
writers stay local with `remoteWriters: false`. Run general tests on `io`. Browser tests use the
Ardia CLI on ready `iosatellite`. Use `io` only if `iosatellite` is
unavailable, because `iosatellite` spares the `io` desktop. Ready means an `eligible`
`browser-test` row from a [fleet snapshot](#fleet-snapshot) built from a fresh
per-host `axstack host check --probe-ardia --json`, because the default check
never runs Ardia. With neither ready report a gap. Android app tests prefer
`iobox` through the native T3 Device panel only when its card accepts
`android-emulator`, a fresh observation makes it `eligible` and `device_list`
discovers its device, because all three must agree. Otherwise report the
missing prerequisite until all three checks pass, because virtualization alone
cannot fix a missing device or policy denial. Never fail over implicitly or change
permissions or BIOS. Keep native and target-specific checks on their required
runtime. Teams reads use `io` first. The VOA sweep stays on `io` and only VOA
sends Teams messages. `iobox` and `iosatellite` originate only locally. Each
worker verifies the parent grant and brief digest in parent history and its
immutable inputs before work, because a remote checkout can drift.

### Steps

1. **Bind.** Call `orchestrator_capabilities` once. Run `axstack dispatch`
   per destination. Read `t3_environment_links` for reciprocal delegate and
   parent-read routes and `t3_project_list` per environment for one exact
   project. Require the same `axstack --version` on each destination.
2. **Grant.** The owner sends one exclusive placement grant into this running
   driver run with `t3_thread_send`. Its item ID is `grantId`, because an
   earlier run or another sender cannot authorize this run.
3. **Start the guard** before any capture in one dedicated persistent harness
   shell, because FD 3 and FD 4 live in that shell. `$SKILLS` is the
   installed skills directory:

   ```bash
   set -eu; umask 077
   AX=$(command -v axstack || true)
   case "$AX" in /*) test -x "$AX" ;; *) false ;; esac
   d=$(mktemp -d)
   mkfifo "$d/in" "$d/out"
   trap 'exec 3>&- 4>&-; rm -rf "$d"' EXIT
   exec 3<>"$d/in" 4<>"$d/out"
   bun "$SKILLS/axstack/scripts/placement-session.js" --cli "$AX" <"$d/in" >"$d/out" 3>&- 4>&- &
   pid=$!
   IFS= read -r -t 30 reply <&4
   case "$reply" in '{"op":"ready"'*) ;; *) false ;; esac
   send() { kill -0 "$pid"; timeout 10 cat "$1" >&3; IFS= read -r -t 120 reply <&4; printf '%s\n' "$reply" >"$1.reply"; }
   ```

   Any failed line ends the shell, which closes both FIFOs, ends the guard
   and removes `$d`. Feed the guard only through these FIFOs, not a terminal,
   because a terminal echoes and cuts long JSON lines near 4 KiB. Write each
   request as one compact JSON line ending in a newline to `$d/line`, then:

   ```bash
   send "$d/line"
   ```

   The answer is in `$d/line.reply`. Never resend after a failed `send`.
   Close after the final answer or on any stop:

   ```bash
   exec 3>&-
   IFS= read -r -t 30 reply <&4 || true
   status=0; wait "$pid" || status=$?
   exec 4>&-; rm -rf "$d"
   ```

   Exit 0 means nothing is owed. Exit 2 or a signal exit after `prepare`
   holds the attempt for reconciliation. The protocol lines are:

   ```text
   {"op":"rank","input":<derivePlacement input>}
   {"op":"prepare","input":<pre-save input>,"request":<exact delegate_task arguments>}
   {"op":"consume","input":<saved input>,"request":<the same delegate_task arguments>}
   ```

   Omit `now`, because the guard reads its own clock. Answers carry `op`,
   `ok`, `hold` and `grantsAuthority: false`.
4. **Capture** paged `t3_thread_list` scans, `t3_thread_read` of the driver
   and its history, `axstack host check --json` per host with
   `axstack fleet view` below, and `axstack quota status --no-cache --json`.
   Each pool needs `oldestCheckedAt`. Missing or null values hold, because a
   relabelled reading cannot prove age. Build `input` from the map below.
5. Send `rank`. Record the decision below. On `ok: true` post the `reserve`
   record for the chosen route.
6. Capture new scans, origin, quota and history through the reserve and send
   `rank` with `forReservation`. Post `recheck` with `pass` and `expiresAt` at
   the earliest of oldest fleet fact plus 120 seconds, quota capture plus 90
   seconds and oldest constituent quota reading plus 90 seconds (390 seconds
   for a Google `t3-cache` pool). On failure post `fail` and close the
   reservation.
7. Capture new scans, origin, quota and history through the recheck.
   Send `prepare` with the exact request: `clientRequestId`, destination IDs,
   dispatch binding and a task holding standalone `Placement-Original:` and
   `Placement-Reservation:` lines.
8. On `ok: true` post the `save` record with `reservationId`,
   `recheckItemId` and `attempt`. The attempt holds `schemaVersion 1` for a
   remote destination or `schemaVersion 2` for local shared fallback; a
   unique locally generated `attemptId`; the exact `clientRequestId` of the
   request and the `marker` from its `Placement-Original:` line; `savedAt` as an
   ISO time with milliseconds after the recheck; and `parent` with only this
   run's `environmentId`, `threadId` and `runId`. Its `target` is the
   reservation binding without `lab` and `quotaPoolId`, plus the delegate
   `role` and the reservation `label` and `projectPath`. Its `inputs` hold
   `grantId`, `briefSha256` from `briefDigest`, `repository` as owner/name
   without its host, `base`, `head` from `requiredHead` and `paths`.
   `writerLabs` copies the reservation, because the checkers compare it.
   Then capture new scans, origin, quota and history through the save.
   Send no other line between `prepare` and `consume`, because it forfeits
   the prepared request.
9. Send `consume` with the same request. Only on `ok: true` call
   `delegate_task` directly exactly once with that request. Any other answer,
   error or guard exit leaves zero new submissions. Then run the close lines.
   A restarted guard or run restores nothing.
10. **Verify.** Save the receipt. For a remote attempt run
    `launch-check.js compare-initial` at receipt and
    `launch-check.js compare-final` at the terminal run with complete peer
    pages and independent witnesses read within 60 seconds of the driver clock.
    On drift call `task_cancel` on the original task, then
    `launch-check.js verify-remote-cancel` with settled effects, never the local
    `verify-cancel`. Local fallback uses the local `launch-check.js compare`.
    A parent-only cancel or status releases nothing, because the peer can run on.

### Input map

Times are driver epoch milliseconds or original ISO stamps. Keep every
source value as returned.

```json
{
  "driver": {"environmentId": "<driver env>", "threadId": "<driver thread>", "runId": "<running run>", "projectId": "<driver project>", "batch": "<batch>"},
  "trustedOrigin": {"environmentId": "<driver env>", "threadId": "<driver thread>", "runId": "<running run>", "projectId": "<driver project>", "batch": "<batch>",
    "originHost": "<driver host>", "base": "<base sha>", "grantId": "<grant itemId>", "approvalMessageId": "<owner approval itemId>",
    "parentThreadId": "<owner thread>", "parentEnvironmentId": "<owner env>", "maxPlacementWorkersPerHost": 1,
    "maxPlacementWorkersFleet": 2, "maxTotalActiveRunsPerLab": 4, "maxTotalActiveRunsPerSharedPool": 4, "remoteWriters": false},
  "evidence": {"schemaVersion": 1,
    "local": {"host": "<driver host>", "environmentId": "<driver env>", "projectId": "<driver project>", "checkoutPath": "<driver checkout>"},
    "routes": [{"host": "<peer>", "environmentId": "<peer env>", "projectId": "<peer project>",
      "binding": {"environmentId": "<peer env>", "projectId": "<peer project>", "lab": "openai", "quotaPoolId": "openai", "model": "gpt-6.3-astra",
        "providerInstanceId": "<provider>", "runtimeMode": "full-access", "options": {"reasoningEffort": "high"}, "isolation": "shared", "role": "axstack-reviewer"},
      "clockBrackets": [{"sentAt": 0, "receivedAt": 0, "peerAt": 0}, {"sentAt": 0, "receivedAt": 0, "peerAt": 0}],
      "fleet": {"clock": "peer", "observedAt": 0, "expiresAt": 0, "policy": {"state": "observed", "accepts": [], "denies": []},
        "projects": [{"cursor": null, "nextCursor": null, "entries": [{"id": "<peer project>", "repo": "<host/owner/name>", "checkoutPath": "<peer checkout>"}]}],
        "access": {"parentEnvironmentId": "<driver env>", "tailnet": true, "delegate": true, "parentRead": true},
        "inputs": {"scope": "<work.scope>", "checkoutPath": "<peer checkout>", "immutable": true, "clean": false,
          "basePublished": true, "headPublished": true, "stacked": false}},
      "dispatch": {"clock": "peer", "observedAt": 0, "expiresAt": 0, "source": "axstack\u002ddispatch", "binding": "<route binding>"}}],
    "work": {"actor": "driver", "grantVerified": true, "remoteAllowed": true,
      "scope": {"parentThreadId": "<driver thread>", "grantId": "<grant itemId>", "briefDigest": "<sha256>", "repo": "<host/owner/name>",
        "base": "<base sha>", "requiredHead": "<head sha>", "ref": "<ref>", "dependencies": [], "paths": ["<path>"]},
      "target": {"role": "axstack-reviewer", "model": "gpt-6.3-astra", "options": {"reasoningEffort": "high"}, "runtimeMode": "full-access"},
      "runtime": "standard", "heavyCpu": false, "unattended": false, "additionalClasses": [], "writerLabs": ["claude"]}},
  "history": {"boundary": {"position": -1, "itemId": null, "observedAt": 0}, "pages": [{"afterPosition": -1, "read": "<raw t3_thread_read activity page>"}]},
  "verifiedRuns": [{"environmentId": "<driver env>", "threadId": "<driver thread>", "runId": "<running run>"}],
  "live": {
    "origin": {"environmentId": "<driver env>", "sentAt": 0, "receivedAt": 0, "thread": "<t3_thread_read(driver).thread>",
      "run": "<its running recentRuns entry>", "project": {"id": "<driver project>", "repo": "<host/owner/name>", "checkoutPath": "<driver checkout>"},
      "grant": {"itemId": "<grant itemId>", "sourceThreadId": "<driver thread>", "senderThreadId": "<owner thread>", "runId": "<running run>",
        "createdBy": "agent", "creationSource": "mcp", "visibility": "local", "type": "user_message", "status": "completed",
        "textTruncated": false, "updatedAt": "<ISO>"}},
    "hosts": [{"host": "<each of five hosts>", "environmentId": "<env>", "providers": [{"providerInstanceId": "<provider>", "lab": "openai", "quotaPoolId": "openai"}],
      "scans": [[{"request": {"allProjects": true, "includeSubagents": true, "statuses": ["preparing", "queued", "starting", "running", "waiting"],
        "limit": 100, "cursor": 0, "environmentId": "<env>"}, "sentAt": 0, "receivedAt": 0, "result": "<t3_thread_list result>"}], ["<second complete scan>"]]}],
    "quota": {"host": "<driver host>", "sentAt": 0, "receivedAt": 0, "status": "<axstack quota status --no-cache --json>"}},
  "nonRepositories": [{"host": "<peer>", "environmentId": "<peer env>", "projectId": "<scratch project>", "checkoutPath": "<dir>", "clock": "peer",
    "observedAt": 0, "expiresAt": 0, "directories": [{"path": "<dir then each ancestor to />", "direct": true, "gitMarkers": []}]}],
  "classObservations": [{"host": "<host>", "environmentId": "<env>", "clock": "peer", "observation": "<groups.capability.observation>"}],
  "forReservation": null
}
```

- `evidence` is the version 1 shell without `slots` or `quotaPools`. Peer
  facts use `clock: "peer"` and two `clockBrackets` from driver send and
  receive times around a peer clock read. Local facts use `clock: "driver"`.
- `live.hosts` lists all five hosts with two complete scans each. Prefer
  driver-local quota capture, so that peer clock skew never narrows expiry.
  Add `clockBrackets` to `live.quota` when it was captured on a peer.
- `forReservation` names the reservation from step 6 onward.
- `dispatch.source` is a fixed protocol tag, JSON-escaped here. The command
  remains `axstack dispatch`.
- Binding and target values are examples. Fill them from each destination's
  `axstack dispatch --json` output and add no options. Flat picks (reviewer,
  read-only verifier, `axstack-sweeper`) use the first table below. `.role` is
  the Axstack role and `.delegateArgs.role` the `delegate_task` role.
- Panels (`axstack-scout`, `axstack-council`) return root `.role` plus seats
  in `proposals[]` and `judges[]`. Map each seat as its own assignment by the
  second table with the root role. Council still needs three proposals and
  three fresh judgments.
- Dispatch has no runtime field. Set `runtimeMode` to the mode the
  approved scope authorizes, matching the current T3 runtime of this run,
  because a guessed mode cannot bind.
- A reviewer needs high effort, the exact head and real `writerLabs` that
  exclude its own lab, because the ranker rejects any other review. Keep own-PR
  outside reviewers on their driver's host, because `axstack pr facts` reads
  them from that host's T3. A seat with delegate role `review` (every judge)
  places only under the same rules. `axstack-scout` placement admits research
  only, so its judges never place.
- Work that cannot place keeps the unchanged local procedure in
  `t3-runtime.md` under standing policy or holds. That is ordinary local dispatch,
  not the shared local guard fallback.

| Flat pick path | Field |
| --- | --- |
| `.role` | `role` |
| `.lab` | `lab` |
| `.lab` | `quotaPoolId` |
| `.target.providerInstanceId` | `providerInstanceId` |
| `.target.model` | `model` |
| `.target.options` | `options` |
| `.isolation` | `isolation` |
| `.delegateArgs.role` | `attempt.target.role` |

| Panel seat path | Field |
| --- | --- |
| `.role` | `role` |
| `seat.lab` | `lab` |
| `seat.lab` | `quotaPoolId` |
| `seat.delegateArgs.target.providerInstanceId` | `providerInstanceId` |
| `seat.delegateArgs.target.model` | `model` |
| `seat.delegateArgs.target.options` | `options` |
| `seat.delegateArgs.isolation` | `isolation` |
| `seat.delegateArgs.role` | `attempt.target.role` |

### Fleet snapshot

Wrap each host's `groups.capability.card` and `groups.capability.observation`
from a fresh `axstack host check --json` on that host. Add `--probe-ardia` for
`browser-test` and `teams-read`, because Ardia facts stay unknown without it.
Never pass a raw host report as the snapshot, because `fleet view` reads only
the wrapped form:

```json
{"hosts":[{"card":{"host":"io","accepts":["heavy-cpu"],"denies":[]},"observation":{"host":"io","observedAt":1766275200000,"facts":{"cpus":{"value":16,"state":"observed","observedAt":1766275200000},"mem.available.kib":{"value":8000000,"state":"observed","observedAt":1766275200000}}}}],"rows":[],"threads":[],"prs":[],"watches":[],"events":[]}
```

Check each required class per host. Only an `eligible` row qualifies:

```sh
axstack fleet view --snapshot "$SNAPSHOT" --task "$CLASS" --host "$HOST" --max-age 120 --json
```

**Mixed installations.** If a destination lacks the session guard,
`oldestCheckedAt` or the same installed version, use eligible local capacity
or hold, because older packages cannot prove binding or age.

**Rollback.** Stop starting guards and new remote placement. Drain or prove
stop and settled effects, then reinstall the prior release, which restores
colocation guidance. Keep original receipts and return evidence.

## Week-one measurement

Record each real assignment in the driver's own T3 history, because a later
summary cannot recover decisions, bounds or costs never written. Post each
record as one compact JSON assistant message under `axstack-assignment/1`,
which placement accounting ignores. Give each assignment one random `key` for
its whole life and each destination host one opaque `dest` label such as `d1`
or `local`, scoped to one driver thread for the window. Each outcome carries
the driver's `clock` epoch label, which changes on a host change, reboot or
observed clock jump. Add no new services, timers, files or external reporting,
and no new telemetry beyond these messages.

Post a `decision` when eligible work is held before ranking (`before-rank`),
at each rank and at each recheck. A recheck reuses its key, so it never
counts as new work. Use short reason codes, never hold text:

```json
{"schema":"axstack-assignment/1","key":"k3f9","phase":"decision","role":"review","stage":"rank","route":"peer","reason":null,"at":1766300000000}
```

```json
{"schema":"axstack-assignment/1","key":"k3f9","phase":"decision","role":"review","stage":"recheck","route":"peer","reason":null,"at":1766300030000}
```

```json
{"schema":"axstack-assignment/1","key":"k7a2","phase":"decision","role":"scout","stage":"rank","route":"local","reason":"no-peer-route","at":1766300050000}
```

```json
{"schema":"axstack-assignment/1","key":"k8c1","phase":"decision","role":"review","stage":"before-rank","route":"held","reason":"stale-quota","at":1766300100000}
```

Post one `outcome` when the attempt settles. Take `start` and `finish` from
the original run's T3 `startedAt` and `completedAt`. Convert peer times to the
driver clock only through a verified peer clock interval at most one second
wide from driver observations made while that run was observed. Otherwise
record null with `partial: true`, because a queued run or an unbounded clock
hides the real times. `rankMs` runs from the first capture to the
`delegate_task` call and `verifyMs` from the terminal read to the decision.
Results are `accepted`, `rejected`, `cancelled`, `reconciling` or `unknown`:

```json
{"schema":"axstack-assignment/1","key":"k3f9","phase":"outcome","dest":"d1","clock":"e1","result":"accepted","start":[1766300004200,1766300005100],"finish":[1766300400300,1766300401000],"rankMs":3500,"verifyMs":42000,"partial":false}
```

The window starts at the verified rollout instant, when installation was
verified on every host, and ends exactly seven days later. Then read the
driver threads with `t3_thread_read` and reply once to the owner in the
existing thread. Count work once per key by its last decision and report
rechecks separately. A placed key without an outcome counts as `unknown`;
held keys have no outcome. Drivers share no verified timeline, so count a
pair as strict overlap only for two accepted peer assignments from the
same driver thread and the same `clock` epoch, on distinct hosts proven by
different `dest` labels, with both bounds present, where the later start
upper bound precedes the earlier finish lower bound. Report every other pair,
including pairs across drivers, as unproven and make no speedup claim.
Overhead sums `rankMs` and `verifyMs`:

```json
{"schema":"axstack-assignment-week/1","window":{"from":"2026-12-21T06:00:00.000Z","to":"2026-12-28T06:00:00.000Z"},"assignments":{"total":12,"peer":5,"local":4,"held":3},"held":{"beforeRank":1,"rank":1,"recheck":1,"reasons":{"stale-quota":2,"mixed-install":1}},"rechecks":6,"outcomes":{"accepted":7,"rejected":1,"cancelled":0,"reconciling":0,"unknown":1},"duplicates":0,"clock":{"maxWidthMs":900,"partial":1},"overlap":{"pairs":3,"strict":2,"unproven":1},"overheadMs":{"total":512000,"median":45500,"max":98000},"remoteWriters":0}
```

[spec]: https://github.com/axatbhardwaj/axstack/issues/1038
[join]: https://github.com/axatbhardwaj/axstack/issues/1043
