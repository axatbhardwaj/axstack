---
name: axstack-plan
description: Scope a change, sketch a prototype, draft a spec or map tickets.
---

# Plan

Apply [contracts](../axstack/references/contracts.md). Lead with the decision
and stop at the requested outcome.

Open each principle whose condition is actually present in the task and skip
every other link, because every met condition brings its own required check
while speculative loads crowd the context window:

- User intent has shifted enough to redirect a material decision, or evidence
  surfaces an unexplained metric, anomaly or unsettled live behavior that a
  material decision rests on (skip when intent is steady and current behavior
  is established):
  [principle-observe-and-adjust](../principle-observe-and-adjust/SKILL.md).
- The plan weighs whether to leave the existing design unchanged, strip out
  existing complexity or introduce new scope or abstractions (skip when the
  requested change is settled and only its execution or rollout remains):
  [principle-smallest-adequate-change](../principle-smallest-adequate-change/SKILL.md).
- Proposed work crosses a responsibility boundary, interface or shared
  contract:
  [principle-independent-requirements](../principle-independent-requirements/SKILL.md).
- A major architecture choice requires comparing two or three genuinely
  distinct designs or prototypes:
  [principle-exhaust-the-design-space](../principle-exhaust-the-design-space/SKILL.md).
- Designing an entity's state transitions or removing duplicate flags and
  parallel state tables inside a data model:
  [principle-model-the-domain](../principle-model-the-domain/SKILL.md).

For any interaction, plan proof pairing any user-facing result with direct
verification of the underlying state or effect across whichever pending,
failure, success and recovery states apply, so that acceptance cannot close on
appearance or unverified silent effects alone.
For an unresolved adoption boundary use
[cross-repository gap analysis](../axstack/references/playbooks/cross-repository-gap.md),
so that the first unsupported outcome guides what to build.

## Intake

