# Context single source of truth, host cards and state backup · r6

Status: **approved r1 by Axat 2026-12-18 with all recommended decisions (D1 to D5)**. r2 adds T6 state backup at Axat's request; its repo choice is a driver decision recorded below. r3 and r4 apply review rounds 1 and 2. r5 applies the recovery Council after round 3: one journal, ID-pinned repositories, a two-tier scan and a slimmer spec. r6 adds T7 host check and applies review rounds 4 and 5. The review window is exhausted, so this PR stays Draft as the design record, and the remaining findings are carried as ticket acceptance checks.
Base: `origin/main` 7f422986b. Ticket map: [context-sot-host-routing-tasks.md](../plans/context-sot-host-routing-tasks.md).

**Outcome.** Axat edits the Context once, in one private repository, and each host converges with one previewed command.
Every host carries a declared **host card** for every host. Agents choose a host from live observations, never from assumptions.

**Example.** An agent on axat-vps needs a browser test. It runs `axstack fleet view --task browser-test --json`. Then:
- **axat-vps** is `excluded` because its card denies the class.
- **iosatellite** is `excluded` while a fresh probe observes no Ardia (`false`), and `unknown` when the probe fails or is stale. After the Haoshoku rollout it becomes `eligible` and wins on task order.
- A Teams read stays `unknown` on io and iobook, because the Ardia CLI cannot reach the Work container.

```mermaid
---
config:
  layout: elk
  flowchart:
    nodeSpacing: 90
    rankSpacing: 110
---
flowchart TB
  accTitle: Context source, host routing and state backup overview
  accDescr: A private context repository feeds context sync on each host. Sync writes the local profile and the Context writer renders harness files for agents. Host cards and a read-time probe feed the fleet view. Host check reports local facts to agents before they act. State backup pushes scanned text artifacts to a separate private state repository.
  classDef planned stroke-dasharray:6 4
  subgraph Private[Private GitHub]
    R[Context repo]
    SR[State repo]
  end
  subgraph EachHost[Each host]
    S[context sync]
    P[Local profile]
    W[Context writer]
    D[context doctor]
    B[state backup]
    C[host check]
  end
  subgraph Routing
    O[Read-time probe]
    F[fleet view planned]
    A[Agent]
  end
  R -->|resolved commit| S
  S -->|0600 sources| P
  P --> W
  W -->|This host and fleet index| A
  P -->|declared cards| F
  O -->|observed facts| F
  F -->|placement states| A
  D -.->|compare commit| R
  D -.->|digests| P
  B -->|scanned text, host branch| SR
  C -->|pass, fail or unknown| A
  class F planned
```

## Align

| Item | Decision |
|---|---|
| **Problem** | 1. Five hosts each keep a private copy of the Context sources. There is no canonical copy and no drift check; the last edit went out as a manual hash-guarded copy. 2. Agents cannot tell which host can do what, so prose like "io only" stands in for routing. 3. Axstack state (specs, Council records, release records, research) lives only on each host's disk, with no backup. |
| **Users** | Axat, who edits the rules once. Agents on any host, which route work. |
| **In scope** | A canonical private source, `axstack context sync`, doctor drift, host cards, a rendered This-host section and fleet index, the capability contract, the policy text in `fleet.md` and `ui.md`, and an on-demand private backup of Axstack state text (T6). |
| **Out of scope** | Installing Ardia or its CLI plugin (owned by the Haoshoku driver on io, iobook, iobox and iosatellite). Teams sign-in (Axat only). VOA send rules. Model and quota routing. `pr-gate.js`, `review-packet.js`, `ticket-check.js`. Building `axstack fleet` (fan-out driver). Release and host rollout. |
| **Fixed** | axat-vps has no browser capability and is never picked for browser tests or Teams reads. Capabilities are observed at read time. No daemon, timer or runtime database. Preview by default. |
| **Design rung** | **2.** It crosses host and module boundaries and moves ownership of the sources. That is hard to reverse, so it went to Council. |

## Decision

