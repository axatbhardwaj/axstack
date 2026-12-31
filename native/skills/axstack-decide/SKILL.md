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
Use the project's native tracker for specs and plans, asking the user if
unclear. Use one reviewable packet when both spec and plan are requested.

- **Spec.** Lead with a worked example. Define the outcome, boundaries,
  alternatives, failure and recovery behavior, and observable acceptance.
  Draw and explain three fixed diagrams bound to those sections: a C4
  container diagram of the boundaries (the sole architecture view, marking
  changed parts and trust boundaries, and labelling every edge with what
  crosses it and whether it is sensitive), a sequence diagram of the worked
  example with at least one failure and recovery branch, and a state
  diagram of failure and recovery transitions with no non-final dead ends.
  Add an ERD only when persistent schemas or entity relationships change
  (showing entities, keys and cardinalities). Omit ERD silently when
  unchanged (no `N/A` lines) and require no separate architecture,
  flowchart or DFD views. Stop for a spec-only request.
- **Plan.** Split independent outcomes into parallel tickets.
  Draw the ticket dependency graph, including where parallel work
  joins. Give each ticket a design diagram, owner, dependencies,
  exclusions, acceptance criteria, proof per requirement and rollback.
  Link shared decisions and the source of scope approval.
  If parallel slices share a new or changed interface, make the
  interface and its contract tests a prerequisite slice. Commit that
  slice to the integration branch and verify it before branching
  dependent work from it.

Have the required outside reviewers (both outside families by default,
or one under the quota fallback in
[Observe](../axstack-observe/SKILL.md#evidence-and-council))
check the spec against the original request, amendments, research and
approved scope, then check the plan against that spec. Require both
approvals by default, or one under the verified quota fallback (a
missing lab never erases dissent), for each substantial deliverable. A
sound plan can implement the wrong spec. Reopen the earliest mistaken
decision and repeat affected checks. Verify authority separately before
filing tickets or implementing.
