# Non-functional checks

Load this reference in review only when a diff or scope triggers a check below.
Each check sits under an existing angle and adds no new angle.
A finding needs the evidence named here; otherwise record a limitation.

## Supply chain

Under angle 1, run supply-chain checks when a manifest or lockfile adds or bumps a dependency.
In codebase findings mode, run supply-chain checks when the inspected scope includes a manifest, lockfile or dependency.

- Known CVEs and advisories, from the CI audit or a read-only lookup.
- A present and compatible license.
- Pinning and a trustworthy source.
- Justification for a dependency that duplicates the standard library or an existing dependency.

Follow [Peer execution](../sandbox/host-execution.md): never install dependencies or run PR code on the host.
When the advisory lookup is unreachable, record `Not verified:` instead of a pass or a blocker.

## Accidental scaling and cost

Under angle 2, check accidental scaling and cost regressions even without a performance claim when the diff touches a hot path, a loop over unbounded or user-controlled input, a query or I/O, an allocation, or a metered call (API, RPC, LLM, cloud storage or egress).
In codebase findings mode, check scaling and cost when the inspected scope includes a hot path, a loop, a query or I/O, an allocation, or a metered call.
Use [Performance checklist](performance-checklist.md) only for performance claims.
A scaling or cost finding needs a quoted code path that proves the bound, such as `O(n²)`, `N+1`, unbounded memory or paid fan-out on a hot or user-controlled path, or a scaled repro.
A small fixture run does not clear a scaling or cost bound.

## Observability and rollout safety

Under angle 3, check observability and rollout safety only when the diff adds or changes a failure path, a schema or data migration, a stateful rollout, or user-facing behavior.
In codebase findings mode, check observability and rollout safety when the inspected scope includes a failure path, a migration, a stateful rollout, or user-facing behavior.
Pure helpers and internal refactors that preserve failure, rollout, migration and user-facing paths do not trigger these checks.

- Each new or changed failure path is observable in logs or metrics rather than swallowed.
- A rolling deploy stays backward compatible and a migration can roll back, beyond the `Revert:` classification.
- A risky change is gated by a feature flag or rollout guard with a safe default, such as off.
