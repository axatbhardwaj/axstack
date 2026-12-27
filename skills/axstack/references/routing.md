# Pick the smallest useful phase

Pick by intent, because incidental mentions can mislead. Treat quotes
and negations as context. Combine requested phases and load relevant
skill bodies and references on demand.

| Need | Entry |
| --- | --- |
| Scope, approaches, spec or ticket map | [Plan](../../axstack-plan/SKILL.md) |
| Requested comparison or automatic recovery on review or repair stalls | [Council](../../axstack-council/SKILL.md) |
| Scout, read or search project files | Read-only `axstack-scout` role via [T3](t3-runtime.md#roles) |
| Research a question or verify facts | [Research](../../axstack-research/SKILL.md) |
| Brainstorm or generate ideas | [Research](../../axstack-research/SKILL.md) then [Council](../../axstack-council/SKILL.md) |
| Explain, diagram or defend a decision | [Explain](../../axstack-explain/SKILL.md) |
| Explicit physical figure request or interactive tutoring | [Anatomy](../../axstack-anatomy/SKILL.md) or [Teach](../../axstack-teach/SKILL.md) |
| Reproduce wrong behavior or measure a bottleneck | [Debug](../../axstack-debug/SKILL.md) or [Performance](../../axstack-perf/SKILL.md) |
| Candidate, peer PR or improvement review | [Review](../../axstack-review/SKILL.md) |
| Build, repair, adopt or watch an own PR | [Implement](../../axstack-implement/SKILL.md) |
| Explicitly publish one authorized Explain article | [Publish](../../axstack-publish/SKILL.md) |
| Fleet status or a read-only sweep | [VOA](../../voa/SKILL.md) |
| Outbound messages to people on Axat's behalf | Messaging instructions in the user's active context per [contracts](contracts.md#standing-contracts) |
| Retire owned, settled resources | [Cleanup](../../axstack-cleanup/SKILL.md) |

Use the request or chosen issue directly for a bounded change with clear
acceptance checks and exclusions. An ordinary chat needs no Commander for one
bounded task under existing engineering gates, and a standing owner hands each
whole job to [one Commander](lifecycle.md#one-commander-per-job), so that the
main thread stays short. For substantial or cross-project
changes check the approved spec and ticket map. Use Plan for gaps. Before
taking a PR, distinguish read-only observation, review and authorized maintenance.

Use Scout for file maps and the verifier for renders via
[T3](t3-runtime.md) within the current phase. Simple research starts
with a lookup.
End reports and designs at delivery unless implementation was requested.

## Select a playbook

After picking the phase load only the procedures and principles the facts
trigger, because settled decisions need no new intake.
Before writing or activating a changed principle, playbook or project context,
[check the exact rendered unit](lifecycle.md#check-context-fit), because its
cap applies to the complete update.

| Trigger | Procedure |
| --- | --- |
| A requested outcome spans repositories and the evidence has a boundary gap | [Cross-repository gap analysis](playbooks/cross-repository-gap.md) |
| Resuming from stale, incomplete or conflicting records | [Catch-up](playbooks/catch-up.md) |
| Uncertain authority, attempted effects or ownership, or a requested pause or handoff | [Pause or transfer](playbooks/pause-or-transfer.md) |

When triggers overlap, gather the state needed for the affected action and
clear its hold before resuming effects, because reconstructing state alone
cannot authorize a retry or handoff.

## Principles index

When working inside `Plan`, `Implement`, `Review` or `Debug`, follow that
phase skill's own principle list instead of re-checking this full index; from
below, open only the three index-only Operating principles
(`principle-never-block-on-the-human`, `principle-guard-the-context-window`,
`principle-candor-over-sycophancy`) if one of their conditions actively fires.
Outside those four phases, use the full three-group index below and open only
entries whose condition is actively present in the task, because re-scanning
or loading unrelated principles crowds the context window. All consent, risk
and hold rules in [contracts](contracts.md) stay above
`principle-never-block-on-the-human`, so that unblocking never weakens holds.

- **Operating:** shifted user intent that could redirect a material decision, or an unexplained metric, anomaly or unsettled live behavior that a material decision rests on → [principle-observe-and-adjust](../../principle-observe-and-adjust/SKILL.md); stalled on an answerable lookup or reversible snag below `contracts.md` holds (index-only) → [principle-never-block-on-the-human](../../principle-never-block-on-the-human/SKILL.md); bulky logs, broad scans or raw dumps threatening thread size (index-only) → [principle-guard-the-context-window](../../principle-guard-the-context-window/SKILL.md); pushing back on a flawed premise, unacknowledged blocker or contradictory claim (index-only) → [principle-candor-over-sycophancy](../../principle-candor-over-sycophancy/SKILL.md).
- **Architecture:** change crosses a responsibility boundary, interface or shared contract → [principle-independent-requirements](../../principle-independent-requirements/SKILL.md); weighing leaving the existing design unchanged, stripping complexity or adding new scope rather than a settled update → [principle-smallest-adequate-change](../../principle-smallest-adequate-change/SKILL.md); major architecture choice comparing two or three distinct designs → [principle-exhaust-the-design-space](../../principle-exhaust-the-design-space/SKILL.md); retiring legacy internal APIs or dead compatibility shims → [principle-outcome-oriented-execution](../../principle-outcome-oriented-execution/SKILL.md); validating untrusted input, narrowing types or failing closed → [principle-boundary-and-type-discipline](../../principle-boundary-and-type-discipline/SKILL.md); designing state machines or removing duplicate model flags → [principle-model-the-domain](../../principle-model-the-domain/SKILL.md); simplifying shallow wrappers or stripping verbose code slop → [principle-minimize-reader-load](../../principle-minimize-reader-load/SKILL.md).
- **Verification:** writing behavioral tests during implementation or auditing brittle or vacuous slop tests → [principle-test-behavior-not-implementation](../../principle-test-behavior-not-implementation/SKILL.md); implementing or verifying a user interaction or UI behavior → [principle-visible-effects](../../principle-visible-effects/SKILL.md); checking whether a high-stakes claim or approval has genuine outside-lab or Council independence → [principle-independent-verification](../../principle-independent-verification/SKILL.md); recurring defect or two failed fixes on the same issue → [principle-attack-the-premise](../../principle-attack-the-premise/SKILL.md); changing writes, retries, locks or temp state facing partial failure → [principle-crash-safe-and-isolated](../../principle-crash-safe-and-isolated/SKILL.md).

## Brainstorm

Ground ideas in Research first. For a new or materially changed system
design follow [Plan's design route](../../axstack-plan/SKILL.md#system-design)
and use one [Arena](../../axstack-council/SKILL.md#arena) in place of
Brainstorm's usual comparison, because separate panels would compare the
same design twice. For other ideas use Council's `alignment` panel for blind
proposals and fresh judging. Return options, trade-offs and unknowns,
because ideation ends at options. Use Plan only for a planning request.
Building, publishing and sending require separate authority.
