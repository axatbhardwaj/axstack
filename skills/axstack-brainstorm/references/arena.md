## Arena

Every brainstorm runs a light arena. At Rung 1, the driver scores, picks and
grafts without judges. Only at Rung 2, run judge rounds for hard-to-reverse
choices to replace the critique round for that question.

1. **Frame.** The driver briefs the artifact, constraints and settled decisions.
   Set three to six gradeable rubric criteria. Every brief requires a premise
   check and comparison with the smallest change and doing nothing.
   Give every candidate the same problem and matrix convention for meaningful splits.
   Rubric evidence prompts cover reading only opened files, copying the
   nearest example and taking the shortest path that compiles. Require evidence
   before scoring these as defects. Candidates receive only the brief.
2. **Fan out.** Produce one candidate per configured family from the same brief
   without cross-reading (`axstack-advisor-codex`, `axstack-advisor-claude`).
   Mixed adds the required `axstack-arena-candidate-opus` and optional
   `axstack-arena-candidate-neon`. Shared model families never count as extra
   providers. Each gives a design, rationale and rejected alternatives.
   The driver authors no candidate.
   The driver drafts no recommendation until every candidate returns.

   Before scoring at either rung, the driver checks each exact candidate snapshot
   with the [matrix checker](../../axstack/scripts/design-matrix.js)
   (`bun <checker-path> --input <candidate.md>`). Scrub identifying details and
   relabel anonymized candidates before checking. Give each judge byte-identical
   checked snapshots with their compact facts. Keep the provenance map private
   to the driver. Read facts even on exit 0. Score failures and unknowns as
   submitted without a candidate repair dispatch. Keep unknowns visible in comparisons.

   Scorers trace effects, material zeroes and decision-sensitive unknowns to
   contracts, source or observations. Name missing evidence. Apply the
   Independence Axiom to recorded and omitted dependencies. Use the Information
   Axiom to compare joint success under the same operating conditions and requirements.
   Reuse facts across reviewers only when the snapshot SHA-256 and helper version
   both match. Keep receipts outside candidate and synthesis Markdown.
3. **Cross-judge (Rung 2 only).** After candidates finish, the driver gives every
   fresh judge session the same anonymized, relabeled candidates as checked
   snapshots and the same frozen rubric bytes, so that every judge reads the same
   evidence. Each judge scores each candidate per criterion and recommends a base with reasons.
   In `mixed`, one panel round requires `axstack-escalation-fable`,
   `axstack-arena-judge-astra` and `axstack-arena-judge-neon`, so that the driver
   sees three independent readings before it picks. Each panel judge also rates
   each candidate from 1 to 10 and gives a separate reason for every withheld point
   tied to a rubric criterion or named evidence, so that the driver sees why each point was lost.
   A caller re-invocation with the user's rejection of the synthesis runs the
   panel again, so that the new pick gets fresh readings.
   In `codex-only` and `claude-only`, round 1 requires `axstack-escalation-fable`
   to score first and holds the question when that seat cannot bind, because
   those presets keep two rounds.
   In `codex-only` and `claude-only`, run round 2 only if the driver and the Fable judge disagree on the base or
   the caller re-invokes with the user's rejection of the round-1 synthesis.
   Their round 2 has fresh `axstack-arena-judge-neon` and `axstack-arena-judge-astra`
   independently score the same anonymized candidates and rubric.
   For a Neon candidate, the private provenance map lets the driver exclude the Neon
   judge's score, rating and recommendation for it from the official comparison,
   so that it holds no Neon self-vote. Only Fable and Astra supply its
   independent assessment, because the Neon judge sits out for it.
   Judges never author, never cross-read each other, and never average verdicts.
   The driver never averages ratings, even to break a tie, because each reading must stay independent.
   After round-2 verdicts return, the driver re-picks in step 4 and re-presents in step 6.
4. **Pick.** The driver reads every candidate end to end, scores per criterion
   and reads every rating and reason, so that no reading is skipped. It compares
   only the judgments eligible for each candidate and never counts a Neon self-vote
   in agreement or disagreement, so that the pick stays independent. Agreement confirms the base. On disagreement,
   reread rationales and give reasons. Never average verdicts or fabricate consensus.
   At Rung 1 the driver records when the chosen base shares its own model.
5. **Graft.** Revisit losing candidates once and graft one or two ideas by hand
   into the base under one coherent model. On convergence adopt the consensus
   shape, no graft. On wide divergence, reframe and rerun once without averaging.
   Recheck after a correction or a change to input bytes or helper version.
   Recheck a modifying graft even if both source candidates passed.
6. **Present.** Return synthesis, current facts, open findings and trade-off
   with the synthesis note. Follow the [same-turn settle rule](../../axstack/references/workspace-hygiene.md#settlement)
   for candidate and judge threads. The user decides. Spec approval remains the one human checkpoint.

For No-project scope, use `workflow:brainstorm` in
[Local artifacts](../../axstack/references/local-artifacts.md). Give candidates
separate artifact/evidence roots. Judges own their checked copies and write
only reports. Keep SHA-256 readbacks and independent sessions. Shared isolation
forbids cross-reading and remote artifact access. Rung/round triggers apply.

Record the synthesis note (base, graft sources, rejections, dropouts, judge
verdicts per round) as `Decisions` rows in the
[caller's run record](../../axstack/references/run-record.md) when one exists,
otherwise include it in the returned verdict. Load
[T3 runtime](../../axstack/references/t3-runtime.md) immediately before first candidate
or judge dispatch. On confirmed Neon exhaustion or unavailability, name the
missing proposal and reason in the synthesis and continue if the required seats and floors hold.
A required adviser, candidate, or judge unavailable at launch or returning a
failed receipt holds that question without substitution. Record the gap and
return a proposed question to the caller about whether to proceed. In mixed
fan-out retain at least one Codex and one Claude seat or hold the question.
Preserve configured candidate and judge seats and provider floors during
decomposition. Packages cannot replace independent same-question candidates or
judge rounds. Dependent synthesis waits for inputs. For an uncertain dispatch,
reconcile natively and ensure it is never treated as absent. Unaffected fact work and questions continue.
