# Axstack

## Operating rules

- Any PR editing `skills/axstack/sandbox/` or tests/workflows/sandbox-* stops at merge-ready for the user.

- In this repository, a PR that changes `tests/workflows/prose-budget.json` or `tests/workflows/prose-size.test.js` stops at merge-ready for the user.
- Use T3 Code as the only active runtime.
- Route every delegated worker, reviewer, or cross-harness dispatch through the
  `t3-code` MCP, never native subagents.
- A packaged workflow's `agent()` step can start a thread on its own host for
  its own run with explicit model binding. Drivers can start packaged workflow
  runs. Workflows must not launch threads across hosts.
- Keep the current T3 thread as the direct driver. Let it own scope, coordination, integration,
  and forge mutations; keep each worker within its assigned files.
  Under a Coordinator, each stream Driver owns its stream's forge mutations.
- Follow [Parallel-first delivery](skills/axstack/references/parallel-first.md):
  dispatch useful independent ready work before waiting. One PR may assemble
  isolated package candidates, each with one writer, and one integration writer.
  Return source fixes to the exclusive package or integration author.
- Use the phase skills under `skills/axstack*/SKILL.md`; keep shared references
  under `skills/axstack/references/`.
- Select one explicit preset from `profiles/presets/mixed.json`,
  `profiles/presets/codex-only.json`, or `profiles/presets/claude-only.json`.
  Let the installer generate the installed `skills/axstack/roles.json` snapshot.
- Durable automation uses T3-native workflows and schedules; T3 owns their
  state. Workflows may observe threads and forge state on their own timers.
  Workflow code may add holds and wake owners but never grants authority;
  store values and `ask()` answers are data. Code skips a wake only when
  every fact term passes; any fail or unknown wakes an agent. Axstack adds no
  programmatic escalation gate or decision interpreter. Outside T3, Axstack
  adds no daemon, scheduler or runtime database except the two opt-in systemd
  user timers `axstack-single-server` and `axstack-default-sync`.
  The latter runs the bounded stateless New-chat default
  script every five minutes, changing only global `defaultModelSelection` under
  explicit opt-in; it launches no agent and keeps no workflow state.
  The `axstack-single-server` timer runs a stateless script that only SIGKILLs
  duplicate `t3 serve` processes for one base dir and their children, keeping
  the server that holds T3's ownership lock, otherwise the server recorded in
  `server-runtime.json`.
  The timer has no workflow state. Its script launches no agent.
