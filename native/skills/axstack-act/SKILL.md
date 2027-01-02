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
- **Verify visible effects on a real target:** Exercise the real user path
  and a realistic failure or recovery case on the best authorized target —
  not synthetic mocks alone. When crossing an interface, verify the
  producer's real output and the consumer separately. Capture screenshots
  for UI changes. Run build, lint, format and test checks. State any
  untested gap explicitly.
- **Proportionate independent review:** Follow
  [Evidence and Council](../axstack-observe/SKILL.md#evidence-and-council).
  Freeze the diff and proof on the exact head. Obtain **one fresh outside
  reviewer** for ordinary changes (capped at 2 rounds), or **two fresh
  high-effort outside reviewers** for high-risk or sensitive changes (auth,
  secrets, funds, migrations, production config, security).

Report the result, proof, limits, rollback and open work. Stop at the
authorized boundary. Check target protections and human consent before
publishing, merging, deploying or taking irreversible actions, and observe
the actual outcome afterward.
