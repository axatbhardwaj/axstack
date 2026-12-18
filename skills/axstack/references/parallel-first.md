# Parallel delivery

## Ready work

Drivers must start every ready ticket, review and Council at once, in separate
worktrees with disjoint files, keep unrelated work moving past a blocked
dependency and serialize only on real dependencies or shared resources,
because idle ready work wastes wall time. Drivers must print
`ready-idle.js list` as a `READY-IDLE` line beside WAIT lines, so that the
owner sees idle ready work.

If `ticket-check` reports uncoupled, launch concept authors in parallel
worktrees, or follow decoupled maps in merge order, because dependencies
limit concurrency. Test concepts alone on base and have one same-lab author
write syncs after their concepts, so that failures stay isolated.
The driver writes nothing, so that an outside lab can review.

Check every author diff with `ticket-check MAP --ticket ID --changed FILE`,
because scope can drift. Combine in dependency order, return failures to
owners and recheck integration after repairs. Read-only workers report gaps
to the driver and leave source alone, because authors own edits.
