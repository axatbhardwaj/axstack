---
name: axstack-plan
description: Use for intake, brainstorming, scope decisions, specifications, prototypes and ticket breakdown before building.
---

# Plan

Apply [standing contracts](../axstack/references/contracts.md). Lead with
the decision and stop at the requested outcome.

## Intake

1. **Align** on the observed problem, scope, exclusions, decisions and
   design rung, then stop before building, because plans grant no authority.
   Check the request, plan and open work, pin revisions and trace a caller
   to verify users' current and desired outcomes. For rung 0 (inside one
   module's existing interface) use one ticket with no fan-out, because one
   author suffices. For rungs 1–2 require a sketch and concept map in the spec,
   so that dependencies show.
2. Track **defi-com** work only in Linear via Executor. Access Notion only
   via Executor with the intended account. Before launch check
   lead, cycle, start date, status, assignee, scope and dependencies. Leave
   future or other-lead work pending explicit assignment, because visibility
   grants no rights.
3. Use GitHub for other repos' specs and issues. Draft in chat until the
   owner confirms any unclear issue, PR or file, so that drafts reach the right place.
4. Coordinate shared infrastructure and interfaces with owners before
   launch, so that changes land in order.

## Decide

Read the glossary during alignment and test ambiguous terms with examples before
edits, so that edits clarify meaning. Use an ADR for decisions
that outlive the ticket.

Proceed autonomously on reversible choices in scope, because grants cover them.
Compare viable options including the simplest against checks, exclusions,
trade-offs and evidence. [Research](../axstack-research/SKILL.md) missing
facts. Default substantive scope, design, spec and ticket work to
[Council](../axstack-council/SKILL.md), so that peers weigh options.
Never plan it alone. Group human decisions by owner with a recommendation
and downside, so that consent stays specific.

## Prototype

Test one question in isolated scratch with disposable data and stubbed writes.
Label prototypes, note fidelity limits and prefer runnable fixtures.
Compare UI variants with a switcher. Expose inputs, transitions and outputs.
Follow [inline checks](../axstack-explain/references/inline-pages.md#prototype-pages)
for mocks and [verification](../axstack-implement/references/verification.md)
for real interaction. Set time and revision caps first. Leave unknowns
open. Keep prototypes in scratch. They authorize no push or release.

## Spec and tickets

Use glossary terms, so that meanings match. Lead with the outcome, example
and open decisions. Include approach, rationale, alternatives, constraints,
exclusions, risks and rollback. Detail capability inputs, outputs,
dependencies, failures and observable acceptance. Address applicable data
ownership, compatibility, security and rollout.
Distinguish facts, proposals and estimates. Link sources.
Edit drafts in place and resolve conflicts before seeking approval.

Read back the approved revision and split multi-ticket maps into concepts
and syncs, so that each slice is demonstrable. Name consumed and produced
interfaces, parallel slices and the integration check, so that authors agree
on boundaries. Set `designDiagram` from `--mermaid` and check the spec's
first ELK diagram with `--spec`, so that
[ticket-check](../axstack/scripts/ticket-check.js) catches drift. Run
`ticket-check` until it passes, because errors block handoff. Show the
diagram inline with every spec or map shown to the owner, so that they
can check it. Verify proof rules out false success. Pin amendments and get
acceptance before dependent work.

One authorized publisher files tickets and checks links, scope, owners and
dependency direction against the draft.
Return full URLs. Give [Implement](../axstack-implement/SKILL.md)
the accepted revision, glossary terms, checked map and open decisions.
