---
name: axstack-brainstorm
description: When validating a design approach, use axstack-brainstorm to compare independent candidates and return a synthesis.
---

# Brainstorm

Follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers stay in scope and never dispatch.

Standalone usage: `/axstack-brainstorm <problem + candidate approach>`.
Run inline in the current T3 driver thread. Never delegate a coordinator.
This procedure is report-only. Do not implement, prototype, or grant execution
or spec approval. Never interview the user or invoke Align.

For explicit No-project scope, follow [Local artifacts](../axstack/references/local-artifacts.md)
for native null-identity proof, bounded roles and exact configured models/settings.

Load [Standing contracts](../axstack/references/contracts.md) first.
Use researched facts and the [design lens](../axstack/references/design-lens.md)
to set the rung. Rung 2 meets the ADR test.
Follow [Axiomatic design](../axstack/references/axiomatic-design.md) for meaningful choices and splits.
Follow the [arena](references/arena.md) and preserve settled decisions.
Candidates challenge the approach and propose alternatives.

Return `recommend | revise | reject | unresolved` with the
[sketch](../axstack/references/design-lens.md#sketch), including `Rejected` and
`Open`, plus base, criterion scores, grafts, dropouts and completed judge rounds
with any panel ratings and withheld-point reasons, so that the caller sees how
each judge read the choice.
Return proposed questions to the caller, who owns preferences, next steps and
approval. Keep open blockers unresolved.
Standalone Brainstorm ends at synthesis and dispatches no planner.
