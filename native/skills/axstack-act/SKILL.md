---
name: axstack-act
description: Implement, repair and verify an approved change. Review the exact result against the research, spec, plan and observed effects.
---

# Act

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from a
bounded implementation request, ticket or approved plan. Verify the original
intent, success criteria, execution authority, dependencies and isolated branch.
Reuse prior evidence. A clear small request can supply the plan and proof.

For substantial work, check the research, agreed scope and reviewed
design and plan. Get both outside families' input and reserve required
fresh
[outside reviewers](../axstack-observe/SKILL.md#evidence-and-council).
Route missing facts to Observe, scope decisions to Orient and unresolved
design to Decide. Keep unrelated work moving.

## Deliver and prove

Choose workers by capability and quota, planning writer and reviewer
together before editing or repairs. Keep one writing family per PR so
the required outside labs can review (both outside families by default,
or one under
[Observe's fallback](../axstack-observe/SKILL.md#evidence-and-council)).
For delegated multi-file PRs or tickets, the Commander assigns disjoint
file sets. Workers from that family implement independent slices in
parallel with isolated worktrees, ports and test data. Preserve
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
review requirements can be met, or report the real block if no
independent seat remains. Obtain fresh blind reviews from the required
outside labs on the exact integrated head (both outside families by
default, or one under Observe's quota fallback).

**Optimization swarm.** Split only the build work. One writing family
builds distinct candidates in parallel in isolated worktrees. Each worker
proves correctness. Keep builders, reviewers and judges off the scouts'
message board and shared notes so candidates and verdicts stay independent.

The Commander benchmarks one candidate at a time on one quiet host,
alternating baseline and candidate runs. Never overlap benchmarks or run
one during a build or test on that host, even with spare cores. Discard
contended runs and repeat them. If the harness changes, take a fresh
baseline and repeat all earlier measurements.

Keep only correct candidates whose gains exceed noise. Drop the rest.
Combine compatible winners and measure again against the baseline,
because gains can overlap. Keep the best single winner if the combination
fails either check or gains less. Get fresh blind reviews from the
required outside labs (both outside families by default, or one under
Observe's quota fallback) on the result you keep.

Prefer direct code over single-use wrappers and comments that restate
the code. Remove replaced paths once no live or external caller needs
them. Their own tests don't count. Before tuning a limit or guard, check
what still needs it. If unused, leave it in place and propose removal.

Validate outside data on entry. Reject malformed values and missing
required fields instead of guessing defaults.

**Failed fixes.** After two failed fixes on one hypothesis, stop.
The worker reports the shared assumption to the owner, who takes it to
a Council before any third attempt. Ask the Council whether to keep or
remove the mechanism. Never hide a failure behind retries or a bypass.

**Shared state.** Keep lasting intent, such as a user's hold, separate
from rebuildable caches. Design writes so interruptions leave the old or
new state intact and retries first check what landed. Rehearse rollback
on a populated copy before touching the only backup. When a shared file
or contract changes, check what every installed consumer actually loads
at the largest realistic size.

Prove each requirement's real effect. Use a failing check first when
it can expose a meaningful defect cheaply, especially for reproducible bugs
and risky regressions. Keep valuable regression checks.
For guidance, reuse real task evidence. Try a few real examples only
for gaps in changed behavior. Avoid manufactured failures.
Follow stricter project gates.

Exercise the user path and a realistic failure or recovery case on the best
authorized target. Compare expected and actual effects, including joined
work. When work crosses an interface, also check the producer's real
output and the consumer separately. Capture screenshots for UI changes.
Run applicable build, lint, format, tests and delivery checks. Mark
unavailable checks and simulated results explicitly. Never treat a green
command as proof of the underlying effect.

For substantial or sensitive work, freeze the base, head, diff and
proof. Have fresh high-effort blind reviewers from the required outside
labs (both outside families by default, or one under Observe's quota
fallback) compare that same result with the original request,
amendments, research, requirements, spec and plan. Have them judge added
checks by the shared rules. Exclude every lab that wrote, repaired or
edited the change during integration, even for discarded work, including
any lab whose edit-free merge proof is missing or failed. Report the
real block if no independent seat remains. Verify
[all review attempts](../axstack-observe/SKILL.md#evidence-and-council)
and require both approvals by default, or one under the verified quota
fallback (a missing lab never erases dissent). After repairs rerun
affected checks and obtain fresh review of the new head. Follow project
review rules for smaller work.

Report the result, proof, limits, rollback and owner of open work. Stop at
the authorized boundary. Check targets, downstream effects, protections and
required human consent separately before publishing, merging, deploying or
performing irreversible actions. Observe the actual outcome afterward.
