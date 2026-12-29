---
name: axstack-decide
description: Compare designs, prototype a risky assumption, write a spec or plan parallel tickets and dependencies. Stop at the requested design or plan.
---

# Decide

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from the
approved problem or a bounded request for options. Check relevant evidence
and permission to plan. Return disputed facts to Observe and material scope
questions to Orient. An options request needs no implementation plan.

## Choose a design

Compare the smallest viable change with doing nothing. Use
[Council](../axstack-observe/SKILL.md#evidence-and-council) for consequential choices.
When competing designs warrant an Arena, add a blind challenge round before
judging. Each lab tries to break every proposal. Give judges the same
anonymous proposals and challenges. Verify every stage.

If an unknown could reverse the choice, define a bounded proof of concept
with a time limit and failure criterion. Use the closest authorized target
in isolation. Record how to repeat it, what happened and what remains
unproven. A prototype cannot establish shipped behavior.

## Make the decision usable

For a small change, state the chosen approach, trade-off and observable check.
For substantial work, invite both outside families to challenge the design.
Use one reviewable packet for the spec and plan when both are requested.

- **Spec.** Lead with a worked example. Define the outcome, boundaries,
  alternatives, failure and recovery behavior, and observable acceptance.
  Explain the container, state and sequence diagrams. Stop for a spec-only
  request.
- **Plan.** Use the project's tracker. Split independent outcomes into parallel
  tickets. Draw the ticket dependency graph, including where parallel work
  joins. Give each ticket a design diagram, owner, dependencies,
  exclusions, acceptance criteria, proof per requirement and rollback.
  Link shared decisions and the source of scope approval.

Have both outside families check the spec against the original request,
amendments, research and approved scope, then check the plan against that
spec. Require both approvals for each substantial deliverable. A sound plan
can implement the wrong spec. Reopen the earliest mistaken decision and
repeat affected checks. Verify authority separately before filing tickets
or implementing.