| Question | Choice | Why |
|---|---|---|
| Where the sources live | New private repo `axatbhardwaj/axstack-context` (**D1**) | Haoshoku is public and `core.md` holds approval policy and a VOA thread ID. `claude-policy` mixes in a stale `settings.json`. |
| How hosts pull | `axstack context sync` fetches allowlisted blobs at one resolved commit via `gh api` (**D2**), validates them in memory, previews, then writes | There is no `.git` in the profile. `src/context-files.js:42` accepts 0644, so a git checkout under umask 0022 would expose `core.md`. Plain `git` cannot read the repo on iobook or iosatellite; `gh` works on all five (verified). |
| Host-specific source | Tracked `hosts/<name>.md` cards for all five hosts; the local card is the one matching the kernel hostname | One digest covers every host. Each host can read every card offline. Two of three judges named this the strongest idea. |
| Observed facts | Probed at read time with plain POSIX over SSH and never persisted or rendered | Persisted facts go stale without a timer. `axstack` is not on the non-interactive SSH PATH, and `pgrep -f` matches the probe's own shell. |
| Fleet view | Interface only; the fan-out driver's `axstack fleet` consumes this spec's pure module | Keeps one owner per command. |
| State backup repo (T6) | A **separate** private repo `axatbhardwaj/axstack-state` with one branch per host | Context is authority-bearing policy that every host fetches and renders, so it stays small and reviewed. State is high-churn evidence with five automated writers. Sharing a repo would bloat every sync and widen the blast radius of a bad or leaked write. Per-host branches mean no two hosts push to one ref. |

**Council.** Spec phase, three blind proposals and three blind judges at high effort; offline evidence check exit 0.
- **Outside-lab points:** A 2, C 2, B 1.
- **Synthesis:** all three judges converged on the same one — C's single-command guarded sync, B's tracked cards with accepts/denies and read-time probes, and A's dedicated repo and three-state capability shape.
- **Dissent:** one judge ranked B first for simplicity (in-place git checkout). It was rejected on the 0644 exposure and the missing source restore.

Records stay in the driver thread.

## Concepts and syncs

| Concept | State | Actions | Owner |
|---|---|---|---|
| **Source** | Canonical commit, local source digests, previous commit | `resolve`, `preview`, `apply`, `drift` | T2 |
| **Render** | Owned context block per harness file | `install`, `doctor`, `restore` (exists) | existing + T1 |
| **Host card** | Declared role, summary, `accepts`, `denies`, notes per host | `parse`, `local`, `index` | T1 |
| **Observation** | `{value, state, observedAt}` per fact, never stored | `probe`, `parse` | T3 |
| **Placement** | Per task class: `eligible`, `unknown` or `excluded` with a reason | `classify`, `rank` | T3 contract, T4 command |
| **State backup** | Selected text files, scan result, size, last pushed commit per host branch | `select`, `scan`, `preview`, `push` | T6 |
| **Binding** | Recorded `{id, ownerId, fullName}` per repository | `bind`, `verify` | T6, used by T2 |

| Sync | When | Then |
|---|---|---|
| S1 | Source `apply` runs | One journal transaction writes sources, outputs, manifest and `source.json` under one lock |
| S2 | Render `install` runs | Host card `local` adds **This host**; `index` adds one line per host, marked "declared, confirm with fleet view" |
| S3 | Placement `classify` runs | Card `denies` first, then each required observation, then the existing axnet-load ranking |
| S4 | `doctor` runs | Source `drift` against the canonical commit, plus Render status and the card being present |
| S5 | State backup `push` is requested | `select` then `scan`; any hit or a snapshot-budget breach holds before a commit exists |

```axstack-matrix
{"version":1,"split":"context-routing","parent":null,"claim":"ordered","columns":["source-sync","host-card","observation","placement","state-backup","binding"],"rows":[
  {"fr":"R1-canonical","dp":"source-sync","cells":{"source-sync":"X","host-card":"0","observation":"0","placement":"0","state-backup":"0","binding":"X"}},
  {"fr":"R3-host-routing","dp":"host-card","cells":{"source-sync":"X","host-card":"X","observation":"0","placement":"0","state-backup":"0","binding":"0"}},
  {"fr":"R5-observed","dp":"observation","cells":{"source-sync":"0","host-card":"0","observation":"X","placement":"0","state-backup":"0","binding":"0"}},
  {"fr":"R6-placement","dp":"placement","cells":{"source-sync":"0","host-card":"X","observation":"X","placement":"X","state-backup":"0","binding":"0"}},
  {"fr":"R9-state-backup","dp":"state-backup","cells":{"source-sync":"0","host-card":"0","observation":"0","placement":"0","state-backup":"X","binding":"X"}},
  {"fr":"R12-binding","dp":"binding","cells":{"source-sync":"0","host-card":"0","observation":"0","placement":"0","state-backup":"0","binding":"X"}}
],"evidence":"Sync delivers hosts/*.md (fixed layout) so it affects host routing. Placement consumes parsed cards and observations through data contracts. Sync and backup both call the binding verifier before network use. The binding reads only its own record and gh metadata. No cycle."}
```

