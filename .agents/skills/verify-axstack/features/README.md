# Axstack feature map

Run [Launch and Doctor](../SKILL.md) before any offline path below. Each file lists entry points, commands, and proof boundaries.

| Feature | Recipe | Proof |
| --- | --- | --- |
| Install, check, PATH shims, multicall | [install.md](install.md) | Owned install/repeat/uninstall, PATH shim drift, legacy Codex retirement, multicall `--help` |
| Quota pacing & role/council dispatch | [dispatch.md](dispatch.md) | Headroom pacing, 90s/6h cache, 7 roles + judged `--council --phase` and `--evidence`, worktree force, cross-lab block, round cap |
| PR gates, shape, & retained receipts | [reports.md](reports.md) | `axstack pr facts` stop paths & commit hygiene, `pr-shape` proof, `wait-record`, `evidence-inspector`, `command-capture` |
| Package payload & exclusions | [package.md](package.md) | Exact-members Bash index over `bun pm pack --dry-run`, repo-skill exclusion, no `.tgz` written |
| Timers, native workflows, sandbox, release | [workflows.md](workflows.md) | `sync-default`, `single-server`, peer Docker sandbox tests, native workflow bundles/health, `publish.yml` token probe |
| Fleet load telemetry | [telemetry.md](telemetry.md) | `axstack load` (`axnet-load`) local `/proc` sampling, IOPS spike dampening, read-only JSON output |
| Explain, Publish & UI verification | [ui.md](ui.md) | Mermaid/viewer tests, dark Neon 4-width Publish checks, `axstack-verifier` browser handoff |
| Anatomy source & theme | [anatomy.md](anatomy.md) | Source proof, wrapper theme tests, Bun dial-indicator smoke build, iframe compositing handoff |

Gotchas: keep `TMPDIR` outside `$HOME` (`0700`). Fixture catalogs and offline tests never prove live provider auth, live T3 MCP launches, scheduled delivery, real Docker execution, or npm registry publication—verify those separately under recorded authority.