1. **Align** on the observed problem, users, scope, exclusions, decisions
   and design rung, then stop before building, because plans grant no authority.
   Before building, name the real problem with a link and who will use each new
   part; no real problem means no build, because unused parts add cost without
   value.
   Check request, plan and open work, pin revisions, trace a caller to its
   result, read the glossary and test ambiguities by example before edits, so that
   meanings match. After Align for rung 0 (one module's existing interface)
   use one ticket with no fan-out, because one author suffices. For
   rungs 1–2 use spec views for sketch and concept map, so that dependencies show.
2. Track **defi-com** only in Linear via Executor. Access Notion only via
   Executor with the intended account. Before launch check lead, cycle, start date, status, assignee,
   scope and dependencies. Await explicit assignment for future or other-lead
   work, because visibility grants no rights.
3. For other repos use GitHub specs and issues. Keep drafts in chat until
   owners confirm unclear issues, PRs or files, so that drafts reach them.
4. Coordinate shared infrastructure and interfaces with owners before launch,
   so that changes land in order.

### Align interview (Plan only)

For each new or materially changed goal (even rung 0), require an accepted
gap before any spec draft, ticket or implementation handoff,
because existing coverage can suffice. Investigation and discussion can proceed.
Resume verified acceptance for unchanged goals, so that settled choices stand.
Use [grill-me](references/grill-me/GRILLING.md) one question at a time,
because batching hides dependencies. Its Skill call and manifests stay inert.

**Trace.** Drivers supply evidence only, pausing just that goal while
independent work continues. Queue goal, trace, coverage, choice and links
both ways via `t3_thread_send` in `mode: "queue"`, because steering interrupts.
If restricted, return on completion. Parent checks authorized sources first
for request, user, actual failure or unmet outcome, current path, options
including inaction, exclusions, unknowns and evidence that would change course.

**Panel.** Run [Council](../axstack-council/SKILL.md) alignment with live
capabilities and quota, because solo interviews miss alternatives. A standing
owner hands that Council to
[one Commander](../axstack/references/lifecycle.md#one-commander-per-job) while
an ordinary chat can run it directly, so that worker messages stay off the main
thread. The parent still owns the questions, the readback and the acceptance,
so that user decisions stay in one thread.
Require three labs' blind trees covering need, coverage, simplest option,
constraints and observable success. Give each question's prerequisites,
recommendation, disproof, downside, evidence and answers opening or closing branches.
Have three fresh judges also identify unsupported assumptions, missing decisions
and closure conditions, so that challenges guide stopping. Hold leaks and gaps
until both digests, six runs, bindings and sources verify.

Count every attempt and automatically renew each 12-call pacing window to
reserve remaining seats including judges, because retries cost calls.
Follow Council recovery without asking for calls, because counts track usage.
On changed packet invalidate all judgments, because ranks depend on inputs.
Before asking require six fresh calls per changed brief or uncovered evidenced
decision, because judges alone cannot add branches. Refreeze with answers for
uncovered changes to user, goal, failure, coverage or constraints that could
reverse a choice. Reuse judged branches free.

**Order.** Start with most outside-lab points. Merge by decision keeping all
supported branches and evidenced objections across six runs, because rank
cannot refute evidence. Resolve facts at source and preferences with Axat.
Ask only judged questions with settled prerequisites, prioritizing avoiding
a build, then most dependents unlocked, goal order and frozen packet order.

**Queue.** Parent alone asks in ready arrival order. Before posting recover
goal, revision and message from parent history. Keep one question or acceptance
prompt across turns, restarts and driver wakes indefinitely, because silence
decides nothing. Only matched answers, explicit defer or hold (park), or
cancellation (close immediately) free the slot. Append newly ready prompts
last. For late replies matching deferred decisions update that revision and
preserve the active prompt, so that others keep their turns. Ignore stale
approvals. Clarify ambiguity in place before applying replies, because yes
selects only the current recommendation for that goal and revision.

Number each question with recommendation first, downside and alternative.
For structure, flow, state or UI include inline ELK, compact table or previewed
T3 mock per [inline checks](../axstack-explain/references/inline-pages.md)
(max 34% theme tint, text table fallback), so that phones suffice.
After each answer (including corrections, free replies or uncertainty)
record exact words and source, investigate unknowns, prune with reasons and
recompute readiness, because answers change dependencies.

**Readback.** Wait until every branch is answered, disproved or irrelevant
and evidence or Axat resolves all objections and judges' closure conditions,
because an empty queue can hide blocked branches. Hold missing facts or cycles.
Even for reuse send one versioned private parent message with goal, user,
links, exact answers on need, existing coverage and simplest option including
no change, labeled parent facts, gap or none, exclusions, success check,
resolved objections, decision and Council evidence reference.

Require explicit acceptance of the exact readback in Axat's parent reply,
because earlier answers cannot approve it. Edits invalidate affected answers
and acceptance. Hold refusals or ambiguity. Accepted reuse closes. Accepted
gaps open planning only. Spec approval, lane votes and execution stay separate.

Log every disposition in parent history. Queue holds, cancellations and
closures only to active drivers, retaining others until their next authorized
turn, because sends restart finished drivers. Queue exact record, disposition,
revision and source message references to the original driver on authorized
gap resumption. Driver must match goal, latest revision and Axat's actual reply
via `t3_thread_read` before resuming, because delivery proves nothing. Ignore
duplicates and hold only that goal on delivery failure or missing, stale or
mismatched proof.

## Decide

After acceptance group human decisions by owner with recommendation and
downside, so that consent stays specific. Proceed autonomously on reversible
choices in scope, because grants cover them. Compare viable options including
the simplest against checks, exclusions, trade-offs and evidence.
[Research](../axstack-research/SKILL.md) missing facts. Use ADRs for decisions
outliving a ticket. Default substantive scope, design, spec and ticket work to Council,
so that independent peers weigh options. Never plan alone.

### System design

For a first system design or material redesign require an accepted need
and Research before one verified nine-call [Arena](../axstack-council/SKILL.md#arena),
because proposals can conceal conflicting assumptions. Use it in place of
[Brainstorm's comparison](../axstack/references/routing.md#brainstorm)
before the first design draft or dependent tickets, so that the design is
compared once. Keep choices together when one can invalidate another.
Separate designs only when each has independent constraints and can be
approved and tested alone.

Route by effect even inside a ticket or review, because one line can change
a guarantee. Check service and trust boundaries, data and retry ownership,
public contracts, consistency and cross-service success and failure paths.
Moving retry ownership to a worker or weakening strong consistency requires
a new Arena even with unchanged containers. Resolve unclear impact first.
Routine tickets, reviews, formatting and unchanged designs need no Arena.
Name each design-changing assumption and what would disprove it, even with
evidence, so that weak premises surface early. Only unchanged designs and
routine work skip naming them. Assumptions evidence already supports need
no prototype, because nothing is open.

Reuse evidence until a new observation contradicts it or a relevant
dependency, input, constraint or fidelity requirement changes, then
recheck only that claim at source and withdraw unsupported conclusions,
because a new measurement can affect one setting alone. Reopen Align for
a changed goal. Before drafting check the combined design against every
constraint and trace owners, guarantees and failures across the planned
views, because individually sound choices can conflict.

## Prototype

Cap time and revisions first. Test one question in isolated scratch only
with disposable data and stub writes. Label prototypes and fidelity limits.
Prefer runnable fixtures. Show inputs, transitions and outputs. Compare UI
variants with a switcher. Follow
[inline checks](../axstack-explain/references/inline-pages.md#prototype-pages)
for mocks and
[verification](../axstack-implement/references/verification.md) for real
interaction. Leave unknowns open. Prototypes authorize no push or release.

- **When.** Prototype only when owners ask, or when a question could
  change design or acceptance checks while evidence, direct checks,
  Research or discussion cannot settle it, because spikes cost time. Run
  before the first decision or deliverable it could invalidate, before
  Arena or during synthesis before drafting dependent parts, so that work
  stays grounded. Repeat Arena only on material redesigns.
- **Before.** Name the decision at stake and observable pass/fail
  criteria, use the cheapest faithful check, and never move criteria,
  because shifting goals hides failure.
- **Form.** Pick a technical check, logic or state simulation, or UI
  variants. Owners judge taste, because agent taste never replaces human
  preference.
- **Real dependencies.** Disposable files in isolated scratch need no
  approval. Prototype code may read real dependencies under verification
  rules, stubbing outside writes. Only a separate verification run with
  that exact write approved may change outside systems or data, sandboxes
  included, because access or credentials grant no approval. Without
  approval, the question stays open.
- **Result.** Tested and met passes. Tested and missed fails, even when
  close, changing the decision, because disproved assumptions cannot
  stand. Not properly tested is unclear, including page checks that failed
  before testing the criterion. Stop at the cap and leave the question
  open with a resolver and next check, holding only dependent design,
  acceptance or implementation, so that other work continues.
- **Claims.** No prototype result, even from reading a real system, proves
  a delivered requirement, because shipped code did not run. Mock, stub or
  sandbox results are never live guarantees, because lower fidelity proves
  nothing live. Never publish or promote scratch code, because scratch
  skips review.

**Example · Vendor search.** Hypothetically, vendor docs omit search
pagination during edits, deciding direct queries or a local index. Cap at
30 minutes, one revision. An approved verification run edits disposable
sandbox records between fetches while the prototype only reads. Pass if
every record matching throughout appears once and no never-matching record
appears, failing on missing, repeated or never-matching ones. Passing
keeps direct queries, failing adds an index, and a mid-run outage is
unclear, holding only search.

## Spec and tickets

Use the full format for every new spec and substantive amendment, because
readers need the whole decision even when the design stands. Changing a
timeout within existing guarantees qualifies without Arena. Keep spelling,
layout and equivalent wording edits local. Leave untouched specs alone.

Lead with the outcome and a worked example. Before the diagrams give each
decision a plain name, status, choice, reason, alternative, cost, owner,
date and source, so that readers can distinguish settled commitments from
proposals. When a prototype informed a decision, add its conclusion,
observation, limits, evidence link and steps to repeat it beside the
decision with consistent diagrams, so that claims stay verifiable. List proposals and
open items separately with resolver and check. Use glossary terms and
distinguish facts from estimates. Cover constraints, exclusions, risks,
rollback, data ownership, compatibility, security and rollout as
applicable. Detail capability inputs, outputs, dependencies, failures and
observable acceptance. Edit drafts in place.

**Example · Queue owns retries (proposed).** In a hypothetical design the
queue persists the attempt number before dispatch. A worker's local ledger
would lose the count on replacement. Durability costs a write per attempt.
The container view assigns the count to the queue. Failed jobs return to
pending twice and stop on the third failure. In sequence replace the worker
after attempt two. A fourth dispatch or a worker incrementing the count
contradicts the design even if all three views name both components.

Require exactly three Mermaid diagrams in the full format, so that
acceptance covers structure and behavior. Give each view its own Markdown
section with explanatory prose around the fence, so that readers can interpret it.

- Put the C4 container first in ELK `flowchart TB` with `layout: elk`, named
  system boundary, node types in parentheses, labeled relationships and
  relevant processes, stores and external systems, so that dependencies
  and responsibilities show.
- Use `stateDiagram-v2` with actual transitions, so that changes show.
- Use `sequenceDiagram` with domain-labeled `alt` and `else` for main and
  failure paths and a message in each branch, so that callers see results.

Run [ticket-check](../axstack/scripts/ticket-check.js) with `--spec` before
seeking acceptance, because invalid specs block handoff. Check actual failure
behavior and reconcile owners, guarantees and failures in prose and all
three views with the glossary, because syntax cannot prove meaning. Present
the exact draft with its views and each map diagram inline to the owner,
so that they can check the revision they would accept.
On any diagram or text edit to an accepted spec return to draft, pin amendments
separately and renew acceptance and any lane vote it affects before dependent work,
because approval binds one revision.

Read back the approved revision and split multi-ticket maps into concepts and syncs,
so that slices are demonstrable. Name consumed and produced interfaces,
parallel slices and integration check, so that boundaries match. Cite owned
diagram elements by glossary names in ticket acceptance checks, so that
proof traces to the spec. Set one `designDiagram` per map from `--mermaid`,
so that it reflects scope. Run `ticket-check` until it passes, because errors
block handoff. Check proof excludes false success.

Give every ticket a `proof` list with one entry per requirement, naming it
readably with its kinds and expected result, so that its PR knows what to
show. Name every kind that applies, because each one adds its own proof:

| Kind | Use when | The PR must show |
|---|---|---|
| `ui` | the screen changes | a screenshot |
| `ui-motion` | something moves or is clicked | a screenshot and a video |
| `web3` | wallet core or a chain is involved | the verification result with network, expected and actual, plus the transaction link if one ran |
| `endpoint` | a caller of the backend would notice | a real request and response, plus one failure |
| `bug-fix` | a bug is fixed | the same steps before and after |
| `background` | a job or webhook changes | one trigger, then the log or saved result |
| `migration` | the database structure changes | a run on a copy with test data and the new structure |
| `provider` | an outside provider is needed | a sandbox or recorded response, marked as not live |
| `infra` | infrastructure or CI changes | the link to the successful run. Only when it can run solely after merge, a dry or test run before and the real run added after |
| `no-visible-change` | docs or cleanup keep behavior | passing checks and the reason, never beside another kind |

Leave a requirement to a later PR only by setting `laterPr` to another ticket in
the map that proves it itself.

One authorized publisher files tickets and verifies links, scope, owners
and dependency direction against draft. Return full URLs. Give
[Implement](../axstack-implement/SKILL.md) the accepted revision, glossary
terms, checked map and open decisions.

## Lane vote

Before work starts three small models from three labs vote on each ticket, or on
the same short summary of a request without one. The vote answers whether the
work is needed and which [lane](../axstack/references/t3-runtime.md#outside-review)
it takes. Write two or three sentences on what the change does and what could go
wrong, because a title alone hides risk.

Send only the summary and the brief from `ticket-check --help` to
antigravity/gemini-helium (thought_level), claudeAgent/claude-sonnet-5-6 (effort)
and codex/gpt-6.2-sol (reasoningEffort) as separate read-only T3 tasks at medium.
One task can vote on several summaries. Verify the completed runs and save
`{summary, votes}` under the map's private `laneVotes`, because offline checks
cannot prove a run.

- One sensitive vote makes the work sensitive. Fast needs all three votes.
- Anything else or a missing model gives normal, because a gap never relaxes a check.
- Drop work unless most voters call it needed. Ask Axat only when it serves a goal
  not yet approved.
- Vote again only when what the change does has changed, because small ticket
  edits carry no new risk. The outside reviewer checks the lane on the real change.
