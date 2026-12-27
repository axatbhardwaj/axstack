---
name: principle-test-behavior-not-implementation
description: Apply when writing, auditing or reviewing tests for real behavior coverage.
user-invocable: false
---

# Test behavior not implementation

Assert observable contracts and real failure modes at public boundaries instead
of internal call wiring or mirror mocks, because implementation-coupled or
vacuous tests pass on broken code and snap on valid refactors.

- Drive every check through the public interface with real inputs and assert
  the resulting output or state change, so that tests prove visible behavior
  rather than private helper calls.
- See each new behavior check fail for the right boundary reason before the fix
  and pass after, never calling an unrun check a pass, because a test that
  never catches the defect adds only maintenance drag.
- Remove or replace a duplicate or weak test that still catches a real defect
  only once a proven keeper catches that defect; checks proven to catch no real
  defect (vacuous checks or mock echoes) and tests exercising only retired or
  unused code can be removed outright and do not count as live callers, while
  tests guarding active behavior stay. Never remove code that live product or
  external callers still rely on, and never delete unmerged, shared or foreign
  work without confirmation per
  [contracts](../axstack/references/contracts.md).
