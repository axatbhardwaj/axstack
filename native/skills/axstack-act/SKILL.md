---
name: axstack-act
description: Implement, repair and verify an approved change. Review the exact result against the research, spec, plan and observed effects.
---

# Act

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from
a bounded implementation request, ticket or approved plan. Verify original
intent, success criteria, execution authority, dependencies and an isolated
branch. Reuse prior evidence. A clear small request can supply its own plan
and proof.

Route missing facts to Observe, scope decisions to Orient and unresolved
design to Decide. Keep unrelated work moving.

## Build cleanly

- **Minimize reader load:** Prefer direct, modular code over single-use
  wrappers and comments that restate the code (KISS, YAGNI, SOLID). A PR
  can be as large as its approved spec and plan call for, as long as it
  stays aligned with that spec and avoids unasked abstractions or ceremony.
- **Outcome-oriented execution:** Retire superseded internal helpers, flags
  and compatibility shims once no live product or external caller relies on
  them (tests exercising only the retired path do not count as live
  callers). Never break external compatibility outside approved migration
  scope, and never delete unmerged, shared or foreign work without
  confirmation.
- **Boundary and type discipline (without internal bloat):** Validate
  untrusted and external inputs at entry, narrow types and invariants, and
  fail closed on malformed or missing required fields instead of guessing
  defaults. Do not wrap trusted internal calls in redundant defensive
  parsers or synthetic error-matrix tests.
- **Crash-safe and isolated (proportionate to real risk):** Keep persisted
  user intent separate from rebuildable caches, partition independent
  writers before adding locks, and make state writes atomic and retries
  idempotent where real partial-failure risk exists. Do not invent custom
  transaction journals, SHA-256 manifest engines or multi-stage switchers
  unless the approved spec explicitly requires them. Run parallel slices in
  isolated worktrees with separate ports and test data.
- **Attack the premise (2-fix stop):** After **two failed fixes** on the
  same hypothesis, stop patching. Name the shared assumption, compare
  keeping versus removing the mechanism and escalate to the owner.
- **Optimization swarm (performance work with multiple candidates only):**
  Skip the swarm when one obvious fix exists. When racing distinct
  optimization ideas against a measured bottleneck, split only the build
  work across isolated worktrees under one writing family (each worker
  proves correctness; keep builders and reviewers independent of scout
  notes). Benchmark one candidate at a time on a quiet host alternating
  baseline and candidate (never overlap benchmarks or run them alongside
  builds/tests; discard contended runs; retake a fresh baseline if the
  harness changes). Keep only correct candidates whose gains exceed noise,
  combine compatible winners and re-measure against the baseline (falling
  back to the best single winner if combining fails or gains less), then
  obtain the required outside review on what you keep.

## Prove and review

- **Test behavior, not implementation:** Drive checks through public
  interfaces with real inputs and assert observable outputs or state
  changes. Use a failing check first for reproducible bugs and risky
  regressions, then show it passing; drop vacuous or mock-echo tests once
  real behavior checks cover the defect; never call an unrun check a pass.
  Focus tests on real spec behavior and record speculative or hypothetical
  edge cases in the PR description instead of building synthetic test
  matrices.
- **Visible effects (WYSIWID) and empirical verification for working
  software; deterministic only for skills and docs:** For working software
  and UI interactions, exercise the real user path and a realistic failure
  or recovery case end-to-end on the best authorized target (not synthetic
  mocks alone). Verify displayed feedback matches actual underlying state,
  check producer and consumer sides across changed interfaces (including
  sibling installed consumers of a shared file or contract), capture
  screenshots for UI changes, run build, lint, format and test checks and
  state any untested gap explicitly — without building synthetic scale
  harnesses unless scale is in scope. For skills and Markdown docs, run
  deterministic checks (file, link, anchor and whitespace checks) plus diff
  review only — never spin up agent reruns or eval sessions to test skill
  updates.
- **Break and stress-test swarm (mandatory after non-trivial builds):**
  Skip only for tiny, obvious single-step edits; skills and Markdown docs
  stay deterministic-only. After building a non-trivial feature or system,
  run an adversarial
  [Shared board swarm](../axstack-observe/SKILL.md#shared-board-swarms)
  (2 waves on hard or high-risk systems) probing edge cases, malformed
  inputs, fault injection, race conditions, boundary invariants, recovery
  paths and load or stress behavior. Target local isolated instances only —
  never run fault injection or load against shared, staging or production
  services without explicit consent. Give every probe isolated ports and
  temp data (worktrees do not isolate services), keep performance timings
  strictly sequential on one quiet host and treat probes as throwaway
  (turn only confirmed breaks into lasting tests). Workers post
  reproducible `break` entries with exact repro steps and sources; `Neon`,
  `Opus` and `Sol` synthesize confirmed breaks versus noise so builders
  repair real defects before final review.
- **Independent verification (proportionate review):** Follow
  [Evidence and Council](../axstack-observe/SKILL.md#evidence-and-council).
  Obtain **one fresh outside reviewer** for ordinary changes (capped at 2
  rounds), or **two fresh high-effort outside reviewers** for high-risk or
  sensitive changes (auth, secrets, funds, migrations, production config,
  security). When a PR touches a security surface, pair review with the
  [Security audit swarm](../axstack-observe/SKILL.md#evidence-and-council)
  (Haiku, Terra and Helium scouts + one rotating outside-family SOTA
  synthesizer) to catch real exploitable risks without over-engineering.
  Reviewers block **only** on real bugs, unmet spec requirements
  or genuine security/data-loss risks; note non-blocking or hypothetical
  edge cases cleanly in the PR description instead of blocking.

Report the result, proof, limits, rollback and open work. Stop at the
authorized boundary. Check target protections and human consent before
publishing, merging, deploying or taking irreversible actions, and observe
the actual outcome afterward.
