# Context source and host routing: ticket map

Spec: [context-sot-host-routing.md](../specs/context-sot-host-routing.md) (r1 approved 2026-12-18; later revisions apply review and recovery Council). The accepted revision is recorded only in the checker JSON. Checker input: [context-sot-host-routing-tasks.json](context-sot-host-routing-tasks.json).

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Ticket map for context source and host routing
  accDescr: T1 host cards, T3 capability contract and T6 state backup start in parallel. T2 sync follows T1 and T6. T5 seeds the private repo after T1 and T2. T4 fleet view belongs to the fan-out driver and needs T1 and T3.
  classDef planned stroke-dasharray:6 4
  subgraph Parallel[Start in parallel]
    T1[T1 Cards]
    T3[T3 Contract]
    T6[T6 Backup]
  end
  subgraph Then
    T2[T2 Sync]
    T4[T4 planned]
  end
  subgraph Last
    T5[T5 Seed]
  end
  T1 --> T2
  T1 --> T4
  T3 --> T4
  T1 --> T5
  T2 --> T5
  T6 --> T2
  class T4 planned
```

| Ticket | Outcome | Reqs | Depends | Files | Owner |
|---|---|---|---|---|---|
| **T1** | Cards parsed; **This host** and the fleet index render; a missing card is a doctor gap | R3 R4 R8 | — | new `src/context-hosts.js`, `src/context-modules.js`, one profile line in `src/context.js`, `tests/installer/context-hosts.test.js` | author in worktree |
| **T2** | `context sync`, one-journal transaction, `context recover`, doctor states | R1 R2 R8 | T1, T6 | new `src/context-source.js`, `src/context.js` CLI, journal and source-aware verify in `src/context-apply.js` and `src/context-state.js`, `docs/installation.md`, `tests/installer/context-source.test.js` | author in worktree |
| **T3** | Pure probe parser and fail-closed `classify` | R5 R6 | — | new `src/host-capabilities.js`, `tests/installer/host-capabilities.test.js` | author in worktree |
| **T4** | `axstack fleet view` joins cards, probes and routes | R6 | T1, T3 | the fan-out driver's `axstack fleet` files | **fan-out driver (HOLD)** |
| **T5** | Seed commit `4e17d025` (done), then cards and policy text. After a separately authorized release: on each host bind the approved IDs, adopt the seed, then apply the policy commit with hash guards and backups | R1 R7 | T1, T2 | private repo, then five hosts | this driver (consent given for repo and host apply; release excluded) |
| **T6** | `axstack bind`, shared binding verifier, and `axstack state backup` with the two-tier scan | R9 R10 R11 R12 | — | new `src/repo-binding.js`, `src/state-backup.js`, `src/secret-scan.js`, `bin/axstack.js`, AGENTS.md Interfaces exceptions, `docs/host-operations.md`, tests | author in worktree |

**False success and proof**

| Ticket | Plausible false success | Ruled out by |
|---|---|---|
| T1 | It renders on the dev host only because the hostname happens to match | Fixtures inject the hostname, including a mismatch and a missing card |
| T1 | The index omits a card | The index line count equals the card count, offline |
| T2 | All hosts equally behind read `current` | Fixture with a bare remote one commit ahead; doctor must say `behind` |
| T2 | A crash leaves a state recovery cannot classify | Kill-at-k loop: a child process is killed after every write, including the manifest and `source.json` publications. `recover --apply` must reach all-before or all-after and remove the lock. A tampered entry holds |
| T2 | A bad tree is partly applied | Invalid name, symlink, incomplete tree and an unmanaged extra local file each hold with no write |
| T2 | Rollback silently reinstates the bad outputs | An end-to-end good → bad → `--revision good` run ends with good sources and good outputs on all four harnesses |
| T2 | First adoption never converges | Adopting the byte-identical seed succeeds and fixes 0644 modes; a later apply reaches the policy commit |
| T3 | `pgrep -f` matches the probe's own shell | Parser fixture with a probing shell line must read Ardia `false` |
| T3 | axat-vps is eligible once Ardia is observed | Fixture with Ardia true on axat-vps must return `excluded` |
| T3 | A class passes without its evidence | `gpu` without `/dev/nvidiactl` is excluded; `unattended` on battery is excluded; `teams-read` with display false is excluded and otherwise `unknown`; an unknown task throws; an absent card or another host's observation is `unknown` |
| T5 | Policy text ships without Axat's wording approval | Wording follows approved D3 and D4 verbatim, and the diff is shown in the T5 report |
| T5 | `core.md` still says browser tests run on io only | All four rendered harness files are checked for the new browser rule, io for other tests, the VOA sweep on io and the axat-vps exclusion |
| T6 | The scan passes because it read files before staging, not the staged bytes | Fixture writes a token after selection; the commit must hold |
| T6 | Push goes to a public repo | Visibility fixture `public` and `unknown` both hold before any git command |
| T6 | Settings copies slip in through `.md` extensions | Each exclusion is tested on its own inside an otherwise eligible `runs/x/` directory |
| T6 | A short or quoted credential passes, or ordinary metadata blocks | Each strict key in four syntaxes with a one-character string and a number holds. A benign corpus passes: `author`, `authorized_by`, `token_count`, `max_tokens`, `has_password: false`, SHA-256 digests |
| T6 | A settings copy passes under a backup suffix | `settings.json.orig`, `CLAUDE.md.bak` and a renamed settings export (`export.json` with `permissions` and `hooks`) are each excluded |
| T6 | The push goes somewhere other than the approved repo | A `gh` stub where a switched login owns same-named repositories with different IDs, plus a recreated repository, a fork and a visibility flip, all hold with zero git invocations. With an `insteadOf` rewrite, the commit lands only in the verified bare repo |
| T6 | First push fails or races | An empty bare remote creates `host/<name>`; a concurrent creation makes the push hold |

**Integration check.** Run `sync` and `install` in a temporary home against a local fixture repo holding five cards. Expect render under 24,000 B, the correct This-host section per injected hostname, and doctor `current`.
**Shared files.** `src/context.js` is touched by T1 (one line) and T2 (CLI), so T2 starts after T1 merges. `bin/axstack.js` and AGENTS.md belong to T6 only, so T2 also waits for T6.
**Out of map.** Release (separate authority). The T6 first push on each host waits for a release, because hosts run the installed package. The Ardia rollout (Haoshoku driver). Removing axat-vps from `fleet-routing.json` `taskOrders` (Haoshoku driver).
