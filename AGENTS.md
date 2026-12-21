# Axstack

## Operating rules

- Agents merge a PR editing `skills/axstack/sandbox/` or `tests/workflows/sandbox-*`
  after enhanced `--security` paired review, because the sandbox keeps
  untrusted PR code off the hosts.

- Agents merge a PR editing `.axstack/stops.json` after an enhanced
  `--security` paired review and the usual merge checks, because the
  policy sets path restrictions.
- Use T3 Code as the only active runtime.
- Route every delegated worker, reviewer, or cross-harness dispatch through the
  `t3-code` MCP, never native subagents.
- A packaged workflow's `agent()` step can start a thread on its own host for
  its own run with explicit model binding. Drivers can start packaged workflow
  runs. Workflows must not launch threads across hosts.
- Keep the current T3 thread responsible for scope and integration,
  because the driver owns the resulting PR. Run independent authors in
  separate worktrees with disjoint files. Prefer one writing lab per PR,
  because each writing lab reduces review capacity.
- Run two fresh high-effort reviewers blind and in parallel on the exact
  base, head, digest and round, because reviewers from different labs can
  catch different defects. Use different models and labs outside all author,
  integration and repair labs including race writers. Neither model may match
  the coordinator's. Hold if either seat is unavailable, because a single
  receipt cannot complete the pair.
- Use the phase skills under `skills/axstack*/SKILL.md`; keep shared references
  under `skills/axstack/references/`.
- Use `axstack dispatch` with the live provider catalog for v2 roles,
  because quota and model availability vary across hosts.
  Use Council only for independent proposals or escalation.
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
- Follow [implementation](skills/axstack-implement/SKILL.md) for PRs and
  CI through merge, because the driver owns forge changes and cleanup.
  Merge green own PRs bottom-up after verifying both exact-revision approvals
  and resolving findings, because CI cannot substitute for either verdict.
  Honor protected paths and user holds. Workers never push or merge.
- In this repository, an agent driver may merge a Dependabot GitHub Actions PR only when all hold:
  author is `dependabot[bot]`, branch is `dependabot/github_actions/*`, and only `.github/workflows/` files change (including old and new rename paths);
  every changed `uses:` SHA pin resolves to the release tag the PR claims, verified via the GitHub API, and every tag ref is a release tag; for each changed action, the claim is the version named in the PR title, body or commit message.
  A release tag is a published GitHub Release tag, or its `vN`/`vN.N` major/minor alias resolving to the same commit.
  The `ci` workflow has run at the head and every check at the head has completed successfully (at least one check; none pending, failed or cancelled); merge with `gh pr merge <n> --merge --match-head-commit <sha>`.
  Otherwise leave the PR for the user. If either claim or tag cannot be determined or verified, leave the PR for the user.
  A workflow-started driver thread with the `axstack-owner` binding counts as an agent driver.
  These guards are the whole merge authority for Dependabot Actions updates.

## Engineering

- Keep changes simple and modular. Follow KISS, YAGNI, and SOLID.
- For recurring mechanical classes, prefer a code, structure or check fix before an instruction change.
- Keep facts and plans read-only and report missing evidence as unknown,
  because only the driver can decide to act.
- Document flags and side effects in each helper’s `--help`, so that callers
  can tell which files and services it touches.
- Use strict TDD for behavior changes: run a meaningful check red before the
  implementation, then record green evidence. Do not count missing modules or
  unrelated setup failures as behavioral red.
- Each new or rewritten rule states when it applies and why, so that an agent
  can judge a case the rule does not name. Keep each reason free of commas,
  because a reason ends at its first comma. Write the reason after the rule as
  `<rule>, because <reason>.` or `<rule>, so that <purpose>.`, so that a reader
  meets the rule first.
- Write automated tests only for CLI behavior: underlying contracts, valid
  commands and examples, and side effects, because prose and model behavior
  are not deterministic. Keep strict TDD for that CLI behavior.
- Evaluate skill and model behavior with blind LLM outcome evals and user
  feedback instead of prose assertions or exact sequence or speed gates, so
  that models can find slower or different valid paths. Keep mandatory safety
  and freshness checks strict, because they protect live decisions. Axat runs
  real human testing later.
- For accepted structure-preserving work, run the same characterization check
  green before and after; do not manufacture a red.
- Run tests with `bun:test`. Keep installer tests under `tests/installer/` and
  workflow tests under `tests/workflows/`.
- Use `bun run test <paths>` for targeted checks and `bun run test:all` for the full suite, with `TMPDIR` set to an owned 0700 directory outside
  `$HOME`; installer fixtures refuse home paths.
- Run targeted tests under Bun 1.3.14 and the current Bun on io before push,
  because CI runs both and the older one catches timing and parser differences.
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
- Run vendored Node-oriented anatomy code with Bun.
  Anatomy has no installer network or Git step; this exception adds no runtime dependencies.
- Permit review-only Playwright MCP image checks against exact final page bytes before delivery; unobservable resources report unknown.
- Permit only local read-only Git checks (`rev-parse` and `status --porcelain --ignored`)
  for legacy archify release.
- `axstack bind` may read repository metadata with `gh api repos/<owner/name>`
  for each repository it is named, because a binding must record verified
  repository IDs.
- `axstack state backup --apply` may read the bound state repository's
  metadata with `gh api repos/<fullName>` before ls-remote, fetch and push,
  and may fetch and push one per-host branch of that private repository through
  git with the gh credential helper, because only that bound repository was
  approved.
- Keep installer surfaces in `src/`, `bin/`, `package.json`, and
  `tests/installer/`.
- Keep workflow surfaces in `skills/`, `profiles/`, `tests/workflows/`,
  `docs/*.md`, and `README.md`.
- Keep packaged skills self-contained with relative references.
