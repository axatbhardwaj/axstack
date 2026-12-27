# Cross-repository gap analysis

Use when the user's outcome crosses repositories and available evidence cannot
establish where support ends, because a producer feature, generated type or
merged PR can leave a consumer path unsupported. Start in
[Research](../../../axstack-research/SKILL.md) or
[Plan](../../../axstack-plan/SKILL.md) according to the request.

**Inputs.** Pin the desired outcome, intended target, repositories and source
revisions, current owner, relevant specs and builds, and investigation scope.
Load each principle below whose trigger is met by facts in the request or
investigation, and skip the rest. Routine boundary tracing in step 1 does not
trigger `principle-observe-and-adjust`, and sizing a settled update in step 3
does not trigger `principle-smallest-adequate-change`; the latter applies only
when the investigation leaves an open choice over keeping the current design,
removing complexity or introducing new scope:

- [principle-observe-and-adjust](../../../principle-observe-and-adjust/SKILL.md)
  when user intent has shifted enough to redirect a material decision, or
  evidence surfaces an unexplained metric, anomaly or unsettled live behavior
  that a material decision rests on (skip when intent is steady and current
  behavior is established).
- [principle-independent-requirements](../../../principle-independent-requirements/SKILL.md)
  when work crosses a responsibility boundary, interface or shared contract.
- [principle-smallest-adequate-change](../../../principle-smallest-adequate-change/SKILL.md)
  when weighing whether to leave the existing design unchanged, strip out
  existing complexity or introduce new scope or abstractions (skip when the
  requested change is settled and only its execution or rollout remains).

1. Follow the producer contract through packaging or version pins, generated
   bindings, the consuming call site and the actual target behavior. Record the
   evidence at each boundary, because any handoff can be the first failing link.
2. Check the producer and consumer independently and link a target observation
   for the joined path when available, because partial coverage cannot close
   the end-to-end question. State which outcomes pass, fail or remain unproved.
3. Compare keeping the path with the smallest change that would close each
   supported gap, because broad redesign adds work without proving adoption.
   State the specific requirement and the cheapest check that separates options.
4. Use the existing three-lab Research or Council procedure for material
   independent investigation or design judgment, because multiple reads from
   one lab can share the same assumption. Any later candidate uses its own
   exact-revision outside review under
   [principle-independent-verification](../../../principle-independent-verification/SKILL.md).

**Exit and next owner.** Return the pinned boundary evidence, gap, smallest
next check and accountable integration owner in the request, so that each
repository's owner can verify their part. Mark any inaccessible source and
the conclusions it holds. Stop at analysis unless implementation is separately
authorized, because identifying a gap grants no write authority.
