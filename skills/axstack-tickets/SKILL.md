---
name: axstack-tickets
description: When an approved capability needs executable tasks, use axstack-tickets to map work and track lifecycle state.
---

# Tickets

Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers keep their assigned
scope and never dispatch.

For authorized delivery runs, follow [Autopilot](../axstack/references/autopilot.md).

For every dispatch brief, name its private `<run dir>/evidence/<dispatch>/` folder.

Produce an executable capability map tied to the exact approved spec revision.
Keep user-visible capabilities in the selected store, keep implementation detail
in the repository, reconcile lifecycle state, and return a map for continuation.

Before mapping, load [Standing contracts](../axstack/references/contracts.md).
Follow its required edge to [Shared lifecycle](../axstack/references/lifecycle.md),
including the lifecycle audit hook. Read the
[PR-shape policy](../axstack/references/pr-shape.md) before sizing tasks. Read the
[T3 runtime boundary](../axstack/references/t3-runtime.md) immediately before
an actual checker dispatch. Ordinary mapping or state reconciliation needs
no dispatch preflight.

## Procedure

Before mapping, load and follow [Independent delivery](../axstack/references/independent-delivery.md).

1. **Pin scope and storage.** Confirm the approved spec identity before mapping.
   Hold on unapproved or materially changed scope; a still-valid approval is
   never repeated. Use the explicitly selected Markdown, GitHub Issues, or
   Linear store. Record the exact approved spec revision and selected store.

2. **Preflight the selected store.** Markdown mode works independently. In
   Linear mode, use only the executor MCP for `defi-com` repositories and verify
   its advertised issue operations. When the pinned spec requires a document
   read, verify that operation separately; missing access holds the affected
   operation without mutation or store switch. In GitHub mode, use
   authenticated `gh` to verify the target repository and issue access for the
   current identity before reading or writing the capability map. Preserve the
   selected store and stop affected work on an access gap.

3. **Map capabilities to execution.** In Linear and GitHub Issues,
   issues represent user-visible capabilities; one capability may span several
   tasks and PRs. GitHub capability issues link the approved spec issue and its
   SHA-256 body digest. Keep detailed execution breakdowns in the repository.
   Tickets consumes the approved spec's Opus plan and dispatches no second planner.
   For recorded design splits, follow
   [Axiomatic design](../axstack/references/axiomatic-design.md#tickets).
   For every capability, derive acceptance checks from the pinned spec. Only
   when its scope identity carries a sketch, follow the
   [design lens](../axstack/references/design-lens.md) sketch's modules, put
   its named failure in capability acceptance, and treat a task spanning a
   sketch boundary as a split signal. Identify internal tasks, dependencies,
   PR ownership, and worktrees. Record each package's outcome, owner, inputs,
   prerequisite milestone, writes/resources, output, acceptance and state/reason
   in the existing map, including packages feeding one PR. Choose the earliest
   sufficient immutable interface, verified terminal internal package tip, review,
   merge or deployment milestone; retain reviewed-parent rules across PRs.
   Copy the prototype record line from the spec into each affected task under
   [Spec prototypes](../axstack-spec/references/prototype.md).
   Package count alone neither escalates small work nor changes diligence depth.
   For each task the driver records
   one theme and a coarse size estimate from the ownership, interface, and
   dependency map. Plan coherent, independently reviewable tasks around those
   boundaries. Treat size flags as informational only.
   Size alone must never block review, reject a PR, require split attempts or
   cohesion/exception rationale, or hold approval.
   Actual measurement and bulk disclosure follow in the implement receipt.
   Mapping time requires no actual SHAs or line counts.
   Every capability ends with the fields below and an explicit dependency list.
   Before accepting the map, dispatch `axstack-diligence` under
   [Diligence](../axstack/references/diligence.md) to confirm every spec
   acceptance item maps to a capability's acceptance.
   These routine mapping and split choices are autonomous driver decisions
   within the approved spec; size alone never requires user approval.

   The driver performs every mutation in the selected external tracker. Other
   roles return proposed changes and evidence to the driver.

## Template: capability to task map

```text
Spec: <approved revision>
Capability: <Markdown ref, GitHub issue URL, or Linear issue URL> <title>
Outcome: <independently deliverable result>
Scope: <accepted boundary>
Driver: <accepted or proposed accountable scope driver + record/link>
Internal task: <task> -> <PR owner> -> <worktree>
Writes/resources: <write, semantic-interface and shared-resource boundaries>
Produces/consumes: <interfaces or artifacts>
Theme: <one behavior or component>
Size est: <coarse size estimate>
Acceptance: <checks from approved spec rev>
Depends: <task IDs or none>
Milestones: <per dependency: required acceptance state + producer/artifact identity; planned revisions allowed>
Evidence/invalidation: <required receipt/check + producer changes that invalidate affected consumers>
Package: <outcome + owner + inputs + prerequisite milestone + output + acceptance + state/reason>
Combined behavior: <named red-first acceptance owner, or driver-classified mechanical assembly>
Branch: <main/integration target | verified terminal internal package tip | exact reviewed cross-PR code predecessor + reason>
```

4. **Reconcile lifecycle state.** Compare each run capability with its required
   PR merge evidence and acceptance outputs. In Linear or Markdown, a reviewed
   but unmerged capability stays **In Review**; mark Done only after all required
   PRs merge and its acceptance checks pass. A GitHub capability issue remains
   open through review; close it only after all required PRs merge and its
   acceptance checks pass. Resolve each observed mismatch with either a verified
   driver-owned update or a drift report.

   The checker reports run-scoped discrepancies with evidence and never mutates
   the selected external tracker. The driver independently verifies that
   evidence before applying an update. Spec or acceptance changes and
   conflicting state are decisions, not routine sync repairs. Recording what a
   producer landed in a consumer ticket is ordinary execution rather than a
   [Material revision](../axstack-spec/SKILL.md#material-revisions) while
   approved requirements stay unchanged, because it records what landed. A
   landed interface contradicting an approved requirement is a Material
   revision, because the approved scope changes. With no
   configured `axstack-checker` profile, hold checker dispatch; the driver
   checks directly or records the gap. Never launch a provider default.

### Template: drift report

```text
Capability: <issue>
Observed: <selected tracker state> vs <PR merge SHAs/URLs + acceptance outputs>
Recommendation: <move to In Review | keep open | close | other> (driver verifies first)
```

5. **Return the mapping.** Report the pinned spec revision, selected store, map
   references, mutations performed by the driver, recorded gaps, and unresolved
   decisions. With a complete map and no hold, an eligible delivery run
   continues to Implement in the same driver chat.
