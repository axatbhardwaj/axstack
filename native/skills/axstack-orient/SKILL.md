---
name: axstack-orient
description: Grill me about an idea, challenge assumptions, clarify requirements or agree on scope before design. Use for a standalone interview.
---

# Orient

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from
the user's idea even if no research report exists yet. Identify who is
affected, what happens today and what counts as success. Link the user's
own words and amendments to the intended outcome.

Name a concrete example that could pass the plan yet fail the user, so both
designers and reviewers can test the direction itself.

## Grill me

1. **Observe first:** Check what already works and resolve factual
   questions through Observe before asking the user. For non-trivial
   scoping or planning that depends on broad codebase, caller, doc, or
   prior-art facts, run a [Shared board swarm](../axstack-observe/SKILL.md#shared-board-swarms)
   first. Never stall on a fact you can verify yourself. If records
   disagree, name the conflict.
2. **Attack the premise and choose the smallest adequate change:** Test
   assumptions against a concrete example. Push back candidly with evidence
   when doing nothing, subtracting complexity or removing an unneeded guard
   beats building something new. For non-trivial planning or ambiguous
   scope (skip only for tiny, obvious single-step requests), run a
   **planning and premise swarm** via
   [Shared board swarms](../axstack-observe/SKILL.md#shared-board-swarms)
   (reusing step 1's frozen board when it already covers the premise) so
   cheap workers surface hidden constraints, live callers and
   counter-examples on the board and frontier synthesizers (`Neon`, `Opus`,
   `Sol`) challenge the premise before locking scope — reserving
   [Council](../axstack-observe/SKILL.md#evidence-and-council) for
   consequential or genuinely disputed choices.
3. **One material question at a time:** Map which decisions depend on
   others. When scope crosses module or service boundaries, name each side's
   independent contract upfront so unrelated concerns stay decoupled. Ask
   only material user decisions whose prerequisites are settled. Put the
   recommended option first with its trade-off, then wait.
4. **Prune and converge:** Record each answer, close settled branches and
   revisit affected assumptions. Stop once every material branch is settled
   or explicitly excluded.

Read back the agreed problem, requirements, success and failure examples,
exclusions and open decisions. Obtain explicit signoff on scope before
moving to Decide or Act. Separate new ideas for their own signoff.
