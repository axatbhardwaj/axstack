---
name: principle-outcome-oriented-execution
description: Apply when replacing legacy internal APIs or cutting dead compatibility shims.
user-invocable: false
---

# Outcome-oriented execution

Deliver the requested user or caller outcome directly and retire superseded
internal APIs instead of maintaining dead compatibility shims, because dual
paths multiply drift and maintenance bugs.

- Trace the stated outcome back to the exact callers and contracts that must
  move, so that work stays tied to real results rather than proxy churn.
- Remove obsolete internal helpers, flags or legacy paths only after no live
  product or external caller depends on them—a test exercising only the retired
  path does not count as a live caller, while tests guarding active behavior
  stay—because premature removal breaks live callers while leftover shims cause
  drift.
- Never break external or cross-repository compatibility outside approved
  migration scope, and never delete unmerged, shared or foreign work without
  confirmation per [contracts](../axstack/references/contracts.md).
