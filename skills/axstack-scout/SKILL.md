---
name: axstack-scout
description: When an agent needs codebase evidence across several areas or unfamiliar code, use axstack-scout to gather cited findings.
---

# Scout

Drivers follow [Parallel-first ready work](../axstack/references/parallel-first.md#ready-work). Workers keep their assigned
scope and never dispatch.

For every dispatch brief, name its private `<run dir>/evidence/<dispatch>/` folder.

Before acting, load [Standing contracts](../axstack/references/contracts.md)
and follow its lifecycle and audit pointers. Immediately before dispatch,
read the [T3 runtime boundary](../axstack/references/t3-runtime.md) and
[Role roster](../axstack/references/role-roster.md). A Scout call from an
ordinary chat creates a run with `run-init`.

## 1. Bound the exploration

Use Scout for questions spanning several codebase areas, unfamiliar code, or
claims that something does not exist. A single factual lookup stays in the
current chat. Ordinary file reading also stays in the current chat.
Only a driver or PR owner dispatches Scout. Workers, authors and reviewers
request exploration from their driver; they do not launch a fan-out.

Split facets by useful independent concerns within observed capacity, with each
facet searching the whole repository for its concern, such as definitions,
callers, tests or config. Record a concrete capacity/resource/dependency reason
for serialization and reassess when it changes; unknown telemetry stays unknown.
Use no fixed facet ceiling and require no worker for every possible concern.
Facet briefs must never restrict the search to one directory.
A brief can name several repositories, so that one Scout covers a change that spans them.
Seats read checkouts on this host that the driver is authorized to read,
otherwise the driver collects results through the owning Stream Drivers,
because a seat cannot reach another host.

## 2. Dispatch seats

Use the run's selected preset and role snapshot, and size seats under
[Research and Scout readers](../axstack/references/role-roster.md#research-and-scout-readers),
because most facets settle on one cited reading. Give seats for one facet the
same brief without cross-reading.

- Each facet starts with `axstack-explore-codebase`: Sonnet high in mixed,
  Sol high in codex-only and Haiku 5.5 medium in claude-only.
- The second seat is `axstack-explore-codebase-terra` (Sol high) in mixed and
  `axstack-explore-codebase-luna` (Luna xhigh) in codex-only; claude-only binds none.
- In mixed, `axstack-explore-codebase-neon` (Neon medium, `-high` for a harder
  facet) is the third seat.

Sol and Luna agreement is not cross-family corroboration. An unavailable or
rejected required seat holds Scout without substitution. The base seat and a
dispatched Terra or Luna seat are required, because each seat keeps its failure rule.
The first dispatch
for each provider/model/effort must reach a running or completed run before
siblings launch, and its rejection stops siblings of that configuration.

Record a definitively unavailable Neon seat absent with its facet, binding and
reason, and carry the other seats' evidence forward, so that the evidence that
arrived still counts.
Reconcile an uncertain dispatch natively before proceeding with Scout.

## 3. Pin evidence and report

Pin each named repository to its own content identity, and every claim names
the repository and identity it came from, so that each claim can be traced.
Content identity pins
HEAD SHA, SHA-256 of `git diff --binary HEAD` when dirty, and a path and
SHA-256 for each untracked, non-ignored file from
`git ls-files -o --exclude-standard`. Ignored files are outside the search
scope. Seats search the pinned working trees. Each seat is read-only and
writes only to its private evidence folder.

Each seat report has at most about 15 claims, each labeled `verified`,
`inference`, or `unverified` using Research labels. Every present claim
cites `file:line` evidence. A not-found claim says `not found in <scope>`
and includes the exact search command, scope, and content identity; it never
claims absence beyond that scope.

The driver reconciles per claim without averaging and names disagreements.
Cross-family agreement corroborates but does not prove a claim. Before
relying on an answer-changing not-found claim, the driver rechecks its search.
Reuse findings only while content identity, including untracked file contents,
is unchanged. A changed identity invalidates only the claims that depend on that
repository, so that claims from unchanged repositories stay reusable.

Return a compact summary to the driver and store seat reports in the run's
evidence folder. Scout adds no mandatory gate to other phases; they may use
its evidence when useful.
