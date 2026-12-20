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

Preserve original 60-second fleet and slot stamps. Bind actual
quota pools within 90 seconds per batch. Bracket peer observations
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
- In inert version 1 fixtures, `coverage.slots` matches `scope`, `observedAt`, `expiresAt`,
  `limit` and `occupied`. `coverage.pools` matches quota `id` and
  original stamp with fixture concurrency limit and occupied count.
  List matched occupied reservation IDs in `included` and prove the
  remaining `disjoint` count for the same snapshot. Input ranker
  slots have zero `reserved`. Charge overlap once per host, lab and
  actual pool. Preserve quota time and percentage checks. Exclude
  stale or unmatched capacity. `forReservation` rechecks only the
  exact route, binding and checkout and credits its own held slot
  in ranking. Reported counts retain that charge.

### Live capacity

Derive version 2 evidence from live captures and verified `trustedOrigin`. Pin the
project, base and run. End the grant on interruption or run change without takeover.

- Match local MCP agent parentage through `parentThreadId` and the subagent relationship
  without `delegatedFrom`. Match remote `delegatedFrom` without local lineage.
- Read two complete active scans across all projects and subagents on each of five hosts.
  Preserve request bounds and match each provider to its actual lab.
- Capture `axstack quota status --no-cache --json` with its original time and peer clock bounds.
  Use the returned aggregate headroom and remaining directly.
- Require fresh, authenticated direct-directory and ancestor proof through `/` for a
  null peer project. Match the exact host, environment, project and checkout.

Cap placement at one per host and two fleet-wide, and total runs at four per lab and pool.
Apply tighter verified limits and charge all active, pending and unresolved demand. Deduplicate
only exact live peer identities. Hold remote writers. Serialize in the sole authorized run.

## Submit once and recover

1. Check dependencies and disjoint paths. Rank and record the reservation before
   recheck, because the exact route must be reserved before a pass can credit it.
2. Keep the same `createPlacementAdmission()` guard in memory from before live collection.
   Record a fresh pass and rederive with `forReservation`. Rank the exact private
   evidence with `axstack load --placement-evidence FILE --json`.
   Call `prepare(report, ranked, request)`, save, then refresh origin, inventory, quota and complete T3 activity.
   Confirm zero earlier calls for either marker or key and no intervening relevant activity.
   Rederive and rank. Require the exact request and unexpired proof at `consume(report, ranked, request)`
   immediately before the direct T3 `delegate_task`. The boolean reports only consumption.
   Discard after a gap or interruption even in the same run.
   For an exact local fallback, save a shared `schemaVersion: 2` attempt in the same environment.
   Apply local `launch-check.js compare` and `verify-cancel`. Keep the charge through the batch,
   because remote reconciliation cannot verify local settlement.
3. On wake or uncertainty make zero new submissions for that save.
   Retain capacity, search complete paginated parent and peer
   history under the original binding, and continue disjoint work.
   Target any drift stop at the original task.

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
