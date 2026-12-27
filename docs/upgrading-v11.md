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
| `axstack-review-manager` native workflow | Version 1 reads Docker reap receipts and reports `reap` | Version 2 drops reap receipts and starts with fresh stored state, re-importing continuity with empty reply watermarks. Hosts without that workflow skip this step. Opt in to `axstack-review-manager@2` and unregister version 1 after draining runs, because version 1 wakes on every slot with the new `quiet-facts`; older bindings with `reapReceipt` and predecessor `quiet-facts` with a `reap` term are still accepted. |
| `skills/axstack/references/tenets/` and edited skill files | Six tenet files under `skills/axstack/references/tenets/` | Removed and replaced by 16 on-demand `principle-*/SKILL.md` skills. Five keep their slug (`observe-and-adjust`, `smallest-adequate-change`, `independent-requirements`, `visible-effects`, `independent-verification`); `recurring-failures` is now `principle-attack-the-premise/SKILL.md`. Local customizations to skill files, playbooks, `routing.md`, `lifecycle.md`, or legacy tenets are left untouched during installation, which means modified copies can retain links to the deleted `tenets/` directory, and any locally modified `principle-*/SKILL.md` in a checked skill root prevents `axstack-release-reinstall@15` from reporting `AXSTACK done` (it stays `AXSTACK pending` on probe and emits `AXSTACK mismatch` with `package_skills` set to `absent` on apply). Reconcile by checking the preserved and stale paths printed by `axstack install`, comparing each preserved file against the newly installed 11.0.0 package's `skills/` tree, and updating old `tenets/<slug>.md` links to `../principle-<slug>/SKILL.md` (phase skills), `../../principle-<slug>/SKILL.md` (`routing.md`) or `../../../principle-<slug>/SKILL.md` (playbooks), mapping `recurring-failures` to `principle-attack-the-premise`. Alternatively back up wanted edits, run `axstack install --preset mixed --harness <name> --force --yes` and re-apply them, then delete unneeded stale files under `axstack/references/tenets/`. |
| `context-budget.js` unit `tenet` | `tenet` (500 tokens) | Removed (exits 1, no alias). Pass `principle` instead; its ceiling is 500 `o200k_base` tokens across the entire file, YAML header counted. |
| Custom `--bundle` installs | No principle-set check | The exact 16-principle check covers the published package only. The installer adds no runtime rule on the count or names of `principle-*` skills in a hand-built `--bundle`, so omitting principles from a custom bundle can leave phase links without targets. |
| `axstack-release-reinstall` native workflow | Version 13 in 10.2.1 (and version 14 before this change) skips `principle-*/SKILL.md` | Version 15 verifies every packaged `principle-*/SKILL.md` byte-for-byte with `cmp -s` across every checked skill root (`.agents/skills`, `.claude/skills`, plus `.config/opencode/skills` on `io` and `axat-vps`) while still verifying older releases without principles. Hosts without this workflow skip this step. Each host stays pinned to whichever workflow revision was previously registered until you opt in again, and `axstack workflow opt-in` only knows the versions bundled inside the CLI binary you invoke — so the 10.2.1 CLI cannot see version 15. Install the 11.0.0 package on `axat-vps` first, then run `axstack workflow opt-in --name axstack-release-reinstall --binding <private-binding> --yes` with that upgraded binary to register `axstack-release-reinstall@15`, and retire the older revision (13 or 14) once active runs drain. Because normal installs preserve local edits, a host with a modified `principle-*/SKILL.md` in any checked root reports `AXSTACK pending` on `probe` and preserves the edit while emitting `AXSTACK mismatch <installed> <packaged> absent <default_sync> <single_server> <drop_in> <global>` on `apply` instead of `AXSTACK done`. To resolve a mismatch, diff each checked root against `~/.local/share/axstack/releases/<version>/package/skills/` to locate the edited file; either move custom guidance into Axstack context and restore the packaged file (or back up edits and reinstall with `--force --yes`) so the host converges to `AXSTACK done`, or keep the intentional local edit and treat the `mismatch` receipt as an expected local-edit hold. |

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
