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
which starts the seats and returns one result, so that worker
messages stay out of the main thread. For brainstorming,
[Research first](../axstack/references/routing.md#brainstorm), because ideas
need evidence.

Use [Arena](#arena) for system design and the ordinary panel below otherwise,
because only design comparisons need the challenge stage.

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
6. Apply [synthesis](#synthesis). Log user decisions and gaps in T3 evidence only.

## Arena

For [system design](../axstack-plan/SKILL.md#system-design) use
`axstack dispatch --council --phase spec --arena --capabilities "$CAPS" --json`
in place of the ordinary six calls, because judgments need independent
challenges. Freeze the accepted need, revision, constraints, exclusions,
Research, checks and verbatim `seatRules` in one brief. Keep assignments,
identities, digests, votes, run links and transcripts private.

Run each stage in parallel via its own three `delegateArgs` in fresh
read-only T3 sessions on three distinct models from three labs, because
prior context or a peer's answer can bias a seat. Give each seat only its
role instructions and the same anonymous input for that stage.

1. **Propose.** Ask for a thesis, simplest viable alternative, trade-offs,
   strongest objection and a check that could disprove it.
2. **Challenge.** Remove attribution, privately shuffle and label proposals
   A/B/C. Freeze all three with the brief. Each challenger argues the strongest
   evidenced case against each proposal and checks for counterexamples,
   incompatible pairs, simpler choices and overlooked strengths.
3. **Judge.** Remove attribution and independently shuffle and label challenges. Keep proposal
   labels stable. Freeze all six with the brief for three fresh high-effort
   judges. Require a strict proposal rank without scores, evidenced objections
   and the strongest idea. Include compatibility risks in the objections.

Before **each** stage set `stage` on the private input per
`bun ../axstack/scripts/council-evidence.js --help`. Require `preflight`
success and matching digest, because missing prior evidence must stop
delivery. Export only the ordered `slice` objects to seats. Run `verify` on
each seat's actual T3 reads. Record these and the anonymous outputs per
`axstack dispatch --help`. Preserve raw originals privately for comparison.

Before advancing check T3 prompts, visible history, complete reads, outputs,
order, assignments, labs and effort against the frozen inputs and bindings,
because a valid file cannot establish independence or execution. Hold leaks,
missing or substituted seats and incomplete runs. Apply [pacing](#pacing)
within this Arena. Invalidate dependent results on changed inputs, because
a revised challenge can change every judgment. Require the plan's `evidenceCheck`
with `--arena` and nine verified completions before synthesis.

## Synthesis

After verified comparison one permitted author starts with the strongest
outside-lab support and weighs compatible ideas from all sides including
minority proposals and challenges, because rank alone can discard a useful
fix. Ignore same-lab endorsements. Keep a sound option unchanged when
appropriate. Avoid contribution quotas and extra panels, because neither proves a better result.

For each disputed choice record privately what was kept, combined or rejected,
why, supporting evidence, dissent and what would reverse it. Resolve objections
at source and test the combination against the original constraints, because
votes cannot establish correctness or grant approval. Hold drafting on
architectural uncertainty and acceptance on consequential objections.
Settle Arena's design questions via evidence, direct checks, discussion or
[Prototype](../axstack-plan/SKILL.md#prototype) before drafting dependent
parts, holding only them if unclear, so that unrelated work proceeds. Take
unsettled preferences to the owner and assign smaller questions a resolver
and a check. Return the result for the calling phase's own verification.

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
