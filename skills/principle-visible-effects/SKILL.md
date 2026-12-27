---
name: principle-visible-effects
description: Apply when implementing or verifying a user interaction or UI effect.
user-invocable: false
---

# Visible effects

Apply Experience First and WYSIWID (What You See Is What It Does) for any user
interaction, because people rely on what a control promises and what the screen
shows.

- Exercise the interaction on the real target build within authorized bounds
  per [contracts](../axstack/references/contracts.md) and verify the actual
  underlying state or effect directly, cross-checking any displayed feedback
  against it—even when the control emits no visible output.
- Cover every applicable pending, failure, success and recovery state, because
  a display can announce success while execution is still pending or has
  failed; compare what each label or control promises against the action it
  actually runs.
- Follow
  [real-target verification](../axstack-implement/references/verification.md)
  for captures and state readback. Proof belongs together in the PR or
  verification record—action, target, any visible result and verified
  underlying outcome—so that a mock, capture or silent action alone never
  closes an execution claim and an unrun check never counts as a pass.
