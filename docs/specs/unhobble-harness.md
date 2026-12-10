# Unhobble Axstack: fewer mandatory dispatches, rules with reasons, multi-repository gaps

Axat approved revision **r7** on 2026-12-10 ([approval comment](https://github.com/axatbhardwaj/axstack/issues/854#issuecomment-7575173555)), superseding r6. The [body of GitHub issue #854](https://github.com/axatbhardwaj/axstack/issues/854) is the authoritative specification for outcomes O1 to O9 and their acceptance. This file points to it and is not a second contract.

Approved issue-body SHA-256, including its final newline:

```text
dbc538a5a424cf7f34284f93ef28696228bdee088d484da2c20e1e3a257af918
```

Base: `main` at `81f8a843` (v0.101.0). Run: `20261209-unhobble-harness`.

Outcomes, by the IDs the issue uses:

- O1: rules can carry reasons (test helper).
- O2a: phase entry and commit checks (cuts 10, 8 and 9).
- O3a, O3b, O3c: version preflight and tracker linking, the runtime-reference split, the fleet-intake gate (cuts 7 and 3, gap 3).
- O5a, O5b: advised holds moved, adviser economy (cuts 6 and 2).
- O4a, O4b: Scope verdict in every authored review, review carry-over on a base-only move (cuts 1 and 4).
- O6: seats by judgment and multi-repository Scout (cut 5, gap 1).
- O7: ticket sync after a producer milestone (gap 2).
- O9: three-judge arena panel.
- O8: release.

A later change to the approved requirements follows the Material revisions rule in `skills/axstack-spec/SKILL.md`.
