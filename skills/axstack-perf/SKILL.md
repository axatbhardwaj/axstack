---
name: axstack-perf
description: Use for performance diagnosis, benchmark design or bounded optimization of a measured user path.
---

# Performance

Apply [contracts](../axstack/references/contracts.md). Start regressions with
[Debug](../axstack-debug/SKILL.md). Discovery yields a recommendation. Use
[Implement](../axstack-implement/SKILL.md) for authorized changes.

1. Define user path and cost in useful units. Freeze command, dataset,
   concurrency, versions, hardware, cache state and production-like settings.
   Verify work stays inside the timed interval, count errors and check output
   correctness. Prove the harness detects a known difference.
2. Record repeated baselines. Use profiles or counters to find the limiting
   resource, its share of total time and a plausible upper bound.
   Set target, noise threshold and finite attempt and time budgets before
   editing. Discard contended measurements, because unrelated load can
   dominate the observed gain.
3. Try the cheapest credible approach first. Eliminate, reuse, reduce or defer
   work, move it off the critical path, overlap it or make it cheaper. Test
   each change in isolation. Count failed experiments against the budget.
   Parallelize only non-contending preparation.
4. Alternate baseline and candidate runs in matched conditions. Report median,
   range, sample size, error count and relevant tail latency. Check whole-path
   cost and correctness. Keep a change only if its
   gain exceeds noise with all correctness checks green. Revert rejected edits
   before the next experiment. A harness change requires a fresh baseline.
5. Stop at target or budget. Report before, after, absolute and relative
   deltas, conditions, rejected attempts, remaining bottleneck and raw evidence.
   Label unmet targets and untested environments.

Adapted from the MIT [pstack benchmark checklist](https://github.com/cursor/plugins/blob/e43c7ee26e0038c6c1fa8380dd34ce86ff94cb2a/pstack/skills/benchmark-checklist/SKILL.md)
and the perf-issue and hillclimb playbooks in [pstack](https://github.com/cursor/plugins/tree/d0ef80d86795816da932a153458c5dbe192d294e/pstack/skills/).
