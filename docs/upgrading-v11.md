# Upgrading to Axstack 11.0.0

Axstack 11.0.0 is a major release because the lane vote replaces the scope
vote. Saved scope votes and older reviewer receipts no longer pass. Older upgrade
guides describe their own release and are no longer all replayed on newer code.

| Caller | 10.x | 11.0.0 and what to do |
|---|---|---|
| `ticket-check MAP` | Reads `scopeAudit` with a spec, digests and costs | Reads `laneVotes: {ID: {summary, votes}}`. Collect new votes with the brief from `--help`. |
| `ticket-check MAP --audit-packet` | Prints the voting packet | Gone. Voters get only the summary and the brief. |
| `ticket-check` on a single ticket without `paths` | Passes and then fails in the PR check | Exit 1. Name the paths. |
| `axstack pr facts --evidence` | Reads `scopeAudit` | Reads `ticket` and `laneVote`. The `scope-audit` term is now `lane`. |
| `axstack pr facts --ready` | Needs exactly two receipts | One is enough on fast and normal work. Sensitive work needs two or `--waiver` with a link to Axat's message. |
| `axstack pr review --receipt` with `--requirements` | No lane | The receipt needs `lane`. |
| `skills/axstack/sandbox/` | Runs peer code in a Docker sandbox | Removed. Run pull request code only in the user's own and work repositories (colleagues' pull requests included), in a separate T3 checkout on the normal test host; for any other pull request, read code and CI, report tests as unknown and hold verdicts that depend on them. |
| `evidence-inspector.js` and `references/capture-receipts.md` | Checks peer sandbox receipts | Removed. Inspect code, CI and test output directly under `axstack-review` Peer mode. |
| `capture-identity.js` and `runCommand` in `command-capture.js` | Captures command logs and receipts | Removed; `command-capture.js` keeps only `killGroup`. Run checks directly or through the repository test runner. |
| `pr-shape.js` `sandbox-path` term | Reports `sandbox-path` in JSON and `--help` | Removed. Rely on the repository lane rules instead. |
| `schedule-drift.js quiet-facts` `reap` input and term | Requires `reap` and emits a `reap` term | Removed. Omit `reap` from new inputs; older saved inputs that still carry `reap` are accepted and ignored. |
| `axstack-review-manager` native workflow | Version 1 reads Docker reap receipts and reports `reap` | Version 2 drops reap receipts and report fields. Opt in to `axstack-review-manager@2` and remove version 1 after draining runs; older bindings with `reapReceipt` and predecessor quiet-facts with a `reap` term are still accepted. |

The user's own instructions say which repositories are the user's own or work
repositories; if they do not say, treat the repository as other so peer tests
stay unknown and verdicts that depend on them hold.

A vote no longer binds to the ticket text, so small ticket edits keep it. When
only the base moves and the change is identical, the vote, proof and reviews
still count once CI passes on the new base. Record `base` in `logicalScope` so
that its verdict survives the move.
