---
name: principle-exhaust-the-design-space
description: Apply when a non-trivial design choice justifies comparing real alternatives.
user-invocable: false
---

# Exhaust the design space

Before committing to a hard-to-reverse architecture, compare two or three
structurally distinct designs or small throwaway prototypes side by side,
because tuning an initial draft hides leaner and safer paths.

- Contrast alternatives that differ in structure, data ownership or trade-offs
  rather than minor tweaks of one approach, so that the comparison exposes
  real blind spots.
- Include the smallest viable option alongside bolder designs and evaluate
  every candidate against identical constraints, failure modes and reversal
  cost, so that comparison stays fair.
- Keep throwaway spikes separate from production code in isolated scratch with
  capped time and revisions, disposable data, stubbed writes and explicit
  fidelity limits within [contracts](../axstack/references/contracts.md),
  because a quick probe tests one assumption without proving production
  readiness.
- Multi-model comparisons and parallel race prototypes are governed by
  [Council](../axstack-council/SKILL.md) and
  [T3 runtime](../axstack/references/t3-runtime.md).
