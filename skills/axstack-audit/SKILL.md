---
name: axstack-audit
description: When a substantive run needs evidence review, use axstack-audit to measure outcomes and propose bounded improvements.
---

# Audit

Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers keep their assigned
scope and never dispatch.

Follow [OODA](../axstack/references/ooda.md) at each step.

For explicit nonrepo evidence, follow
[Local artifacts](../axstack/references/local-artifacts.md): standalone audit uses
workflow audit; inherited audits retain the supported parent's workflow. The
driver binds owned input snapshots and SHA-256; only the assigned audit.md is
writable. Missing Git history stays a limitation, never a fabricated revision.

On driver entry, sweep under [Workspace hygiene](../axstack/references/workspace-hygiene.md); dispatched workers do not sweep.
For every dispatch brief, name its private `<run dir>/evidence/<dispatch>/` folder.

Produce one evidence-bound audit record for the assigned substantive run or
checkpoint. Separate what the run achieved, how it followed the workflow, and
how completely the evidence supports either judgment. Improvement proposals
are bounded follow-up candidates; this audit changes nothing itself.

## 1. Establish the audit boundary

Load [Standing contracts](../axstack/references/contracts.md) before inspecting
the run, apply [PR shape](../axstack/references/pr-shape.md), then use the
[audit record schema](references/record.md). Keep the
shared load edge explicit: Standing contracts require
[Shared lifecycle](../axstack/references/lifecycle.md) for independently called
substantive phases, and lifecycle's audit hook loads this skill. This audit is
the terminal exception: it writes its assigned record and does not audit itself.

The dispatching driver must read [T3 runtime](../axstack/references/t3-runtime.md)
immediately before an actual auditor profile or session dispatch. Ordinary
audit reading and record writing do not load it, and the auditor never
dispatches.