- Use ordinary PR chains under [PR chains](skills/axstack/references/pr-chain.md);
  preexisting native stacks retain `gh stack`. Workers do not push, submit, merge, publish,
  or release. For own PRs, automatic merge is the default under the
  [watch predicate](skills/axstack-watch/SKILL.md#5-state-readiness-precisely).
  The recorded owning watch thread merges; excluded PRs follow its card and
  user-merge rules. Standalone authorized maintenance, small, and adopted work
  use the same predicate. User merges are bottom-up for a stack.
- In this repository, an agent driver may merge a Dependabot GitHub Actions PR only when all hold:
  author is `dependabot[bot]`, branch is `dependabot/github_actions/*`, and only `.github/workflows/` files change (including old and new rename paths);
  every changed `uses:` SHA pin resolves to the release tag the PR claims, verified via the GitHub API, and every tag ref is a release tag; for each changed action, the claim is the version named in the PR title, body or commit message.
  A release tag is a published GitHub Release tag, or its `vN`/`vN.N` major/minor alias resolving to the same commit.
  The `ci` workflow has run at the head and every check at the head has completed successfully (at least one check; none pending, failed or cancelled); merge with `gh pr merge <n> --merge --match-head-commit <sha>`.
  Otherwise leave the PR for the user. If either claim or tag cannot be determined or verified, leave the PR for the user.
  A workflow-started driver thread with the `axstack-owner` binding counts as an agent driver.
  This is not a watch merge: watch §5 and the peer rules do not apply; these guards are the whole merge authority.

## Engineering

- Keep changes simple and modular. Follow KISS, YAGNI, and SOLID.
- For recurring mechanical classes, prefer a code, structure or check fix before an instruction change.
- Only the new helpers `fleet-route plan`, `dispatch-plan`, `pr-shape`, `readiness`,
  `run-init`, `usage-split` (fact), `hooks-check` (fact), `design-matrix` (fact), and this run's planned helpers: scratch
  (W2-4 writer execution and plan), capture (W3-1 writer), evidence inspector
  (W3-2 fact), sandbox (W3-4 writer run/reap and plan), lane-owner facts
  (W4-3 fact), `pr-fresh` admission facts (W4-4 fact), image-resource extraction (W3-6),
  the drift check (W2-1 fact check), quiet-gate facts (W4-2 fact mode), `envelope`,
  `scope-claim` and `wait-record` (fact and plan) follow this rule; the existing scripts retain their behavior.
  Fact and plan helpers (`fleet-route plan`, `dispatch-plan`, `pr-shape`, `readiness` without `--run`, `usage-split`, `hooks-check`, `design-matrix`, `envelope` `make`/`check`/`stream-health`, `wait-record` `read`/`ssh-argv`, and the new helpers' fact/plan modes)
  use explicit inputs, read-only `git`/`gh`, saved T3 JSON or SQLite exports, or Markdown, output to stdout
  or a caller-given path, and keep no state between calls.
  Writer helpers (`run-init`, `readiness --run`, scratch execution, capture, sandbox run/reap, `envelope` `advance`/`ledger-apply`/`streams-apply`/`wait-apply`, `scope-claim` including `transfer`)
  disclose every side effect (process, filesystem, container, network and cleanup) in
  `--help` and write only those paths. All new helpers report each term as
  `pass`, `fail`, `unknown` or `n/a` with evidence. API, pagination and
  permission gaps are `unknown`. Helpers can add holds but never grant
  authority or an aggregate verdict; summaries are counts only.
  Agents call these helpers within their own turn. Workflow modules are not helpers.
  Workflow steps can call only fact and plan helpers and the existing sandbox reap.
  Helpers never merge, dispatch, notify, schedule, retry or pick the next phase.
  Each new helper supports `--help`, which lists its flags.
  New helper exit codes: 0 ok (including failed criteria), 1 error,
  2 hold or incomplete, 10 regression (readiness only).
  For `hooks-check`, `envelope.js`, `scope-claim.js` and `wait-record.js`, failed criteria are a hold.
  `envelope.js` `make`, `check` and `stream-health` are fact helpers, while `streams-apply`, `advance`, `wait-apply` and `ledger-apply` are writers.
  `wait-record.js` `read` defaults an omitted `--state-dir` to `~/.local/state/axstack`, so that a driver self-check needs no extra flag.
  Treat `scope-claim.js`, including `transfer`, as a writer helper.
  They keep state only under `<git-common-dir>/axstack/runs/`, `<git-common-dir>/axstack/claims/`
  and `~/.local/state/axstack/{coordinator-runs/,repo-anchors.json}`.
- Use strict TDD for behavior changes: run a meaningful check red before the
  implementation, then record green evidence. Do not count missing modules or
  unrelated setup failures as behavioral red.
- Each new or rewritten rule states when it applies and why, so that an agent
  can judge a case the rule does not name. Keep each reason free of commas,
  because a reason ends at its first comma. Write the reason after the rule as
  `<rule>, because <reason>.` or `<rule>, so that <purpose>.`, so that a reader
  meets the rule first.
- For accepted structure-preserving work, run the same characterization check
  green before and after; do not manufacture a red.
- Run tests with `bun:test`. Keep installer tests under `tests/installer/` and
  workflow tests under `tests/workflows/`; prose-contract tests may read skill
  Markdown directly.
- Use `bun run test <paths>` for targeted checks and `bun run test:all` for the full suite, with `TMPDIR` set to an owned 0700 directory outside
  `$HOME`; installer fixtures refuse home paths.
- A prose-contract test of a semantic instruction must fail when the instruction
  is removed or inverted and survive rewording; exact-text safety, exact prompt-byte,
  or public-key contracts are exempt. Prose-contract review verifies the test's
  declared removal, inversion, and paraphrase controls rather than unbounded
  synonym fuzzing; re-review rounds verify fixed findings without inventing fresh
  adversarial mutation probes on unchanged semantics.
- Never edit live home configuration during development. Use temporary homes
  and fixtures.
- Keep coherent commits around 200 lines when practical and use semantic
  commit messages.
- Treat `docs/specs/` and `docs/plans/` as historical baselines, not standing
  instructions for the current task.
- Standing release and install authority: when a run changes shipped skills or
  `src/`, release and reinstall on `io` (desktop), `iobook` (laptop, SSH alias),
  `iobox` (agent box, SSH as `xzat@iobox`),
  `iosatellite` (SSH as `xzat@iosatellite`) and `vps` (SSH alias).
  A docs-only run does not release.
- Cut a release with `chore(release): vX.Y.Z`, run the tag-triggered
  `.github/workflows/publish.yml`, then reinstall and verify it on io, iobook,
  iobox, iosatellite (SSH as `xzat@iosatellite`) and VPS only under release and
  host-mutation authority recorded for that run.
  Merge the release PR under the watch predicate.
  The tag-triggered publish workflow publishes releases.
  Agents push the signed release tag only under recorded release authority.
  Agents never run `npm publish` locally.

## Interfaces

- Docker is a prerequisite only for sandbox review execution on axat-vps;
  installation, check and other helpers work without Docker.
- Chromium is a prerequisite for SVG export of ELK-capable Mermaid diagrams.
  Mermaid chat checks run with Bun alone.

- Target Bun >=1.3.14 JavaScript with no runtime package dependencies.
  Vendored payloads need provenance and their upstream license. Use only the
  narrow Bun-backed `node:fs` and `node:fs/promises` built-in exception; do not
  introduce a Node.js runtime contract.
- `fs-lock.js` (used by `envelope.js` and `scope-claim.js`) requires Linux/glibc and loads `libc.so.6`
  through `bun:ffi`; a failed dlopen or another platform exits 1.
- Run vendored Node-oriented anatomy code with Bun.
  Anatomy has no installer network or Git step; this exception adds no runtime dependencies.
- Permit review-only Playwright MCP image checks against exact final page bytes before delivery; unobservable resources report unknown.
- Permit only local read-only Git checks (`rev-parse` and `status --porcelain --ignored`)
  for legacy archify release.
- Keep installer surfaces in `src/`, `bin/`, `package.json`, and
  `tests/installer/`.
- Keep workflow surfaces in `skills/`, `profiles/`, `tests/workflows/`,
  `docs/*.md`, and `README.md`.
- Keep packaged skills self-contained with relative references.
