# Advised holds

For an eligible local nonrepo report-only consultation, follow the explicit
advice workflow in [Local artifacts](local-artifacts.md). Bind its actual parent
phase and trigger in the brief; this changes no parent prerequisite, the
never-advised exclusions below, configured seats or escalation conditions.

Advise when a hold reaches the user and the reply picks between two or more
paths an agent can then carry out.
The criterion governs and the examples are illustrative.
The never-advised list is exhaustive and judged by the cause, rather than reply
option wording.
Examples include `verification not proven`, provenance or unclosable-verification
merge cards, a blocked operation after bounded recovery, a scoped no-test-first
decision, the round-4 step-back hold, major-design urgent escalation in authored
or codebase review, and authored `Escalate to user` concerns about security,
permanent on-chain state changes or an architectural change in approach.
Follow the [applicable diligence gate](diligence.md#applicable-diligence-gate).
Diligence `UNKNOWN`, combined `Scope: UNKNOWN` and a `Learning` contradiction
remain driver dispositions, advised only if raised to the user as a hold.
A disposition never substitutes for required diligence `PASS` or combined `Scope: PASS`.

Never advise spec approval or collaborator approval.
Never advise access or credentials.
Never advise forge merges by the user.
Never advise `Auto-merge: off`.
Never advise risky-path holds.
Never advise work-promotion, deploying-base or unknown-base report cards.
Never advise the report-only comment-rating card.
Never advise model unavailability or substitution.
Never advise denied actions or explicit user stops.
Never advise peer-review holds; peer mode keeps its cap panel and sends no other human ping.
Never advise review-manager pass holds; the manager keeps its flagged-thread path.

Before advice the driver closes the gap where possible under existing rules,
then forms its own assessment.
This pre-advice gap-closing never spends the one advice-driven action.
Then post the card at once with its `Recommended`, `Trade-off` and
`Checks would miss` lines, so that the user never waits on advisers.
Ask advisers only when the driver cannot pick a path or the hold is
high-stakes, because advice adds most where the driver has no pick.
In `mixed`, consult `axstack-advisor-codex`, `axstack-advisor-claude`, and `axstack-advisor-neon`
independently with the same bounded evidence packet and question.
The evidence packet and question omit the driver's own pick.
Advisers never cross-read one another.
Single-provider presets use the one configured adviser and record the other
as an intentional absence.

For high-stakes holds, use `axstack-advisor-codex` and `axstack-escalation-fable`
plain AGREE after bounded checks under the existing high-stakes contract
instead of the ordinary seats.
For a single-provider high-stakes hold, pause for an explicit user decision
under the existing contract.
In a single-provider preset, consult the configured one of those two seats once.
Show `advice unavailable: <seat>` for the absent high-stakes seat.
In a single-provider preset, no AGREE can form.
Mark the single-provider high-stakes card `high-stakes: no AGREE`
in the parenthetical `Recommended` status.
Only seats and disagreement handling follow that contract.
For high-stakes holds the card, wait and authority rules here still apply.
If Astra and Fable still disagree, show both options with the driver's pick
first and `high-stakes: no AGREE` in the parenthetical `Recommended` status.
The user's pick is the explicit user decision.
The driver's pick never counts as AGREE.

Add `Recommended`, `Trade-off`, `Checks would miss` and numbered `Reply` lines
to the existing card:

```text
Recommended: <option n | none yet> (<driver pick | advisers agree | advisers split | one adviser | advice pending: <seat> | advice unavailable: <seat>>)
Trade-off: <one line>
Checks would miss: <what tests and review would miss on this path | n/a for a non-code hold>
Reply: 1. <option> 2. <option> ...
```

When the driver picks without asking advisers, its `Recommended` status is
`driver pick`, so that the user knows the pick is unchecked.
If the driver cannot pick a path, the card shows `Recommended: none yet` with
the pending status, so that it still reaches the user at once.

On a non-high-stakes split show both options with one-line reasons and the
driver's pick first; apply the Fable carve-out above.
On a single-provider adviser disagreement with the driver, show both options
with one-line reasons and the driver's pick first, as on a split.
With multiple open cards each reply names its PR, or the hold key for a hold
without a PR.
An ambiguous reply clears nothing and the driver asks once.
Advice never clears a hold or grants approval, merge or `user-accepted unproven`.
Silence never applies the recommendation.
A user reply clears only its bound cause.

Make one attempt per seat with no automatic retry or substitution.
A running seat shows `advice pending: <seat>` on the card.
A failed or unavailable seat shows `advice unavailable: <seat>` on the card.
Late advice is an addendum in the driver thread, never a new hold or second alert.
When asked advice arrives, update the card's `Recommended` option and status,
so that the user sees the advisers' view.
Keep pending dispatches in the run record and settle them when they terminate.
Record an unavailable seat as a model gap for later work needing that seat.
An advice gap never blocks the card or the user's reply.

Reuse an advice receipt while its cause and evidence packet, including patch-id,
are unchanged.
Changed evidence, authority or question requires fresh advice only while the
driver cannot pick or the hold is high-stakes, because a clear pick stands.
The round-4 card reuses the step-back advisers with a delta-only brief.
On a head or base change, supersede the card under the existing supersede rules.
Reissue the card only if the decision is still needed, bound to the current head and base.
Reuse unchanged advice when reissuing the card.
A reissued card for the same cause is the same hold and sends no new alert.
A reply bound to a superseded head or base clears nothing at the new head or base.

After advice, per PR and cause kind the driver can act once on advice to close the cause
within existing authority only when advisers agree.
In single-provider presets, for self-close the adviser must agree with the driver.
Post the card on a split or a single-adviser disagreement with the driver.
Post the card when the cause recurs after that one action, or when the action raises a new hold.

Outside peer mode raise every serious-risk hold immediately in watch, implement,
review, autopilot or debug before dispatching advisers.
Serious-risk holds include security, downtime, data loss and major design.
Serious-risk advice follows as an addendum with no second alert.
Peer serious-risk holds stay never advised under the peer-review exclusion above.

### Parked user-reply holds

When late advice completes and the hold becomes user-only, re-evaluate parking
eligibility and update the existing text card under the same hold key.

A parked hold waits only on a user reply in chat.
A parked hold has no unsettled worker, pending adviser seat or pending receipt.
A parked run has no forge-resolved hold and no other member PR needing watch events (CI, review, approval or repair).
Never park holds resolved on the forge, including user merge and human review.
Scoped and forge-resolved holds use a text card only, and watches and the
60-minute backstop stay.

For parking:

1. Call `unwatch_pull_request` for each watched member.
2. Post or update the text card saying "answer the prompt".
3. Park the [owner backstop workflow](../../axstack-watch/references/workflow-backstops.md#driver-control)
   and verify the run state. On native fallback, call `update_scheduled_task`
   `enabled:false` and read it back.
4. Cancel queued copies of the run-watch prompt.
5. Use the harness question tool.

Include the PR URL, cause, head and base in the question, with the recommended
option first and numbered replies.
On native fallback, if disable or its read-back fails, reconcile the exact schedule ID.
For either failed-disable branch, update the existing text card by posting a
corrected version under the same hold key without a new alert.
When verified enabled, roll back to the unparked user-decision state, re-arm
watches using the [native-watch recovery procedure](t3-runtime.md#native-pr-links-and-watches)
and update the existing text card to remove "answer the prompt" and omit the question.
After successful native re-arm, set cadence to 60 min.
If native re-arm fails or is rate-limited, use the 5-minute recovery cadence
under the [native-watch recovery procedure](t3-runtime.md#native-pr-links-and-watches).
When the state remains unknown, update the existing text card to remove
"answer the prompt", mark it `automatic recovery unproven`, hold UNKNOWN and
omit the question.
Never infer an enabled backstop from a failed read.

On an answer from the question tool or chat:

1. Reconcile current PR and run state.
2. Bind the answer to the hold key, head and base.
3. Re-arm the workflow for authorized work that resumes. On native fallback,
   re-enable the schedule.
4. Re-arm watches using the [native-watch recovery procedure](t3-runtime.md#native-pr-links-and-watches).
5. Continue.

Stale answers clear nothing.
While parked there is no wake source and the text card is the lasting signal.
On the user's next message, if the hold is still open and
`t3_pending_request_list` shows no pending request, re-ask once under the same
hold key.
Re-ask without a new alert.
If the question tool is unavailable, follow the same parking order, omit the
question step and record `question tool unavailable`.
