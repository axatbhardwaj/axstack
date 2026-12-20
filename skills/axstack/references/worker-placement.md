**Inactive until rollout authorization**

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
default keeps no valid observation out. Bind actual quota pools within
90 seconds per batch. Bracket peer observations
with driver send and receive times. Allow an applicable offset
interval at most one second wide and use the oldest plausible expiry.

## Evidence

Call `derivePlacement` in `scripts/placement-reserve.js` with parsed
ranker `evidence`, `driver: {environmentId, threadId}`, trusted driver
`now` in epoch milliseconds and the independently verified inputs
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
  actual pool. Preserve quota time and percentage checks. Exclude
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
and digest on both rechecks. Hold activation pending proof of that uninterrupted process.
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

Keep unlinked in source and packages pending separate rollout
authority. Verify release and install paths, live capacity and
writer transfer before activation. Roll back by stopping placement
and draining or proving settled effects before restoring colocation.
Preserve original receipts and return evidence.

[spec]: https://github.com/axatbhardwaj/axstack/issues/1038
[join]: https://github.com/axatbhardwaj/axstack/issues/1043