**Matrix check.** `ticket-check.js` computes the ticket matrix from the concept and sync tickets in the map. The design matrix above is checked by hand. Edges: source-sync → host routing, host-card → placement, observation → placement, binding → canonical source, binding → state backup. Acyclic, so the design is **ordered** and the claim matches. T1, T3 and T6 can start against the fixed layout and contracts, and T2 follows T6 for the binding.

## Requirements

The spec states invariants and contracts. Exact lists, crash points and truth tables live in the ticket acceptance tests, because executable fixtures are reviewed with the code.

| ID | Requirement | Observable acceptance |
|---|---|---|
| R1 | One canonical private, versioned source. One command per host previews, then applies | Preview writes nothing. Apply converges sources and all four outputs to one commit. A repeat apply writes nothing |
| R2 | Each host reports drift against the canonical commit, without a daemon | Doctor returns one state from the table below. Five hosts that are equally behind all read `behind` |
| R3 | The host card is the only host-specific source, and its routing reaches local agents | Every output holds **This host** from the local card, or a fixed unknown line |
| R4 | Every host holds every card offline | With no network, the fleet index has exactly one line per card |
| R5 | Observations are read-time `{value, state, observedAt}` and never stored | A stale, future, failed or other-host sample reads `unknown` |
| R6 | Placement fails closed under one rule | The rule below, tested as a generated matrix in T3 |
| R7 | Policy text routes by capability | In all four rendered outputs: browser tests are routed by fleet view; other tests and the VOA sweep stay on io; axat-vps never takes browser tests or Teams reads |
| R8 | One recoverable transaction covers sources and outputs | A process killed after any write converges under `recover --apply` to the all-before or all-after state, and leaves no lock |
| R9 | On-demand private backup of Axstack state text | Preview writes nothing. Apply pushes `host/<hostname>`. A repeat with no change makes no commit |
| R10 | All text state except secrets, settings copies, binaries, bundles and caches | Each exclusion class is tested alone in an otherwise eligible directory. Topic and work origin are never filtered |
| R11 | No credential is ever committed | The two-tier scan below runs on the exact staged bytes. Any hit holds the commit and prints path, line and rule only |
| R13 | Agents answer host questions from a read-only preflight before asking Axat | `axstack host check --json` reports each fact as `pass`, `fail` or `unknown` with a detail and never a secret value. It writes nothing |
| R12 | Network operations are bound to the approved repositories | The repository ID, owner ID, name, `private` and `fork: false` must all match the binding before every read and push. The active login only authenticates |

**R6 rule.** The first matching row wins. Every task class has a fixed set of required facts.

| Order | Condition | Result |
|---|---|---|
| 1 | Unknown task class | error |
| 2 | No card for the host | `unknown` |
| 3 | Task in `denies`, or not in `accepts` | `excluded` |
| 4 | No observation, or stale, future or other-host observation | `unknown` |
| 5 | Any required fact observed `false` | `excluded` |
| 6 | Any required fact missing, malformed or unobservable | `unknown` |
| 7 | Otherwise | `eligible` |

| Task | Required facts |
|---|---|
| browser-test | `ardia.running`, `ardia.cli`, `display` |
| teams-read | `ardia.cli`, `display`, `container-access` (no probe exists, so it is always unobservable) |
| android-emulator | `kvm` |
| heavy-cpu | `cpus`, `mem.available.kib` |
| gpu | `gpu` |
| unattended | `ac` |

## Interfaces

**Source layout.** The private repo holds only `core.md`, `legacy.md`, `modules/<name>.md` and `hosts/<host>.md`. Names are single components matching `^[a-z0-9][a-z0-9-]{0,62}\.md$`. A card's `host` equals its stem. Any other entry holds the whole sync, because a partial tree is never applied.

**Repository binding (R12).**
- `axstack bind --context <owner/name> --state <owner/name> [--apply]` checks each repository and records `{id, ownerId, fullName}` in `~/.local/state/axstack/repos.json` (0600). It refuses to replace a different binding, because a binding is an approval record.
- Every read or push calls `gh api repos/<fullName>` and requires the recorded `id` and `owner.id`, the same `full_name`, `private: true` and `fork: false`. Anything else holds, because a same-named repository under another login has a different ID.
- Git uses a URL built from the verified name, with global and system git config disabled, so that `insteadOf` cannot redirect a push.
- Shipped code has no default binding. The approved IDs are in Decisions, and T5 binds each host to them.

