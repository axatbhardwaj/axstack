---
name: principle-attack-the-premise
description: Apply when a failure repeats or two fixes fail on the same underlying issue.
user-invocable: false
---

# Attack the premise

When a bug comes back or two repair attempts miss, step back from incremental
patches and scrutinize their underlying premise, because another tweak on a
faulty mental model just reproduces the failure. Follow
[Debug](../axstack-debug/SKILL.md) and keep target checks and edits within
[contracts](../axstack/references/contracts.md).

- Name the premise shared by prior attempts, list rival explanations tagged as
  evidence or conjecture, and give each rival a discriminating check and
  observable outcome that separates it from the others (not a repro fitting
  multiple explanations); report every causal link still unverified.
- Reproduce the smallest failing counterexample and trace the first broken
  condition rather than patching symptoms. Fix the responsible boundary within
  approved scope, preferring an executable regression check (confirmed red on
  the defect first, then green once fixed) or structural repair over a
  reminder; improve reusable guidance with the prevented failure for
  procedural causes and leave broader repairs with their owner. Never call an
  unrun check a pass.
- Boundary evidence belongs together: failing case, repair and passing proof
  (or unrun check). After two failed fixes or a stall, stop patching variations
  and hand the attempts, shared premise, separated explanations, discriminating
  checks and unverified gaps to the owner for
  [implementation recovery](../axstack-implement/SKILL.md#3-publish-and-review)
  with a changed approach and fresh proof.
