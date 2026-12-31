# Working on Axstack

Start with the [skill that fits the request](native/README.md), because
each phase can run independently. Keep the six folders together under
`native/skills/`, because the other five link to Observe's shared rules.

## Changes and review

- Use T3 Code and its `delegate_task` for all delegation, so that one
  Commander can reconcile every attempt. Keep writers in isolated worktrees
  with disjoint files and one writing family per PR. Workers never push or merge.
- Keep facts and plans read-only, because a proposal or workflow result
  cannot grant authority. Respect user holds, repository protections and
  human-only credentials. Obtain the required human consent before live
  effects, staging or production changes and irreversible actions.
- Treat **every change here as sensitive** and use `--security` on
  applicable dispatch and PR checks, because these skills guide other
  projects. By default, require two fresh high-effort blind reviewers
  from distinct model families outside all writing, integration-edit
  and repair families, including discarded work. For own changes only,
  the narrow quota fallback in
  [Observe](native/skills/axstack-observe/SKILL.md#evidence-and-council)
  allows one fresh high-effort blind outside approval at the exact
  head with original proof when a second outside lab is held solely by
  quota under a verified owner exception; report a real block if no
  independent seat remains. Have reviewers independently check the
  original intent, exact base, head, diff and proof. Resolve dissent
  (a missing lab never erases it), repeat fresh review after repairs
  and keep internal reviews private.
- Honor [the stop policy](.axstack/stops.json) from the base revision,
  so that a proposed change cannot authorize itself. Policy changes
  still require enhanced paired review (with no quota fallback) and
  all usual merge checks.
- Verify discovery and sibling links in disposable profiles. Leave live
  profiles untouched. Reuse real task evidence and try a few targeted real
  examples only for gaps in changed behavior. Skill Markdown or wording alone
  requires no disposable Review Manager passes, failing baselines, blind A/B
  trials, judges, wording assertions or prose unit tests.
- Keep operational safeguards for changes to live review authority, routing,
  publishing, state or recovery, even in Markdown. For installations, require
  clearance, separate backups, private file protections, interruption recovery,
  undo and readback. Verify the next naturally scheduled pass.
- During ordinary review, flag tests that duplicate coverage or pin incidental
  wording without catching a distinct failure. Keep meaningful behavior,
  migration, rollback and safety checks regardless of size. Consider size
  exceptions case by case. Never remove tests wholesale, weaken required
  outside review or add a separate round or gate for this check.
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
