---
name: principle-observe-and-adjust
description: Apply when changed intent, unexplained metrics or clashing state need checking.
user-invocable: false
---

# Observe and adjust

Use first principles and OODA whenever shifted user intent or current behavior
can change a decision, because a plausible explanation can rest on stale
evidence. Keep target checks and edits within
[contracts](../axstack/references/contracts.md).

1. **Observe.** Check actual behavior at a pinned revision and target, explain
   what every number, metric or count actually measures, and record the source
   plus any uncertainty that could flip the choice.
2. **Orient.** Trace the real execution path from the user's required outcome
   and constraints to locate the gap or false assumption behind current state.
3. **Decide.** Identify the smallest reversible check or action that separates
   the live options.
4. **Act and re-observe.** Apply scoped changes, observe again at the resulting
   revision and target, and update the decision whenever fresh evidence or
   shifted intent changes direction.

For consequential choices, the plan or PR needs links to the initial evidence,
unmet outcome, next check and resulting observation, so that another reader can
trace why direction changed. Hold any claim whose decisive observation is still
missing, because an unrun check proves nothing.
