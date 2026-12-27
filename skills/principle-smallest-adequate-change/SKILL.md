---
name: principle-smallest-adequate-change
description: Apply when deciding whether to keep the current design, subtract or add scope.
user-invocable: false
---

# Smallest adequate change

Apply KISS and YAGNI when choosing a design or fix, because extra scope and
complexity tax every subsequent change.

- Compare leaving the current design intact or subtracting complexity against
  the smallest feasible change, because doing nothing or removing code often
  outperforms a new layer.
- Rule out keeping the current design or doing less only with a concrete unmet
  requirement, because hypothetical future needs cannot justify complexity
  today.
- Before tuning a guard, threshold or limit, check its callers and requirements
  and evaluate removing it first; retain the restriction solely if that check
  identifies a caller or concrete requirement that would break without it
  (checking and dropping an unneeded restriction covered by the task is routine
  simplification), because retuning idle bounds preserves dead complexity.
- Justify each larger boundary, option or layer with the specific constraint
  and cost it solves, so that scope stays tight.
- When trimming dead paths, never remove code that live product code or
  external callers still rely on (a test exercising only unused paths does not
  count as a live caller, while tests guarding active behavior stay), and never
  delete unmerged, shared or foreign work without confirmation per
  [contracts](../axstack/references/contracts.md).
- When the trade-off matters, the plan or PR needs the chosen option and
  discriminating evidence, so that reviewers can challenge claims of necessity.