**`axstack context sync [--revision <sha>] [--apply] [--json]`.**
- Sync resolves `main`, or `--revision`, to a commit. It fetches and validates the whole tree in memory, then renders all four outputs in memory before any write.
- Apply runs one transaction through the existing writer:
  - Under the lock it writes one journal, `writer/pending.json`, before the first mutation. The journal lists every managed source, every output, the v1 manifest and `source.json`, each with its before and after image in `backups/`. An image is existence, bytes, mode and gid, as in the existing writer, so a mode-only change such as 0644 to 0600 is a real change.
  - It then writes the sources, the outputs, the v1 manifest and `source.json`, in that order.
  - The transaction is committed only when every journal entry equals its after image, because a single file cannot prove that every other write landed. `install`, `uninstall` and `restore` use the same journal without source entries.
  - Verification during the write compares each entry with its journal image, so planned source changes do not abort the batch.
- Adoption: with no `source.json`, apply proceeds only when every local source equals the requested revision byte for byte, because anything else is an unrecorded edit. Mode is set to 0600 even for identical bytes.
- Rollback to an earlier commit is `sync --apply --revision <commit>`.
- `context restore` keeps its existing meaning of undoing the last single apply, and is not used after a revision rollback.

**`axstack context recover [--apply]`.** Recovery is classified by state and only ever rolls back, because the writer already rolls back on in-process failure. It acts only when the lock's owner process is dead, or when the lock has no owner record and no journal and is older than 60 seconds.

| State | Action |
|---|---|
| No journal | Nothing was mutated, or the commit finished. Remove the lock |
| Journal present and every entry equals its after image | Committed. Remove the journal, then the lock |
| Journal present and every entry at its before or after image | Restore every before image in reverse, and remove any directory the transaction created that is now empty, then remove the journal and the lock |
| Anything else | Hold and list the paths |

**`axstack context doctor`.** It reports `source` and `hostCard`, and the first matching row wins. `--offline` skips the single remote resolve. Exit is 0 only for `current`, `unmanaged`, `present` and `absent`.

| `source` | When |
|---|---|
| `interrupted` | A lock or journal exists |
| `locally-modified` | A managed source differs from `source.json` |
| `pending-render` | Sources match but an output is not current |
| `unmanaged` | No `source.json` yet |
| `unknown` | The canonical commit cannot be resolved |
| `behind` | The applied commit differs from canonical |
| `current` | Otherwise |

| `hostCard` | When |
|---|---|
| `absent` | No `hosts/` directory |
| `missing` | `hosts/` exists without a valid card for this hostname |
| `present` | The local card exists and validates |

**`axstack state backup [--apply] [--json]` (T6).**
- Selection: every regular UTF-8 text file without NUL under `~/.local/state/axstack`, never following symlinks, because a link could pull in files from outside state. Excluded classes: binaries, archives and bundles, caches, writer backups, and settings, credential and instruction copies (by name after stripping backup suffixes, plus settings-export JSON). A file over 1 MiB is skipped and listed. A snapshot over 100 MiB holds.
- Scan tier 1 (strict): known token shapes, PEM keys, JWTs, `op://`, `Authorization:` values, and explicit credential keys. Keys are tokenized on `_`, `-`, `.` and camelCase, and the final tokens must equal a closed credential noun such as `password`, `secret`, `token`, `api key`, `access token` or `refresh token`. Metadata suffixes such as `count`, `type` and `id` do not match. Any non-empty string or number value holds; booleans and null pass.
- Scan tier 2 (key-scoped heuristic): ambiguous keys such as `session`, `credential` or `signing key` hold only on an opaque value of 16 or more token-like characters.
- No substring or entropy rule applies, so `author` and digests in evidence files never match. Any hit in either tier holds the commit, because a committed secret cannot be recalled.
- Push: verify the binding, fetch `host/<hostname>`, or start it when `ls-remote --exit-code` proves it absent. Then mirror, scan the staged bytes, commit, recheck the binding and push without force.

**Placement contract** (`src/host-capabilities.js`, pure). `PROBE` prints `key=value` facts and runs unchanged under fish, bash and sh. `parseObservation` timestamps with the collector's clock. `classify` applies the R6 rule. Task order and load ranking belong to fleet view.

**`axstack host check [--require <tool>]... [--json]` (T7, packaged at `skills/axstack/scripts/host-check.js` and routed as a subcommand).** A read-only local preflight, so that agents stop asking Axat what the host can answer. Every fact is `pass`, `fail` or `unknown`. Exit 0 when nothing fails, 2 when any required fact fails, 1 for bad arguments.

