# Context-Rot Prevention, Claim Narrowing, Rotation, Cross-Host Stream Placement, and Stream Policy — r9, draft

Authoritative location: `docs/specs/context-rot-stream-drivers.md` (repository Markdown)
Status: Draft r9
Base ref: `4e91bcd4` (`v0.97.0`)

## Decision brief

**Outcome.** Coordinators keep every Stream Driver scoped to one spec/PR stack, prevent context rot through claim narrowing, `watching` downgrade, and receipt-backed Driver/Coordinator rotation, place sibling Stream Drivers onto idle linked fleet workers over ordinary `remote` routes, and pass a deterministic stream policy object from Coordinator to Driver.

**Problem.** In production (`IC @defi.com`), one `wallet-core` Stream Driver (`wc-send-r2`) accumulated 246 runs / 2,821 items across multiple specs, while the Coordinator reached 347 runs / 3,590 items:
1. `scope-claim.js` makes `repoWide: true` a one-way ratchet until `--full` release (after all PRs merge), blocking sibling Drivers on the same repo/host (**CLM-1–CLM-6**).
2. Shared glue files (`Cargo.lock`, `error.rs`, `fixtures/manifest.json`, generated bindings) collide across branches, forcing Drivers to grab `--repo-wide` up front (**CLM-1–CLM-2**).
3. No stream-per-spec enforcement, standing backlog grant, rotation handoff, or cross-host Coordinator placement existed — pushing Coordinators to overload one Driver (**CLM-7–CLM-9**, **POL-1–POL-3**, **STR-1–STR-5**, **PLC-1–PLC-4**, **DOC-1–DOC-5**).

**Before / After.**
- *Before:* Driver A grabs `--repo-wide` for Spec 1 → PRs open → Spec 2 cannot admit on the same host → Coordinator overloads Driver A (context rot) or manually bypasses claims on another host.
- *After:* Driver A claims feature paths + mutual `--shared-paths` (or narrows `--repo-wide` → paths, or downgrades to `watching` once PRs are open) → Coordinator admits fresh Driver B for Spec 2 under standing backlog authority (locally or on an idle linked worker via `stream-placement`) → heavy Drivers and Coordinators rotate via two-phase receipt-backed transfer while inheriting structured stream policy.

**Included scope.**
1. **Stream-per-spec boundary, anti-rot ceilings, and standing backlog grant** (`STR-2`, `STR-5`, `DOC-1`): one immutable `specRef` per Driver, mechanical `stream-health` fact checks, and standing backlog launch authority for a user-named track.
2. **Claim narrowing, `watching` downgrade, mutual `--shared-paths`, and `transfer`** (`CLM-1`–`CLM-9`): pure `scope-conflict.js`, per-author shared-file assignment, safe `watching` + reactivation, and two-phase claim transfer with v0.97.0 backwards compatibility.
3. **Structured stream policy and Coordinator `streams.json` fence** (`POL-1`–`POL-3`, `STR-1`–`STR-4`): 4-key authenticated policy notice, `streams-apply` cross-host conflict fence + wake-schedule tracking, locked all-writer Coordinator rotation, and restart-safe legacy migration.
4. **Autonomous cross-host Stream Driver placement** (`PLC-1`–`PLC-4`, `DOC-1`–`DOC-2`, `DOC-4`): `stream-placement` planner purpose over ordinary `remote` routes, remote-safe `dispatch-plan --verify`, on-the-fly `t3_project_create` readback, and cross-host backstop reads forwarding `environmentId`.
5. **Single-sourced prose, global instructions, and user-gated budget bump** (`PRB-1`, `DOC-1`–`DOC-5`): canonical reference updates, compact `src/instructions.js` edit, full contract-test updates, and separate user-gated `prose-budget.json` PR E.

*Factual note:* Cross-host placement preserves the codebase's existing JSON `routed: true` marker (`fleet-route-plan.js:145`), not `[AXSTACK-ROUTED]` (which does not exist in this repo).

**Excluded scope.**
- Legacy C3b `remote-author-coordinator` route (`fleet-facts.js:166`, `fleet-dispatch.js:23`, `src/instructions.js:27`): stays **OFF** unchanged. Cross-host Stream Drivers use `request.role: "driver"` over ordinary `remote` routes with local destination authors.
- Spontaneous launches outside an explicit or standing user grant.
- Driver self-rotation without Coordinator orchestration; unrequested Coordinator self-rotation (Coordinator rotation requires explicit user request).
- Remote non-Driver Coordinator workers (`--caller coordinator --kind task` remains `tier-coordinator-local-only`).
- Cross-Coordinator locking between independent Coordinators on separate hosts (fencing applies to all streams registered with one Coordinator).
- Editing `tests/workflows/prose-size.test.js` or running `npm publish` locally.

**Trade-offs, settled decisions, and risks (linked to requirements).**
- *All 5 items in 8 PRs* (Q1 settled; **A1–A3, B1–B2, C1, E, D**): unlocks cross-host placement alongside claim/rotation fixes.
- *Standing backlog authority* (Q2 settled; **STR-2, DOC-1, DOC-4**): removes per-stream launch friction within an explicitly named backlog/track while keeping spontaneous launches forbidden.
- *Mutual `--shared-paths` + per-author assignment* (Q3 settled; **CLM-1–CLM-2**): a glue file is exempt across streams only when both claims declare it shared, and only one author within a stream owns it at a time.
- *Open-PR repair contention after `--narrow` or `--to-watching`* (**CLM-3–CLM-6**): if a sibling claims paths an open PR previously touched while Driver A is narrowed/watching, A escalates `request(dependency)`/`blocker` to Coordinator to arbitrate.
- *Prose budget PR E gates PR D and release* (**PRB-1**): aggregate headroom today is 616 B (`752,453 / 753,069` B). PR E modifies `tests/workflows/prose-budget.json` (never `prose-size.test.js`) and **stops at merge-ready for the user** per `AGENTS.md`; user merge of PR E unblocks PR D and the release. Draft D locally first to measure the exact delta, then size E once (+512 B margin).
- *Global instruction block* (**DOC-4**): replaces only the last two sentences of `src/instructions.js:15` (+84 B measured → `2,741 / 2,805` B, 64 B headroom per `fleet-instructions.test.js:130`), requiring release + reinstall on all 5 hosts (`io`, `iobook`, `iobox`, `iosatellite`, `axat-vps`).
- *Unverified until live pilots on `iosatellite`/`iobox`*: cross-host envelope delivery (`senderThreadId`), remote `t3_project_create`, remote worktree Drivers, live Driver rotation, live Coordinator rotation (backstop takeover + peer replacement), and named-host cross-host placement.

**Decisions needed from user (at approval checkpoint).**

1. **Cross-host route mechanism (departs from Align Q1 wording "reopens remote-author-coordinator"):**
   - **(Recommended) Keep legacy C3b `remote-author-coordinator` OFF and route cross-host Stream Drivers via `request.role: "driver"` over ordinary `remote` routes (`PLC-1`–`PLC-4`).** *Why:* In `fleet-facts.js:166`, `remote-author-coordinator` rejects non-`author` roles, while `fleet-route.js:8-10` already maps `request.role: "driver"` onto ordinary `remote` routes with `worktree-isolation` requested, and keeping C3b off keeps `src/instructions.js` within its 2,805 B cap. *Trade-off:* C3b stays disabled for remote non-Driver authors.
   - **Reopen C3b `remote-author-coordinator` in `fleet-facts.js` / `fleet-dispatch.js` / `src/instructions.js`.** *Trade-off:* Larger safety-surface expansion with no benefit for Stream Drivers.

2. **Rotation thresholds & Coordinator rotation authority (autonomy trade-off):**
   - **(Recommended) Driver rotation due at `>=120` runs or `>=2` merged/closed PR rounds (autonomous under Coordinator); Coordinator rotation due at `>=200` runs or `>=2,500` items, triggered under explicit user request (`STR-5`, `DOC-1`).** *Why:* Preserves the standing rule that a Coordinator cannot spontaneously launch another Coordinator thread; `stream-health` surfaces the user hold automatically. *Trade-off:* Coordinator rotation is not fully autonomous — it pauses for one user "go" (whereas fresh Stream Drivers and Driver rotations run autonomously under standing backlog authority).
   - **Authorize autonomous Coordinator self-rotation under a new standing rotation grant (and/or adjust the `>=2` PR rounds / `200`-run defaults).** *Trade-off:* Full autonomy for 300+ run Coordinators, but requires defining a new grant schema and relaxing `t3-runtime.md:106` / `src/instructions.js:15`.

