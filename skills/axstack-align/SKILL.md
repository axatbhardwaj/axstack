---
name: axstack-align
description: When exploring or planning engineering work, use axstack-align to settle scope, decisions, and its execution boundary.
---

# Align

Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers keep their assigned
scope and never dispatch.

Follow [OODA](../axstack/references/ooda.md) at each step.

For authorized delivery runs, follow [Autopilot](../axstack/references/autopilot.md).

Before repository binding, report-only Align advice uses workflow align in
[Local artifacts](../axstack/references/local-artifacts.md). Research and
Brainstorm retain their own scopes; inherited audit and eligible shared advice
follow the same matrix. This grants no Spec/store, tracker or execution authority.

On driver entry, sweep under [Workspace hygiene](../axstack/references/workspace-hygiene.md); dispatched workers do not sweep.
For every dispatch brief, name its private `<run dir>/evidence/<dispatch>/` folder.

Leave the work with settled scope, explicit exclusions, and the proportional
identity its next phase requires. Stop before execution.

Load before acting:

- [Standing contracts](../axstack/references/contracts.md)

This preserves the required contracts -> lifecycle -> audit load edge.

## Design the shape

Set the rung from researched facts; never ask the user to choose it. A change
inside one module's existing interface, ownership, data flow, and failure
guarantees is Rung 0: no design questions or sketch. Otherwise load the
[design lens ladder](../axstack/references/design-lens.md) for Rung 1 or 2
and settle only unresolved areas in its order within the existing budget.
For unresolved Rung 1 or 2 design questions, load
[Brainstorm](../axstack-brainstorm/SKILL.md) inline. Carry a
Rung 1 or 2 sketch in the substantial spec's `Design` section or the returned
small-change intent. A design question alone does not make small work
substantial; apply routing's existing size reassessment rule.

## Settle the frontier

1. **Research and map dependencies.** Inspect the available code, docs, and
   tools before asking the user. Separate facts from preferences, name evidence
   gaps, and map which decisions unlock others. When a fact needed for the
   frontier is not derivable from the local repo or docs by ordinary reading,
   dispatch `axstack-research` branches through T3 `delegate_task` by source type:
   requirements, code and web. Give one owner per branch,
   use cross-harness routes where the roles allow, and require a cited note per
   the research skill's source standards. The driver folds verified claims into
   the frontier and records the receipts. Ordinary reading stays in-chat; a
   single factual lookup never dispatches. Unresolved research blocks only its
   dependent branch while safe fact work and independent branches continue.
2. **Prioritize the ready frontier.** Rank questions whose prerequisites are
   settled by consequence, uncertainty, and the branches they unlock. Probe
   vague terms, assumptions, success criteria, exclusions, failures, and edge
   scenarios without using a fixed questionnaire or padding the interview. An
   empty ready frontier means completion only when no material choice remains;
   otherwise report the blocking research and continue safe fact work.
3. **Ask a focused round.** Ask only unresolved, consequential preferences or
   authority. Apply preferences fixed by user instructions, `AGENTS.md`, or a
   prior decision within its scope, and list them as defaulted in the read-back.
   Defaults never grant authority. Present one to three independent questions; present
   one alone when it is complex or governs dependent branches. Number questions
   cumulatively as `Q1`, `Q2`, and so on. Recommend a choice for each with a
   short reason and trade-off, then wait for the user's answers and recompute
   the frontier. The user owns preferences and decisions unless they explicitly
   delegate them; agents research facts.
4. **Preserve settled decisions.** Carry them across phases and resumes.
   Reopen one only when material new evidence changes it; otherwise restate it
   and proceed. Every reopened decision names the evidence that invalidated it.
5. **Run a bounded teaching loop when needed.** When an unfamiliar concept
   blocks a frontier decision or the user asks to be taught or quizzed during
   Align, load [Teach](../axstack-teach/SKILL.md) inline to run a bounded
   Socratic loop (with adversarial review and T3 inline visuals when possible),
   then return to settle the frontier decision. Keep tutoring turns out of the
   settled-decision record, and never let a teaching check substitute for a
   user scope decision.

## Consult on consequential decisions

The current chat remains the driver under
[Standing contracts](../axstack/references/contracts.md). For each new
user round, the driver independently drafts the prioritized frontier and
recommendations, except for brainstorm questions, where the driver frames the
brief and rubric and assesses after the candidates and required judge rounds
return. Reuse valid brainstorm receipts to replace the adviser consult for
that question. For other questions, consult advisers only for consequential
decisions and disagreements. Never dispatch advisers for every question,
routine factual clarification or settled preferences.
For those consequential decisions and disagreements, consult `axstack-advisor-codex`,
`axstack-advisor-claude`, and in `mixed` `axstack-advisor-neon` independently, without cross-reading, using the same
bounded evidence and question. Each adviser challenges assumptions, edges,
omissions, and alternatives; the driver synthesizes disagreements and accepts
or rejects each material point with a reason. Use one focused reply when
material disagreement remains, then surface the choices to the user. Never
fabricate consensus or impersonate a role.

Immediately before the first actual adviser dispatch, load and follow
[T3 runtime](../axstack/references/t3-runtime.md). Reuse each adviser
session and settled receipt; consult only the changed frontier and reuse
unchanged receipts. Record compact adviser evidence, the driver's assessment,
and user-resolved choices for `axstack-spec`. If either adviser is unavailable,
hold Align; safe fact work may continue without substitution.

