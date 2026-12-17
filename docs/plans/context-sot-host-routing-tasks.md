# Context source and host routing: ticket map · r3

Spec: [context-sot-host-routing.md](../specs/context-sot-host-routing.md) r3 (r1 approved 2026-12-18; r2 adds T6; r3 applies review round 1). Checker input: [context-sot-host-routing-tasks.json](context-sot-host-routing-tasks.json).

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
| **T2** | `context sync` preview, apply, pending-record recovery and rollback, plus doctor drift | R1 R2 R8 R12 | T1, T6 | new `src/context-source.js`, `src/context.js` CLI, writer lock sharing in `src/context-apply.js`, `docs/installation.md`, `tests/installer/context-source.test.js` | author in worktree |
| **T3** | Pure probe parser and fail-closed `classify` | R5 R6 | — | new `src/host-capabilities.js`, `tests/installer/host-capabilities.test.js` | author in worktree |
| **T4** | `axstack fleet view` joins cards, probes and routes | R6 | T1, T3 | the fan-out driver's `axstack fleet` files | **fan-out driver (HOLD)** |
| **T5** | Seed commit `4e17d025` (done), then cards and policy text; after a separately authorized release, adopt the seed and apply the policy commit on five hosts with hash guards and backups | R1 R7 | T1, T2 | private repo, then five hosts | this driver (consent given for repo and host apply; release excluded) |
| **T6** | `axstack state backup` previews, scans and pushes state text to private `axstack-state` | R9 R10 R11 R12 | — | new `src/state-backup.js`, `src/secret-scan.js`, `bin/axstack.js` (state dispatch plus the `context sync` help word), AGENTS.md Interfaces exceptions for D2 and T6, `docs/host-operations.md`, `tests/installer/state-backup.test.js` | author in worktree |

**False success and proof**

| Ticket | Plausible false success | Ruled out by |
|---|---|---|
| T1 | It renders on the dev host only because the hostname happens to match | Fixtures inject the hostname, including a mismatch and a missing card |
| T1 | The index omits a card | The index line count equals the card count, offline |
| T2 | All hosts equally behind read `current` | Fixture with a bare remote one commit ahead; doctor must say `behind` |
| T2 | A crash mid-apply reads as a local edit or resumes blindly | Fault injection after a partial source write leaves a pending record. Doctor says `interrupted`; resume completes only when each file matches `from` or `to` |
| T2 | Rollback silently reinstates the bad outputs | An end-to-end good → bad → `--revision good` run ends with good sources and good outputs on all four harnesses |
| T2 | First adoption never converges | Adopting the byte-identical seed succeeds and fixes 0644 modes; a later apply reaches the policy commit |
| T3 | `pgrep -f` matches the probe's own shell | Parser fixture with a probing shell line must read Ardia `false` |
| T3 | axat-vps is eligible once Ardia is observed | Fixture with Ardia true on axat-vps must return `excluded` |
| T5 | Policy text ships without Axat's wording approval | Wording follows approved D3 and D4 verbatim, and the diff is shown in the T5 report |
| T6 | The scan passes because it read files before staging, not the staged bytes | Fixture writes a token after selection; the commit must hold |
| T6 | Push goes to a public repo | Visibility fixture `public` and `unknown` both hold before any git command |
| T6 | Settings copies slip in through `.md` extensions | Each exclusion is tested on its own inside an otherwise eligible `runs/x/` directory |
| T6 | A quoted JSON credential passes the scan | Fixtures for `"api_key": "..."`, YAML `token: ...` and an env file hold |
| T6 | The push goes somewhere other than the verified repo | Wrong `full_name`, a visibility flip before push and an `insteadOf` rewrite in a fixture global config all hold |
| T6 | First push fails or races | An empty bare remote creates `host/<name>`; a concurrent creation makes the push hold |

**Integration check.** Run `sync` and `install` in a temporary home against a local fixture repo holding five cards. Expect render under 24,000 B, the correct This-host section per injected hostname, and doctor `current`.
**Shared files.** `src/context.js` is touched by T1 (one line) and T2 (CLI), so T2 starts after T1 merges. `bin/axstack.js` and AGENTS.md belong to T6 only, so T2 also waits for T6.
**Out of map.** Release (separate authority). The T6 first push on each host waits for a release, because hosts run the installed package. The Ardia rollout (Haoshoku driver). Removing axat-vps from `fleet-routing.json` `taskOrders` (Haoshoku driver).
