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

Before assigning writers, [plan the outside reviews](t3-runtime.md#outside-review)
against the proposed writing labs, because author placement can leave no
eligible reviewer. Hold only the affected work when its lane's reviews cannot
run and continue unrelated ready work.

Check every author diff with `ticket-check MAP --ticket ID --changed FILE`,
because scope drifts. Combine in dependency order, return failures to
owners and recheck integration. Read-only workers report gaps to the driver
and leave source alone, because authors own edits.
