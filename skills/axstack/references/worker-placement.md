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

Call `derivePlacement` in `scripts/placement-reserve.js` with ranker
`evidence`, driver epoch-ms `now` and independently verified inputs,
because the calculation cannot authenticate a source. The result always
reports `grantsAuthority: false`. Use the reported `hold` to stop the
affected route. Write passing `evidence` to a private 0600 file and rank
with `axstack load --placement-evidence FILE --json`, because the CLI
applies host headroom and the existing route gates.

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

Supply version 1 route facts without fixture `slots` or `quotaPools`,
so that the helper derives a version 2 advisory document from observations.
Keep the original source records and request bounds private.

- Provide `driver` with `environmentId`, `threadId`, `runId`, `projectId`
  and `batch`. Pass `trustedOrigin` separately from the request with
  those identities plus `originHost`, `base`, `grantId`,
  `approvalMessageId`, `parentThreadId`, `parentEnvironmentId`,
  `remoteWriters: false` and the four placement ceilings. Verify the
  original approval and grant in T3 and pin the grant item's ID in
  `scope.grantId`, because a copied grant cannot designate another driver.
  End the grant on interruption or run change without takeover.
- Supply `live.origin` with `environmentId`, original driver-ms
  `sentAt` and `receivedAt`, matching T3 `thread`, original active `run`,
  original `grant` activity item and verified `project`
  (`id`, `repo`, `checkoutPath`), because the grant binds the already
  running owner-designated origin and the actual project. For a local
  MCP-created agent subagent, use raw `parentThreadId` and
  `relationshipToParent: 'subagent'` with no `delegatedFrom`.
  For a cross-environment delegated origin, match raw `delegatedFrom`
  and hold conflicting local lineage.
- Supply all five `live.hosts`, each with `host`, `environmentId`, verified
  `providers` and two `scans`. Each provider maps `providerInstanceId`
  to `lab` and the identical lab key as `quotaPoolId`. Each scan has
  all pages from cursor 0 with `request`, T3 `result`, driver-ms
  `sentAt` and `receivedAt`. Query all projects and include subagents
  with statuses preparing, queued, starting, running and waiting.
  Hold unstable identities, statuses or incomplete pages, because
  a hidden active or queued run consumes capacity too.
- Supply `live.quota` with `host`, driver-ms capture bounds `sentAt`
  and `receivedAt`, and verbatim `status` from
  `axstack quota status --no-cache --json`. Supply `clockBrackets` for
  a peer source, because the command's original `now` timestamp controls
  freshness. Use aggregate headroom and remaining directly. A lab's
  known live pool is shared across the fleet.
- Exclude a peer project with null repository identity only with
  an independently authenticated `nonRepositories` entry for its
  exact host, environment, project and checkout, because the null
  alone leaves its identity unknown. Preserve the peer clock stamp.
  Include ordered `directories` from the exact checkout through
  `/` with each `path`, `direct: true`, and observed empty
  `gitMarkers`. Hold missing paths, links, access errors and Git
  markers in any ancestor.

Cap `maxPlacementWorkersPerHost` at one and
`maxPlacementWorkersFleet` at two. Cap `maxTotalActiveRunsPerLab`
and `maxTotalActiveRunsPerSharedPool` at four, because all active
and pending runs consume lab and pool capacity. Apply lower verified
limits in `totalByHost`, `totalByLab` or `totalBySharedPool`.
Charge every unresolved reservation across its host, lab and pool.
Deduplicate only when the original verified live peer has the same
environment, thread, run and binding as the inventory observation.
Hold remote writers. Serialize admissions in the single designated
run, because a point-in-time scan cannot fence unrelated launches.

## Submit once and recover

1. Under sole serialized control, check dependencies and disjoint
   paths. Rank and record the reservation before recheck. Save an
   attempt after a fresh authentic pass in the same uninterrupted
   run. A prior run can reserve without a save or closure.
2. Before live collection in the uninterrupted run, construct
   `createPlacementAdmission()`, because a saved attempt carries no
   submission opportunity. After recording the pass, rederive through
   that pass with `forReservation` and rank the exact result. Call
   `prepare(report, ranked, request)` with the exact planned direct
   request before saving. Retain the same guard in memory.
   After saving, refresh origin, inventory, quota and complete T3
   activity. Verify zero earlier calls for the marker or key and no
   intervening relevant activity. Rederive and rank the exact result.
   Consume with `consume(report, ranked, request)` immediately before
   the driver's direct T3 `delegate_task` call, because eligibility
   depends on the intact run, exact request and unexpired evidence.
   The boolean only reports consumption. Discard on interruption
   or a gap even if T3 keeps the same run ID.
   For an exact local read-only fallback, save a `schemaVersion: 2`
   attempt with the same environment and shared isolation, because
   version 1 describes a remote receipt. Apply the existing local
   `launch-check.js compare` and `verify-cancel` procedures. Keep the
   local save charged through the batch, because remote reconciliation
   cannot establish local settlement.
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
