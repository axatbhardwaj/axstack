# Pause or transfer work

Use when authority, ownership or an effect is uncertain, or when an authorized
pause or handoff is requested, because a premature recovery can duplicate
effects or drop commitments. Use [catch-up](catch-up.md) first when the current
state needs reconstructing.

**Inputs.** Pin the responsible actor, intended destination, scope and
authority. Collect the last confirmed state and checkpoint, current effects
and outstanding commands, deadlines, promises, approvals and holds. Open only
matching principles when triggered:
[principle-observe-and-adjust](../../../principle-observe-and-adjust/SKILL.md)
for live state readback,
[principle-independent-verification](../../../principle-independent-verification/SKILL.md)
for approval or independence checks and
[principle-attack-the-premise](../../../principle-attack-the-premise/SKILL.md)
when a failure repeats or recovery has stalled.

1. Pause the affected transition. Read back the live source and destination
   before any retry, because an unknown response can conceal a completed
   effect. Reconcile pending work and preserve the original checkpoint and
   hold time. Continue independent safe work.
2. For transfer, pass only authorized scoped facts and links, including
   pending actions, effects, due times, holds and open proof. Apply the
   [handoff budget](../lifecycle.md#check-context-fit) before sending, because
   recipients need the complete scoped record. Require explicit
   successor acceptance of the scope and outstanding commitments. Verify the
   destination identity, authority and starting checkpoint before releasing the
   predecessor's responsibility, because delivery and acceptance are distinct.
3. Check one active actor and one copy of each authorized binding before
   resuming, because overlapping actors can repeat effects. If recovery changes
   the candidate or its inputs, refresh affected proof and the outside
   review. Use the existing three-lab Council path for stalled or capped
   recovery, because a handoff cannot reset review history.

**Exit and next owner.** Until readback and acceptance succeed, the current
owner keeps the open obligation and reports the hold, impact and resume
condition. If staying with the same owner, resume only after the actual effect
and next safe action are known. On verified transfer, the successor takes the
reconciled action from the last confirmed state and the original request gets
the result, because responsibility must stay traceable through interruption.
