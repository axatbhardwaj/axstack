---
name: axstack-plan
description: Use for intake, brainstorming, scope decisions, specifications, prototypes and ticket breakdown before building.
---

# Plan

Apply [standing contracts](../axstack/references/contracts.md). Lead with
the decision and stop at the requested outcome.

## Intake

1. **Align** on the observed problem, users, scope, exclusions, decisions and
   design rung, then stop before building, because plans grant no authority.
   Check the request, plan and open work, pin revisions and trace a caller
   to its result. For rung 0 (inside one
   module's existing interface) use one ticket with no fan-out, because one
   author suffices. For rungs 1–2 use the spec views for the sketch and
   concept map, so that dependencies show.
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
[Council](../axstack-council/SKILL.md), so that independent peers weigh options.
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
Distinguish facts, proposals and estimates. Link sources. Edit drafts
in place.

Require exactly three Mermaid diagrams in each new or amended spec, so
that acceptance covers structure and behavior. Give each view its own
Markdown section with explanatory prose before or after its fence, so
that readers can interpret the view.

- Put the C4 container view first as an ELK `flowchart TB` with
  `layout: elk`, a named system boundary, node types in parentheses and
  labeled relationships, so that responsibilities are visible. Show
  relevant processes, stores and external systems, so that dependencies
  are visible.
- Use `stateDiagram-v2` with actual transitions, so that readers can see
  when states change.
- Use `sequenceDiagram` with domain-labeled `alt` and `else` for the
  main and failure paths and a message in each branch, so that readers
  can see what callers receive.

Run [`ticket-check`](../axstack/scripts/ticket-check.js) with `--spec`
before seeking acceptance, because invalid specs block handoff. Review
actual failure behavior and reconcile diagrams and prose against the
glossary, because syntax cannot establish meaning. Show all three spec
views and each map diagram inline to the owner, so that they can check
them.
On any diagram or text edit to an accepted spec return to draft, pin
amendments separately and renew acceptance and scope votes before
dependent work, because approval applies to the exact revision.

Read back the approved revision and split multi-ticket maps into concepts
and syncs, so that each slice is demonstrable. Name consumed and produced
interfaces, parallel slices and the integration check, so that authors agree
on boundaries. Cite owned diagram elements in ticket acceptance checks
using glossary names, so that proof traces to the spec. Set one
`designDiagram` per map from `--mermaid`, so that it reflects scope.
Run `ticket-check` until it passes, because errors block handoff.
Verify proof rules out false success.

One authorized publisher files tickets and checks links, scope, owners and
dependency direction against the draft.
Return full URLs. Give [Implement](../axstack-implement/SKILL.md)
the accepted revision, glossary terms, checked map and open decisions.

## Before writing

Audit every new or changed ticket including review additions and legacy maps
before assigning authors, because drivers cannot exempt their own work.
Pin approved text and approval record in private `scopeAudit` and check each
`source` against history, because only planned `spec` work can cite approval
as need. Require independent evidence for a `finding`, `idea` or outside request
even under a broad line, because a hypothetical case proves nothing.

Send identical frozen `ticket-check MAP --audit-packet` output to three blind
read-only T3 tasks at medium, so that each judges independently. Bind
antigravity/gemini-helium (thought_level), claudeAgent/claude-sonnet-5-5
(effort) and codex/gpt-6.2-sol (reasoningEffort). Request one JSON vote per
ticket following `--help` with its binding, exact line, need and costs.
Drop without need, ask-axat for an open scope decision and proceed for
covered need, so that unsupported work stops. Verify three distinct
completed runs, identical inputs and cited sources before recording votes,
because offline checks cannot establish truth or relevance.

Follow [scope escalation](../axstack-council/references/scope-escalation.md) on any `escalate` result, because Council checks delivery against the approved goal.
Log drops and refusals outside the map in one line, because they block handoff.
Reuse votes only for identical ticket and spec digests and revision, because
even one new acceptance condition can expand scope.