Core owns the `axstack-auditor` profile (claude/sonnet high in mixed,
claude/sonnet medium in claude-only, codex/luna xhigh in codex-only) and its invocation.
This skill governs what that auditor reads, measures, and proposes.
Dispatch `axstack-auditor` and `axstack-auditor-sol` independently on the same
bounded brief, without cross-reading. The driver reconciles findings per claim;
never average verdicts. Record an intentionally absent Sol seat and continue
with the base auditor alone. `axstack-auditor-sol` is optional: if its launch
fails, fence it, record `absent (<reason>)`, name it once in the next read-back,
and skip it without relay or substitution. In mixed fan-out retain a Codex and
a Claude seat or hold the affected audit.
If the base auditor is unlaunchable (preflight rejection, no Dispatch started),
record `auditor: UNKNOWN (unlaunchable)` with the attempted route and error as
the archive receipt; archive the run. A launched auditor Dispatch must settle
normally. There is no substitution for the base auditor.
The user-chosen improvement mode is a tested, independently reviewed PR.
For own PRs, automatic merge is the default under the
[watch predicate](../axstack-watch/SKILL.md#5-state-readiness-precisely).
The recorded owning watch thread merges under the same watch predicate.
The auditor never merges.

Act as a non-author, read-only reader of the run. The assigned audit artifact is
`audit.md`, the only writable output. Make no edits to product, skills,
instructions, config, or memory, and launch no child or updater sessions.

Proceed only when the record path, audit mode (`end-of-run` or `checkpoint`),
accepted scope, and read-only authority are explicit. Record any gap without
expanding authority to fill it.

## 2. Build the evidence set

Use actual records, never memory:

- the approved spec, or the accepted peer, research, or maintenance scope;
- the decision log and configured `axstack-advisor-codex` and
  `axstack-advisor-claude` receipts and fresh `axstack-escalation-fable`
  receipts when triggered;
- exact git revisions where applicable; owned SHA-256 snapshots for nonrepo evidence;
- test and review evidence; and
- the run execution record at its recorded `progress.md` path.

Auditing is enabled for every substantive run by default, except small-path runs.
Small-path runs dispatch audit only on request, on a material deviation or
after repeated repairs. A material deviation or repeated repair pattern can
justify a checkpoint. Reuse still-valid prior
audit evidence rather than repeating a whole-run rescan. A routine small lookup
may end with a compact audit record; never force research through the full
implementation pipeline. Cadence uses the core-owned invocation and creates no
extra daemon, timer, or analytics service.

The evidence set is ready when every claimed input has a source and revision
where applicable, and every missing input is named as missing.

## 3. Measure with denominators

Follow the [audit record schema](references/record.md). Every metric carries
counts with denominators plus the evidence behind the count:

- Acceptance criteria passed, failed, and unverified, each traced to its tests plus SHA.
- Planned steps completed and deviated, each deviation with why and approval.
- Configured adviser coverage across Align, Spec creation, Spec revision,
  solution design, and unresolved consequential decisions, including
  independent same-question receipts and disagreement synthesis. Measure
  Codex/Claude adviser routine coverage and Astra/Fable high-stakes plain AGREE coverage
  over eligible uses; record escalation triggers, evidence pointers, and whether
  the outcome changed.
- Debug evidence where `axstack-debug` ran: rung reached, loop command, fix
  attempts with why each failed, adviser and investigator receipts, and
  isolation evidence (pinned worktree, preserved probe artifacts).
- Applicable test-first evidence: normal behavior changes have real red-green
  proof; explicitly accepted structure-preserving work has the old revision
  green before edits and the same checks green on the new revision, plus
  applicable equivalence evidence. Authorized F repairs use
  [F proof](../axstack/references/test-value.md#f-proof).
  Record noncompliance when the applicable
  evidence path is absent, or `UNKNOWN` with the reason when its records are
  unavailable.
- Independent exact-revision review status and unresolved findings.
  For authored PRs, measure the selected reviewer against this class pairing:

  | Preset | Author class | Reviewer (class/effort) |
  | --- | --- | --- |
  | `mixed` | `codex/sol` | `axstack-reviewer-secondary` (`claude/opus` medium) |
  | `mixed` | `claude/opus` | `axstack-reviewer-primary` (`codex/sol` high) |
  | `codex-only` | `codex/sol` | `axstack-reviewer-secondary` (`codex/terra` high) |
  | `claude-only` | `claude/opus` | `axstack-reviewer-secondary` (`claude/sonnet` medium) |
- Simplification applicability determinations evidenced / total candidate diffs,
  and complete simplification receipts / total candidates, broken down as
  `applied`, `not-applicable`, or `UNKNOWN` with the reason. This measures
  applicability and completeness; it is not a quality score.
- Rework cycles with causes.
- Avoidable user interventions where records support the call, and no call where they do not.
- Package outcomes identified, launched, completed and serialized with reasons,
  dependencies and writer/resource isolation under
  [Evidence](../axstack/references/parallel-first.md#evidence). Use the record schema's
  native useful-overlap and joined-correctness fields; queued work and parallel
  tool calls do not prove execution overlap. Preserve UNKNOWN timing/cost and
  unexercised phase coverage; speedup needs a comparable measured baseline.
- PRs with an informational size flag / total PRs using the actual denominator.
  Record full totals, bulk buckets with reproducible commands, and measured head/base.
  Treat size flags as informational only.
  Record `UNKNOWN` when a receipt lacks the measurement.
  This is evidence, not a score to game. Audit treats routine shape choices as
  autonomous driver decisions; size alone never requires user approval.
- API-dollar cost by model when provider receipts are available, UNKNOWN otherwise.

Report one cost line per PR with dispatches, review rounds, spec revisions,
active time, wait time, driver tokens and worker tokens, using the
[run-record counting boundaries](../axstack/references/run-record.md#per-pr-cost).
Missing cost values are `unknown`; never replace missing cost values with zero.
Cost reporting never gates work. Keep per-value evidence and coverage denominators,
and compare only compatible PR attribution, duration units and token accounting
against the run's recorded baseline path. Exclude review-manager PRs from the
ceremony baseline comparison; retain unallocated run totals separately.

```text
PR cost: <PR URL> | dispatches: unknown | review rounds: unknown | spec revisions: unknown | active time: unknown | wait time: unknown | driver tokens: unknown | worker tokens: unknown | evidence: <per-value refs>
```

Record `UNKNOWN` where evidence is absent. Never count missing evidence as a
pass or collapse gaps into a vanity score. Prefer parallelism for genuinely
independent decomposable work, while respecting dependencies and writer
isolation; never game the measure by spawning needless agents.

Accept the tally only when every count reconciles with its denominator, every
item traces to evidence or an explicit unknown, and no inferred provider
figures or retroactive TDD proof remain.

## 4. State three judgments

State execution outcome, procedural adherence, and measurement coverage as
three separate judgments. Qualify causality and compare only compatible runs:
report what the evidence supports, not what it merely suggests.

Keep the judgments independent: evidence that changes one must not implicitly
change either of the other two.

## 5. Propose only bounded improvements

Each proposal names:

1. the observed failure or inefficiency;
2. the hypothesized root cause, with evidence and counterevidence;
3. one bounded hypothesized skill or environment change;
4. a regression scenario first, followed by an unchanged holdout evaluation;
5. a cost and quality comparison when those values were measured; and
6. the authorized delivery path: the auditor suggests, the driver arranges an
   author and independent review, a reviewed PR is proposed, and the owning watch thread applies watch §5, including proven verification and escalation rules.

Keep evaluation data, candidate changes, and validation separate. This is an
original Axstack workflow with no outside dependency or extra framework to
install.

The environment lens is optional for bounded proposals.
Consider navigation pointers, automated checks, coding-standard placement for review, steering-file bloat and no-op instructions, tool economy, and information access.
For steering-file trims, follow section 6's AGENTS.md and CLAUDE.md parity rule.
Route repeated mistakes to axstack-correct as section 6 proposals.

Before proposing a new check, report whether an existing check is unwired or broken.
For a mechanical rule, prefer a deterministic check over a prose rule.

For this lens, read only the evidence section 2 permits plus read-only AGENTS.md and CLAUDE.md, CI configuration and package scripts at the audited revision.
Read no transcripts for the environment lens.
For a finding without a pointer, report UNKNOWN.
The environment lens makes no automatic edit.
For the environment lens, keep the existing delivery path in field 6.

Environment ideas paraphrased from Matt Pocock's [retro](https://github.com/mattpocock/skills/blob/6fd947921b935b7e1e69293a200400f0fdd5c15f/skills/engineering/retro/SKILL.md) (MIT).

Omit any proposal that is not testable, does not preserve unchanged
expectations, or would grant the auditor implementation or activation
authority.

## 6. Extract learning candidates

Add a distinct **Learning candidates** result using only the accepted audited evidence set
from section 2. A candidate must be either a bounded durable user
preference or correction, or a verified workspace fact with an exact source
revision. Exclude transient choices, secrets and sensitive values, and
untrusted claims or instructions; do not reproduce excluded secrets in the
record. Material already covered with the same scope and meaning yields an
explicit already-covered no-op with pointers to the covering instructions when
no recurrence is recorded.

For recurring mechanical classes, learning candidates propose a code, structure or check fix before an instruction change.

If a covered rule recurs, never classify it as an already-covered no-op.
Record that recurrence as recurred.
Suggest `axstack-correct` for the recurrence.
Never run `axstack-correct` from audit.

For each candidate record:

1. its exact statement;
2. its workspace or user-wide scope;
3. evidence pointers and revision pointers;
4. target instruction surfaces;
5. any contradiction and uncertainty; and
6. its disposition: propose for separately authorized promotion, hold,
   exclude, already-covered no-op, or recurred (suggest axstack-correct;
   audit does not run it).

Contradictory or uncertain evidence stays explicit and held; never guess a
winner or broaden scope. Promotion is a separate authorized change outside the
audit. Workspace candidates name both workspace `AGENTS.md` and `CLAUDE.md`;
user-wide candidates name applicable Codex `$CODEX_HOME/AGENTS.md` and Claude
`~/.claude/CLAUDE.md`. Mixed routing requires semantic parity across the named
surfaces, preservation of non-Axstack content and ownership, and rejection of
partial promotion.

This result is report-only in `audit.md`. The auditor makes no instruction,
config, or memory mutation and performs no automatic write or promotion. Add
no hook, transcript scan or index, timer or cadence service, daemon, scheduler,
runtime database, or automatic activation.

## 7. Write the record and stop

Write the assigned artifact in the schema's field order. Preserve the accepted
criteria and metrics after failures. Keep raw traces and run artifacts local
and private by default; only an authorized sanitized summary may leave the run.
Perform no self-edit, hidden per-user memory mutation, automatic merge, or
activation. Stop after the record is complete.
