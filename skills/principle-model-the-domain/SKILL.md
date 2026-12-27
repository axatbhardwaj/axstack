---
name: principle-model-the-domain
description: Apply when designing state machines or removing duplicate flags in a model.
user-invocable: false
---

# Model the domain

Represent core domain states, transitions and invariants with a single
authoritative source of truth, because duplicated flags and parallel state
tables inevitably drift out of sync. Apply within
[contracts](../axstack/references/contracts.md).

- Encode valid states and transitions explicitly so impossible combinations
  cannot be represented, because guarding every caller against invalid flags
  always misses a site.
- Derive projections and status views on demand from the canonical record
  rather than caching mirror flags or duplicate fields, so that updates stay
  automatically synchronized.
- Name states, transitions and interfaces with the project's accepted glossary
  terms, because invented synonyms hide mismatches across specs and code.
- Check invariants at every transition so persisted records, in-memory models
  and external outputs agree on the same meaning end to end.
