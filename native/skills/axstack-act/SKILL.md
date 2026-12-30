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

Choose workers by capability and quota. Keep one writing family per PR
so both outside families can review. Even without tickets, the Commander
splits multi-file work into disjoint file sets. Workers from that family
implement independent slices in parallel in isolated worktrees. Preserve
existing work, notices and controls.

If parallel slices share a new or changed interface, commit the
interface and its contract tests to the integration branch as a
prerequisite slice. Verify that commit before branching dependent
slices from it. Unrelated slices can proceed in parallel with the
prerequisite.

The Commander merges slice commits mechanically and routes conflicts and
glue edits to a worker from the writing family. A merge proven edit-free
(the integrated tree matches an independently recomputed merge) does
not count as authorship. Any conflict resolution or glue edit adds the
editing family to the writing set. If edit-free merge proof is missing
or fails, count the merging family as a writer too. Hold until the
review requirements can be met. Obtain fresh blind reviews from both
outside families on the exact integrated head.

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

For substantial or sensitive work, freeze the base, head, diff and proof.
Have fresh reviewers from both outside families compare that same result
with the original request, amendments, research, requirements, spec and plan.
Exclude every lab that wrote, repaired or edited the change during
integration, including any lab whose edit-free merge proof is missing
or failed. Verify
[all review attempts](../axstack-observe/SKILL.md#evidence-and-council)
and require both approvals. After repairs rerun affected checks and obtain
fresh reviews of the new head. Follow project review rules for smaller work.

Report the result, proof, limits, rollback and owner of open work. Stop at
the authorized boundary. Check targets, downstream effects, protections and
required human consent separately before publishing, merging, deploying or
performing irreversible actions. Observe the actual outcome afterward.
