---
name: axstack-act
description: Implement, repair and verify an approved change. Review the exact result against the research, spec, plan and observed effects.
---

# Act

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from a
bounded implementation request, ticket or approved plan. Verify the original
intent, success criteria, execution authority, dependencies and isolated branch.
Reuse prior evidence. A clear small request can supply the plan and proof.

For substantial work, check the research, agreed scope and reviewed design
and plan. Get both outside families' input and reserve fresh reviewers.
Route missing facts to Observe, scope decisions to Orient and unresolved
design to Decide. Keep unrelated work moving.

## Deliver and prove

Choose workers by capability and quota. One family writes, integrates and
repairs each PR. Parallelize independent tickets with clear file ownership.
Preserve existing work, notices and controls.

Show the real effect for every requirement. Use a failing check first when
it can expose a meaningful defect cheaply, especially for reproducible bugs
and risky regressions. Keep valuable regression checks. For guidance, try
actual tasks in fresh sessions. Avoid prose unit tests and manufactured
failures. Follow stricter project gates.

Exercise the user path and a realistic failure or recovery case on the best
authorized target. Compare expected and actual effects, including joined
work. Capture screenshots for UI changes. Run applicable build, lint, format,
tests and delivery checks. Mark unavailable checks and simulated results
explicitly. Never treat a green command as proof of the underlying effect.

For substantial or sensitive work have both outside families review the same base,
head, diff and proof against the research, spec, plan and requirements.
Exclude every contributing writer, integrator and repair lab. Require both
approvals. Use project review rules for smaller changes. After repairs rerun
affected checks and obtain fresh reviews of the new head. Keep internal verdicts private.

Report the result, proof, limits, rollback and owner of open work. Stop at
the authorized boundary. Check targets, downstream effects, protections and
required human consent separately before publishing, merging, deploying or
performing irreversible actions. Observe the actual outcome afterward.
