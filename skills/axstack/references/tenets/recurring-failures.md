# Recurring failures

When a failure repeats, reproduce the smallest counterexample and trace the
condition that caused it, because suppressing the symptom leaves it able to recur.
Use [Debug](../../../axstack-debug/SKILL.md) and report any causal claim still
unverified.

Fix the responsible boundary when authorized. Prefer an executable regression
or structural repair to another reminder, because a check can catch the same
failure on future changes. Improve reusable guidance when the cause lies in the
procedure and show which failure it prevents. Keep broader repairs with their
owner, so that an incident does not silently expand the approved scope.

Show the failing case, the repair and passing proof at the affected boundary.
If repair stalls, use [implementation recovery](../../../axstack-implement/SKILL.md#3-publish-and-review)
with a changed approach and fresh proof, because another identical attempt
carries forward the same defect.
