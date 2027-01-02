# Working on Axstack

Start with the [skill that fits the request](native/README.md), because
each phase can run independently. Keep the four folders together under
`native/skills/`, because the other three link to Observe's shared rules.

## Changes and review

- Axstack consists of four Markdown OODA skills under `native/skills/` plus
  tiny standalone helpers under `tools/`. [tools/cli.ts](tools/cli.ts) only
  dispatches to them, and [scripts/build.sh](scripts/build.sh) compiles them
  with Bun into one `axstack` binary. Keep routing policy and dispatcher
  enforcement out of it.
- Verify skill and Markdown updates deterministically only (file, link,
  anchor and whitespace checks plus diff review) — never run agent reruns
  or eval sessions to test skill edits. Verify changes under `tools/`
  empirically on a real target.
- Verify [owner-sync](tools/owner-sync/index.ts) with a disposable bare Git remote
  and a temporary CLI build.
- Use T3 Code's `delegate_task` for delegated work. Keep parallel writers
  in isolated worktrees with disjoint files and one writing family per PR.
  Workers never push or merge.
- Keep facts and plans read-only, because a proposal or research note
  cannot grant authority. Respect user holds, repository protections and
  human-only credentials. Obtain human consent before live effects,
  staging or production changes and irreversible actions.
- **Proportionate review (capped at 2 rounds):**
  - **Ordinary changes** (skills, docs, workflow improvements): require
    **one fresh independent reviewer** from a different model family than
    the author to check intent, diff, links and CI. Stop and escalate to
    the user if unresolved after 2 rounds.
  - **High-risk changes** (stop policy [`.axstack/stops.json`](.axstack/stops.json),
    security, auth, funds, migrations or production configuration):
    require **two fresh high-effort reviewers** from distinct outside model
    families.
- Honor [the stop policy](.axstack/stops.json) from the base revision, so
  that a proposed change cannot authorize itself.
- Keep live skill installs untouched until verified. Run local integrity
  and link checks before pushing or merging.
- Use signed conventional commits and run the repository hook. In a trusted
  new clone, inspect [.husky/pre-commit](.husky/pre-commit) before enabling
  it with `git config --local core.hooksPath .husky`.

## Dependabot

Only a driver may merge a Dependabot Actions PR under the following guards.
A workflow-started driver must have the `axstack-owner` binding. These guards
are the entire grant for such PRs. Leave any uncertainty to the user.

1. Verify author `dependabot[bot]`, branch `dependabot/github_actions/*` and
   changes exclusively under `.github/workflows/`, including both rename paths.
2. Identify the claimed version for **each** action from the title, body or
   commit message. Verify via the GitHub API that each changed `uses:` SHA
   resolves to its claimed release and every tag reference is a published
   release tag or its `vN` or `vN.N` alias at the same commit.
3. Require a `ci` run on the head and at least one check. Every check at that
   head must succeed, with none skipped, pending, failed or cancelled.
4. Use a merge commit conditional on the verified head SHA. If the merge
   tool cannot enforce the SHA, leave the PR to the user.