For spec drafts, run a full adviser round on the first draft and every revision
that changes meaning in criteria, scope, decisions or authority.
Run `axstack-diligence` on the first draft and the revision presented for approval
under [Diligence](../axstack/references/diligence.md).
Batch low and wording-only findings into one final pass.
Never start a new full adviser round for low or wording-only findings;
for low or wording-only findings with changed text, follow delta confirmation below.
Never waive high or medium findings.
When existing triggers apply, run `axstack-escalation-fable` only after ordinary
high and medium findings settle. Reuse the Fable receipt while the reviewed
meaning holds. If Fable's own findings change meaning, a fresh Fable session
reviews the revised result.

An optional adviser note may be deferred or rejected in a `Decisions` row with
the draft unchanged; it needs no new adviser pair.
By default, changed draft text requires fresh receipts on the new revision.
The only exception to this default is delta confirmation, available only after
each configured adviser seat confirms the driver's meaning-preservation claim.
If the driver claims an edit preserves criterion, scope, decision and
instruction meaning, each configured adviser seat confirms that claim on the
delta, naming its prior receipt, the delta and the new revision.
If a seat disagrees, a blocking finding exists, a high-stakes decision arises,
or meaning changes, obtain full fresh review on the new revision.
An unavailable adviser seat holds the affected phase.

## Use the brainstorm synthesis

Present its recommendation and trade-off in the next `Qn` within the same
question budget. The user still decides; reuse unchanged receipts.

## Bound the interview

Defer a look, behave, or state-model question discussion cannot settle only in
delivery runs whose substantial work continues to Spec; rung does not gate it.
Otherwise settle it by discussion, including small-change, planning-only,
read-only and stop-after-phase runs (even "write the spec and stop").
Mark the sketch's Open line or a read-back item with the carrier
`Open (prototype): <question>`. A plain `Open:` keeps its existing meaning.
A deferral does not block Align completion. Ask questions on deferred items in
Spec inside Align's cumulative count. Questions on deferred items need no
refinement opt-in; follow [Spec 3a](../axstack-spec/references/prototype.md).

Twenty cumulative presented questions is the normal ceiling, not a target.
Follow-ups, reopened questions, and separate decisions bundled into one prompt
each count; never discount a presented question later. Before extending beyond
20, name the material gaps and why they require more questions. Reserve the
remaining budget for the highest-value branches and never exceed 35 questions
in the initial pass. Stop earlier as soon as no unresolved material choice
remains; 20 is not a quota.

At completion or the 35-question cap, read back the result.
Never make a deeper-refinement offer a completion requirement.
Except for the deferred prototype items above, ask no further interview or refinement questions
without opt-in; this does not replace required spec approval or a clarification
prompt when a configured model is unavailable. An opted-in refinement names
one area and a separate finite budget of at most five questions; it preserves
the initial count and settled answers and cannot roll into another automatic
extension. Declining or silence does not settle an open blocker. If the user
stops early, return a partial handoff naming unresolved items and do not claim
readiness or begin execution.

## Document settled understanding

Discover existing `CONTEXT-MAP.md`, `CONTEXT.md`, and ADR conventions once per
run and use the relevant context. If none exist, default to a glossary in
`CONTEXT.md` and ADRs under `docs/adr/`; create either only when useful. Within
authorized local planning docs, record canonical domain terms as answers settle
without putting implementation detail in the glossary, and keep observed facts
distinct from desired behavior. A still-open related architecture choice
remains explicitly unresolved.

Use an ADR only for a meaningful, hard-to-reverse, non-obvious trade-off. Keep
it Proposed until the applicable approval, and preserve accepted history by
superseding rather than rewriting it. Routine decisions belong in the run
record or spec. Read-only scope keeps proposed documentation in the permitted
private record or response. Documentation is neither implementation nor spec
approval; record chosen document names and paths once per run.

## Read back, classify, and route

1. Read back the decisions, constraints, exclusions, and remaining evidence
   gaps. For substantial work, this summary becomes part of the draft spec in
   `axstack-spec`; spec approval is the one human checkpoint. Included and
   excluded work must be distinguishable, and no open item may appear settled.
   When scope changes runnable behavior, the read-back records a Verification decision.
   For an applicable `verify-<app>` skill, record the features that cover the change.
   For a missing skill, the plan always includes `axstack-verify create` as the first PR.
   Skipping this first PR requires plain AGREE from both `axstack-advisor-codex` and `axstack-advisor-claude` that a verification skill is unnecessary.
   Record both advisers' reason in the Verification decision.
2. Classify the result with the shared
   [proportional scope identity](../axstack/references/routing.md#proportional-scope-identity):
   - For work clarified as small, return a **small-change intent** handoff with
     its acceptance checks and exclusions.
   - For substantial work, proceed through `axstack-spec` and then
     `axstack-tickets`; return an approved spec identity and a matching
     ticket map handoff. Never repeat a still-valid approval.
3. Record substantive or resumable preparation through the
   [shared lifecycle](../axstack/references/lifecycle.md) and
   [run record](../axstack/references/run-record.md). Persist the question count,
   settled, open, and deferred branches, compact round adviser receipts, and
   documentation pointers without adding another runtime. Return the compact
   scope and record pointer in the current chat. Native transfer is separate:
   use it only when the user explicitly requests transfer, loading
   [T3 runtime](../axstack/references/t3-runtime.md) immediately before
   actual dispatch. Alignment completion never dispatches a recipient.

Alignment completes for both sizes only when the handoff is usable and its next
scope identity is explicit. An eligible delivery run continues under Autopilot;
an explicit stop-after-Align request ends here. Substantial work continues to
Spec, and small work continues from its small-change intent to Implement.
