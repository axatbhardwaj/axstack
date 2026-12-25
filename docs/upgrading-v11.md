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
| `skills/axstack/sandbox/` (`plan`, `run`, `reap`) | Runs peer code in a Docker sandbox | Removed. Run PR code on the user's normal test host in a separate T3 checkout only when the base repository is the user's own or work repository (named by exact repository or exact owner on the forge), the head branch is in that same repository (never a fork) and the author is a person (not a bot or app); otherwise read code and CI, report tests as unknown and hold dependent verdicts. Nothing cleans up containers, networks, `inet axstack_sandbox` nftables rules, volumes, loop devices, backing image files or run records under `/var/lib/axstack/sandbox` left by an interrupted run any more, so remove leftovers by hand before upgrading. |
| `evidence-inspector.js` and `references/capture-receipts.md` | Checks peer sandbox receipts and standalone limitation records | Removed, including non-sandbox limitation checks. Reviewers inspect code, CI, test output and limitations by hand under `axstack-review` Peer mode. |
| `capture-identity.js` and `runCommand` in `command-capture.js` | Captures command logs and receipts | Removed; `command-capture.js` keeps only `killGroup`. Run checks directly or through the repository test runner. |
| `pr-shape.js` `sandbox-path` term | Reports `sandbox-path` in JSON and `--help` | Removed. Rely on the repository lane rules instead. |
| `schedule-drift.js quiet-facts` `reap` input and term | Requires `reap` and emits a `reap` term | Removed. Omit `reap` from new inputs; older saved inputs that still carry `reap` are accepted and ignored. |
| Scheduled review task (existing host) | Runs a saved copy of the old prompt with `reap` | Reinstalling does not update the task's copy. Whoever runs the release must render the new `review-manager-prompt.md` with the existing private binding, replace the prompt of the same task and read it back as a step of that release, because until then `schedule-drift.js` reports drift and every pass runs in full. |
| `axstack-review-manager` native workflow | Version 1 reads Docker reap receipts and reports `reap` | Version 2 drops reap receipts and starts with fresh stored state, re-importing continuity with empty reply watermarks. Opt in to `axstack-review-manager@2` and unregister version 1 after draining runs, because version 1 wakes on every slot with the new `quiet-facts`; older bindings with `reapReceipt` and predecessor `quiet-facts` with a `reap` term are still accepted. |

The user's own instructions name own and work repositories by exact repository
or by exact owner on the forge; naming an account never permits a run. Read
every fact from forge data (never display names or PR text), check out the
exact verified head commit and check again if head or base changes, and do not
run code when any fact is missing or unclear.

A vote no longer binds to the ticket text, so small ticket edits keep it. When
only the base moves and the change is identical, the vote, proof and reviews
still count once CI passes on the new base. Record `base` in `logicalScope` so
that its verdict survives the move.
