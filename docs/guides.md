# Guides

Start these journeys in your T3 thread using `$skill` in Codex or `/skill` in Claude. [Concepts](concepts.md) explains the model; [Workflows](workflows.md) owns policy.

## Plan and build a feature

1. Run `$axstack-plan Scope account recovery with clear acceptance criteria and task slices.` to settle requirements, trade-offs, and executable slices.
2. For high-stakes or ambiguous architecture choices, invoke `$axstack-council` (3 blind `high` lab proposals for direct synthesis, or add `--judge` for anonymized 3-lab Arena ranking).
3. Run `$axstack-implement Build the approved slices.` The driver delegates each writer to an isolated worktree (`axstack-author`), runs one cross-lab `axstack-reviewer` at the exact SHA, checks `axstack pr facts`, and merges eligible own PRs once CI is green.

## Small fix

For a clear one-PR change, start directly in implementation:

```text
$axstack-implement Fix the empty-state message in the list view and verify the rendered result.
```

- New behavior uses strict TDD: capture a meaningful failing test first, then pass it. Accepted structure-preserving refactors keep the same characterization check green before and after.
- Keep commits to **one file per commit**, ~200 lines soft target, Conventional Commits headers and body lines `<=72` characters.
- One cross-lab `axstack-reviewer` verifies the exact head and base per round. Stalls trigger [Council recovery](workflows.md#review-recovery).
- Authorized green own PRs below staging auto-merge with `--merge` after independent approval and all checks. Sensitive paths receive enhanced review. Explicit repository holds remain binding. Staging or higher and live effects require human consent.

## Review a PR

For a peer PR:

```text
$axstack-review Review this pull request: <PR URL>
```

- One cross-lab `axstack-reviewer` (`high`) inspects the exact head SHA and attaches a 1-line user-harm proof to every blocking finding.
- Peer PRs are never auto-merged; findings bind to the reviewed head.
- For report-only codebase improvements without editing code, run `$axstack-review Find evidenced improvements in <paths> at <SHA>`.

## Debug and performance

- **Debug:** `$axstack-debug Diagnose this failure and build a failing check: <symptom>`. Isolates root cause with a reproducible red loop and hands off a bounded repair to `axstack-implement` without silently landing code.
- **Performance:** `$axstack-perf Make <operation> faster with measured baselines.` Routes measured optimization through debug, review, or implement with before/after numbers.

## Explain and publish

- **Explain:** `$axstack-explain Explain how <subsystem> works.` Diagram-led explanations default to prose and native Mermaid fences in chat (`mermaid-check.js`); non-diagram visuals default to checked inline T3 pages. Every Explain visual gets independent cross-lab review; interactive pages also get an `axstack-verifier` pass.
- **Publish:** `$axstack-publish Publish this checked Explain article (<private|public>).` Builds standalone dark Neon HTML verified at 360, 390, 728, and 1440px with exact-byte review under explicit per-request private or public audience authority.
- **Anatomy:** `$axstack-anatomy Build an isometric figure of <subject>.` Opt-in only for explicit isometric or physical-object figures using the vendored Bun anatomy kit.

## Release

Under recorded release and host-mutation authority:

1. Bump the version in `chore(release): vX.Y.Z` and merge the release PR once CI and review pass.
2. Push the signed `vX.Y.Z` tag to trigger `.github/workflows/publish.yml`. Never run `npm publish` locally.
3. Verify the published npm version, then run the 5-host reinstall and verification flow across `io`, `iobook`, `iobox`, `iosatellite`, and `axat-vps`. See [Release reinstall](host-operations.md#release-reinstall).
