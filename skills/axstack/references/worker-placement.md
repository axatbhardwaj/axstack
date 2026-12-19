**Inactive until rollout authorization**

# Cross-host read-only worker placement

This companion covers the read-only join in the
[cross-host placement draft][spec] and [join ticket][join].
The five spent planning rounds and unresolved duplicate-writer finding
remain open. Independent security review and rollout are pending.

## Before ranking

Pin grant, reciprocal origin history, brief digest, repository, paths,
dependencies, base and required head. Use immutable Git objects or
verified artifacts in shared isolation. Preserve checkout, index and
refs, runtime bindings and high review effort outside all writing labs.

Require policy, tailnet access, reciprocal T3 routes, headroom and
a unique peer project. Keep unpublished or stacked peer inputs local
or held. `iobox` and `iosatellite` originate locally. Unattended
`iosatellite` requires closed-lid AC, SSH and T3. The ranker filters
before ranking and can fall back to the exact eligible local route.

Preserve original stamps. Fleet and slot evidence expires within
60 seconds. Bind each actual quota pool once per batch within
90 seconds. Bound the peer clock offset with driver send and receive
times bracketing the observation. Apply the oldest plausible expiry
using an applicable interval at most one second wide.

## Evidence contract

Call `derivePlacement` from `scripts/placement-reserve.js` with parsed
ranker `evidence`, a bound `driver` with environment and thread IDs,
and the trusted current `now` in epoch milliseconds. The caller
independently verifies the `history`, `verifiedRuns` and `coverage`.
The helper performs no I/O and reports `grantsAuthority: false`.

- Read unfiltered T3 `activity` pages in order from `afterPosition: -1`.
  Pair each `afterPosition` with the raw `read` in `history.pages`.
  Pin the last `position`, `itemId` and `observedAt` in `boundary`.
  An empty history uses position `-1` and null item ID. A changed
  boundary needs a fresh scan. Retrieve complete item text.
- Bind each original `runId` to independently verified driver
  `threadId` and `environmentId` in `verifiedRuns`. Keep original
  item and run IDs across wakes. Use completed, untruncated, local
  provider `assistant_message` items with `createdBy: agent` and
  an absent or null `senderThreadId`. The whole text is one compact
  `JSON.stringify` record with `schema: "axstack-placement/1"`.
- Every record carries `reservationId` and `kind`. A `reserve`
  pins `scope`, `binding`, `host`, `projectPath`, `label` and
  `writerLabs`. A `recheck` pins `reservationItemId`, `outcome`
  (pass or fail) and driver epoch milliseconds `expiresAt`. A `save`
  pins `recheckItemId` and the receipt checker's versioned `attempt`.

Only matched records establish transitions. Hold affected charges
on missing, truncated, foreign, malformed or conflicting evidence.
When the affected reservation is unknown, hold ranking until a
complete read. Keep actual delegation tool activity and send exact
`clientRequestId` with standalone `Placement-Original: <marker>` and
`Placement-Reservation: <reservationId>` lines in the request.

In `coverage.slots` match each `scope` and original `observedAt`,
`expiresAt`, `limit` and `occupied`. In `coverage.pools` match the
quota pool `id` and original stamp with its fixture concurrency
limit and occupied count. In both, list already counted reservation
IDs in `included` and independently prove the remaining `disjoint`
count for that snapshot. Input ranker slots start with zero
`reserved` because history supplies that count. Preserve both quota
percentage and time checks. Count shared pools once across hosts.
Unknown capacity or occupancy overlap excludes affected routes.

A `forReservation` recheck ranks that route and credits its own
already-held slot. Reported counts retain the charge. The helper
returns ranker `evidence` or a `hold`. Drivers can race a snapshot.

## Submit once and recover

1. Under sole serialized control, verify ready dependencies and
   disjoint paths. Rank and record the reservation before recheck.
2. Record the outcome from fresh history and facts. Save a versioned
   attempt after a fresh passing recheck in the same uninterrupted
   run. An earlier run may have created the reservation if it has
   no prior save or closure.
3. Before the call, rederive from fresh complete activity and facts.
   Revalidate the passing recheck and confirm neither the marker nor
   the request key has an earlier call. Require the saving driver's
   direct uninterrupted knowledge that it has issued zero calls for
   this attempt. Consume in-memory eligibility before invoking
   `delegate_task`. A new run or any replay starts without it.
4. After uncertainty, interruption or wake, make zero new submissions
   for that save. Retain the charge and reconcile complete paginated
   parent and peer history. Continue eligible disjoint work.

Close after an authentic failed recheck only when independent evidence
proves zero submissions from reservation through closure and rules out
later submission. Supply `closures` with `reservationId`,
`reservationItemId`, `recheckItemId`, `throughItemId`,
`zeroSubmissions: true` and `laterSubmissionPossible: false`.
A linked attempt removes this release option. Later conflicting
activity keeps the charge and the closed reservation ineligible.

Supply `reconciliations` with `reservationId`, `throughItemId`,
capture `observedAt` in driver epoch milliseconds and the receipt
checker's catalog `evidence`. The checker uses the current trusted
driver clock. Release requires matched affirmative nonlaunch or an
original stopped or terminal run with independent fresh settled-effects
proof and no pending or queued work. The optional trusted
`verifyNonlaunch` verifier must exclude in-flight, queued, delayed and
later starts. Empty searches, missing receipts, parent-only cancel
and replay keys supply no proof. A drift stop targets the original.

For a retry after proven nonlaunch or settled stop, reapply the
original gates with new reservation, attempt, marker and request key.
Verify original execution, immutable inputs and the scoped return
with the final checker. Writer acceptance also requires verified
quarantine. A rejected return needs a fresh driver decision and
checks before any new attempt.

Keep this reference unlinked pending separate activation authority.
Verify package and install paths, writer transfer and live capacity.
To roll back, stop placement and drain or verify settled effects
before restoring colocation. Preserve receipts and return evidence.

[spec]: https://github.com/axatbhardwaj/axstack/issues/1038
[join]: https://github.com/axatbhardwaj/axstack/issues/1043
