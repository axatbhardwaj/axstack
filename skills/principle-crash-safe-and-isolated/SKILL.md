---
name: principle-crash-safe-and-isolated
description: Apply when writes, retries, locks or shared state face partial failure risks.
user-invocable: false
---

# Crash-safe and isolated

Design mutations, retries and local resources to survive interruption without
corrupting shared state, because crashed or concurrent runs leave half-written
files or stale locks behind.

- Keep persisted intent separate from rebuildable caches or derived state (for
  example, an operator hold recorded inside a periodically rebuilt status file
  that gets overwritten on the next sync), because refreshing derived data must
  never wipe out choices meant to endure.
- Partition independent writers into separate records or files before reaching
  for a lock or a multi-writer merge or reconciliation step, while preserving
  coordination wherever an actual invariant spans multiple writers, because
  shared locks risk stalls and reconciling stale copies overwrites newer
  changes while unprotected cross-writer rules corrupt state.
- Make writes atomic or idempotent with explicit rollback or safe retry
  semantics, so that a mid-operation failure leaves either the prior state or
  the complete new state.
- When a change relies on restoring or rolling back over existing state,
  rehearse that path against an isolated copy holding populated data and leave
  the recovery backup untouched until the rehearsal passes, because an untested
  recovery path can fail mid-restore and destroy the sole good backup.
- Validate preconditions before mutating target state and check actual
  destination state before retrying an ambiguous write, keeping target actions
  within [contracts](../axstack/references/contracts.md), because blind retries
  duplicate effects or overwrite newer data.
- Isolate temporary files, ports, locks, caches and test directories per run,
  so that parallel jobs never collide or leak into user homes.
- Clean up settled local run artifacts without deleting unmerged, shared or
  foreign state absent confirmation per
  [contracts](../axstack/references/contracts.md), because an apparent leftover
  may belong to another active stream.
