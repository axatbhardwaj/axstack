# Working on Axstack

Start with the [skill that fits the request](native/README.md), because
each phase can run independently. Keep the four folders together under
`native/skills/`, because the other three link to Observe's shared rules.

## Changes and review

- Use T3 Code and its `delegate_task` for all delegation, so that one
  Commander can reconcile every attempt. Keep writers in isolated worktrees
  with disjoint files and one writing family per PR. Workers never push or merge.
- Keep facts and plans read-only, because a proposal or workflow result
  cannot grant authority. Respect user holds, repository protections and
  human-only credentials. Obtain the required human consent before live
  effects, staging or production changes and irreversible actions.
- Treat **every change here as sensitive** and use `--security` on applicable
  dispatch and PR checks, because these skills guide other projects.
  Require two fresh high-effort reviewers from distinct model families
  outside all writing, integration and repair families. Have them independently
  check the original intent, exact base, head, diff and proof. Resolve dissent
  and repeat review after repairs. Keep internal reviews private.
- Honor [the stop policy](.axstack/stops.json) from the base revision, so
  that a proposed change cannot authorize itself. Policy changes require
  enhanced paired review and all usual merge checks.
- Verify discovery and sibling links in disposable profiles, because a
  developer's installed copy can hide a missing file. Exercise real requests
  in fresh sessions and compare outcomes blind. Keep live profiles untouched.
- Use signed, single-file conventional commits and run the repository hook,
  so that each change can be checked independently. In a trusted new clone,
  inspect [.husky/pre-commit](.husky/pre-commit) before enabling it with
  `git config --local core.hooksPath .husky`. This setting affects linked worktrees.
- Verify all applicable gates at the exact head before publishing or merging,
  because CI checks repository integrity only. A merge installs nothing.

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
