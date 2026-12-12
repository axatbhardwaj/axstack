---
name: axstack-perf
description: Use for performance diagnosis, benchmark design or bounded optimization of a measured user path.
---

# Performance

Apply [contracts](../axstack/references/contracts.md). Start a regression
with [Debug](../axstack-debug/SKILL.md). Discovery produces a recommendation.
Run authorized changes through [Implement](../axstack-implement/SKILL.md).

1. Define the user path and cost in useful units. Freeze the command, dataset,
   concurrency, versions, hardware, cache state and production-like settings.
   Confirm that work happens inside the timed interval, errors are counted and
   output is correct. Prove the harness detects a known difference.
2. Capture repeated baseline runs. Use profiles or counters to identify the
   limiting resource, its share of total time and a plausible upper bound.
   Set a target, noise threshold and finite attempt and time budget before
   editing. Discard contended measurements, because unrelated load can
   dominate the observed gain.
3. Try the cheapest credible approach first. Eliminate work, reuse it, reduce
   it, defer it, move it off the critical path, overlap it or make the operation
   cheaper. Test one change at a time in isolation. Count failed experiments
   against the budget. Parallelize only non-contending preparation.
4. Alternate baseline and candidate runs under matched conditions. Report
   median, range, sample size, error count and tail latency where relevant.
   Check cost and correctness across the whole path. Keep a change only if its
   gain exceeds noise with all correctness checks green. Revert rejected edits
   before the next experiment. A harness change requires a fresh baseline.
5. Stop at target or budget. Give before and after, absolute and relative
   delta, conditions, rejected attempts, remaining bottleneck and raw evidence.
   Label unmet targets and untested environments.

Adapted from the MIT [pstack benchmark checklist](https://github.com/cursor/plugins/blob/e43c7ee26e0038c6c1fa8380dd34ce86ff94cb2a/pstack/skills/benchmark-checklist/SKILL.md)
and the perf-issue and hillclimb playbooks in [pstack](https://github.com/cursor/plugins/tree/d0ef80d86795816da932a153458c5dbe192d294e/pstack/skills/).
