---
name: principle-boundary-and-type-discipline
description: Apply when validating untrusted input, narrowing types or failing closed.
user-invocable: false
---

# Boundary and type discipline

Convert external or cross-module payloads into strict, explicit shapes at the
entry point and reject malformed input immediately, because loose coercion lets
bad values travel deep and corrupt downstream state. Apply within
[contracts](../axstack/references/contracts.md).

- Validate schema, ranges, paths, encodings and trust metadata where external
  data enters a module, so that inner logic never guesses about half-checked
  inputs.
- Fail closed with an explicit error or hold when required fields are missing,
  ambiguous or malformed instead of inventing defaults or silent fallbacks,
  because guessed values mask broken callers.
- Narrow types and invariants at interfaces rather than passing raw strings or
  untyped bags deep through callers, so that illegal combinations fail early.
- Cover both accepted inputs and rejected boundary cases in tests, because
  happy-path checks miss silent coercion; never call an unrun check a pass.
