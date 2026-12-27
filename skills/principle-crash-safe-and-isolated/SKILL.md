---
name: principle-crash-safe-and-isolated
description: Apply when writes, retries, locks or shared state face partial failure risks.
user-invocable: false
---

# Crash-safe and isolated

Design mutations, retries and local resources to survive interruption without
corrupting shared state, because crashed or concurrent runs leave half-written
files or stale locks behind.

- Make writes atomic or idempotent with explicit rollback or safe retry
  semantics, so that a mid-operation failure leaves either the prior state or
  the complete new state.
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
