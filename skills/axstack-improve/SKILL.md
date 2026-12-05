---
name: axstack-improve
description: When assessing codebase quality, improving a named screen or flow, or planning a refactor, use axstack-improve to report evidenced improvements and prepare bounded changes.
---

# Improve

Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers keep their assigned
scope and never dispatch.

Follow [OODA](../axstack/references/ooda.md) at each step.

For named nonversioned code/UI discovery, use workflow improve under
[Local artifacts](../axstack/references/local-artifacts.md). Its bounded code
research/UI roles and inherited audit have separate owned snapshots and SHA-256
receipts. This resolves the former routing ambiguity; it grants no repository
readiness, whole-repository Scout, implementation or tracker authority.

On driver entry, sweep under [Workspace hygiene](../axstack/references/workspace-hygiene.md); dispatched workers do not sweep.
For every dispatch brief, name its private `<run dir>/evidence/<dispatch>/` folder.

Find a small set of worthwhile maintainability, architecture, or testability
improvements from inspected code or rendered UI. This is a direct discovery
route: it needs no spec or tickets and writes only the requested report. No worthwhile
improvement is a valid result.

Before acting, load [Standing contracts](../axstack/references/contracts.md),
then follow its lifecycle and audit pointers. Immediately before any useful
role dispatch, load the [T3 runtime
sequence](../axstack/references/t3-runtime.md). For broad codebase mapping,
use `axstack-scout`. Use `axstack-research-code` only when its specialization
materially helps. Do not create a new profile.
When dispatching `axstack-research-code`, dispatch `axstack-research-code-sol`
independently on the same bounded brief without cross-reading. The driver
reconciles findings per claim and never averages them. Record an intentionally
absent `-sol` pair and proceed with the base seat alone. A configured optional
`-sol` pair that fails to launch is fenced, recorded `absent (<reason>)`, and
named once in the next read-back, then skipped without relay or substitution.
Every other mixed fan-out, except precisely same-binding writers and
distinct-brief nonwriter packages, retains at least one Codex and one Claude
seat, otherwise hold that fan-out. Apply only these exceptions under
[Authority](../axstack/references/parallel-first.md#authority); they use eligible
configured roles, add no seat solely for provider diversity and never remove
required research-pair corroboration.

For performance claims only, load [Performance checklist](../axstack/references/performance-checklist.md).

For performance work only, load [Performance loop](../axstack/references/perf-loop.md).
For performance work, discovery remains report-only.
For performance work, rank candidates in mantra order.

Overlap non-measuring preparation/analysis or probes in isolated non-contending
environments only. Within each Perf/UI loop preserve frozen workloads, commands
and environments, noise criteria, cheapest-first early stop, one measured change
at a time, best-known comparison, keep/revert order and revert-before-next.
Every candidate-effect probe counted as an experiment by its owning loop consumes
that loop's finite attempt budget, including failed or parallel preparatory probes;
parallel work grants no speculative bypass of early stop. Contended measurements
never support baseline, delta or keep decisions.

## 1. Bound discovery

1. Start with the user's named subsystem or pain. Otherwise inspect recent
   change hot spots rather than sweeping the repository.
2. Record inspected paths, known decisions, and an exact revision for Git
   sources. For a non-versioned file, screenshot, or exported snippet, record a
   stable source identity or content hash instead. Record the history window
   when available; unavailable history is a named limitation, never an invented
   window. Claims outside the inspected set are unknown.
3. Read the relevant code, history, and tests. Look for actual friction in
   maintainability, architecture, and testability: shallow interfaces that
   leak details, lost locality, hidden state, needless layers, or unclear
   seams. Prefer simpler targets with smaller interfaces, deeper modules, and
   restored locality when the evidence supports them.
4. Apply KISS, YAGNI, and SOLID as judgment, not a mandatory scorecard. Use no
   invented metrics and no arbitrary complexity targets.

### UI discovery

UI discovery for a named screen or flow remains report-only.
Record the user's task, exact build/revision, inspected route and relevant
fixtures, themes, viewports and interaction states before assessing it.
UI discovery requires Playwright render evidence from `axstack-ui-verifier`
at the exact revision under [UI verification](../axstack/references/ui-verification.md).
Rank UI defects in hierarchy, typography, spacing, contrast, responsive layout
and interaction with evidence and acceptance criteria. Where relevant to the
flow, evaluate perceived latency, optimistic UI rollback on error, graceful
degradation under partial failure, progressive disclosure, and information
scent. Link each defect to a
capture or observed action, explain user impact, and rank by task blockage,
severity and likely benefit relative to effort; separate observation from preference.
UI discovery labels a missing or failed capture unverified.
Return the ranked report and capture boundaries, including a no-change result
when warranted. Clear authorized UI work routes to Implement with its accepted
small-change intent; selection alone retains section 3's action boundary.
For the execution handoff, read [UI improvement loop](../axstack/references/ui-improvement-loop.md).

### Test-audit lens

For a test audit, load [Test value](../axstack/references/test-value.md) and
bound scope to one owner boundary. For an explicitly authorized multi-package
or full-suite prune, also load
[Test-audit campaign](../axstack/references/test-audit-campaign.md). Mark every test declaration in scope
R/F/C/D as a completeness floor. It is not a deletion quota; zero candidates is valid.
Report reviewed and eligible counts. Each C/D carries the reference's evidence:
exact test name and location, detectable failure, named keeper or
vacuity/obsolescence proof, and validation command. Require its deletion proof
before routing candidates. Report test-only production seams; do not change
them. Report F findings. Only explicitly authorized F repairs route to
`axstack-implement` through its normal independent review: the repaired check
passes on the base, goes red when its instruction or code is removed or
inverted by a targeted disposable mutation restored byte for byte, and
survives equivalent rewording for semantic prose. Never weaken or loosen an
assertion. Only explicitly authorized, proven C/D batches route to
`axstack-implement` as explicitly structure-preserving work: same-check green
before/after, through its normal independent review. Discovery remains report-only.

### Readiness lens

For repository readiness, run from this skill directory:
```sh
bun ../axstack/scripts/readiness.js --repo <repo> --rev <rev> --out <git-common-dir>/axstack/readiness/<UTC>-<rev>.json --baseline <previous-report.json>
```
Both modes print revision, counts and report path, with evidence in the saved report.

Pass the previous report explicitly as `--baseline`; omit it for the first report.
Return ranked gaps. Route testing and dev-environment gaps to `axstack-verify`;
route others to `axstack-implement`, one PR per coherent repair.
Escalate `needs admin` gaps to the user. Never repair without authority.

Use `--run` only for repositories the user owns or authorizes; record this
authority in the run record. It is not a sandbox: repository code can read
on-disk credentials and write outside scratch. Flags live in `--help`.

## 2. Return decision evidence

Produce a small ranked candidate set. For each candidate include:

1. Source evidence and the scoped problem.
2. Current and proposed shape. Only when the scope identity carries a sketch,
   use the [design lens](../axstack/references/design-lens.md) vocabulary and
   red flags and return candidates in sketch form.
3. Concrete benefit and tradeoffs.
4. Behavior to preserve and test approach.
5. Uncertainty and recommendation strength.

If a worthwhile candidate benefits from a before/after visual, route that
artifact through `axstack-explain`. Never force HTML for a tiny result.

## 3. Preserve the action boundary

Discovery may read code, history, and tests and write the requested report
only. It does not edit source code, domain documentation, or issues, and it
never auto-refactors.

Selecting a report card item does not authorize execution. Keep preparation
and execution separate:

1. Unresolved design or preparation routes to `axstack-align` under the
   proportional scope rules.
2. Clear, explicitly authorized bounded work may use its settled, recorded
   small-change intent and route to `axstack-implement` without forcing a new
   approval. Substantial work keeps its approved spec and ticket identity.
3. The accepted refactor scope records listed files, current and target shape,
   preserved behavior contract, and test evidence. When the accepted intent is
   structure-preserving, record that explicit tag in the scope; never infer
   the tag from “refactor” alone. Work outside the listed files, a broader
   campaign, or a new security or infrastructure boundary triggers the existing
   scope reassessment; never silently expand it.
