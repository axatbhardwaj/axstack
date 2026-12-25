---
name: axstack-council
description: Compare proposals. Brainstorm after Research. Search files via axstack-scout.
---

# Council

Follow [contracts](../axstack/references/contracts.md) and
[T3 preflight](../axstack/references/t3-runtime.md#preflight-and-binding).
Run needed phases only. Recovery requires a changed approach and red-to-green
regression proof before fresh independent review, because advice needs proof.
Council never grants approval or resets [rounds](../axstack-implement/SKILL.md#3-publish-and-review).

A standing owner hands a Council to
[one Commander](../axstack/references/lifecycle.md#one-commander-per-job),
which starts the proposers and judges and returns one result, so that worker
messages stay out of the main thread. For brainstorming,
[Research first](../axstack/references/routing.md#brainstorm), because ideas
need evidence.

1. Draft one brief with question, revision, criteria, exclusions, evidence,
   output budget and format. Request proposal, trade-offs, strongest objection,
   likely failure and cheapest discriminating check.
2. For a read-only codebase map run
   `axstack dispatch --council --phase scout --tokens N --capabilities "$CAPS" --json`,
   because Haiku needs a token count. Replace `scout --tokens N` with
   `research`, `research --budget --tokens N`, `alignment`, `spec` (default),
   `tickets` or `recovery` as needed.
   Hold missing seats on exit 2, because quorum matters. Disclose Fable fallback.
3. Seats must apply `seatRules` verbatim in brief and packet, because effort
   biases votes.
   Freeze and send one brief to three parallel blind read-only `delegate_task`
   calls via `proposals[].delegateArgs`. Hide seats and interim results.
4. Always judge. Strip names, model credits, run links and metadata.
   Privately shuffle, label A/B/C and freeze. Keep `packet`, SHA-256
   `packetDigest` and `proposals` with three T3-verified completed `run` IDs
   in private JSON.
   Require `bun ../axstack/scripts/council-evidence.js preflight INPUT`
   exit 0 and matching digest before three fresh judges, because leaks bias ranks.
   Redact leaks, reshuffle, refreeze and recheck, because anonymity matters.
   Invalidate all judgments on packet change, because ranks depend on inputs.
   Export `slice INPUT N` (1 through total) and share only anonymous slices
   and `judgeRubric` via `judges[].delegateArgs`, because INPUT identifies runs.
   Require one read per slice and `verify INPUT OUTPUTS` success on each judge's
   actual T3 outputs per `--help` or mark that seat missing, because hashes
   hide truncation.
   Require strict rank, evidenced objections and strongest idea without scores.
5. Record SHA-256 digests, labels and runs per `axstack dispatch --help`.
   Match models, effort, brief and packet to six completed T3 runs even
   after `evidenceCheck` exits 0, because records cannot prove execution.
   Never treat a plan as completed calls.
6. Verify decisive claims at source. Reproduction beats votes. Ignore same-lab
   endorsements. Log outcome, dissent, user decisions and gaps in T3 evidence only.

## Proof exceptions

Use a recovery Council when a requirement's proof is truly impossible. State
why, what could break, the weaker proof attached and who adds the real proof,
how and when. Put the exact `exceptionBlock` text in the packet and have each
judge return its digest with grant or refuse per `council-evidence.js --help`.
Only three grants for this requirement, head and ticket excuse it. An exception
never covers a missing UI screenshot or replaces review, merge or release checks.

## Pacing

Log and count every attempt in T3 across restarts and automatically renew
internal pacing without asking, because counters track usage. Respect quota,
spend, credentials and consent, because renewal grants no authority.
Retain verified seats only on matching digests and bindings, because retries cost calls.
Retry only missing or truncated seats once on identical verified inputs after
correcting the cause, because unchanged failures recur. Without progress
stop and report blocker and objective resume condition, because gaps block
synthesis. Resume only on verified progress such as restored quota
or repaired transport, because a restart alone changes nothing.
