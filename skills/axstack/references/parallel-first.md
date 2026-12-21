# Parallel delivery

## Ready work

Drivers must check review capacity, CPU, memory, disk and budget, then start
every ready ticket, review and Council at once in separate worktrees with
disjoint files, keep unrelated work moving past a blocked dependency and
serialize only on real dependencies or shared resources, because idle ready
work wastes wall time. Drivers must print `ready-idle.js list` as a
`READY-IDLE` line beside WAIT lines, so that the owner sees idle ready work.

If `ticket-check` reports uncoupled, use parallel worktrees, or follow
decoupled maps in merge order, because dependents wait. Test concepts alone
on base and have one same-lab author write syncs after their concepts, so
that failures stay isolated. The driver writes nothing, so that an outside
lab reviews.

For each review round, plan both independent high-effort seats before launching
them together under [T3 dispatch](t3-runtime.md#paired-review), because a partial
pair cannot clear review. Keep work in one writing lab where practical, because
every writing lab reduces the pool for both seats. Hold the review if a second
eligible seat is unavailable and continue unrelated ready work, because the
missing seat only blocks the affected review.

Check every author diff with `ticket-check MAP --ticket ID --changed FILE`,
because scope drifts. Combine in dependency order, return failures to
owners and recheck integration. Read-only workers report gaps to the driver
and leave source alone, because authors own edits.