| Fact group | Source | Never reported |
|---|---|---|
| Tools | `PATH` lookup for a baseline (`bun`, `git`, `gh`, `axstack`) plus each `--require` | — |
| Identity and auth | `gh api user` login, `gh auth status`, `sudo -Nnv` (reports `unknown` where `-N` is unsupported, because a plain `sudo -n true` can refresh cached credentials) | Tokens and passwords |
| Env files | Key names in `~/*.env` | Values |
| MCP servers | Server names in the harness config files | Commands, arguments and env values |
| Limits and revision | `ulimit -n`, `ulimit -u`, installed `axstack --version` and the T3 version | — |
| Checkouts | Whether each T3 project checkout's `HEAD` equals its upstream ref, read from ref files without running git | File contents |
| T3 settings | `autoPull` and hidden models, read from T3 settings when readable, otherwise `unknown` | — |
| Timers | `systemctl --user list-timers` entries named `axstack-*` | — |
| Capability | The T3 `PROBE` facts (display, Ardia, kvm, gpu, ac) and the local card's `denies` | — |

The agent's own runtime mode, such as full access, is a T3 thread property, so the check reports it as `unknown` and points to the thread settings. Each host card body carries the line "Run `axstack host check --json` before asking Axat about host facts, because the local preflight can answer them directly."

**`axstack fleet view [--task <class>] [--host <h>] [--json]`.** Owned by the fan-out driver. It joins `fleet.json`, `fleet-routing.json` routes, the cards and one probe per host. Per host it returns `{declared, observed, context.commit, tasks[class]: {state, reason}}`. It dispatches nothing and grants nothing. Card `denies` overrides `fleet-routing.json` `taskOrders`.

## Verified facts (2026-12-18)

| Fact | Evidence |
|---|---|
| All 12 sources identical on five hosts | Per-file sha256 over SSH |
| `gh`-backed reads of a private repo work on all five | `git -c credential.helper='!gh auth git-credential' ls-remote` returned `4fa80c11` everywhere. Plain git fails on iobook and iosatellite |
| iobox has no `/dev/kvm` | `ls /dev/kvm` failed. The fleet-routing.json evidence (2026-10-30) is stale |
| `fleet-routing.json` lists axat-vps in `taskOrders.playwright` | Conflicts with Axat's exclusion, so card `denies` wins. Flagged to the Haoshoku driver |
| Ardia CLI on io has `call` and `methods` | `ardia --help` |
| In-place git checkout passes the writer walk but keeps 0644 | `src/context-files.js:42` plus a judge's fixture run |

## Risks and rollback

| Risk | Mitigation |
|---|---|
| A bad commit reaches every host | Preview first. Apply binds the resolved commit. Roll back with `sync --apply --revision <previousCommit>` |
| Crash mid-apply | One journal before any mutation. A transaction is committed only when every entry equals its after image. `recover --apply` rolls back by state |
| Agent trusts a declared `accepts` | Rendered lines say "declared, confirm with fleet view". Placement fails closed on unknown |
| Locked keyring blocks `gh` over SSH | Doctor reads `unknown`; no write happens |
| Private repo leak | Branch protection is unavailable on the free plan (403). Axat stays sole collaborator; changes are reviewed in PRs |
| Secret reaches the state repo | Two-tier fail-closed scan of staged bytes, plus name exclusions. If one slips through, rotate the secret first, then rewrite the branch with Axat's consent |
| Work-derived content on personal GitHub | Axat accepted this trade-off over restic on 2026-12-18. The repo stays private, and push holds if its visibility is not `private` |

## Decisions (approved 2026-12-18)

1. **D1**: create a private `axatbhardwaj/axstack-context`.
2. **D2**: an AGENTS.md Interfaces exception for `gh` reads of that repo. T6 extends it to git fetch and push of the private `axstack-state` through the gh credential helper.
3. **D3**: browser tests go to hosts where Ardia is observed ready, iosatellite first. All other tests stay on io.
4. **D4**: Teams reads stay `unknown` (a gap) until the Work container is reachable.
5. **D5**: drift checks run on demand only, with no timer.
6. **T6 repo (driver decision)**: a separate private `axstack-state`, for the reasons in Decision.
7. **Approved identities (R12)**: `axatbhardwaj/axstack-context` id `1501341371` and `axatbhardwaj/axstack-state` id `1501341426`, owner id `85934401`. Both were verified private and not forks via `gh api` on 2026-12-18.
9. **Host preflight (orchestrator routing, Axat-authorised, 2026-12-18)**: research fix #8 becomes T7. Once the host cards land, `core.md` lines 8 to 10 ("tests on io only" and "Ardia CLI on io only") move into the host cards. That saves 288 bytes of always-loaded context. The lines are not deleted before the cards exist.
8. **Council recovery (driver decision, 2026-12-18)**: after three security review rounds, a recovery Council chose one journal with rollback-only recovery, ID-pinned repositories and a two-tier scan. Detailed lists moved to the ticket tests.
