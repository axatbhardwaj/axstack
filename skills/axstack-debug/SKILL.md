---
name: axstack-debug
description: Use to reproduce a bug, failing test or regression, isolate its cause and hand off a verified repair target.
---

# Debug

Follow [contracts](../axstack/references/contracts.md). Preserve original
state and keep diagnosis separate from landing a fix.

1. **Reproduce the exact symptom.** Pin the revision, local changes,
   environment, inputs, expected outcome and observed failure. Prefer one
   runnable command at the nearest caller boundary. Capture the actual red
   output. For a flake freeze the seed, trial count, failure rate, elapsed
   time and comparison criterion. For UI use [verification](../axstack-implement/references/verification.md).
   For a slowdown freeze the [workload](../axstack-perf/SKILL.md) first.
2. **Minimize.** Remove one step, input or dependency at a time. Keep both
   the original and the smallest practical example. Check config, locks,
   persistent state, caches and recent changes against a known-good version.
   If a reliable loop is missing, report attempts and the smallest missing
   input. A neighboring failure cannot prove this diagnosis.
3. **Test explanations.** Rank plausible causes by the evidence. Predict
   an observable difference for each. Change one variable per probe, using
   traces, a debugger or a bounded bisect. Keep disposable probes isolated
   from product changes. Separate shared ports and data or serialize with a
   verified reset, because worktrees alone cannot isolate services.
4. **Trace the origin.** Follow the bad value to the first broken invariant.
   Identify the regression-test seam, inspect similar paths, and show why the
   prediction explains the failure. Preserve redacted commands and results,
   remove only your instrumentation and report unresolved causes as unknown.
5. **Hand off.** Give [Implement](../axstack-implement/SKILL.md) the cause,
   affected sites, both repros, proposed test and scope of an authorized fix.
   Use [Plan](../axstack-plan/SKILL.md) for a material redesign. Verify both
   repros and adjacent behavior after the repair.

Exclude probes and setup failures. Carry failed attempts across restarts
and recheck assumptions. Automatically use [Council](../axstack-council/SKILL.md)
after two failed fixes or sooner on stalls or moving symptoms, because a
new hypothesis needs testing. Resume authorized repairs with regression
proof under [review limits](../axstack-implement/SKILL.md#3-publish-and-review).
Never hide regressions with a bypass or a retry loop.
