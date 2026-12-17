---
name: axstack-plan
description: Use for intake, brainstorming, scope decisions, specifications, prototypes and ticket breakdown before building.
---

# Plan

Apply [standing contracts](../axstack/references/contracts.md). Lead with
the decision and stop at the requested outcome.

## Intake

1. Read the request, plan and open issues or PRs. Pin repo and revisions.
   Trace a representative caller to its result. Identify the problem, users,
   current behavior, desired outcome, constraints and exclusions.
2. Track **defi-com** work only in Linear via Executor. Access Notion only
   via Executor with the intended account. Before opening a stream, check
   lead, cycle, start date, status, assignee, scope and dependencies. Leave
   future or other-lead work pending explicit assignment, because visibility
   grants no ownership.
3. Use GitHub for other repos' specs and issues. Reserve Linear for
   **defi-com**. Ask before creating an artifact if its issue, PR or file is
   unclear. Draft in chat until resolved.
4. Coordinate shared infrastructure and interfaces with their owners before
   opening a stream, because they need one compatible change order.

## Decide

Read the project glossary during alignment. Test ambiguous terms with
examples before updating the glossary, so that each change resolves a real
distinction. Use an ADR for decisions that outlive the ticket.

Proceed autonomously on reversible choices in scope, because the existing
grant covers them.
Compare viable options including the simplest against checks, exclusions,
trade-offs and evidence. [Research](../axstack-research/SKILL.md) missing
facts. Default substantive scope, design, spec and ticket work to
[Council](../axstack-council/SKILL.md), so that alternatives get independent
scrutiny. Never plan it alone. Group human decisions by owner with a
recommendation and downside, so that consent stays specific.

## Prototype

Test one question in isolated scratch with disposable data and stubbed writes.
Label it a prototype, state fidelity limits and prefer a runnable fixture.
Compare distinct UI variants with a switcher. Expose logic inputs, transitions
and outputs. Follow [inline checks](../axstack-explain/references/inline-pages.md#prototype-pages)
for mocks and [verification](../axstack-implement/references/verification.md)
for real interaction. Cap time and revisions before starting. Leave inconclusive
questions open. Prototypes stay in scratch and grant no push or release authority.

## Spec and tickets

Load relevant glossary terms for specs and tickets, so that drafts use the
accepted meanings. Lead with the outcome, example and open decisions. Include
the chosen approach, rationale, alternatives, constraints, exclusions, risks
and rollback. Detail capability inputs, outputs, dependencies, failures and
observable acceptance. Address applicable data ownership, compatibility,
security and rollout. Distinguish facts, proposals and estimates. Link sources.
Update drafts in place and resolve conflicts before seeking approval.

For substantial changes, read back the approved revision and map requirements
to independently demonstrable slices. Each ticket needs accepted requirement
IDs and revision, outcome, exclusions, owner, dependencies, target, acceptance
checks, a plausible false success and evidence that rules it out. Name consumed
and produced interfaces, parallel slices and the integration check. Run the
[local checker](../axstack/scripts/ticket-check.js) before handoff, so that
omissions and reference conflicts surface. Read slices for overlap and verify
that planned proof rules out false success. Pin amendments separately and get
acceptance before dependent work.

One authorized publisher writes the selected tickets and verifies tracker
links, scope, owners and dependency direction against the draft.
Return full URLs. For delivery, give [Implement](../axstack-implement/SKILL.md)
the accepted revision, glossary terms, checked map and open decisions.
