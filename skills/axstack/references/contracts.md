# Standing contracts (standalone phases load this, then follow its pointers)

Apply these authority, scope, and model rules before consequential action.
Follow [Parallel-first delivery](parallel-first.md) at intake, before dispatch
and on meaningful dependency/completion transitions.

For user-facing output, follow [STE-inspired writing](ste-writing.md).

## Required lifecycle load

Except for `axstack-audit` and `axstack-correct`, every
independently called phase must load and follow [Shared lifecycle](lifecycle.md) before acting. When a
substantive run ends or reaches a meaningful checkpoint, apply the lifecycle
audit hook. The audit phase loads these contracts, writes its assigned record,
and stops; it never audits itself.

## Scope identity (conditional — see routing and lifecycle)

Confirm the identity for the selected mode from the
[proportional scope identity](routing.md#proportional-scope-identity):

- Substantial new implementation: approved spec identity plus a matching
  ticket map before execution or authored review.
- Small new implementation: the named **small-change intent** — recorded
  current request or user-chosen existing issue plus acceptance checks and
  exclusions, snapshotted once — before building or approving.
- Adopted own PR: the accepted maintenance intent snapshot described in
  [Lifecycle routes](routing.md#lifecycle-routes-mode-specific-scope-identity-required),
  never a new spec ceremony.
- Peer review: linked issue, PR description, and author comments as context for code and design defects; accept author-stated
  scope/design decisions under [Peer mode](../../axstack-review/SKILL.md#peer-mode-colleague-pr),
  without an Axstack-created spec.
- Read-only research, explanation, improvement discovery, and handoff: no baseline.

The sole pre-baseline prototype exception is bounded by
[Spec 3a](../../axstack-spec/references/prototype.md#authority-and-build);
it grants no candidate implementation or publication authority.

Substantial means substantial features, multi-PR work, or stacked work; a
bounded small feature is not substantial merely because it is called a
feature. Clarify unclear size, then classify it. Alignment, spec writing, and
safe read-only investigation may precede a baseline. Keep a still-valid
approval; a material change holds only affected work until the user accepts
the revised scope and plan.

## Model discipline

Validate the configured provider and model at actual launch. If it is
unavailable or exhausted, pause affected work, record the gap, and ask the
user. Follow [Provider bindings](t3-runtime.md#preflight-and-binding).
Never infer any other route from quota state or subscription entitlement. Every
substitution requires the user's decision: configured alternatives are not
defaults. Rejection, timeout, quota and auth failures hold affected work.
Sole exception: a passing `dispatch-plan.js --pool failover` permits one
claudeAgent retry of a quota-exhausted `failover:"claude"` seat under [Provider bindings](t3-runtime.md#preflight-and-binding).
Read the [T3 runtime boundary](t3-runtime.md) before dispatch, receipt consumption
or recovery; resolve models from the saved capabilities snapshot and verify
requested and effective settings separately.
Optional seats follow [Role roster](role-roster.md), while required seats,
including resolved `model: null` bindings, hold without substitution except that a base auditor
preflight rejection follows [Close-out](lifecycle.md#close-out).

## Driver and adviser split

The current T3 thread is the driver, whatever model runs it; there is no driver
profile. Record the driver's provider and model in the run record.
Under a Coordinator, each stream's Driver owns that stream's forge work; the
Coordinator stays read-only apart from triage and arbitration.

For Align and Spec, the driver forms an independent assessment first, then
consults `axstack-advisor-codex`, `axstack-advisor-claude`, and in `mixed` `axstack-advisor-neon` independently with
the same bounded evidence and question. The exception covers every brainstorm: the driver frames
its brief and rubric and assesses only after the candidates and required judge
rounds return. The driver synthesizes disagreements,
owns the decision, and the user still approves the spec. Reuse each valid
unchanged receipt; changed evidence, scope, or question requires a fresh
receipt. Follow the return conditions in [Spec](../../axstack-spec/SKILL.md)
step 3 to send a spec draft back to its advisers, so that every phase rereads
a draft on the same events.
If either adviser is unavailable, Align and Spec hold without model or
provider substitution while unrelated safe work may continue.

For `axstack-debug`, ordinary diagnosis consults the preset's configured
adviser roles (both in `mixed`; the one configured adviser in a single-provider
preset, recording the other as an intentional absence). The high-stakes and
serious-risk contracts override that rule whenever their conditions arise. A
configured but unavailable adviser holds debug L1; an unavailable escalation seat holds L2 without substitution.
Reuse a debug receipt while its evidence packet is unchanged.

High-stakes decisions require `axstack-advisor-codex` and
`axstack-escalation-fable` plain AGREE plus the driver's accepted assessment. Resolve disagreement with bounded checks; silence and an
unavailable model do not authorize fallback. Ordinary work uses the configured
author and reviewer roles selected by review mode and the routing snapshot. The
existing mixed high-stakes route keeps its Opus high author and Sol high
checkpoint reviewer. An eligible current non-author, non-owner Sol high
checkpoint can satisfy the authored final review after revalidation; preserve
its effort and do not add a redundant reviewer. No single-provider high-stakes
mapping is defined: pause for an explicit user decision rather than borrowing
another preset or inventing a route. There is no silent fallback.

Use `axstack-escalation-fable` only for arena judging, high-stakes decisions,
or when two attempts at the same named goal fail a stated acceptance check
(including debug L2 or a spec decision rejected twice), so that escalation stays reserved
for hard calls. It also applies when
the Codex and Claude advisers still contradict after one reconciliation with no safe
discriminating check. A bare "stuck" claim needs pointers to two failed attempts;
setup slips and new user requirements do not count. Each use starts a fresh
session that never reuses an adviser or candidate context. Escalation never
resets existing holds or attempt budgets.
For Align and Spec, when existing triggers apply, run `axstack-escalation-fable`
only after ordinary high and medium findings settle. Reuse the Fable receipt
while the reviewed meaning holds. If Fable's own findings change meaning,
a fresh Fable session reviews the revised result.
At an advised hold or step-back that is not high-stakes, an adviser split goes
to the user with no reconciliation and no Fable.

When a hold reaches the user and the reply picks between paths, follow [Advised holds](advised-holds.md).

## Serious risk

Raise credible serious security, downtime, data-loss, or major-design risk
immediately through a prompt. Hold approval, merge-ready declarations, and
dependent dangerous actions while safe independent work continues. Present
the evidence, likely impact, options, and needed user decision. Disagreement
or silence is not permission. This remains a prompt contract, not a runtime
gate.

For local repository-state recovery, this exception applies.
Only when the repair is fully reversible from a checksummed backup verified
before repair, the driver can repair local state of its own run repository.
Record the backup path, checksum, verification, and restore command.
Post a post-repair note in the T3 driver thread.
The driver must never edit candidate source during this repair.
Keep exactly one writer per candidate.
Effects outside the run repository or repairs without a verified backup
remain a serious-risk hold.

## Authority

- The driver owns scope, cross-PR coordination, integration coordination, and every selected
  external-tracker mutation. Checker reports discrepancies only.
- One T3 host/server owns a run. No fixed active-PR count; fanout is dependency-
  and capacity-driven within host resource and spending limits. Reduce fanout for
  recorded rework, review backlog, or resource pressure. Queue conflicts and
  dependencies; follow [PR chains](pr-chain.md). Routine shape, split, fanout, and
  exception choices within approved scope are autonomous driver decisions; size alone never
  requires user approval.
- Exactly one writer per candidate; one persistent accountable PR owner. Each PR has one theme and measured size under [PR shape](pr-shape.md). Report unknown capacity
  metrics; never a telemetry prerequisite or blocker. PR chains owns child evidence invalidation and refresh.
- Own PRs default to automatic merge under [watch §5](../../axstack-watch/SKILL.md).
  Review approval and reviewer votes alone never grant mutation or merge authority.
  User merges are bottom-up for a stack.
