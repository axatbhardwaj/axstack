---
name: axstack-council
description: Use for substantive planning, a requested comparison of independent designs or automatic review or repair recovery. Three blind proposals, always judged by three blind judges.
---

# Council

Follow [contracts](../axstack/references/contracts.md) and
[T3 preflight](../axstack/references/t3-runtime.md#preflight-and-binding).
Run only the phases a task needs, because a fully specified change goes
straight to implementation. For recovery require a changed approach and
red-to-green regression evidence before fresh independent review, because
advice needs validation. Council never grants approval or resets rounds, because
[limits](../axstack-implement/SKILL.md#3-publish-and-review) still apply.

1. Draft one brief with the question, source revision, acceptance criteria,
   exclusions, evidence pointers, output budget and return format. Ask for a
   proposal, trade-offs, strongest objection, likely failure
   and the cheapest discriminating check.
2. Run `axstack dispatch --council --phase P --capabilities "$CAPS" --json`
   with `scout`, `research`, `alignment`, `spec` (default), `tickets` or
   `recovery`. Add `--budget` for budget research and `--tokens` for a Haiku
   seat. Hold a missing seat on exit 2 and report the gap, because an incomplete
   panel cannot support the comparison. Disclose any returned Fable fallback.
3. Include `seatRules` verbatim in the brief and packet and have each seat
   follow them, because draft effort can bias decisions. Freeze the brief
   and record its SHA-256.
   Pass each `proposals[].delegateArgs` to a separate read-only
   `delegate_task` in parallel with the identical brief. Never disclose other
   proposals, seats or interim results.
4. Every phase is always judged. Strip names, model credits, run links and
   metadata. Shuffle privately, label A, B and C, and freeze the packet.
   In private JSON put the exact `packet`, SHA-256 `packetDigest`, and `proposals`
   with the three completed `run` IDs verified in T3. From this skill directory
   run `bun ../axstack/scripts/council-evidence.js preflight "$INPUT"` with the
   absolute path to that JSON.
   Require exit 0 and the matching digest before dispatching three fresh judges,
   because attribution leaks bias judgment. On a leak redact, reshuffle, refreeze
   with a new digest and recheck, because the verdict covers one frozen packet.
   Give each judge the same checked packet and `judgeRubric` via
   `judges[].delegateArgs`. Require a forced rank without ties, objections with
   evidence and the strongest idea to keep. No numerical scores.
5. Record both digests, labels and runs per `axstack dispatch --help`.
   Match models, effort, brief and packet to six completed T3 runs even
   after `evidenceCheck` exits 0, because records cannot prove execution.
   Hold on gaps. Never treat a plan as completed calls.
6. Check decisive claims against primary evidence. A reproducible failure
   defeats a favorable vote. Ignore same-lab endorsements. Report the decision,
   dissent, user decisions and gaps in T3 evidence, not in the parent.
