# Upgrading to Axstack 11.0.0

Axstack 11.0.0 is a major release because the lane vote replaces the scope vote,
outside approvals are read directly from completed T3 runs instead of hidden
GitHub comments, and the proof record, generated proof table, proof exceptions
and one-deliverable check are removed. Saved scope votes, hidden review
markers, proof records and reviewer receipts no longer pass. Older upgrade
guides describe their own release and are no longer all replayed on newer code.

| Caller | 10.x | 11.0.0 and what to do |
|---|---|---|
| `ticket-check MAP` | Reads `scopeAudit` with a spec, digests and costs | Reads `laneVotes: {ID: {summary, votes}}`. Collect new votes with the brief from `--help`. |
| `ticket-check MAP --audit-packet` | Prints the voting packet | Gone. Voters get only the summary and the brief. |
| `ticket-check` on a single ticket without `paths` | Passes and then fails in the PR check | Exit 1. Name the paths. |
| `axstack pr facts --evidence` | Reads `scopeAudit`, `proofRecord`, `proofBlockHtml`, `proofExceptions`, `receipts` and `logicalScope` | Reads `ticket` (with a valid proof plan), `laneVote` and `reviews` (one or two T3 reviewer thread IDs). The removed fields are ignored or no longer checked. |
| Hidden `<!-- axstack-review ... -->` and `<!-- axstack-author labs=... -->` comments | Read from PR body, comments and reviews | Ignored and never posted. Supply `authorLabs` in `--pr-file` and completed T3 thread IDs in `evidence.reviews`. Own reviews leave nothing on GitHub. |
| `axstack pr facts` terms | `scope-audit`, `full-review`, `receipts`, `cross-lab-review`, `proof`, `logical-scope` | `scope-audit` is now `lane`. `full-review`, `receipts` and the marker half of `cross-lab-review` are replaced by `outside-review`; the change-request and unresolved-thread half is now `feedback`, which gives `unknown` for a review entry without a known state. `proof` and `logical-scope` are gone. |
| `axstack pr facts --ready` | Needs `proof` and two `receipts` | Requires `outside-review`, a nonblank PR body, a ticket with a valid proof plan and all other supplied terms to pass. Fast needs one outside T3 approval; normal prefers two and accepts one when the second cannot run; sensitive needs two or `--waiver` with a link to Axat's message. |
| `axstack pr facts --after-council` | Waives the PR check round cap | Removed (exits 1). `dispatch` and `race-dispatch` keep `--after-council` and round caps. |
| `axstack pr review --receipt` and `--requirements` | Checks reviewer receipt files and proof comparison (`terms.receipt`, comparison term) | Removed (exits 1), along with `terms.receipt` and the comparison term. `axstack pr review` now prints `requestLine` and `replyLine` alongside the packet, rubric and signals. |
| `axstack quota status --json` and other quota results | Pools report `headroom` in points | Pools replace `headroom` with `quotaPressure`, a multiplier that is `null` for unknown pools. Change the field and your thresholds together because the scales differ. See [Quota pacing](workflows.md#quota-pacing-and-dispatch). |
| `axstack quota rebalance --threshold` | Whole points, default `20` | Use digits, a decimal point and one or two decimal places from `0.00` to `9.99`. Try the default with `axstack quota rebalance --threads threads.json --threshold 0.40`. Values `20`, `1` and `.40` exit 1. |
| `--no-cache` | `rebalance --record`, `hold` and `clear-hold` accept it and still write | These combinations exit 1 because `--no-cache` forbids writes. Omit it to save changes. For a read-only rebalance, omit `--record`. |
| Remote placement | Requires `headroom` | Each version rejects the other's quota readings. Hold new remote placement from the first host upgrade until all hosts run the same version. Do the same on rollback. A pool can read `unknown` until the first live refresh replaces the old cache, usually within 90 seconds. |
| Reviewer runs and host placement | Reviewers could run on eligible remote hosts and return receipt files | Run own-PR outside reviewers on the driver's host, because `axstack pr facts` reads finished runs from that host's T3. Give each reviewer one request with `requestLine`, start the final assistant message with `replyLine` (and any later message too if anything wakes the reviewer afterwards), and start a fresh reviewer instead of asking a second question. Only the four reviewer models count (`gemini-4-neon`, `gpt-6.3-astra`, `claude-opus-5-6`, `claude-fable-5-2`). |
| Deleted scripts | `scope-audit.js`, `review-marker.js`, `proof-record.js`, `proof-table.js`, `logical-scope.js` | Removed. `scope-audit.js` is replaced by the lane vote in `lane-vote.js`, and `t3-review.js` replaces `review-marker.js` for T3 review reads; the PR itself is the proof and reviewers mark each requirement Met, Not met or Not proven in their reply. |
| `skills/axstack-council/references/scope-escalation.md` | Runs Council when a scope vote reports `escalate` | Removed. Use the lane vote instead: drop work unless most voters call it needed, ask Axat only for a goal not yet approved, and use regular Council phases for alignment or tickets. |
| Council proof exceptions (`council-evidence.js`) | `exceptionText`, `exceptionBlock`, `validateDecision`, `axstack-proof-exception/1` | Removed. Proof that cannot exist yet moves to a named later ticket when the outside reviewers agree, never for a missing UI screenshot. |
| `skills/axstack/sandbox/` (`plan`, `run`, `reap`) | Runs peer code in a Docker sandbox | Removed. This cleanup applies only on `axat-vps`, because the released launcher was bound to that host; every other host skips it. Once no sandbox run is active there, remove any leftover containers, networks, `inet axstack_sandbox` nftables rules, volumes, loop devices, backing image files or run records under `/var/lib/axstack/sandbox` by hand. Run peer PR code on the user's normal test host in a separate T3 checkout only when all three hold: base repo is own/work (named as own/work by exact repo or exact forge owner; mentioned repos are not own/work), head branch is in that same repo (never a fork), and author is a person (never a bot/app, and a person opening a PR from an existing bot branch counts as a bot branch). Naming a person's account never replaces those conditions; permitted code can read the credentials of the account it runs under. |
| `evidence-inspector.js` and `references/capture-receipts.md` | Checks peer sandbox receipts and standalone limitation records | Removed, including non-sandbox limitation checks. Reviewers inspect code, CI, test output and limitations by hand under `axstack-review` Peer mode. |
| `capture-identity.js` and `runCommand` in `command-capture.js` | Captures command logs and receipts | Removed; `command-capture.js` keeps only `killGroup`. Run checks directly or through the repository test runner. |
| `pr-shape.js` `sandbox-path` term | Reports `sandbox-path` in JSON and `--help` | Removed. Rely on the repository lane rules instead. |
| `schedule-drift.js quiet-facts` `reap` input and term | Requires `reap` and emits a `reap` term | Removed. Omit `reap` from new inputs; older saved inputs that still carry `reap` are accepted and ignored. |
| Scheduled review task (existing host) | Runs a saved copy of the old prompt with `reap` | Reinstalling does not update the task's copy. Hosts without that task skip this step. Whoever runs the release must render the new `review-manager-prompt.md` with the existing private binding, replace the prompt of the same task and read it back as a step of that release, because until then `schedule-drift.js` reports drift and every pass runs in full. |
| `axstack-dependabot-merge` native workflow | Version 11 in 10.2.1 | Installing the CLI leaves registration unchanged. Only the current owner host should opt in to version 12 with a private binding. Let active runs finish before removing version 11. |
| `axstack-fleet-cleanup` native workflow | Version 11 in 10.2.1 | Only the cleanup host should opt in to version 12 with a private binding. If a scheduled task owns cleanup, keep it as the sole owner until you disable it and verify its disabled state. Drain active runs before removing version 11. |
| Native workflow rollback | Each CLI registers only the version in its catalog | Keep the older version and its binding until you accept the upgrade. On rollback, remove the newer version first because the CLI refuses to install an older version while a newer one is installed. |
| `axstack-review-manager` native workflow | Version 1 reads Docker reap receipts and reports `reap` | Version 2 drops reap receipts and starts with fresh stored state, re-importing continuity with empty reply watermarks. Hosts without that workflow skip this step. Opt in to `axstack-review-manager@2` and unregister version 1 after draining runs, because version 1 wakes on every slot with the new `quiet-facts`; older bindings with `reapReceipt` and predecessor `quiet-facts` with a `reap` term are still accepted. |
| `skills/axstack/references/tenets/` and edited skill files | Six tenet files | Sixteen on-demand principle skills replace the tenets. Check preserved files from `axstack install` for stale links, because upgrades keep local edits. Replace `tenets/<slug>.md` with `../principle-<slug>/SKILL.md` in phase skills (use `../../` in `routing.md` and `../../../` in playbooks). Only `recurring-failures` changes slug to `attack-the-premise`. A local edit to any packaged skill file in any of the four harness folders on any of the five hosts makes `axstack-release-reinstall@16` report `AXSTACK pending` on probe and `AXSTACK mismatch` on successful apply if the edit remains. Compare preserved files with `~/.local/share/axstack/releases/<version>/package/skills/` and move custom guidance into context before restoring packaged files, so that verification can pass without losing edits. |
| `context-budget.js` unit `tenet` | `tenet` (500 tokens) | Removed (exits 1, no alias). Pass `principle` instead; its ceiling is 500 `o200k_base` tokens across the entire file, YAML header counted. |
| Custom `--bundle` installs | No principle-set check | The exact 16-principle check covers the published package only. The installer adds no runtime rule on the count or names of `principle-*` skills in a hand-built `--bundle`, so omitting principles from a custom bundle can leave phase links without targets. |
| `axstack-release-reinstall` native workflow | Version 13 in 10.2.1 skips principles | Version 16 compares every packaged skill file except `axstack/workflows/` across `~/.claude/skills`, `~/.agents/skills`, `~/.config/opencode/skills` and `~/.gemini/config/skills` on all five hosts. Each `axstack/roles.json` must match the snapshot generated from the retained release’s `profiles/presets/mixed.json`. Older packages without principles still work. Install 11.0.0 on `axat-vps` first and run `axstack workflow opt-in --name axstack-release-reinstall --binding <private-binding> --yes` with that CLI, because older CLIs lack the version 16 bundle. Retire the older revision after active runs drain, so that in-flight installs can finish. |

## What is lost

Removing hidden GitHub markers, proof records and receipts trades automated
paperwork for simpler direct checks. In 11.0.0:

- `axstack pr facts` cannot see a rejection that nobody named, how many rounds
  there were, or a review that never finished and was not named.
- `axstack pr facts` does not notice PR text edited after the review.
- `axstack pr facts` no longer fails when a UI change has no screenshot or when
  an approved review left a requirement unproven, so only the reviewers stand in
  the way.
- Nothing checks any more that a reviewer answered for every changed file, angle
  and signal.
- `t3 thread show` reports the model chosen for the reviewer and not the model
  that really answered.
- T3 labels some messages as `system`, and those would not count as a second
  request, because nobody has seen one on a review thread.
- An answer to a question that the reviewer itself asked may not show as a
  second request, because nobody has tested that. Ask no questions as a reviewer
  and return `INCOMPLETE` instead.
- A driver who wants to cheat can still do so, because the check trusts the
  driver for `authorLabs` and the thread IDs in `evidence.reviews`.

## What stays the same

A vote no longer binds to the ticket text, so small ticket edits keep it. When
only the base moves and the change is identical, the vote still counts, and
approvals keep counting only with whole git history and one shared base once CI
passes on the new base.
