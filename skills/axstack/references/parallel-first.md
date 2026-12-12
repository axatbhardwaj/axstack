# Parallel delivery

## Ready work

Start independent, useful work before waiting. Split by behavior and file
ownership. Check dependencies, review capacity, CPU, memory, disk and budget
before increasing concurrency. Serialize conflicting writes, shared sessions,
contended benchmarks and work whose input is still changing.

Use [T3 children](t3-runtime.md) with one writer per candidate and a named
owner of shared glue. Give each a pinned starting point, acceptance checks,
allowed paths, exclusions and the expected return. Keep one author lab across
a PR where practical, so that an independent review lab remains available.
A read-only worker reports gaps to the driver and leaves source alone.

Combine ready candidates in dependency order. Diagnose failures on the
combined tree, return local repairs to their owner and recheck integration
after changes. Keep unrelated work moving while a dependency is blocked.
