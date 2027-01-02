---
name: axstack-act
description: Implement, repair and verify an approved change. Review the exact result against the research, spec, plan and observed effects.
---

# Act

Apply [Shared rules](../axstack-observe/SKILL.md#shared-rules). Start from
a bounded implementation request, ticket or approved plan. Verify original
intent, success criteria, execution authority, dependencies and an isolated
branch. Reuse prior evidence. A clear small request can supply its own plan
and proof.

Route missing facts to Observe, scope decisions to Orient and unresolved
design to Decide. Keep unrelated work moving.

## Build cleanly

- **Minimize reader load:** Prefer direct, modular code over single-use
  wrappers and comments that restate the code. Follow KISS, YAGNI and SOLID.
  A PR can be as large as its approved spec and plan call for, as long as it
  stays aligned with that spec and avoids unasked abstractions or ceremony.
- **Outcome-oriented execution:** Retire superseded internal paths, flags
  and compatibility shims once no live or external caller depends on them
  (tests exercising only the retired path do not count as live callers).
- **Boundary and type discipline:** Validate untrusted and external inputs
  at entry. Reject malformed values and missing required fields instead of
  guessing defaults.
- **Crash-safe and isolated:** Keep lasting user intent separate from
  rebuildable caches. Make state writes atomic and retries idempotent. Run
  parallel slices in isolated worktrees with separate ports and test data.
- **Attack the premise (2-fix stop):** After **two failed fixes** on the
  same hypothesis, stop patching. Name the shared assumption, compare
  keeping versus removing the mechanism and escalate to the owner.

## Prove and review

- **Test behavior, not implementation:** Drive checks through public
  interfaces with real inputs and assert observable outputs or state
  changes. Use a failing check first for reproducible bugs and risky
  regressions, then show it passing. Never call an unrun check a pass.
- **Empirical end-to-end verification for working software; deterministic
  only for skills and docs:** For working software, exercise the real user
  path and a realistic failure or recovery case end-to-end on the best
  authorized target (not synthetic mocks alone). Verify producer and consumer
  outputs across interfaces, capture screenshots for UI changes, run build,
  lint, format and test checks, and state any untested gap explicitly. For
  skills and Markdown docs, run deterministic checks (file, link, anchor and
  format checks) plus diff review only — never spin up agent reruns or eval
  sessions to test skill updates.
- **Proportionate independent review:** Follow
  [Evidence and Council](../axstack-observe/SKILL.md#evidence-and-council).
  Obtain **one fresh outside reviewer** for ordinary changes (capped at 2
  rounds), or **two fresh high-effort outside reviewers** for high-risk or
  sensitive changes (auth, secrets, funds, migrations, production config,
  security). Reviewers block **only** on real bugs, unmet spec requirements
  or genuine security/data-loss risks; note non-blocking or hypothetical edge
  cases cleanly in the PR description instead of blocking.

Report the result, proof, limits, rollback and open work. Stop at the
authorized boundary. Check target protections and human consent before
publishing, merging, deploying or taking irreversible actions, and observe
the actual outcome afterward.
