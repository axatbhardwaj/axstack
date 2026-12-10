## Review the candidate

This section applies to peer and authored PR modes.

1. **Pin the brief.** For an implementation candidate, verify remote confirmation
   of the candidate SHA before reviewer dispatch under the
   [candidate-publication boundary](../../axstack/references/candidate-publication.md).
   For manual adopted-PR maintenance under
   [Repair and publication](../../axstack-watch/references/repair-publication.md),
   confirm the exact local candidate SHA with `git rev-parse` in the owned
   worktree, pin the remote pre-repair head and current base, and review code and
   reply bodies before publication. Record the PR URL, exact candidate SHA,
   current base, applicable intent or spec/ticket identity and acceptance,
   exclusions, authority, and all six angles. In authored mode, record the
   author's actual provider and model from the T3 launch receipt in the
   dispatch brief; a `Claude-Session` trailer is attribution, not provenance.
   In authored mode, verify provenance for every package, integration and repair
   contributor against the supported snapshotted author binding, using actual T3 sessions.
   All contributors must satisfy the applicable authored-review route; divergent
   or unknown provenance without a supported mapping holds the candidate.
   Include package tips, integration ancestry/input identities and combined
   acceptance in the brief; package passes alone do not establish joined correctness.
2. **Materialize the mode-required review.** Immediately before dispatch, read
   [T3 runtime](../../axstack/references/t3-runtime.md), then apply exactly one
   branch below. For every reviewer, apply
   [Reviewer workspaces and evidence](../../axstack/references/t3-runtime.md#role-dispatch-by-permitted-writes)
   before async `delegate_task`; report-only scope does not waive checkout isolation or
   private per-dispatch artifacts. Peer reviewers each use a separate driver-made disposable detached checkout.
   Authored reviewers must use native `isolation:"worktree"`.
   Authored reviewers must `cd` into their own worktree and verify its resolved path differs from the driver's before inspecting the pinned revision.
   Authored reviewers must check out and verify the exact candidate SHA and pinned base inside that worktree.
   Preserve private evidence before removal.
   - **Peer:** first review requires exactly two independent final reviewers from the routing snapshot:
     `axstack-reviewer-peer-neon` in `mixed` or `axstack-reviewer-primary` in single-provider presets or `mixed` snapshots lacking it, plus `axstack-reviewer-peer`.
     Send both the identical six-angle brief, with no first-pass cross-read or children.
     The mixed peer pair is cross-family (Neon medium + Opus medium), with independence
     from separate sessions, the identical brief and an isolated first pass.
     Follow-up instead uses the one reviewer and bounded brief in [Peer mode](../SKILL.md#peer-mode-colleague-pr).
     Peer verifiers use fresh other-role sessions with the same checkout isolation.
     Apply Peer mode's corroboration brief and per-direction batching after first-pass receipts.
   - **Authored:** exactly one eligible independent reviewer from this complete
     mapping:

     | Preset | Actual author provider/class | Reviewer role (configured class/effort) |
     | --- | --- | --- |
     | `mixed` | `codex/sol` | `axstack-reviewer-secondary` (`claude/opus` medium) |
     | `mixed` | `claude/opus` | `axstack-reviewer-primary` (`codex/sol` high) |
     | `codex-only` | `codex/sol` | `axstack-reviewer-secondary` (`codex/terra` high) |
     | `claude-only` | `claude/opus` | `axstack-reviewer-secondary` (`claude/sonnet` medium) |

     Separate diligence does not count as a reviewer receipt; the one authored
     reviewer receipt carries Scope.

     From the recorded exact model ID, derive its class and match provenance
     on provider/class; record effort, but never use effort to create a mapping.
     An ID with no class is `INCOMPLETE`. Any other author provenance for the
     selected preset is unsupported and `INCOMPLETE`, including its secondary
     reviewer model, Astra, Luna, or Fable. Report the exact provenance gap and
     ask the user. Never derive a reverse pairing from slot position. The
     reviewer covers the complete brief alone. No package, integration, repair
     contributor or owner session may review the joined candidate, even if its
     role or provider label changes.

   Mixed authored review is cross-provider. Single-provider review uses different
   models, not cross-provider independence. The claude-only explanation exception
   is session independence only for explanations: separate Opus 5.5 author medium
   and Sonnet reviewer medium sessions.
   It never permits same-model code review or a cross-provider-independence claim.

   For the existing high-stakes Opus high author / Sol high checkpoint route,
   an eligible current non-author, non-owner checkpoint can satisfy the authored
   final review after revalidation against the pinned brief. Preserve Sol high
   effort and spawn no redundant final reviewer. If a required reviewer is
   unavailable, report that exact model gap, mark review `INCOMPLETE`, and ask
   the user; do not lower effort or choose any automatic fallback.
   Rejection, timeout, quota and auth failures hold affected work without substitution.
   Reviewers have no quota failover.

   Continue only when session receipts prove the required models, non-author
   independence, actual author provenance where applicable, and exact brief.
   Follow the [Scope verdict](../../axstack/references/diligence.md#scope-verdict)
   with the brief's risk class. For an implementation candidate the reviewer
   returns the Scope verdict after publication at the confirmed remote head and
   pinned base, so that the verdict binds the published head. For an adopted-PR
   repair the reviewer returns the Scope verdict at the exact local head and pinned
   base before publication under [Repair and publication](../../axstack-watch/references/repair-publication.md),
   because that route publishes only reviewed code.
   For a release PR or risk PR, also dispatch `axstack-diligence` independently
   alongside the reviewer on the same exact revision and base, because both
   readings must judge one revision. A diligence
   `FINDINGS` receipt returns validated findings to the same author in the same
   round; it is not an extra `REQUEST_CHANGES` round.
   `Scope: FINDINGS` uses that same repair route; `Scope: UNKNOWN`
   holds merge-ready. Refresh both after every head or base change
   outside [carry-over](../../axstack-watch/references/readiness.md#review-carry-over), because each verdict read one head and base.
3. **Inspect all six angles.** In the first peer review each reviewer covers every angle;
   in authored mode the one reviewer covers all six angles. Peer follow-ups use
   only the bounded checks in Peer mode instead of this full inspection:
   1. Security and trust boundaries, including supply-chain checks when a
      manifest or lockfile changes a dependency.
   2. Correctness, failures, and edge cases. When a diff touches concurrency,
      locks, queues, caches, shared state, or async workflows, check liveness
      (progress to completion), deadlock freedom (cycle-free waits),
      linearizability (atomic read-your-writes visibility), and graceful
      degradation under dependency failure. Check accidental scaling and cost
      regressions even without a performance claim.
   3. Integration and regressions: load [Blast radius](../../axstack/references/blast-radius.md),
      find what the change breaks beyond the diff, and grade the one fact it
      is safe because of on the evidence ladder; below "ran it" is unproven.
      Check observability and rollout safety only when the diff changes a
      failure path, migration, stateful rollout or user-facing behavior.
   4. Requirements, acceptance, and user behavior.
   5. Architecture and solution design, including SOLID and credible simpler
      alternatives. Only when the scope identity carries a sketch, compare
      the architecture with the [design lens](../../axstack/references/design-lens.md)
      sketch and red flags. A deviation from a `Binding` line without an
      accepted spec revision is a finding.
   6. Simplicity and maintainability: KISS, YAGNI, and cyclomatic complexity
      where measurement is useful. Never invent a metric or demand an
      abstraction merely to satisfy a principle.

   For each check triggered under angles 1-3, load
   [Non-functional checks](../../axstack/references/non-functional-checks.md).

   Before claiming a test is missing from CI inspect the complete file and actual CI step result.
   Under the existing angles, check added, changed, and removed test hunks
   against [Test value](../../axstack/references/test-value.md). For removed tests,
   inspect the named keepers. Removing a test without a named keeper or
   vacuity/obsolescence evidence is a finding. Peer mode remains report-only.
   Prose-contract review verifies the test's declared removal, inversion, and
   paraphrase controls rather than unbounded synonym fuzzing; re-review rounds
   verify fixed findings without inventing fresh adversarial mutation probes on
   unchanged semantics.

   The authored reviewer checks the `Revert` line against the diff.
   Follow [Revert line](../../axstack/references/candidate-publication.md#revert-line)
   for its format and classification.
   Record the `Revert` line in the review receipt.
   Rate a wrong or missing `Revert` line at least `medium` under [Finding severity](../SKILL.md#finding-severity).

   In authored mode under angle 6, verify the recorded shape against the pinned head and base.
   A mismatch between the recorded and measured total is a finding.
   Verify full totals and bulk buckets with their reproducible command.
   Treat size flags as informational only.
   Size alone must never block review, reject a PR, require split attempts or
   cohesion/exception rationale, or hold approval.
   Review the actual footprint, complexity, and required context, incrementally when needed.
   Approval requires sufficient review coverage.
   Report INCOMPLETE when required coverage is missing.
   Routine shape decisions remain autonomous driver decisions; size alone
   never requires user approval. Escalate only when that work exposes an
   existing material-scope, security, downtime,
   data-loss, major-design-risk, or unavailable-model hold.

   In authored mode also under angle 6, independently classify the pinned diff. When it contains
   code or agent-instruction changes, load
   [Simplify the diff](../../axstack/references/simplify-diff.md) and independently
   verify both the simplification receipt and the relevant diff; for excluded
   prose, verify the receipt's `not-applicable` evidence without loading the
   reference. A simplification finding names the concrete location, consequence,
   and simpler behavior-preserving alternative. Preserve trust boundaries,
   accessibility, meaningful why-comments, uncertainty, and authority; do not
   turn this judgment into a deletion quota or score.

   In authored mode, verify the applicable spec, ticket, or intent acceptance, executable
   evidence, exact candidate SHA, current base, and affected integration
   boundary, plus rendered interaction evidence for relevant UI work through
   [UI verification](../../axstack/references/ui-verification.md). A
   passing test is insufficient when it checks the wrong behavior. Call out
   seeded regressions, inadequate checks, and every unverified boundary. Every
   mode-required receipt follows [Capture receipts](../../axstack/references/capture-receipts.md)
   and records judgment, coverage and findings without a finding quota.

   If a `verify-<app>` skill covers affected behavior, the authored reviewer runs its base-revision Launch and Doctor against the pinned final head in its detached checkout.
   For an `axstack-verify create` PR, the reviewer drives the candidate's recipe because the base has none.
   The author never performs this review drive.
   The reviewer drives each affected feature and records that drive as the `Final-head check`.
   Delegate browser drives to `axstack-ui-verifier` with the feature file path; device drives follow [UI verification](../../axstack/references/ui-verification.md#android-device-and-webpwa-dual-run)'s dual-run trigger.
   Running the applicable surface counts as spin-up; a CLI run qualifies.
   Use loopback and isolated instances under [axstack-verify](../../axstack-verify/SKILL.md#isolate-every-attempt).

   In authored mode, and for peer blockers in the first review or the
   single-reviewer full-diff fallback, name each finding's defect class and list every
   instance of that class in the pinned diff and dependent surfaces: callers, sibling docs,
   README, and tests. A later instance of an already-named class is a coverage
   miss; record it as such rather than treating it as a new kind of defect.
   Never apply the defect-class sweep to ordinary peer notes after disposition validation.

   In authored mode, for an accepted scope explicitly marked structure-preserving, verify its
   preserved contract, listed files, old-revision green characterization, and
   the same checks green on the new revision, plus applicable artifact or
   equivalence evidence. Do not demand a fabricated red. Bugs or new behavior
   require separately accepted scope and the normal strict red-green path.

   Example: `Ticket criterion: an expired invite returns 410. Observed: the
   handler returns 200 and creates a session. Consequence: expired links remain
   usable.`
4. **Reconcile findings without voting.** The owner verifies findings and uses
   focused checks to resolve contradictions. For peer unresolved disagreement,
   use the verifier route under [corroboration](peer-mode.md#corroboration).
   Reviewer votes never settle correctness.
   Accepted package-local fixes return to their exclusive author; integration-only
   fixes go to the integration author. Split cross-package findings with explicit
   prerequisite order, preserving one per-PR budget. Account for each finding as
   validated, rejected with evidence, fixed, or explicitly unresolved.
5. **Bind the current revision and base.** Peer follow-ups apply Peer mode,
   including author replies and closed-point finality. The following refresh
   rules apply to authored mode. Any authoring change makes prior
   receipts stale. Refresh each mode-required receipt for the new exact SHA and
   current base except a passing authored receipt carried under
   [review carry-over](../../axstack-watch/references/readiness.md#review-carry-over),
   because a clean base-only move keeps its review. Reuse unchanged evidence and
   inspect the delta plus affected behavior when sufficient; broaden review after a
   larger scope or behavior change or a base change outside that carry-over,
   because a carried receipt already covers a clean base move. A checkpoint receipt is reusable only after revalidation
   proves its reviewer remains eligible and its scope, evidence, all six angles,
   and acceptance cover the current brief. Otherwise obtain a new eligible
   receipt, without adding reviewers beyond the selected mode.

