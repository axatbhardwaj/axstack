<!-- Approved draft 1 source SHA-256 58514dd019a1381dddfe3be641a10f8f808cd89d3a0e23cc32a8c2082fd5f6b3, plus the user's final rollout ordering in R6. -->
# Axstack 3.0 • Verification-first delivery and harness ownership

**Status: approved 17 December 2026.** Draft 1 with the user's final rollout ordering in [R6](#r6--dogfood-and-release-sequence). This spec supersedes the earlier routing proposal. It covers Axstack and Haoshoku's AI setup. The proposed major version signals two changed contracts. Council always requires judgments, and a scouting request now returns a panel. Confirm the final version against the registry before tagging.

Baseline — [Axstack 2.6.0](https://github.com/axatbhardwaj/axstack/tree/b8d0b1c82b151e02aac242aeb772088d0ce48729) and [Haoshoku stable](https://github.com/axatbhardwaj/Haoshoku/tree/0226d3064e276bcbc466438e779a0a2544fc121a). Keep this spec in a separate documentation PR before implementation.

## Outcome

Give every accepted behavior a check that can expose an incorrect implementation. Spend scarce capacity on verification and independent review first. Let the owner choose evidence-backed solutions across labs. Keep one owner for every managed harness setting.

Example — Sol writes a change to the context installer. Astra is ineligible for formal review because both models come from OpenAI. A fresh Neon or Opus reviewer must establish that an alias and a primary path lead to exactly one write. Identical final bytes alone would miss a duplicate write.

## R1 · Roles and subscription pacing

The mixed preset uses the following preferences. Resolve lab from the underlying model family and validate its provider binding, effort, enabled instance and destination catalog. A proxy or model alias cannot create another lab. Preserve explicit single-provider presets and report when their coverage cannot satisfy independence.

| Responsibility | Preferred binding | Scope |
| --- | --- | --- |
| Parent and new-chat default | Opus 5.5 high | Astra 6.3 and Neon 4 high remain eligible |
| Project driver | Astra 6.3 high | Opus and Neon high remain eligible |
| Performance and hard investigations | Neon high | Explicit purpose on driver or author |
| Routine author and repairs | Sol 6.2 high | One isolated author per candidate |
| Complex single author | Astra 6.3 medium | Explicit complexity selection |
| Standard competing authors | Astra medium and Neon medium | Separate worktrees at one base |
| Budget competing authors | Sol high and Hydrogen medium | Same independent review requirement |
| Formal reviewer | Eligible frontier model at high | See R4. Sol is never eligible |
| Browser, device and authorized Teams execution | Astra medium | Video verification stays Astra high. Existing VOA authority stays intact |
| General maintenance sweeps | Haiku 5.5 medium up to 80k context | Neon medium for existing VOA collection, status, triage and PR auto-merger jobs |

- Compute headroom as percentage of the quota window elapsed minus percentage used. Take the tightest applicable session and weekly window per account, then aggregate viable accounts with the existing stale penalty. Respect throttles, reserves, manual holds, account eligibility and model-specific gates. Weekly resets and subscription renewal dates are distinct.
- For flexible choices, the role preference applies within three points of the leader. A stale or unknown reading earns no preference over fresh data. Retain the owner floor of −20 and require the actual challenger to lead a viable incumbent by at least ten points. Existing idle rebalance retains its 20-point threshold, 180-minute cooldown and emergency rules. Never switch an active turn.
- Before a race, check that both writers, cross-judges, verifier and an independent reviewer are available. Recheck at each dispatch. This is a capacity check. It cannot reserve future subscription usage. Hold an unavailable required binding and name the gap. A blocked pool cannot be bypassed by choosing a cheaper model from it.
- Expose the selected lab, effort, exclusions and reason without account identifiers. The CLI plans work. T3 launches it. No new daemon, schedule, proxy activation, provider account weighting or message authority.

## R2 · One Council process with mandatory cross-judgment

Run the phases the task needs. A fully specified routine change can go directly to implementation. Within a selected Council phase, require all six calls.

| Phase | OpenAI | Anthropic | Google | Evidence each seat returns |
| --- | --- | --- | --- | --- |
| Codebase scouting | Luna 6 | Haiku 5.5 | Hydrogen 4 | Call path, callers, invariants, test gaps |
| Research | Sol 6.2 | Sonnet 5.5 | Hydrogen 4 | Primary citations, uncertainty, contrary evidence |
| Budget research | Terra 6.1 | Haiku 5.5 | Hydrogen 4 | Same citation standard |
| Alignment | Astra 6.3 | Opus 5.5 | Neon 4 | Definitions, conflicts, decisions requiring the user |
| Plan and spec | Astra 6.3 | Fable 5.2 | Neon 4 | Design, alternatives, failure cases and proof |
| Ticket design | Astra 6.3 | Opus 5.5 | Neon 4 | Complete independent breakdown and dependencies |
| Recovery | Astra 6.3 | Fable 5.2 | Neon 4 | Changed approach and regression proof |

Discovery proposals use medium. Decisions and recovery use high. Fable's existing gate may substitute Opus high and must disclose the selection. Sonnet is permitted only for the research proposal. Sol is permitted only for research and writing. Enforce this in dispatch, picker, preset validation, readiness and bundled callers.

1. Freeze an identical task, source revision, acceptance criteria, exclusions, evidence pointers and output budget. Hash the shared brief. Each lab independently answers the whole question in a private, read-only session.
2. Remove attribution and identifying metadata. Shuffle the mapping and give the same anonymous packet to three fresh high-effort judges, one per lab, using Astra, Neon and Fable or its permitted Opus fallback. Require forced rank, evidence for objections and the strongest idea to keep. Each candidate gets two outside-lab assessments. Ignore same-lab endorsements when resolving a winner.
3. The owner checks decisive claims against primary evidence. A reproducible failure defeats a favorable vote. Record dissent, evidence and unresolved human decisions. No auto-retry loop. Hold on a missing proposal, judgment, mismatched brief or invalid lab. Keep detailed logs out of the parent.
4. Retain brief and packet digests, actual model and lab, T3 run references, judgments, decision and gaps in existing T3 evidence. Reuse verified results for an unchanged task. A changed input invalidates affected evidence. Council cannot grant approval or renew a review budget.

**CLI contract proposed.** Extend `axstack dispatch --council` with `--phase scout|research|alignment|spec|tickets|recovery`. Default to spec. Retain `--judge` as a compatible alias. No flag skips judging. Support explicit budget research. Treat scout role dispatch as the scouting panel and update all consumers. Return proposal and judge bindings separately. Reject incompatible flags before probing providers or writing cache. Exit 1 for malformed input and 2 for unmet dependencies. Never interpret a dispatch plan as completed calls.

## R3 · Vocabulary and tickets

During alignment, read existing terms and test ambiguities against concrete examples. Add an accepted term to the project's glossary only when it resolves a real distinction. Keep implementation decisions in an ADR when their consequences outlive the ticket. Load the relevant terms for specs, tickets, code and review.

The initial terms (lab, provider, candidate, contributor, verification, review, target and destination) are defined once in the [glossary](../../GLOSSARY.md).

Each ticket names the accepted requirement and revision, outcome, exclusions, owner, dependencies, target, acceptance checks, one plausible false success and required evidence. Prefer independently demonstrable vertical slices. Check requirement coverage in both directions, duplicates and dependency cycles. One authorized publisher creates or updates the selected set. Personal work uses GitHub. Defi-com work uses Linear through Executor. A draft grants no publishing authority.

## R4 · Competing writers, verification and independent review

Use one writer when the approach is settled. Compete when plausible alternatives make independent implementations worthwhile and the same check can distinguish them. Select the mode before dispatch. Never race deployments, messages, credentials or other external effects.

- Each writer starts from the same commit in its own T3 worktree. Give both the identical requirements, tests and scope. Keep an independent challenge case with the verifier. Require a meaningful failing check before a behavior change and matching characterization before and after a structural refactor.
- Run the same automated checks on both candidates. A fresh read-only agent from each writing lab challenges the other candidate against the same rubric. Require both judgments. Reject proven failures, surface missing evidence and prefer the simplest verified solution. If neither passes, return evidence for repair.
- Verify the chosen build on the relevant real target. Record base, head, artifact digest, environment, commands, observed effects, evidence links and limits. Rerun affected checks after edits. Keep unavailable coverage visible.
- Keep one writer responsible for the selected patch. Track all contributing labs, including copied tests and integration edits. Reserve the third lab for formal review of a race even when a losing patch is discarded. Coordination alone creates no authorship.
- One fresh high-effort reviewer per round checks the complete diff at the current base and head. Exclude every contributing lab before pacing. For a single OpenAI writer prefer Neon near a tie, with Opus eligible. For a Google or Anthropic writer prefer Astra when eligible. Peer review prefers Neon. For an OpenAI and Google race reserve Anthropic. Hold unknown authored provenance or no independent lab. Keep the explicit human peer exception.
- Preserve review caps, enhanced review for sensitive work, existing recovery requirements and approval boundaries. Judging and verification never replace formal review. A repaired head requires fresh approval.

## R5 · Axstack owns harness setup

Haoshoku's AI responsibility ends at installing and verifying the Axstack package. Axstack owns configuration of supported harnesses, provider setup, skills, roles, context, status lines, routing and existing optional AI integrations. Preserve current opt-ins. Inventory the standalone commands, platform setup paths, T3 configuration and private VOA integration before removing any writer.

- Keep private core rules, module sources and host overrides in a user-owned Axstack profile outside the public package. Seed it from the verified existing profile. Store no personal fleet details or credentials in release artifacts. Keep credential stores unchanged.
- Core always includes authority, consent, messaging, independent review and delegation boundaries. Modules have a trigger, optional inline rule and runtime filter. Load engineering principles on demand. Put repeatable invariants in executable checks. Project-specific vocabulary stays in the project.
- Proposed Bun CLI and compiled binary expose `axstack context install|doctor|uninstall|restore`. Mutating commands preview by default and write only with `--apply`. Doctor reports missing, outdated, locally modified and conflicting content separately. Recheck ownership before every replacement.
- Preserve the existing routing block, all unrelated text, user overrides and symlinks. Use a distinct managed context block. Resolve trusted aliases once, reject unsafe paths and ambiguous markers, and never write into a Codex shadow home. Check the full Antigravity file against 24,000 bytes. Only replace an exact legacy match.
- Preflight every target, use private backups, per-file atomic replacement and a manifest of hashes. On partial failure restore unchanged managed outputs from the manifest. Hold concurrent edits for reconciliation. A repeat apply performs zero replacements. Uninstall removes only owned content. Restore must recover the prior bytes and permissions without overwriting later edits.
- Verify the new Haoshoku installer and all former entry points in instrumented temporary homes. Count writes, including identical rewrites. A single legacy writer blocks cutover. Test both matching and unrelated module prompts and confirm that skipped module reads cannot relax authority.

## R6 · Dogfood and release sequence

| Ticket | Depends on | Acceptance evidence |
| --- | --- | --- |
| S0 · Spec and glossary | Draft review | Separate docs PR, accepted requirements and proof mapping |
| S1 · Routing and review exclusions | S0 | Pinned 2.6.0 drives the bootstrap. Boundary and alias fixtures prove 3/10 guards, scoped exceptions, depleted pools and reviewer-or-hold for every lab combination |
| S2 · Council and competing authors | S1 | Old dispatcher with explicit judging and a fresh independent reviewer verify new contracts. Reject missing judgments, duplicate labs, leaked attribution and role bypass |
| S3 · Vocabulary and ticket workflow | S2 | Use the reviewed candidate on a real single-author ticket in this session. Demonstrate a glossary conflict, missing requirement and dependency cycle |
| S4 · Context install and recovery | S2 | Use the reviewed candidate for two isolated implementations of alias-safe context preview in this session. Cross-judge, verify one destination for two targets, and independently review the winner. Prove apply, drift and injected-failure recovery separately |
| S5 · Harness ownership handoff | S3, S4 | Test the Axstack package and Haoshoku installer together. Confirm zero legacy writes, preserved settings, module behavior and recovery on temporary copies before live rollout. Haoshoku changes are prepared in isolation and not rolled out before all five Axstack installs |
| S6 · Release and acceptance | S5 | Complete all checks, publish a single Axstack release, install it with staged context on all five personal hosts, then remove Haoshoku's Markdown sync and verify coordinated activation with zero overlapping writers |

The bootstrap uses the pinned trusted release and current review rules. Run the new dispatcher from an independently approved revision in an isolated candidate installation for S3 and S4. Verify actual model bindings and evidence against T3 history. Never use a candidate as the sole authority for its own approval. Preserve this parent session. No local model benchmark.

Update shipped docs, skills, presets, readiness checks, embedded workflow versions, catalog and digest pins together. Verify clean builds, packed package and AOT behavior, isolated native replay, lint, typecheck, full Bun suite and protected prose limits. Check trigger effects, current base, exact-head approval, review independence and PR facts before integration. Keep spec, implementation slices, Haoshoku handoff and release manifest in separate PRs.

Release through the signed tag and existing publication workflow. Do not approve a human-only npm stage. Roll out in this order. Start each step only after the previous one passes on every host it covers.

1. **Publish.** Verify registry integrity before moving hosts.
2. **Install on all five hosts.** Install the verified Axstack version with legacy-compatible staged context. Haoshoku's Markdown sync remains the only context writer. Verify a canary before expanding. Check each host for the exact version, provider catalogs, role picks, context doctor, default-sync timer, quota pool drop-in and existing workflow opt-ins.
3. **Remove the legacy writer.** Deploy the installer-only Haoshoku path that removes the Markdown sync. Haoshoku changes can be prepared and tested early in isolation but must not be rolled out before all five installs pass.
4. **Activate and verify.** Activate Axstack context in coordination with the verified Axstack version. Verify harness ownership, context doctor and zero overlapping writers on all five hosts. Report the satellite's setup, lid and power state separately.

**Rollback.** Stop expansion on drift, a failed restore, a duplicate writer, missing independent review or a failed host check. Disable the new writer before restoring the previous installer, verified 2.6.0 package and owned snapshots. Recheck preserved overrides and timers. Published registry history remains intact. A published defect requires a follow-up version.

## Proof mapping

| Requirement | Proved by | Evidence |
| --- | --- | --- |
| R1 | S1 | Boundary and alias fixtures for guards, scoped exceptions, depleted pools and reviewer-or-hold |
| R2 | S2 | Rejected missing judgments, duplicate labs, leaked attribution and role bypass |
| R3 | S0, S3 | Glossary, then a real ticket showing a glossary conflict, missing requirement and dependency cycle |
| R4 | S2, S4 | Two isolated implementations, cross-judgment, real-target verification and independent review |
| R5 | S4, S5 | Apply, drift and injected-failure recovery, then zero legacy writes on temporary copies |
| R6 | S6 | Ordered five-host rollout with zero overlapping writers and rollback triggers |
