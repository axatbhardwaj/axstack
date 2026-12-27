---
name: axstack-debug
description: Reproduce this bug or find what caused the failure.
---

# Debug

Follow [contracts](../axstack/references/contracts.md). Preserve original
state and keep diagnosis separate from landing a fix. Open only a principle
whose trigger matches the current step, so that diagnosis stays focused:

- A surprising swing or anomaly in a metric, count or measurement — or live
  state that contradicts assumptions — needs ground-truth verification before
  relying on it:
  [principle-observe-and-adjust](../principle-observe-and-adjust/SKILL.md).
- Two fixes have failed on the same issue:
  [principle-attack-the-premise](../principle-attack-the-premise/SKILL.md).

1. **Reproduce the exact symptom.** Pin revision, local changes, environment,
   inputs, expected outcome and actual failure. Prefer one runnable command
   at the nearest caller boundary. Capture actual red output. For flakes freeze
   seed, trial count, failure rate, elapsed time and comparison criterion. Use
   [verification](../axstack-implement/references/verification.md) for UI and
   freeze the [workload](../axstack-perf/SKILL.md) first for slowdowns.
2. **Minimize.** Remove one step, input or dependency per probe. Keep the
   original and smallest practical repro. Compare config, locks, persistent
   state, caches and recent changes to a known-good version. Without a reliable
   loop report attempts and the smallest missing input. An adjacent failure
   cannot establish the diagnosis.
3. **Test explanations.** Rank plausible causes by evidence and predict an
   observable difference for each. Vary one variable per probe. Use traces, a
   debugger or a bounded bisect. Isolate disposable probes from product edits.
   Separate shared ports and data or serialize with a verified reset, because
   worktrees alone cannot isolate services.
4. **Trace the origin.** Follow the bad value to the first broken invariant.
   Find the regression-test seam, inspect similar paths and explain how the
   prediction fits the failure. Preserve redacted commands and results,
   remove only your instrumentation and report unresolved causes as unknown.
5. **Hand off.** Give [Implement](../axstack-implement/SKILL.md) the cause,
   affected sites, both repros, proposed test and scope of an authorized fix.
   Use [Plan](../axstack-plan/SKILL.md) for a material redesign. Verify both
   repros and adjacent behavior after the repair.

Exclude probes and setup failures from the failed-fix count. Carry failed
attempts across restarts and recheck assumptions. After two failed fixes open
[principle-attack-the-premise](../principle-attack-the-premise/SKILL.md) and
halt before trying a third tweak on the same fix; uncover the shared belief
underlying both misses, keep rival hypotheses distinct from verified facts so
no guess reads as established truth, and hand the full diagnostic packet back
to the owner for [Council](../axstack-council/SKILL.md), because only an
authorized owner launches Council and a fresh hypothesis needs independent
challenge. Route sooner on stalls or moving symptoms. Resume authorized repairs
with regression proof under [review limits](../axstack-implement/SKILL.md#3-publish-and-review).
Never hide regressions with a bypass or a retry loop.

## Command waits

Leave native T3 waits to their matching wake without extra polls,
timers or replacement runs, because T3 delivers the result to the
caller.

Before each custom wait, record the original handle, a fixed
deadline and a recovery plan covering job status and effects,
because the reply may never arrive.
Never use process name or command line searches to decide whether
to keep waiting or declare completion,
because the waiting shell can match itself. Wait on the verified
handle and recover the job's own exit status, because PIDs can be
reused and a wrapper can succeed after its child fails.

After 10 minutes without observable progress, inspect the job's
activity, logs and pending input before proceeding, because quiet
work can look like a blocked prompt. Continue waiting only for
healthy work within the original deadline, because repeated checks
can otherwise extend a wait indefinitely.

On expiry, lost identity or a missing reply, stop waiting and
check the job and destination independently even if either check
fails, because a failed job can still write. Count only effects
verified against the original run, because an existing file may
belong to an earlier run. Never kill a job on silence or expiry
alone, because it may still be working. Report blocked or uncertain
state and hold the affected step, because guessing can lose work.
Retry only with permission, confirmed termination and proof of no
effect, because a second run can duplicate the first.
