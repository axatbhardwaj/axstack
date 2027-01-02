---
name: axstack-decide
description: Compare designs, prototype a risky assumption, write a spec or plan parallel tickets and dependencies. Stop at the requested design or plan.
---

# Decide

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from
an approved problem or a bounded request for options. Return disputed facts
to Observe and material scope questions to Orient. An options request needs
no implementation plan.

## Choose a design

- **Spec and plan swarm (mandatory for non-trivial specs and plans):**
  Skip only for tiny, obvious single-step changes. Before locking a design,
  spec, or multi-ticket plan, run a
  [Shared board swarm](../axstack-observe/SKILL.md#shared-board-swarms)
  (2 waves on hard problems) across requirements, live callers, prior art,
  failure modes, edge cases and dependency risks. Have `Neon`, `Opus` and
  `Sol` synthesize the frozen board blind into design options, trade-offs
  and unresolved dissent before finalizing the spec or plan.
- **Exhaust the design space proportionally:** For non-trivial or
  hard-to-reverse choices, compare two or three structurally distinct
  options — always including doing nothing, subtracting complexity or the
  smallest adequate change — against the same constraints, failure modes
  and reversal cost. Skip multi-option matrices for routine, obvious
  changes.
- **Model the domain cleanly:** Represent valid states and transitions from
  one authoritative source of truth so impossible combinations cannot be
  represented. Derive views on demand instead of caching duplicate flags or
  shadow state, and use the project's accepted terms.
- **Independent requirements (cross-boundary contracts):** When a change
  crosses a module, service or shared contract boundary, keep each side's
  observable contract explicit so producer and consumer can be checked
  independently without shared mocks hiding drift.
- **Anti-over-engineering guard:** Rule out simpler options only with a
  concrete unmet spec requirement. Never add extra layers, custom
  switchers, manifest engines, lock protocols or CLIs for hypothetical
  future needs.
- **Use Council sparingly:** Reserve
  [Council](../axstack-observe/SKILL.md#evidence-and-council) for
  consequential or genuinely disputed architectural choices.
- **Prototype risky unknowns:** If one technical unknown could flip the
  choice, run a short isolated throwaway proof of concept with a clear
  failure criterion and capped scope. Record what happened and what remains
  unproven.

## Make the decision usable

For a small change, state the chosen approach, trade-off and observable
check. For substantial work, produce one concise reviewable packet:

- **Spec:** Lead with a worked example. Define outcome, boundaries,
  alternatives, failure and recovery behavior and observable acceptance.
  Include clear container, state and sequence diagrams. When the design
  touches network exposure, auth, secrets/PII, funds, permissions or
  untrusted external input, include a concise **trust-boundary and threat
  check** (skip for purely internal refactors or docs). Stop for a
  spec-only request.
- **Plan:** Use the project's tracker. Split independent outcomes into
  parallel tickets with a dependency graph, design diagram, owner,
  exclusions, acceptance criteria, observable check per requirement and
  rollback.

Have an independent outside-family reviewer check the spec and plan against
the original request and approved scope (two outside high-effort reviewers
for high-risk work, plus the
[Security audit swarm](../axstack-observe/SKILL.md#evidence-and-council)
when a security surface is touched), capped at 2 rounds. Verify authority
separately before filing tickets or implementing.
