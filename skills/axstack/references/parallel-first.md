# Parallel delivery

Start ready work before waiting. Check dependencies, review capacity, CPU,
memory, disk and budget. Serialize conflicting writes, shared sessions,
contended benchmarks and work on changing inputs.

When `ticket-check` reports uncoupled, launch concept authors in parallel
worktrees, or for decoupled maps follow merge order, because dependencies
constrain concurrency. Test each concept alone from base and have one
same-lab author write syncs after their concepts, so that integration follows
independent proof. The driver writes nothing, so that an outside lab can review.

Check every author diff with `ticket-check MAP --ticket ID --changed FILE`,
because paths can overlap. Give [T3 children](t3-runtime.md) exclusive paths,
base, checks, exclusions and return format. Combine in dependency order,
return failures to their owners and recheck integration after repairs.
