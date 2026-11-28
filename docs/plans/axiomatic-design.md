# Axiomatic design delivery map

[Approved r4](https://github.com/axatbhardwaj/axstack/issues/764) governs this map. Its issue-body SHA-256 is `aedcdb2ec6104ab7687369b3c7ef1c6de0607e899fee31e780651ca18355b8db`. The [approval pointer](../specs/axiomatic-design.md) was published at `0d3b3e1c03369bd7a169f23cc4cdea5f8a4aea3f`.

| Capability | Acceptance owner | Outcome |
|---|---|---|
| [Check a design matrix](https://github.com/axatbhardwaj/axstack/issues/765) | Checker author | AD-2, CLI/isolation, matrix coverage and the packaged helper |
| [Use checked candidates in Arena](https://github.com/axatbhardwaj/axstack/issues/766) | Arena author and integration author | Exact-input scoring, graft recheck and one observed native handoff |
| [Carry design decisions through delivery](https://github.com/axatbhardwaj/axstack/issues/767) | Phase author and integration author | AD-1 and AD-3 Spec/Tickets/Implement, joint checks and scoped revisions |

## Start and ownership

The current driver owns this scope, the implementation PR and forge actions. Plan one integrated implementation PR with one writer per T3-created package worktree. Writer assignments and actual worktree paths are proposed until dispatch. Pin the implementation base then. Start from the verified integration target and preserve the approval pointer and map. Sizes below are planning estimates.

| Package | Exclusive writes and size | Start condition and output |
|---|---|---|
| Checker | New design-matrix helper and its parser/classifier under skills/axstack/scripts, dedicated checker tests under tests/workflows, helper registration in AGENTS.md and its scoped rule test. Medium. | Ready on the approved AD-2 interface. Produces a verified terminal tip, CLI examples, deterministic facts and failure cases. |
| Arena | Brainstorm skill and arena reference, dedicated Arena matrix workflow tests. Medium. | Guidance and fixtures ready on the same r4 interface. Integration consumes actual checker facts. Produces checked candidate and synthesis handoff rules. |
| Phase guidance | Shared axiomatic-design reference and the Spec, Tickets and Implement phase entry points, dedicated handoff tests. Medium. | Ready on the approved design and encoding. Produces ownership and milestone rules, scoped evidence handling and a repeatable report-example walkthrough. |
| Integration and verification | Combined branch, cross-package tests, verify-axstack workflow/package verification recipes and any shared wiring outside the reserved package files. Medium. | Can prepare combined behavioral red on the base immediately. Assembly consumes accepted terminal package tips and evidence. Produces integrated green evidence, preserved ancestry, live Arena record and package readback. |
| Release verification | Ordinary release owner and driver under existing release procedure. Small. | Requires implementation merge and release gates. Produces installed helper availability and timer/pool verification for all five hosts. |

Checker, Arena and phase authors can begin independently against the approved input example and output contract. Settle additional output-field details through an accepted immutable interface before a consumer relies on them. One writer owns shared files. Changes to upstream inputs invalidate affected receipts and consumers. A prose-budget or size-test change uses the repository’s user-merge rule.

## Verification and closure

- **Checker.** Run meaningful red then green for the documented CLI. Cover every case in r4’s matrix and isolation sections, including duplicate keys and IDs, dangling and cyclic ancestry, repeated parent rows, version and fence handling, rectangular/shared designs, reordered matrices, abstention, partial contradictions, mixed documents and stable bytes. Verify help and exit codes 0/1/2 in a network-disabled, read-only fixture. Preserve per-term evidence and helper identity.
- **Arena.** Run semantic contract tests for light and judged paths. Verify scoring as submitted, anonymity, exact byte/version reuse, recomputation after a graft and isolation of driver provenance. On the final candidate, run one real Arena handoff and record identities, findings, synthesis and actual judge path. Keep fixture evidence and live observations distinct.
- **Phase guidance.** Derive child requirements from selected design parameters down to owned leaves. Cover both axioms, grounded joint-success evidence and decision-sensitive unknowns, and trace the measurement through Implement. Walk the report example from exact amounts to adjustable display precision. Include one-way milestones, cross-branch dependency, shared resource, feasible coupling, weakened guarantees, missing feasibility evidence, trivial changes and historical specs. Verify external digest receipts, Spec-first matrices, input/version invalidation, nonmaterial evidence refresh and material change with only affected work held.
- **Integration.** The integration writer owns meaningful red before a behavior-producing merge and green after assembly. Run semantic removal/inversion and rewording checks, targeted fixtures, full suite, prose-size, workflow and package-contents checks as required by r4. Verify packaged invocation and phase references. Record missing coverage explicitly. Claim token savings only with comparable measured usage.
- **Closure.** Keep each issue open until its required PRs merge and its acceptance evidence passes. Verify release/install evidence on io, iobook, iobox, iosatellite and axat-vps under ordinary host authority. Record unavailable wiring and iosatellite closed-lid status separately. Preserve the approved issue body throughout.
