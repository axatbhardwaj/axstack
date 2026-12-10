# Role roster

Follow [Parallel-first delivery](parallel-first.md) for package authorship,
provenance, integration and provider-floor exceptions.

Fleet nonwriter placement follows [Fleet dispatch and receipts](fleet-dispatch.md).
Roles retain exact configured provider/model/options/full-access on the selected
native destination. Remote reviewers require T3 worktree isolation; no shell child
checkout. Host names confer no role or permission. Remote authors/coordinator stay
disabled; local isolated authors remain supported even overloaded.

Supported non-repository report-only workflows use the bounded role matrix
and local shared-artifact isolation in [Local artifacts](local-artifacts.md).
This changes no configured seat, source independence or exact-byte review duty.
Engineering authors and code reviewers cannot acquire this artifact authority.

- Chat drives (no role ID); `axstack-owner` owns one PR (`claude/sonnet` high in mixed) and
  `axstack-author` (Opus medium in mixed) exclusively writes each isolated package or integration candidate.
  A PR can assemble multiple packages with one combined-branch integration writer.
  For own PRs, automatic merge is the default under the
  [watch predicate](../../axstack-watch/SKILL.md#5-state-readiness-precisely).
  Only the recorded owning watch thread merges, including `axstack-owner`
  for authorized standalone maintenance. Other roles never acquire merge authority.
- Single-provider presets keep `axstack-reviewer-primary` and `axstack-reviewer-peer` as the ordered
  peer pair. In `mixed`, the cross-family pair is `axstack-reviewer-peer-neon` (Neon medium)
  followed by `axstack-reviewer-peer` (Opus medium); a resumed run whose recorded snapshot lacks
  the Neon seat keeps its recorded pair without re-resolving. First peer review uses both. Peer follow-up uses one reviewer under
  [Peer mode](../../axstack-review/SKILL.md#peer-mode-colleague-pr); authored review uses this table:

  | Preset | Author class | Reviewer (class/effort) |
  |---|---|---|
  | `mixed` | `codex/sol` | `axstack-reviewer-secondary` (`claude/opus` medium) |
  | `mixed` | `claude/opus` | `axstack-reviewer-primary` (`codex/sol` high) |
  | `codex-only` | `codex/sol` | `axstack-reviewer-secondary` (`codex/terra` high) |
  | `claude-only` | `claude/opus` | `axstack-reviewer-secondary` (`claude/sonnet` medium) |
- `axstack-advisor-codex` (Astra high in mixed/codex-only) and
  `axstack-advisor-claude` (Fable 5.2 high in mixed/claude-only) advise and author candidates;
  Mixed adds `axstack-advisor-neon` (Neon high adviser), `axstack-arena-candidate-opus` (Opus high, required), `axstack-arena-candidate-neon`
  (Neon high) and the report-only Spec planner `axstack-planner-opus` (Opus high).
  `axstack-escalation-fable` judges round 1 and `axstack-arena-judge-neon`/`axstack-arena-judge-astra` round 2,
  or all three one panel in mixed, so that mixed gets three independent readings.
  Fable escalation starts at high effort in mixed/claude-only.
  High-stakes/trigger: fresh [contract](contracts.md) session.
  `axstack-auditor` audits; `axstack-checker` reports discrepancies.
- `axstack-explainer`: for Explain, the driver authors ordinary inline HTML and
  chat Mermaid by default. The specialist can author these visuals when useful;
  it retains other visual authorship, including anatomy figures.
  Diagram authors follow [Mermaid](../../axstack-explain/references/mermaid.md).
  Opus 5.5 (`claude-opus-5-5`) medium: Antigravity with `failover: "claude"` in mixed, Claude in claude-only.
- `axstack-explainer-review` always reviews every visual; `codex/sol` high in mixed.
  Consequential or complex driver-written prose keeps its review rule; every
  whiteboard defense is consequential, in chat too.
  Rerun the Mermaid checker on the exact reviewed diagram source.
- `axstack-diligence`: read-only [diligence checks](diligence.md) for release
  and risk PRs and bounded research, spec, ticket and release claims.
  Follow the [Scope verdict](diligence.md#scope-verdict): every other PR gets
  these checks from its authored reviewer.
- `axstack-ui-verifier`: owns the inline page interaction pass under [UI checks](ui-verification.md)
  for every interactive page, bound to the exact bytes and SHA-256.
- `axstack-ui-verifier-sonnet`: `claude/sonnet` high in mixed, read-only;
  independently drives Android and web/PWA run 2 under [UI checks](ui-verification.md#android-device-and-webpwa-dual-run).
  `axstack-ui-verifier` (Sol high in mixed) drives run 1; the driver reconciles.
  `axstack-ui-verifier-sonnet` is intentionally absent in both single-provider presets,
  leaving dual-run verification unverified; record the absence without substitution.
- `axstack-research-requirements`/`axstack-research-code`/`axstack-research-web`:
  `antigravity` `claude-sonnet-5-5` high with `failover: "claude"` in mixed.
  `axstack-explore-execution`: `claude/sonnet` high in mixed; all four `claude/sonnet` medium in claude-only.
- `axstack-research-web-neon`/`axstack-research-code-neon`/`axstack-explore-codebase-neon`:
  Neon medium in mixed, with `-high` variants for hard briefs.
  Single-provider presets never request mixed Opus or Neon seats.
- `axstack-auditor`: `claude/sonnet` high in mixed, resolved from saved
  capabilities without an exact model pin. `claude/sonnet` medium in claude-only;
  `codex/luna` xhigh in codex-only. Missing model or effort holds without substitution.
- Scout's base seat per facet is `axstack-explore-codebase`: Sonnet high in mixed,
  Sol high in codex-only and Haiku medium in claude-only, pinned to `claude-haiku-5-5`.
  Its second seat is `axstack-explore-codebase-terra` (Sol high) in mixed and
  `axstack-explore-codebase-luna` (Luna xhigh) in codex-only. Missing a required
  model or effort holds Scout without substitution.
- Sol seats (stable `-sol` IDs) `axstack-auditor-sol`/`axstack-research-code-sol`/
  `axstack-explore-execution-sol`: `codex/sol` high in
  mixed/codex-only; intentionally absent in claude-only. Each runs
  independently from its base seat on the same bounded brief without
  cross-reading, so that one reading cannot anchor the other. The driver reconciles findings per claim, never averages.
  Record intentional absence and continue with Sonnet alone.
- `axstack-research-web-sol`: Sol high in mixed; intentionally absent in both
  single-provider presets.
- Optional seats: `axstack-advisor-neon`, `axstack-arena-candidate-neon`, the Neon readers,
  `axstack-checker`, `axstack-research-code-sol`,
  `axstack-research-web-sol`,
  `axstack-explore-execution-sol`, `axstack-auditor-sol`.
  Always dispatch optional seats when configured and available, except research
  and Scout readers, because those are sized per claim.
  A research branch unneeded by an open claim is recorded `not needed (<reason>)`,
  never as absent or a malfunction. Only a
  launch failure, trust/login prompt, or prompt block makes one absent:
  fence the attempt, record `absent (<reason>)`, name it once in the next
  read-back, and skip it without a relay or substitution. An uncertain
  dispatch is reconciled, not called absent. Confirmed exhaustion also makes a
  Neon seat absent. Same-binding package, integration and
  independent-PR authors are exempt from the blanket mixed fanout floor.
  Distinct-brief nonwriter packages with eligible configured roles are exempt
  from the blanket mixed fanout floor. Required corroborating teams retain their
  configured seats: arena judges, peer first-pass
  reviewers and audit pairs, including their independence and absence rules,
  because independent corroboration is their purpose.
  Every other mixed fan-out, except precisely same-binding writers and
  distinct-brief nonwriter packages, retains at least one Codex and one Claude
  seat; otherwise hold that fan-out. These exceptions grant no reviewer substitution.
  A Claude seat is any `claude`-family seat, on any provider.
  Intentional absences in codex-only and claude-only remain unchanged.
- `axstack-stream-driver`/`-medium`: mixed-only Opus 5.5 high/medium
  [Stream Drivers](coordinator-runtime.md#coordinator-streams).
- `axstack-debug-investigator-1..4` accept bounded L0 probe packages and L1 briefs
  only through Debug with its isolation/shared-packet rules. L0 outputs never
  replace required L1 adviser/investigator receipts or expand fix-attempt budgets.

## Research and Scout readers

For research and Scout, one reader per source class or facet is the default:
the preset's base seat, because most claims settle on one cited reading.
The driver adds a second reader when a claim would change the answer and the
first reader's evidence is thin, contested or a not-found, because a second
reading pays off on a doubtful claim.
The driver records which seats ran and why, so that the audit can check the sizing.
A second or third reader gets the same bounded brief without cross-reading, so that
one reading cannot anchor another.
Where the preset binds a second seat for the class or facet, the second reader is
that seat (in `mixed` the class's Codex seat from another model family, in
`codex-only` a same-family seat recorded as same-family), because the preset names it.
Where `mixed` binds a Neon seat for the class or facet, the driver may add it as a
third reader on the same condition, never by default, because a third reading
rarely changes a claim.
Where the preset leaves the second seat unbound (every class in `claude-only`,
web in `codex-only`, requirements in every preset), the driver re-runs the
decisive source or search check itself and labels a claim it cannot confirm
`unverified`, because an unchecked claim must stay visible.
Each seat keeps its failure rule, and a second reader that fails as an optional
seat leaves the claim to that same driver re-check, so that a lost seat never hides a gap.
Research and Scout readers follow this section instead of the always-dispatch rule
and the provider floors, because they are sized per claim.
