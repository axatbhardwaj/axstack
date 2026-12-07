# Test-audit campaign

Use when explicitly authorized for a multi-package or full-suite test purge
under [Improve](../../axstack-improve/SKILL.md)'s Test-audit lens. Single-owner
audits stay in [Test value](test-value.md).

## 1. Inventory and baseline

Inventory every test file in scope with static signals (size, test count,
helpers, skips) and baseline per-file timings (runner JSON reporter) on a
pinned base before cutting. Record the exact baseline command, runner flags,
and pre-existing failures; ignore unreliable local browser timings when
evaluating cost.

## 2. Parallel batched rubric audit

Audit files in parallel batches against one [Test value](test-value.md) rubric
that keeps tests naming a realistic production bug you would actually fix soon
and marks low-value checks for deletion (type-redundant checks, trivial
wrappers, copy/styling assertions, mock mirrors, duplicates with a surviving
twin, redundant `.each` or table rows, exotic inputs, cosmetic edges, and
dev-tooling internals).

Keep core orchestration/event sourcing, protocol translation, auth/permission/
secret boundaries, persistence/migrations, git/worktree safety, connection/sync
flows, and documented perf, compiler, or budget guards.

## 3. Multi-pass over-cut safety review

Before applying cuts, run independent over-cut review passes across security,
permission, data-loss, migration, and whole-file cuts to restore sole guards:

1. **Sensitive-cut pass:** review security, permission, data-loss, and
   browser-cost cuts.
2. **Targeted audit pass:** inspect sensitive whole-file deletions, migration
   tests, high-cut core files, and non-JS or eval gaps.
3. **CI history pass:** check the CI flake or bug history ledger and restore
   tests that previously caught real code-fixed bugs in CI.

## 4. Mechanical application and recovery

Apply deletions mechanically with AST matching by
`(describe path, title, occurrence)` where supported rather than ad-hoc edits.
Follow with automated cleanup of unused wrappers, imports, and locals, and
restore file-header directives. Revert `.each` or table row trims that narrow
inferred row types and break typechecks.

## 5. Follow-on hygiene and verification

When authorized for full-suite cleanup, clean dead test-only exports,
zero-caller test helpers, and unused devDependencies (such as via `knip`),
update explicit CI test lists, runner configs, and shard weights scaled by
measured speedups, and independently review every non-test production edit to
verify zero unintended behavior changes. Run full typecheck, lint, format, and
suite verification, and report a before/after table of test counts and wall
time per package on the same command and machine.

## Delete-only purge

A delete-only purge applies the [Test value](test-value.md#delete-only-purge-mode)
mode in step 2 and checks its safety floor in step 3. Step 4 only deletes.
Report the exact test count and runtime before and after.
