---
name: axstack-plan
description: Use for intake, brainstorming, scope decisions, specifications, prototypes and ticket breakdown before building.
---

# Plan

Apply [standing contracts](../axstack/references/contracts.md). Start with
the decision the user needs. A recommendation, spec, ticket breakdown and
delivery are distinct requests. Stop at the requested outcome.

## Intake

1. Read the actual request, existing plan and open issues or PRs. Pin the
   repository and relevant revisions. Trace one representative path from
   caller to observable result. Identify the problem, who experiences it,
   the current behavior, target outcome, constraints and exclusions.
2. For repositories in the **defi-com** GitHub organization use Linear via
   Executor only. Access Notion only through Executor, using the intended
   account. Check project lead, cycle, start date, status, assignee, scope
   and dependencies before opening a stream. Leave future or other-lead work
   alone unless explicitly assigned, because tracker visibility does not
   establish ownership.
3. For other repositories keep specs and issues on GitHub. Never create or
   update Linear items for them. If the right GitHub issue, PR or file is
   unclear, ask before creating a planning artifact. Return a chat draft
   while placement is unresolved.
4. Find existing drivers across projects via [T3](../axstack/references/t3-runtime.md).
   Reuse matching work and coordinate shared infrastructure, contracts and
   interfaces with their owners before a new stream. A shared dependency
   needs one compatible change order.

## Decide

Proceed autonomously on reversible choices in scope, because the existing
grant covers them. Compare viable options including the simplest against
acceptance checks, exclusions, trade-offs and decisive evidence. Use
[Research](../axstack-research/SKILL.md) for missing facts and automatically
use [Council](../axstack-council/SKILL.md) at impasse or on request,
so that alternatives get independent scrutiny.
For human-only decisions group questions by owner with a recommendation
and downside, so that consent stays specific.

## Prototype

Test one named question in isolated scratch with disposable data and stubbed
writes. Label it “prototype” and show fidelity limits. For UI compare a few
structurally different variants with a switcher. For logic expose the input,
state transition and output. Prefer a runnable fixture. For an inline mock
follow [inline checks](../axstack-explain/references/inline-pages.md#prototype-pages).
Use [verification](../axstack-implement/references/verification.md) for real
interaction. Cap time and revisions before starting. If evidence stays
inconclusive, leave the question open. A prototype grants no push or release
permission and never ships as product code.

## Spec and tickets

Lead with the outcome, a concrete example and the decisions still needed.
Include the chosen approach and why, alternatives, constraints, exclusions,
risks and rollback. For each capability describe inputs, outputs, dependencies,
failure cases and observable acceptance. Identify data ownership, compatibility,
security and rollout implications where relevant. Separate current facts,
proposals and estimates. Link supporting sources. Update the existing draft
in place and resolve conflicting requirements before asking for approval.

For a substantial change, read back the approved revision and map each
requirement to a testable slice. Give each ticket a useful outcome, owned
boundary, produced and consumed interfaces, dependencies, checks and exclusions.
Favor independently deliverable slices. Identify what can proceed together
and which integration check spans tickets. Check for omissions and duplicates
in both directions. Keep a material amendment distinct from the approved
baseline and obtain acceptance before dependent work.

Only write authorized changes to the chosen store. Read them back, verify
links, scope, owners and dependency direction, and return full URLs. If
delivery is in scope, give [Implement](../axstack-implement/SKILL.md) the
accepted revision, ticket mapping and unfinished decisions.
