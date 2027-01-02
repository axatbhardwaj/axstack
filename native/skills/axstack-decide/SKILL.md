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

- **Exhaust the design space proportionally:** For non-trivial choices,
  compare doing nothing, subtracting complexity and the smallest adequate
  change against genuine alternatives. Rule out simpler options only with a
  concrete unmet requirement.
- **Model the domain cleanly:** Prefer one authoritative source of state
  and direct interfaces over wrappers, duplicate flags or shadow caches.
- **Use Council sparingly:** Reserve
  [Council](../axstack-observe/SKILL.md#evidence-and-council) for
  consequential, irreversible or genuinely disputed architectural choices.
- **Prototype risky unknowns:** If one technical unknown could flip the
  choice, run a short isolated proof of concept with a clear failure
  criterion. Record what happened and what remains unproven.

## Make the decision usable

For a small change, state the chosen approach, trade-off and observable
check. For substantial work, produce one concise reviewable packet:

- **Spec:** Lead with a worked example. Define outcome, boundaries,
  alternatives, failure and recovery behavior and observable acceptance.
  Include clear container, state and sequence diagrams. Stop for a
  spec-only request.
- **Plan:** Use the project's tracker. Split independent outcomes into
  parallel tickets with a dependency graph, design diagram, owner,
  exclusions, acceptance criteria, proof per requirement and rollback.

Have an independent outside-family reviewer check the spec and plan against
the original request and approved scope (two outside high-effort reviewers
for high-risk work), capped at 2 rounds. Verify authority separately before
filing tickets or implementing.