3. **Approve r9 specification baseline** (with your picks on #1 and #2 above).

**Planning target.** Next Axstack release cycle (`v0.98.x`).
**Estimate.** 8 PRs across 4 delivery tracks (`A`: A1–A3 claims, `B`: B1–B2 envelopes/streams, `C`: C1 placement, `D/E`: prose budget + docs/instructions); ~3–5 engineering days equivalent, medium confidence (basis: ~5 helper scripts, 3 new subcommand families, ~18 test suites including concurrency/migration fixtures, plus live pilots on `iosatellite`/`iobox`).

---

## Design

```text
Usage:
  bun skills/axstack/scripts/scope-claim.js acquire  ... --paths src/send --shared-paths Cargo.lock
  bun skills/axstack/scripts/scope-claim.js release  ... --owner-thread-id <tid> --narrow --paths src/send --shared-paths Cargo.lock
  bun skills/axstack/scripts/scope-claim.js release  ... --owner-thread-id <tid> --to-watching --confirm-no-live-writer
  bun skills/axstack/scripts/scope-claim.js expand   ... --owner-thread-id <tid> --reactivate --paths src/send [--shared-paths Cargo.lock]
  bun skills/axstack/scripts/scope-claim.js transfer ... --owner-thread-id <old> --to-thread-id <new> --transfer-key <k> --confirm-no-live-writer [--coordinator-thread-id <coord>]
  bun skills/axstack/scripts/scope-claim.js transfer ... --accept --thread-id <new> --transfer-key <k> --checkout-path <abs>
  bun skills/axstack/scripts/envelope.js make --kind notice ... --policy '{"mergeMethod":"merge","autoMergeOnBaseOnly":true,"namedReviewer":"yep365","reviewerApi":"rest"}'
  bun skills/axstack/scripts/envelope.js streams-apply RT (--expected-sha256 <hex> | --init) --actor-thread-id <tid> --event <json>
  bun skills/axstack/scripts/envelope.js stream-health --role driver|coordinator --thread-read <json> [--pr-rounds <n>] [--stream-status <status>]
  bun skills/axstack/scripts/dispatch-plan.js --caller coordinator --role axstack-stream-driver --kind launch --recommendation <stream-placement-plan.json> ...

Shape:
  scope-conflict.js (pure, zero I/O: scopeConflict, overlap, normRepositoryId)
       ▲                                       ▲
       │                                       │
  envelope.js (streams-apply, policy,      scope-claim.js (narrow, watching,
    stream-health, locked owner fence)       sharedPaths, transfer under admission.lock)
       ▲                                       ▲
       └──── Coordinator (Tier 0) ─────────────┘──► fleet-route-plan (stream-placement, remote route)
                    │                                       │
                    └──► dispatch-plan (--caller coordinator --kind launch --verify)
                                   │
                                   ▼
                         Stream Driver (Tier 1, local or linked worker)

Binding:
  - Pure scope-conflict.js shared by scope-claim.js and envelope.js with symmetric checks & host-qualified checkouts[].
  - Per-author sharedPaths assignment; mutual cross-stream sharedPaths exemption on exact path equality only; --narrow never converts sharedPaths to exclusive paths.
  - Local cancelledTransfers[] prevents replayed offers or delayed accepts from installing a cancelled successor.
  - Strict lock order in envelope.js: always acquire streams.json.lock before checking existence -> <target>.lock; inbound rejects retired/rotated-out Driver senders under streams.json.lock.
  - stream-placement uses request.role:"driver" over ordinary remote routes; remote launch verification binds saved native launchReceipt.submittedClientRequestId to plan.

Flow + failure:
  1. --narrow tries to promote shared Cargo.lock to exclusive paths -> holds `scope` before mutating local claim (eliminating cross-host race).
  2. Watching reactivation after sibling took paths -> holds `conflict`, claim stays `watching` -> Driver escalates dependency to Coordinator.
  3. Transfer cancelled after offer -> local `transfer --cancel` persists `cancelledTransfers[]` + Coordinator `streams-apply cancel-driver-rotation` persists `cancelledRotations[]`, clears `pendingSuccessor`, drops provisional peer; replayed offer/delayed accept holds; retry allocates fresh `r<M+1>`.
  4. Crash between `rotate-driver` and peer removal -> `advance inbound` under `streams.json.lock` rejects rotated-out Driver sender (`peer-retired`).
  5. Old Coordinator races `advance`/`ledger-apply` with `--init` or `rotate-accept` -> `streams.json.lock` acquired before existence check serializes both -> old writer holds `actor`.
  6. Stale r2 launchReceipt / thread supplied against current r3 plan -> `verifyLaunch()` holds on `launchReceipt.submittedClientRequestId` mismatch.

We accept:
  - Coordinator `streams.json` as cross-host scope fence (single Coordinator scope) + remote direct claims for zero external DB/daemon.
  - Separate user-gated PR E for `prose-budget.json` sized from D's measured delta.

Rejected:
  - Enabling legacy C3b `remote-author-coordinator` -> conflates remote authors with Stream Drivers and violates C3b gates.
  - One-sided sharedPaths -> lets a sibling silently claim another stream's feature file.
  - Copying coordinator-runs/<tid>/ on Coordinator rotation -> duplicates state and requires tombstones.

Open: no open technical questions; 2 user decisions pending in Brief.
```

---

## Execution requirements

### Capability A1: Pure `scope-conflict.js`, mutual `--shared-paths`, and `--narrow`
Outcome: Drivers declare rebase-tolerant glue files with per-author exclusivity and narrow `repoWide` claims without releasing open PRs or author worktrees.
Produces: `skills/axstack/scripts/scope-conflict.js`, `scopeRef.sharedPaths`, author `sharedPaths`, `--shared-paths` on `acquire`/`expand`, `release --narrow`.
Consumes: existing `scope-claim.js` lock/store and path validation.

- **CLM-1 (Pure symmetric `scope-conflict.js`):** Create zero-I/O `skills/axstack/scripts/scope-conflict.js` exporting `overlap(a, b)`, `normRepositoryId(raw)`, and symmetric `scopeConflict(s, t)`. Each side supplies `{ environmentId?, checkouts: string[], prs: [{pr, headBranch}], branches: string[], issues: string[], repoWide: boolean, paths: string[], sharedPaths: string[], watching: boolean }`.
  - Precedence: `checkout` (checked only when `s.environmentId === t.environmentId`, or both omit `environmentId`; compares all `checkouts[]` including Driver + author checkouts) → `pr` → `branch` → `issue` → `repo-wide` → `path` → `shared-path`.
  - When `watching` is true on a side, that side contributes `paths: []`, `sharedPaths: []`, `repoWide: false` (retaining `checkout`, `pr`, `branch`, `issue`).
  - `repo-wide`: symmetric check `(s.repoWide && (t.repoWide || t.paths.length || t.sharedPaths.length)) || (t.repoWide && (s.paths.length || s.sharedPaths.length))`.
  - `path`: symmetric check for any overlap between `s.paths` and `t.paths`.
  - `shared-path`: symmetric check in **both** operand orders: a `sharedPaths` entry `p` is exempt **only** when the other side lists the **exact** same string `p` in its `sharedPaths` (and `repoWide` is false on both sides). Any `p` in `s.sharedPaths` overlapping `t.paths`, or any `q` in `t.sharedPaths` overlapping `s.paths`, or any `p !== q && overlap(p, q)` between `s.sharedPaths` and `t.sharedPaths`, returns `{ reason: 'shared-path', ... }`.
  - `scope-claim.js` maps `scopeConflict` results to existing `Hold('conflict', `${why} conflict with claim ${o.claimId}/${o.generation}`)`.
- **CLM-2 (`--shared-paths` on claim and author):**
  - Supported on `acquire` and `expand` (one of two bounded post-PR scope operations, alongside `--reactivate`, because `scopeConflict` runs). Reject `--repo-wide` combined with `--shared-paths` (`Hold('scope', ...)`). Enforce `!overlap(p, q)` between a claim's `paths` and `sharedPaths`. `sharedPaths` alone does **not** satisfy `hasSelector`.
  - Exact-file validation: require `--base-commit` when `cp === null` and `sharedPaths.length > 0`. Every `sharedPaths` entry must pass `validPath`, `guardAncestors` (on disk when `cp` exists, on `bind`, on `--narrow`, on `--reactivate`, and on author enrollment/reassignment inside `a.path`), and reject directories, symlinks, and gitlinks (`lkind !== 'dir' && lkind !== 'symlink'` on disk AND rejecting modes `040000`, `120000`, and `160000` in `treeModes(dir, rev, [p])` on disk and in `guardCommitted`).
  - Author-level assignment: add `--shared-paths <p...>` to `expand --add-author-checkout` and `--reassign-author-scope`, stored as `a.sharedPaths` (default `[]`; rejected with `--empty-scope` or `a.repoWide`). `authorsDisjoint(s)` enforces `a.sharedPaths ⊆ s.sharedPaths`, `!overlap(a.paths, a.sharedPaths)`, and that no two enrolled authors in the same claim hold the same `sharedPaths` entry concurrently.
  - Writer `check`: target `p` passes only if `within(p, a)` OR `a.sharedPaths.includes(p)`, rejecting `--write-mode link-entry|gitlink-entry` on `a.sharedPaths` targets and preserving `guardAncestors`, non-dir, and symlink-escape checks.
- **CLM-3 (`release --narrow` & v0.97.0 compatibility):**
  - `release --owner-thread-id <tid> --narrow (--paths <p...> | --empty-scope) [--shared-paths <p...>]`. Requires `state === 'active'` and `transfer === null`.
  - Strict non-widening / no-promotion rule: every new feature path in `--paths` must lie inside prior `paths` or prior `repoWide: true` — **never** promoted from prior `sharedPaths` (promoting a shared file to exclusive holds `scope`; exclusivity increases must go through central-first `expand`). Every new `--shared-paths` entry must lie inside prior `repoWide: true`, prior `paths`, or prior `sharedPaths` AND remain disjoint (`!overlap`) from the **resulting** `--paths` (so moving a file from prior directory `paths` to `--shared-paths` is valid only when the narrowed `--paths` no longer covers that file).
  - Runs `guardAncestors` + exact-file validation on `sharedPaths`, sets `repoWide = false`, preserves `prs`, `branches`, `issues`, and `authorCheckouts`, re-runs `authorsDisjoint(s)` (holding `scope` with evidence token `author-repo-wide` if any author still has `repoWide: true`), re-runs `scopeConflict()` under `admission.lock`, and requires `hasSelector`. Identical replay returns `action: 'replay'`.
  - Legacy v0.97.0 compatibility: normalize absent `sharedPaths`, `releasedPaths`, `releasedSharedPaths`, `transfer`, `ownerHistory`, `cancelledTransfers`, and author `sharedPaths` on read and before `acquire` replay `canon()`, keeping existing on-disk claims valid without migration.

Acceptance for A1:
- `tests/workflows/scope-claim.test.js` + pure `scope-conflict.js` tests verify: symmetric `shared-path` conflict in both operand orders; narrowing `repoWide` preserves PRs/authors; attempting to promote a `sharedPaths` file into exclusive `paths` via `--narrow` holds `scope` (tested across two independent claim stores); widening holds `scope`; moving a file from a dropped directory path into `--shared-paths` succeeds while keeping it under a retained directory path holds `scope`; repo-wide author holds `scope` (`author-repo-wide`) until reassigned; two authors in one claim where only the assigned author can write the shared file (`--empty-scope` author blocked); `040000`/`120000`/`160000` `sharedPaths` rejected; v0.97.0 legacy claim fixture replays cleanly.

### Capability A2: `watching` claim state and `--reactivate` (`skills/axstack/scripts/scope-claim.js`)
Outcome: Drivers in PR-watch wait release path exclusivity safely so sibling Drivers admit immediately, without restoring stale writer authority on reactivation.
Produces: `state: 'watching'`, `scopeRef.releasedPaths`, `scopeRef.releasedSharedPaths`, `release --to-watching`, `expand --reactivate`.
Consumes: A1 (`scope-conflict.js`, `sharedPaths`).

- **CLM-4 (`release --to-watching`):** `release --owner-thread-id <tid> --to-watching --confirm-no-live-writer`. Requires `state === 'active'`, `s.repoWide === false` (if `repoWide: true`, hold `scope` advising `release --narrow` first), `s.prs.length > 0` (else hold `scope` advising `--full`), zero pending/unbound author turns, and `transfer === null`.
  - Bumps `a.revokedBeforeTurn = a.authorizedTurns.length` for every enrolled author so no pre-watching bound `runId` can write after reactivation without a fresh authorized turn.
  - Saves `releasedPaths = [...s.paths]`, `releasedSharedPaths = [...s.sharedPaths]`, clears `s.paths = []`, `s.sharedPaths = []`, sets `state = 'watching'`. Exact replay when already `watching` returns `action: 'replay'`.
- **CLM-5 (Per-operation state matrix while `watching`):**
  - `expand` (all operations EXCEPT `--reactivate`): holds `claim-watching` (`state` must be `'active'`).
  - `release --drop-pr`, `--drop-branch`, `--drop-author-checkout`, `--full`: permitted in `active | watching` (when `transfer === null`; update `release --full` check explicitly). Because recording a PR also records its head branch (`scope-claim.js:471`), dropping the last PR while `watching` succeeds (the retained branch keeps `hasSelector` true); subsequently dropping the **last remaining selector** (e.g., last branch or issue) holds `scope` advising `release --full` (`scope-claim.js:914`), and `release --full` succeeds from `watching` once PRs and author checkouts are dropped.
  - `release --narrow`, `--to-watching`: require `active`.
  - `check` (Driver): passes in `watching` with `{ id: 'state', status: 'pass', evidence: 'watching' }`.
  - `check` (Writer): holds `claim-watching`.
- **CLM-6 (`expand --reactivate`):** `expand --owner-thread-id <tid> --reactivate (--paths <p...> | --empty-scope) [--shared-paths <p...>]`. Requires `state === 'watching'` and `transfer === null`.
  - Requested feature paths must pass `within(p, { repoWide: false, paths: s.releasedPaths })` (exceeding holds `scope`); requested `sharedPaths` must be a **subset-or-equal (`⊆`)** of `s.releasedSharedPaths` (allowing empty→empty and full restoration; exceeding holds `scope`, while new shared files may be added after reactivation via `expand --shared-paths` under CLM-2).
  - Runs `guardAncestors`, full exact-file validation (`CLM-2`: `lkind !== 'dir' && lkind !== 'symlink'` and rejecting `040000`/`120000`/`160000`) on `sharedPaths`, `authorsDisjoint(s)` (holding `scope` if any retained author's paths exceed the reactivated subset — Driver drops finished authors via `release --drop-author-checkout` while `watching`, or reactivates full `releasedPaths` and then runs `--reassign-author-scope`), and `scopeConflict()`. On conflict, holds `conflict` and leaves claim `watching`. On success, sets `state = 'active'` and clears `releasedPaths` and `releasedSharedPaths`.

Acceptance for A2:
- `tests/workflows/scope-claim.test.js` tests every cell of the state matrix: `--to-watching` holds on `repoWide: true`, 0 PRs, or pending turn; sibling admits overlapping path immediately; writer `check` and non-reactivate `expand` hold `claim-watching`; dropping the last PR while `watching` succeeds with retained branch, dropping the final remaining selector then holds advising `--full`, and `--full` succeeds from `watching`; pre-watching bound `runId` holds `turn` after `--reactivate` until a fresh turn is authorized; `--reactivate` passes for empty→empty and full `releasedSharedPaths` restoration, rejects a shared path that became a symlink/dir/gitlink while `watching`, holds `scope` on a previously unclaimed file, and holds `conflict` (staying `watching`) on sibling overlap.

### Capability A3: Two-phase claim `transfer` (`skills/axstack/scripts/scope-claim.js`)
Outcome: A heavy Driver transfers its live claim, worktree, and PR ownership to a fresh successor Driver with strict single-owner quiescence, durable cancellation history, and bounded dual-crash recovery.
Produces: `transfer` subcommand (`offer`, `--accept`, `--cancel`), claim fields `transfer`, `ownerHistory`, and `cancelledTransfers`, `--help` side-effect disclosure.
Consumes: A2 (`active`/`watching` states, `admission.lock`).

- **CLM-7 (`transfer` offer):** `transfer --owner-thread-id <old> --to-thread-id <new> --transfer-key <k> --confirm-no-live-writer [--coordinator-thread-id <coord>]`. Requires `state` in `active|watching`, `new !== old`, zero pending turns, `transfer === null` (exact replay `(old, new, k, coord)` returns `action: 'replay'`), and `k` not in `ownerHistory` **and not in `cancelledTransfers`**. Sets `transfer = { fromThreadId: old, toThreadId: new, transferKey: k, coordinatorThreadId: coord ?? null }`.
  - While `transfer !== null`, `expand`, `release` (except `--stale`), writer `check`, and Driver `check` all hold `transfer-pending`.
- **CLM-8 (`transfer --accept`):** `transfer --accept --thread-id <new> --transfer-key <k> --checkout-path <abs>` (`--checkout-path` required). Under `admission.lock`, verifies `transfer` matches `(new, k)` and realpath of `--checkout-path` equals `s.checkoutPath`. Sets `ownerThreadId = new`, bumps `a.revokedBeforeTurn = a.authorizedTurns.length` for all retained authors, appends `{ threadId: old, transferKey: k }` to `ownerHistory`, clears `transfer = null`, preserving `claimId`, `generation`, and `state`.
  - Exact replay returns `action: 'replay'` ONLY when `c.ownerThreadId === new && c.transfer === null && c.ownerHistory.at(-1)?.transferKey === k` and `--checkout-path` matches `s.checkoutPath`.
- **CLM-9 (`transfer --cancel` & dual-crash recovery):**
  - Owner cancel: `transfer --cancel --owner-thread-id <old> --transfer-key <k>` appends `{ transferKey: k, toThreadId: c.transfer.toThreadId, coordinatorThreadId: c.transfer.coordinatorThreadId }` to `cancelledTransfers` under `admission.lock` and clears matching pending `transfer` before accept (exact replay when `k` is already in `cancelledTransfers` and `transfer === null` returns `action: 'replay'`).
  - Same-host Coordinator dual-crash cancel (old Driver died after offer + successor failed before accept): `transfer --cancel --coordinator-thread-id <coord> --transfer-key <k> --transfer-non-accept-receipt <json>` (JSON receipt: `{ basis: "non-acceptance", evidence, successorThreadId, transferKey, ambiguousSends: false }`, distinct from launch `--pre-accept-receipt`). Authorized when `(c.transfer.coordinatorThreadId ?? c.coordinatorThreadId) === coord`; records `{ transferKey: k, toThreadId: c.transfer.toThreadId, coordinatorThreadId: coord }` in `cancelledTransfers` under `admission.lock` (so replay verifies `coordinatorThreadId === coord` cleanly) and clears `transfer = null`.
  - Remote dual-crash recovery (remote host where both Drivers are down and the claim store is remote): Coordinator never mutates remote claim stores over SSH; instead it escalates a **user hold** naming the exact destination-host `transfer --cancel` or `release --stale` command.
  - Disclose all `transfer`, `--narrow`, `--to-watching`, `--reactivate`, and `--shared-paths` flags and side effects in `scope-claim.js --help` per `AGENTS.md`.

Acceptance for A3:
- Unit tests verify: offer freezes `expand`, `release`, writer `check`, and Driver `check` with `transfer-pending`; accept with missing/wrong `--checkout-path` or wrong key holds; replay accept checks latest `ownerHistory` entry and `--checkout-path`; `offer → cancel → restart → repeat offer → delayed accept` holds on `cancelledTransfers` and keeps the old Driver as owner; reused `transferKey` holds; owner cancel and same-host Coordinator dual-crash cancel (including post-rotation offer recording current Coordinator) restore normal operations; old owner holds `actor` after accept; two concurrent `transfer --accept` processes serialize under `admission.lock` (one wins; second replays or holds lock-busy).

### Capability B1: Stream policy schema, `make --policy`, and `rotate` ask (`skills/axstack/scripts/envelope.js`)
Outcome: Fresh and rotated Drivers inherit exact repo/user policy as authenticated structured data, and Coordinator/Drivers exchange `rotate` requests.
Produces: policy validator, `make --policy <json>`, `msg-state.json.policy`, `rotate` ask in `TIERS`, v0.97.0 state backwards compatibility.
Consumes: existing `envelope.js` `make`, `check`, `advance`.

- **POL-1 (Policy schema):** Exact 4-key object (no extra or missing keys):
  - `mergeMethod`: `"merge" | "squash"`
  - `autoMergeOnBaseOnly`: boolean (auto-merge only PRs whose base branch equals the stream's base branch, never stacked intermediates)
  - `namedReviewer`: `null` or string matching GitHub login grammar `/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/` (rejects `/` team reviewers and leading/trailing/double hyphens; Coordinator populates only from explicit user-named reviewer)
  - `reviewerApi`: `"rest" | "graphql"`
  Policy is data only; it never overrides watch §5 or the merge-ready stop list.
- **POL-2 (`make --policy`, `check`, `advance`, and v0.97.0 compatibility):**
  - `make --policy <json>` validates `from.tier === 0 && kind === 'notice'` and serializes `policy` keys in fixed canonical order inside `canonical(e)` (so `check` `payload-match` authenticates it). `check` (`tier-admissible`) enforces `direction === '0->1'` when `policy` is present.
  - `advance` `send` accepts `event.envelope.policy`.
  - `advance` `inbound` updates `state.policy` only after provenance, dedupe, and non-late checks pass on a `0->1` `notice` carrying `policy` (ignoring late envelopes). On Coordinator rotation, `C2` continues `state.nextSeq` in shared `msg-state.json` under its own `senderThreadId` (never resetting `nextSeq` below retained `sent` entries); on the Driver side `lastSenderSeq[${C2}:${stream}]` starts at `0`, so `C2`'s policy notice is non-late and cleanly supersedes `C1`'s policy.
  - Effective stream policy = `stream.policy ?? streams.json.policy` (explicit per-stream override wins over Coordinator default; updating Coordinator default does not retroactively mutate existing streams unless Coordinator sends a new `0->1` `notice --policy`).
  - `parseState()` treats `policy` as optional on read (defaulting absent `policy` to `null` and validating `policy === null || validPolicy(policy)`), preserving full compatibility with existing v0.97.0 `msg-state.json` files.
- **POL-3 (`rotate` ask):** Add `"rotate"` to `ASKS`, `TIERS['0->1'].asks`, and `TIERS['1->0'].asks` (rejected on `1->1`).

Acceptance for B1:
- `tests/workflows/envelope.test.js` verifies: extra key, `mergeMethod: "rebase"`, `namedReviewer: "org/team"`, and `namedReviewer: "--flag"` each fail; tampered policy fails `payload-match`; `policy` rejected on `1->0`/`1->1`; v0.97.0 `msg-state.json` fixture without `policy` decodes cleanly; delayed old-Coordinator notice ignored while rotated Coordinator continuing `state.nextSeq` updates `state.policy` with pending sends preserved; `rotate` ask passes `0->1` and `1->0` and fails `1->1`.

### Capability B2: Coordinator `streams.json`, race-free all-writer fence, and `stream-health` (`skills/axstack/scripts/envelope.js`)
Outcome: Coordinators persist complete stream bindings, immutable `specRef`, cross-host conflict parity, wake-schedule tracking, race-free all-writer Coordinator rotation, crash-safe peer retirement, restart-safe legacy migration, and mechanical anti-rot health checks.
Produces: `envelope.js streams-apply` (writer), `envelope.js stream-health` (fact), locked `--actor-thread-id` owner fence + retired-sender guard on `advance`/`ledger-apply`, `AGENTS.md` helper list update + `tests/workflows/helper-rule.test.js` update.
Consumes: A1 (`scope-conflict.js`), B1 (policy validator), existing `fs-lock.js` discipline.

- **STR-1 (`streams.json` schema, RT storage, & `--init`):** Stored in the Coordinator's `RT` directory (`~/.local/state/axstack/coordinator-runs/<rootCoordThreadId>/streams.json` OR repo-mode `<git-common-dir>/axstack/runs/<coord-run>/streams.json`; Drivers keep their own separate `<git-common-dir>/axstack/runs/<driver-run>/` RT dir without `streams.json`). Directory name stays the root Coordinator's thread ID across same-host rotations.
  - Top-level: `{ version: 1, owner: { threadId, environmentId }, ownerHistory: [{ threadId, rotationKey }], pendingRotation: null | { toThreadId, rotationKey }, migrationComplete: boolean, policy: <policy>|null, streams: { [streamKey]: StreamEntry }, retiredStreams: [{ streamKey, specRef, retiredDriverThreadIds: string[], retiredAt }] }`.
  - `StreamEntry` (complete conflict parity with `scope-claim.js`): `{ specRef, grant: { kind: "explicit"|"standing", citation, backlog? }, driverThreadId, pendingSuccessor: null | { threadId, rotationKey }, environmentId: string|null, projectId: string|null, host: string|null, repositoryId, workspaceStrategy, checkoutPath: string|null, authorCheckoutPaths: string[], repoWide: boolean, paths: string[], sharedPaths: string[], branches: string[], prs: [{pr, headBranch}], issues: string[], baseRef, stackedOn: string|null, claim: { claimId, generation, state }|null, wakeScheduleId: string|null, intake: "open"|"closed", rotation: number, rotationHistory: [{ fromThreadId, toThreadId, rotationKey }], cancelledRotations: [{ threadId, rotationKey }], policy: <policy>|null, status: "launching"|"accepted"|"running"|"watching"|"settled"|"held" }`. While `status === "launching"` prior to placement resolution, `environmentId`, `projectId`, `host`, and `checkoutPath` may be `null` (populated on follow-up `upsert`).
  - `--init` accepts ONLY `{ type: "init", environmentId, policy? }`, setting `owner: { threadId: actorThreadId, environmentId }`, and **derives `migrationComplete` automatically** by inspecting **both** `progress.md` (any ledger row with `state !== "settled"`; settled streams record `state: "settled"` via `envelope.js advance local`, while legacy `done` rows remain unsettled until reconciled) **and** `msg-state.json` (any unprojected `pendingEffects` or active `streamRows` not yet projected): `false` if either is non-empty, `true` otherwise.
- **STR-2 (Events & invariants):**
  - **Global `1 Driver = 1 spec` uniqueness set:** `usedDriverIds` = all non-null `driverThreadId`, all `pendingSuccessor?.threadId`, all `rotationHistory[].fromThreadId` / `toThreadId`, all `cancelledRotations[].threadId` across every stream (unsettled OR settled), plus all `retiredStreams[].retiredDriverThreadIds` (`null` is ignored so aborted `launching` streams never block future launches).
  - `upsert`: while `migrationComplete === false`, only legacy-import upserts (`importLegacy: true`) are allowed; admitting any new stream holds `migration-incomplete`. Requires non-empty `grant.backlog` when `grant.kind === "standing"`; canonicalizes `repositoryId` via `normRepositoryId`; validates `policy` (if non-null).
    - Rejects any `streamKey` in `retiredStreams`, and rejects any non-null `driverThreadId` appearing in `usedDriverIds` for any other stream.
    - Preserves existing `pendingSuccessor`, `rotationHistory`, and `cancelledRotations` (never mutates them directly) and forbids setting `status: "settled"` while `pendingSuccessor !== null`.
    - Setting `status: "settled"` requires `settlementReceipt: { claimReleased: true, openPrCount: 0 }`. On existing stream: forbids changing `specRef` (`spec-immutable`), forbids changing non-null `driverThreadId` (must use `rotate-driver`), forbids decreasing `rotation`, forbids changing `intake` from `"closed"` to `"open"`.
    - Across unsettled streams (`status !== "settled"`): runs `scopeConflict()` (with `watching = entry.status === 'watching' && entry.claim?.state === 'watching'` and `checkouts = [checkoutPath, ...authorCheckoutPaths].filter(Boolean)`) on matching `repositoryId` across **all hosts** (host-qualified `checkouts`), holding `stream-conflict` on overlap.
  - `migration-complete`: verifies `msg-state.json` has zero unprojected `pendingEffects` AND every `progress.md` ledger row with `state !== "settled"` has a corresponding entry in `streams.json` (else holds `migration-incomplete`), then sets `migrationComplete = true`.
  - `close-intake`: sets `intake = "closed"`.
  - `prepare-rotation`: `{ streamKey, successorThreadId, rotationKey }` — rejects `stream.status === "settled"`, `stream.driverThreadId === null` (`launching`), or `rotationKey` already present in `rotationHistory` or `cancelledRotations`; exact replay on `(streamKey, successorThreadId, rotationKey)` returns `noop: true`; conflicting active `pendingSuccessor` holds `rotation-pending`; rejects `successorThreadId` already in `usedDriverIds`; sets `pendingSuccessor = { threadId: successorThreadId, rotationKey }`.
  - `cancel-driver-rotation`: `{ streamKey, successorThreadId, rotationKey, nonAcceptanceEvidence }` — evaluates exact replay **first**: if `(successorThreadId, rotationKey)` is already in `cancelledRotations` and `pendingSuccessor === null`, returns `noop: true`. Otherwise requires non-empty `nonAcceptanceEvidence` bound to `streamKey`'s launch key (`rotate:<coord>:<streamKey>:g<N>:r<M>`) and either the local `transfer --cancel` receipt (when a local offer was made) or explicit `noLocalOffer: true` (when aborted before offer). If `pendingSuccessor` matches `(successorThreadId, rotationKey)`, appends `{ threadId: successorThreadId, rotationKey }` to `cancelledRotations` and sets `pendingSuccessor = null`. On the pre-prepare branch (`pendingSuccessor === null` for a failed launch before `prepare-rotation`), additionally requires `successorThreadId` is **not** in `usedDriverIds` (preventing one stream from fencing another stream's live Driver) and `rotationKey` is unused. Cancelling a key in `rotationHistory`, a mismatched active `pendingSuccessor`, or a live `usedDriverIds` thread holds `rotation-conflict`. Attempt number `M` is derived as `rotationHistory.length + cancelledRotations.length + 1`, so after a cancel the next attempt uses the recomputed `r<M>` (i.e., `r<M_prev+1>`).
  - `rotate-driver`: `{ streamKey, fromThreadId, toThreadId, rotationKey, transferReceipt: { claimId, generation, fromThreadId, toThreadId, transferKey } }` — requires `pendingSuccessor` to exist and match `(toThreadId, rotationKey)`, validates `fromThreadId === stream.driverThreadId`, matching `claimId`/`generation`/`transferKey === rotationKey`, increments `rotation`, updates `driverThreadId = toThreadId`, clears `pendingSuccessor = null`, appends to `rotationHistory`. Exact replay on `(streamKey, rotationKey, fromThreadId, toThreadId)` returns `noop: true`; same `rotationKey` with different payload holds `rotation-conflict`.
  - `remove`: permitted ONLY when `status === "settled"` and `pendingSuccessor === null` (else holds `stream-not-settled`); deletes `streams[k]` and records `{ streamKey, specRef, retiredDriverThreadIds: [...new Set([stream.driverThreadId, ...stream.rotationHistory.flatMap(r => [r.fromThreadId, r.toThreadId]), ...stream.cancelledRotations.map(c => c.threadId)].filter(Boolean))], retiredAt }` in `retiredStreams`.
  - `policy`: updates top-level default `policy` (validated by POL-1).
  - `rotate-offer`: `{ toThreadId, rotationKey }` — forbids `toThreadId === owner.threadId`, reused `rotationKey`, or existing `pendingRotation`; freezes all non-rotation writes (`rotation-pending`).
  - `rotate-accept`: `{ rotationKey }` — requires `--actor-thread-id === pendingRotation.toThreadId`; swaps `owner.threadId`, appends old owner to `ownerHistory`, clears `pendingRotation = null` (keeps `owner.environmentId` on root host). Exact replay returns `noop: true`.
  - `rotate-cancel`: `{ rotationKey }` — owner-only while `pendingRotation` matches; clears `pendingRotation = null`.
- **STR-3 (Race-free locked all-writer fence, retired-sender guard & restart-safe legacy migration):**
  - Add optional `--actor-thread-id <tid>` to `envelope.js advance` and `ledger-apply` (`FLAGS` + `--help`; required whenever `streams.json` exists in `RT`, optional when absent for Driver/legacy compatibility).
  - **Strict lock ordering (fixes absent-file init race):** `advance` and `ledger-apply` ALWAYS acquire `streams.json.lock` **before** testing whether `streams.json` exists in `RT`. While holding `streams.json.lock`: if `streams.json` exists, validate it (corrupt file holds, never bypasses) and verify `owner.threadId === actorThreadId && pendingRotation === null`; for `advance inbound` in a Coordinator `RT` with `streams.json`, also reject any Driver sender whose `threadId` appears in any stream's `rotationHistory[].fromThreadId`, `cancelledRotations[].threadId`, or `retiredStreams[].retiredDriverThreadIds` (holding `peer-retired`, eliminating any crash window between `rotate-driver` and peer removal); then acquire `<target>.lock` (`msg-state.json.lock` or `progress.md.lock`) and hold `streams.json.lock` through the final `replaceAt` rename. `streams-apply` acquires only `streams.json.lock`. Disclose this lock order and all side effects in `envelope.js --help`.
  - Restart-safe legacy migration: a Coordinator with existing `progress.md`/`msg-state.json` projects any pending legacy effects first, initializes `streams.json` (`--init` auto-sets `migrationComplete: false` if any `progress.md` row has `state !== "settled"` OR `msg-state.json` has unprojected `pendingEffects`), imports all unsettled legacy streams (`importLegacy: true`, holding any repo whose legacy row lacks `specRef`/scope evidence until reconciled), and runs `migration-complete`.
- **STR-4 (Single source of truth & `AGENTS.md` inventory):** `streams.json` owns bindings, placement, specs, cross-host scope, wake schedule IDs, and policy; `progress.md` retains the message ledger, holds, and Coordinator backstop schedule ID (unchanged for `quiet-facts`). Update `AGENTS.md` helper list (and `tests/workflows/helper-rule.test.js` in this same PR B2) to add `envelope streams-apply` (writer), `envelope stream-health` (fact), and `scope-claim transfer` (writer).
- **STR-5 (Mechanical anti-rot fact check — `envelope.js stream-health`):**
  - Read-only fact subcommand: `envelope.js stream-health --role driver|coordinator --thread-read <json> [--pr-rounds <n>] [--stream-status <status>]`.
  - Polarity (documented in `--help`): `pass` = under ceiling; `fail` = ceiling reached (exit `2` on any `fail` or `unknown`); inapplicable role terms emit `n/a`.
  - `--role driver`: `intake-closed` fails if `runCount >= 100 || itemCount >= 1500 || streamStatus === 'watching'`, and emits `unknown` if `runCount < 100 && itemCount < 1500` and `--stream-status` is omitted; `driver-rotation-due` fails if `runCount >= 120 || prRounds >= 2` (1 PR round = one opened→reviewed→merged/closed PR cycle; emits `unknown` if `runCount < 120` and `--pr-rounds` is omitted); `coordinator-rotation-due` is `n/a`.
  - `--role coordinator`: `coordinator-rotation-due` fails if `runCount >= 200 || itemCount >= 2500`; Driver terms are `n/a`.
  - Missing `thread.runCount` or `thread.itemCount` (or `hasMore: true` when `thread.itemCount` is absent) emits `unknown`.

Acceptance for B2:
- `tests/workflows/envelope.test.js` (including updating line 261's directory listing to include `streams.json.lock`) and `tests/workflows/helper-rule.test.js` verify: `--init` in both `coordinator-runs/` and repo `runs/` modes (auto-deriving `migrationComplete` from both `progress.md` and `msg-state.json` `pendingEffects`, testing a crash between `advance` and `ledger-apply`); stale digest holds; two-process interleaving race between `advance`/`ledger-apply` (both when `streams.json` exists AND when initially absent during `--init` + `rotate-accept`) is serialized by `streams.json.lock`; crash between `rotate-driver` and peer removal still rejects old-Driver inbound messages via `peer-retired`; `prepare-rotation` guards settled/`launching`/reused-key and reserves `pendingSuccessor` across interleaved two-stream admissions; `cancel-driver-rotation` records `cancelledRotations`, survives `cancel → restart → replay → fresh r<M+1> attempt`, and rejects cancelling a committed key; `rotate-driver` requires exact `pendingSuccessor` + `transferReceipt` match; `upsert` preserves `pendingSuccessor`/`cancelledRotations` and blocks `settled` while pending; `retiredStreams.retiredDriverThreadIds` blocks reusing any current, settled, rotated-out, cancelled, or retired Driver (while `null` on aborted `launching` does not block); cross-host conflict parity table (shared fixture with `scope-claim.js`) matches identically; `stream-health` evaluates both roles, omitted `--stream-status`, omitted `--pr-rounds`, and missing counts.

### Capability C1: Cross-host Coordinator stream placement (`fleet-route-plan.js` & `dispatch-plan.js`)
Outcome: Coordinators place new or rotated Stream Drivers on idle linked fleet workers over ordinary `remote` routes while keeping Coordinator triage tasks local-only and legacy C3b off.
Produces: `intake.purpose: "stream-placement"` in `fleet-route-plan.js`, Coordinator placement tier & remote-safe `verifyLaunch` in `dispatch-plan.js`.
Consumes: existing fleet route facts (`request.role: "driver"`, ordinary `remote` routes), `t3_environment_read.machine` / `axnet-load`, and `dispatch-plan.js` `--launch-context`.

- **PLC-1 (`fleet-route-plan.js` `stream-placement`):**
  - Accepts `intake.purpose: "stream-placement"` with `request.role: "driver"` (ordinary `remote` route, never `remote-author-coordinator`), required `coordinatorThreadId` (must equal `input.origin.threadId`), `streamKey` (`^[a-z0-9-]{1,22}$`), and `grantCitation`.
  - Validates `intake.purpose` (`undefined | "stream-placement"`) and `placement-key` **before** `named-local`. Skips `already-routed` and `not-intake`; preserves `routed: true`. Unnamed automatic placement respects `config.intakeRouting` and `config.intakeSupport`; explicit `namedHost` pilot bypasses `intakeSupport` per `fleet-dispatch.md`.
  - Same-host handoff: if `selected === origin` for `stream:`, emits `disposition: "stay"` (`selected-local`); the Coordinator then uses the existing local launch path (`dispatch-plan.js --caller coordinator --role <Stream Driver> --kind launch` **without `--recommendation`**). `--recommendation` is passed to `dispatch-plan.js` only when `disposition: "launch"` (remote placement).
  - Launch key grammar: accepts `stream:<coordinatorThreadId>:<streamKey>:g<N>` OR `rotate:<coordinatorThreadId>:<streamKey>:g<N>:r<M>` (positive integers `<N>`, `<M>`). For `rotate:`, requires explicit `namedHost` matching pure input field `intake.existingHost`, and forces `disposition: "hold"` (never `stay`) if `namedHost` is unknown, excluded, or ineligible. Anything else holds `placement-key`.
  - Emits `purpose: "stream-placement"` on the plan JSON, `launch.title: "Driver: <streamKey>"`, `launch.clientRequestId: <launchKey>`, and `acceptanceOnly` prompt requiring `AXSTACK-ACCEPT <streamKey> <driverThreadId>` or `AXSTACK-HANDBACK <reason>` (matching `dispatch-plan.js:531-539`).
  - `bindIntakePlan()` returns `originEnvironmentId: input.origin.environmentId` alongside `destination`, `launch`, `intake`, and `fleetBinding`.
- **PLC-2 (`dispatch-plan.js` caller/purpose matrix — amending lines 265 & 1176):**
  - In `tierGap` (`dispatch-plan.js:265`), admit `--caller coordinator --kind launch --recommendation <plan>` **only** when `isStreamDriver(role)` AND `saved?.kind === 'intake-plan' && saved?.purpose === 'stream-placement'`; otherwise hold `tier-coordinator-launch`. (Same-host Coordinator launches omit `--recommendation`, preserving existing behavior.)
  - Enforce across **all** caller modes (`coordinator`, `driver`, omitted): any caller/kind/role other than `--caller coordinator --kind launch --role <Stream Driver>` passing a `purpose: "stream-placement"` plan holds.
  - Gate `dispatch-plan.js:1176-1177` (`tier-coordinator-local-only`) to `args['--kind'] === 'task'`, keeping Coordinator triage tasks local-only while admitting `stream-placement` Stream Driver launches.
- **PLC-3 (`dispatch-plan.js --verify --launch-context` remote safety & native launch receipt binding):**
  - Keep `expectedOriginCoordinatorId` **out** of the always-required `LAUNCH_CONTEXT_FIELDS` array (`dispatch-plan.js:395,407`) so local launches without `--recommendation` stay backwards-compatible; allow `expectedOriginCoordinatorId` as an optional launch-context key and validate it as required **only when `--recommendation` (`fleet`) is supplied** (at the `:1182` call site / `verifyLaunch()`, documenting it in `--help` at `:61`).
  - When `--recommendation` (`fleet`) is supplied to `verifyLaunch()`:
    - Verify `expectedEnvironmentId === fleet.destination.environmentId`, `expectedProjectId === fleet.destination.projectId`, `expectedTitle === fleet.launch.title`, `expectedStreamKey === fleet.intake.streamKey`, `expectedOriginCoordinatorId === fleet.intake.coordinatorThreadId`, and `fleetBinding` (`configDigest`, `destinationSnapshotId`, `destinationCapabilitiesDigest`, documenting `reads.fleetBinding` and `reads.launchReceipt` in `--help`).
    - Require saved native **`reads.launchReceipt`** (`{ submittedClientRequestId, threadId, firstRunId }`, captured from the `t3_thread_launch` call arguments + returned thread/run result) and verify `launchReceipt.submittedClientRequestId === fleet.launch.clientRequestId`, `launchReceipt.threadId === expectedThreadId`, and `launchReceipt.firstRunId === expectedFirstRunId` (preventing stale `r2` launch evidence from verifying against an `r3` plan).
  - When `expectedEnvironmentId !== fleet.originEnvironmentId` (remote host), compare remote paths (`expectedWorktreePath`, `thread.worktreePath`, `expectedRepoRoot`, `projectWorkspaceRoot`, `checkoutHead.worktreePath`) using strict lexical canonical-absolute-path checks — **never** calling local `realpathSync()`, and emitting `fail` (not `unknown`) for a present non-canonical remote path (relative, `..`, `//`, trailing `/`), reserving `unknown` for omitted fields.
- **PLC-4 (`dispatch-plan.js --help`):** Update `--help` (`dispatch-plan.js:61` and coordinator tier lines) to document Coordinator `stream-placement` Stream Driver launches, optional `expectedOriginCoordinatorId` (required with `--recommendation`), `reads.fleetBinding`, and `reads.launchReceipt` while keeping `--kind task` local-only.

Acceptance for C1:
- `tests/workflows/dispatch-plan/{tiers,launch-verify,io-0113,intake,fleet}.test.js`, `tests/workflows/fleet-route-intake.test.js`, and `tests/workflows/fleet-route-eligibility.test.js` verify: `stream-placement` plan output feeds directly into `dispatch-plan --verify --launch-context` and passes (including remote path absent locally AND unrelated local path sharing the same string); negative test supplying current `r3` plan (`fleet.launch.clientRequestId: ...:r3`) with `r2` `launchReceipt` / thread / first run holds; present non-canonical remote path emits `fail`; default same-host admission (without `expectedOriginCoordinatorId`), `named-local` (`stay` → local launch without `--recommendation`), and same-host rotation (both `root` and `existing_worktree`) all pass launch verification; wrong callers (`driver`, omitted, `--kind task`, non-Stream-Driver) hold; `rotate:` without `namedHost === existingHost` or unavailable `namedHost` holds (never `stay`); `--kind task` still holds `tier-coordinator-local-only`; `remote-author-coordinator` stays off.

### Capability E: Prose budget bump (`tests/workflows/prose-budget.json`) — USER-GATED PR
Outcome: Raise `aggregateBytes` ceiling to D's exact measured Markdown byte total + 512 B margin (keeping `alwaysLoadedBytes` unchanged at `45000`).
- **PRB-1:** Draft PR D locally first to measure the exact delta, then open PR E touching **only** `tests/workflows/prose-budget.json` (never `tests/workflows/prose-size.test.js`). PR E **stops at merge-ready for the user** per `AGENTS.md`.

### Capability D: Prose contracts, recipes, global instructions, and test updates
Outcome: Document every new rule once in its canonical file, update `src/instructions.js` within its 2,805 B cap, and update all affected prose/installer tests.
Produces: updates to `skills/axstack/references/{t3-runtime.md,fleet-dispatch.md,fleet-route-schema.md,routing.md,lifecycle.md}`, `skills/axstack-watch/SKILL.md`, `src/instructions.js`, `docs/{concepts.md,workflows.md,installation.md}`, and test suites below.
Consumes: A3, B2, C1, and merged E (E is sized from D's draft delta and lands first so D passes CI).

- **DOC-1 (`t3-runtime.md`):**
  - Stream-per-spec (`specRef` immutable in `streams.json` and carried in proceed binding), `envelope.js stream-health` usage (Driver runs `--role driver` and sends `request(ask:"rotate")` at next idle boundary; Coordinator runs `--role driver` on backstop reads and `--role coordinator` on itself, raising a user hold on `fail`).
  - Standing backlog grant (`grant.kind: "standing"` with named `backlog`) authorizes one fresh Stream Driver per spec in that backlog; spontaneous launches remain forbidden.
  - `scope-claim.js` `--shared-paths` (mutual across streams, per-author inside stream, rebase glue files at merge), `--narrow` (never promotes shared→exclusive), `--to-watching`, `--reactivate`.
  - Symmetric central-vs-local scope ordering (covering `paths`, `sharedPaths`, `repoWide`, `branches`, `issues` via `request(ask:"dependency")` / Coordinator `reply` receipt): for every Coordinator-registered Driver (local or remote), reserve scope increases in `streams.json` (`streams-apply upsert`) FIRST before local `scope-claim` expansion; release selectors (`narrow`, `to-watching`, `settle`) locally FIRST and update `streams.json` only after local receipt.
  - Cross-host Stream Driver placement: `streams-apply upsert` reservation (allocating `<claimId> <generation>`) → `fleet-route plan (stream-placement)` (if `disposition: "stay"`, run local launch without `--recommendation`) → bounded SSH `git fetch` of pinned `baseRef` SHA under `t3-runtime.md:757` (no agent execution over SSH) → `t3_thread_launch` (saving `launchReceipt`) + `AXSTACK-ACCEPT` → bounded SSH read-only `checkoutHead` readback → `dispatch-plan --caller coordinator --kind launch --recommendation --verify --launch-context` → `AXSTACK-PROCEED` carrying `<claimId> <generation> <specRef>` + initial scope → remote Driver runs `scope-claim anchor` + `acquire --owner-thread-id` and returns receipt (on local conflict, sends `blocker`/`handback` and holds); preserve `routed: true`; wire wake schedule (`wakeScheduleId`) and forward `environmentId: stream.environmentId` on all remote orphan backstop reads (unreachable/incomplete stays `unknown`).
  - Stream policy object: sent via `0->1` `notice --policy`, persisted in `msg-state.json`, data only.
  - **New `## Stream rotation` section with exact binding recipes:**
    - **Driver rotation (8 steps, Coordinator-orchestrated):**
      1. Driver checks `stream-health`, verifies zero unfulfilled outbound requests, sends `request(ask:"rotate")` to Coordinator, pauses new author dispatches, and waits for any live author/forge action to finish (quiescence).
      2. Coordinator launches successor Stream Driver on the same host — using `workspaceStrategy: "root"` when the stream is a `root`-checkout Driver or `workspaceStrategy: "existing_worktree"` when it is a linked-worktree Driver — with `clientRequestId: rotate:<coord>:<streamKey>:g<N>:r<M>` (`M = rotationHistory.length + cancelledRotations.length + 1`; via `stream-placement` with `namedHost === existingHost` when remote, or local launch without `--recommendation` when same-host; a fresh `r<M+1>` retry tied to `cancelledRotations` is a receipt-backed rotation successor, not a failure replacement).
      3. Successor first run verifies provenance and replies `AXSTACK-ACCEPT <streamKey> <successorThreadId>` and waits.
      4. Coordinator pauses ordinary outbound sends to the retiring Driver and ensures every prior Coordinator request to that Driver has received a bound `reply`, verifies launch (`dispatch-plan --verify --launch-context`), persists `streams-apply prepare-rotation` (`pendingSuccessor`), enrolls successor as a Coordinator peer (`envelope.js advance peer`), notifies any enrolled sibling Drivers to **pause all outbound sends** to the retiring Driver and acknowledge drain, sends a bound **`reply`** (`re: <step-1-request-id>`) when the Driver initiated step 1 (skipping `reply` on Coordinator-initiated backstop rotation), and then sends old Driver `request(ask:"rotate")` carrying successor's thread ref.
      5. Old Driver verifies quiescence (no live writer/forge action, zero unfulfilled outbound requests, sibling drain acknowledged), runs `scope-claim transfer --owner-thread-id <old> --to-thread-id <new> --transfer-key r<M> --confirm-no-live-writer --coordinator-thread-id <coord>` (keeping its wake/watch armed until step 8!), and replies with the offer receipt. (Abort recovery branches on recorded offer state: reconcile any in-flight offer first; if an offer exists, run local `transfer --cancel` first and pass its receipt to `streams-apply cancel-driver-rotation`; if confirmed pre-offer abort, skip `transfer --cancel` and run `streams-apply cancel-driver-rotation` with `noLocalOffer: true` to clear any `pendingSuccessor`. In both abort paths, remove the provisional peer, confirm the old Driver still owns the claim, tell the old Driver to resume author dispatches, and send every paused sibling Driver a `0->1` `notice` to resume sending to the old Driver.)
      6. Coordinator sends successor idempotent `AXSTACK-PROCEED` carrying `r<M>`, `specRef`, and claim ref.
      7. Successor adopts the stream's run record and `msg-state.json`, runs `scope-claim transfer --accept --thread-id <new> --transfer-key r<M> --checkout-path <abs>` + `scope-claim check`, arms `watch_pull_request` (or fallback watch schedule) on every open PR, enrolls Coordinator/sibling peers (using `--owner <new>` for any retained open-PR author repairs; author-child completions still wake the old thread), and returns the accept + watch receipt; Coordinator runs `streams-apply rotate-driver`, removes the old Driver from its peer table (`envelope.js advance peer { remove: true }`; `advance inbound` under `streams.json.lock` also rejects retired senders even across a crash), and notifies siblings of the new peer so siblings resume outbound traffic to the successor. (If successor dies after accept before arming watch or reply is lost, Coordinator reconciles `pendingSuccessor` on backstop wake before retiring old wake.)
      8. Only after step 7's receipt, old Driver unwatches all PRs (`unwatch_pull_request`), deletes any owned per-driver wake schedule, and ends. (If an old wake fires after step 7, old Driver hits `actor` hold on `scope-claim check`, unwatches, and stops without mutating forge state.)
    - **Coordinator rotation (5 steps, same-host, explicit user request):**
      1. Old Coordinator verifies quiescence: zero `reserving` claims, zero `launching` streams, zero `pendingSuccessor`, zero `pendingSends`, zero unapplied `pendingEffects`, zero unfulfilled outbound requests, and zero unanswered inbound Driver requests (answer/drain first).
      2. Under explicit user request, old Coordinator launches or binds same-host successor Coordinator `C2` and verifies `C2` model/effort (`t3_thread_configure`).
      3. **Before `rotate-offer`**, old Coordinator sends each active Driver a `0->1` `notice` introducing `C2` (`refs:[{kind:"thread",value:C2}]`), completes `advance send`/`sent` while still owner; each Driver acknowledges by enrolling `C2`, **pausing all outbound sends** (`request`, `handback`, `milestone`, `blocker`, `notice`) to `C1` until step 5, and confirming zero unanswered outbound traffic to `C1`. Any boundary-crossing Driver message that arrived at `C1` before the pause acknowledgement **must be drained (and any request given a bound `C1` `reply`) before step 4 `rotate-offer`**.
      4. Old Coordinator runs `streams-apply rotate-offer`; `C2` runs `streams-apply rotate-accept` (atomically fencing old Coordinator out of `streams.json`, `msg-state.json`, and `progress.md` via `streams.json.lock`; `C2` ingests queued items only after accept, and a fenced `C1` stops on any later wake). Abort recovery before `rotate-accept` branches on recorded offer state: reconcile any in-flight `rotate-offer` first; if `pendingRotation !== null`, run `streams-apply rotate-cancel`; if confirmed pre-offer abort (`pendingRotation === null`), skip `rotate-cancel`. In both abort paths, old Coordinator sends every paused Driver a `0->1` `notice` to drop the provisional `C2` peer and resume outbound sends to `C1`.
      5. `C2` creates its own 60-min backstop schedule and records its ID in `progress.md` **before** old Coordinator deletes the old backstop schedule; `C2` sends each active Driver a `0->1` takeover `notice` (carrying `--policy` if set, continuing `state.nextSeq` under `C2`'s `senderThreadId`), Drivers remove old Coordinator peer and resume outbound sends to `C2`, and old Coordinator ends.
- **DOC-2 (`fleet-dispatch.md` & `fleet-route-schema.md`):**
  - Update `fleet-dispatch.md:9-10` to add the `stream-placement` carve-out and reword "replacement launches" to "failure replacements" (matching `host-bound-intake.test.js:19`), and add `stream-placement` to `fleet-route-schema.md`.
  - In `fleet-dispatch.md` step 2 (preserving the existing `clone` sentence checked by `intake-contracts.test.js:20`), add on-the-fly `t3_project_create` for an existing destination checkout with no registered project (require explicit `workspaceRoot`, verified git origin, complete paginated `t3_project_list`, create with directory creation disabled, then re-read paginated `t3_project_list` + `t3_project_read` and reuse exact matching project on concurrent create / lost reply).
- **DOC-3 (`routing.md`, `lifecycle.md`, `skills/axstack-watch/SKILL.md`):**
  - Add concise pointers plus the exact Coordinator-orchestrated rotation carve-out in `lifecycle.md` and `axstack-watch/SKILL.md` (preserving that standalone non-Coordinator transfers require explicit user request), staying within **`<=250` B total** across always-loaded `routing.md` + `lifecycle.md` (inside the 512 B headroom under `45000` B).
- **DOC-4 (`src/instructions.js` & `docs/{concepts,workflows,installation}.md`):**
  - Replace **only the last two sentences** of `src/instructions.js:15` (preserving the first two sentences: explicit user request / standing intake grant for top-level Drivers, and never using `t3_thread_launch` for delegated child threads) with:
    ``A Coordinator uses `t3_thread_launch` only for one Stream Driver per stream or its rotation successor, on its host or a linked worker. Cross-host `t3_thread_launch` is only one intake hand-off or one Coordinator stream placement, never remote workers, subagents or failure replacements.``
  - Measured delta: **+84 B** (`2,741 / 2,805` B, 64 B headroom per `fleet-instructions.test.js:130`). Leave `src/instructions.js:24` ("Never start a second driver while the first may exist") and `src/instructions.js:27` (`remote-author-coordinator`) intentionally **unchanged**, with `t3-runtime.md` carrying the rotation-successor and per-stream qualifiers.
  - Keep `docs/{concepts,workflows,installation}.md` (including `docs/installation.md:224`) consistent with shipped runtime.
- **DOC-5 (Complete test suite updates):** Update semantic contract tests in `tests/workflows/{multi-driver,host-bound-intake,pending-repairs,intake-contracts,hidden-author-docs}.test.js` and `tests/installer/{instructions,fleet-instructions}.test.js`:
  - Update `/replacement launches/i` assertions in `tests/installer/fleet-instructions.test.js:87-106` and `tests/workflows/host-bound-intake.test.js:19` to match `failure replacements` while retaining all assertions for the preserved first two sentences of `src/instructions.js:15` (`fleet-instructions.test.js:53`).
  - Rewrite the "same-host" Coordinator-rule assertions in `tests/installer/instructions.test.js` (lines 189–194, 237, 266–267, 301–308) and `tests/workflows/hidden-author-docs.test.js` (lines 171, 367) to match the updated Coordinator placement rule.
  - Add reducer tests for rotation traffic-drain interleavings: in-flight handback during Coordinator rotation, sibling dependency request during Driver rotation, outstanding Coordinator request to retiring Driver before step 5, `pause → offer → cancel → sibling request to old Driver`, `pause → abort before offer → request reaches original owner` for both Driver and Coordinator rotations, and mismatched pre-prepare `cancel-driver-rotation` rejected without fencing stream B's live Driver.
  - Every new frame must fail when removed/inverted and survive rewording.

Acceptance for D:
- `TMPDIR=<0700 dir outside $HOME> bun run test:all` passes 100% (including `prose-size.test.js`, `fleet-instructions.test.js`, and all updated contract tests).
- `verify-axstack` passes (Bun CLI, packaged helper `--help` listing all new flags/side effects/lock order, npm pack contents).
- Release + reinstall on all 5 hosts (`io`, `iobook`, `iobox`, `iosatellite`, `axat-vps`) after D merges.

---

## Verification decision

- Applicable verification skill: **`verify-axstack`** (`.agents/skills/verify-axstack/SKILL.md`) covers Bun CLI, packaged helper scripts, and npm package contents. No new verification skill needed.
- Per-PR strict TDD (`bun:test`) red → green evidence in private evidence folders.
- Full gate: `TMPDIR=<0700 dir outside $HOME> bun run test:all`.
- Post-merge real-target pilots on `iosatellite` / `iobox`:
  1. Two Drivers in a scratch repo: `repo-wide` → `narrow` → `watching` → sibling admits → `reactivate`.
  2. Live Driver rotation using actual T3 threads (both `root` and `existing_worktree`, including watch takeover + old watch wake test + late old-Driver request rejected by `peer-retired`/`peer-known`).
  3. Live Coordinator rotation (backstop takeover + peer replacement + drained inbound Driver dependency request and handback).
  4. Named-host cross-host placement pilot (`io`/`axat-vps` Coordinator → `iobox` Driver, including `t3_project_create` readback and cross-host `senderThreadId` delivery probe).

---

## Evidence and history

- **Source & Align:** User answers in thread `4f4b15a2-4096-4794-b19e-ccfffc129101` (Q1: all 5 items + on-the-fly fixes; Q2: standing backlog authority yes; Q3: mutual `--shared-paths` + `narrow` + `watching` yes). Context from `IC @defi.com`.
- **Opus Planner receipt:** `axstack-planner-opus` (`claude-opus-5-5` high, `fix-context-rot:planner-opus:a1`) — adopted.
- **r1–r7 receipts:** Iterative triad + diligence refinement.
- **r8 receipts (all addressed in r9):**
  - `axstack-diligence` (`fix-context-rot:diligence:r8`): **`PASS`** (0 high, 0 medium, 0 low).
  - `axstack-advisor-neon` (`fix-context-rot:advisor-neon:r8`): **`AGREE`** (0 high, 0 medium, 0 low).
  - `axstack-advisor-claude` (`fix-context-rot:advisor-claude:r8`): **`AGREE`** (0 high, 0 medium, 3 low — all 3 folded into r9).
  - `axstack-advisor-codex` (`fix-context-rot:advisor-codex:r8`): `REVISE` (0 high, 1 medium — folded into r9).
- **r9 receipts:** pending dispatch.
- **Approval:** pending user checkpoint.
- **Change log:**
  - `r1`–`r8`: Iterative triad + diligence refinement.
  - `r9`: Branched Driver and Coordinator rotation abort recovery on recorded offer state (reconcile in-flight offer; skip local `transfer --cancel` / `rotate-cancel` on confirmed pre-offer abort; clear `pendingSuccessor` with `noLocalOffer: true`; resume paused peers/old Driver author dispatches and drop provisional `C2` peer) + added `pause → abort before offer → request reaches original owner` tests for both rotation types; checked exact replay first in `cancel-driver-rotation`.
