---
name: principle-minimize-reader-load
description: Apply when simplifying modules, cutting boilerplate or reviewing code clarity.
user-invocable: false
---

# Minimize reader load

Build cohesive deep modules with narrow entry points and strip away low-value
chatter, because thin relay wrappers and padded boilerplate scatter
understanding across files.

- Keep messy internals behind one cohesive module boundary rather than
  splitting a simple flow across single-caller helpers, so that a reader sees
  the behavior in one place.
- Keep control flow direct with early returns and plain names instead of deeply
  nested branches or clever tricks, so that defects stand out at a glance.
- Remove narration comments that restate the code, dead branches, redundant
  indirection and speculative abstractions, keeping comments only for
  non-obvious invariants or reasons.
- Never remove code that live product code or external callers still rely on—a
  test exercising only unused code does not count as a live caller, while tests
  guarding active behavior stay—and never delete unmerged, shared or foreign
  work without confirmation per
  [contracts](../axstack/references/contracts.md).
