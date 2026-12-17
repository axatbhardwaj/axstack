# Context single source of truth, host cards and state backup · r4

Status: **approved r1 by Axat 2026-12-18 with all recommended decisions (D1 to D5)**. r2 adds T6 state backup at Axat's request; its repo choice is a driver decision recorded below. r3 and r4 apply independent review rounds 1 and 2 (rollback, crash recovery, repository binding, doctor states, placement evidence, T6 selection per Axat's 2026-12-18 confirmation).
Base: `origin/main` 8d2574946. Ticket map: [context-sot-host-routing-tasks.md](../plans/context-sot-host-routing-tasks.md).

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
  accDescr: A private context repository feeds context sync on each host. Sync writes the local profile and the Context writer renders harness files for agents. Host cards and a read-time probe feed the fleet view. State backup pushes scanned text artifacts to a separate private state repository.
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

| Sync | When | Then |
|---|---|---|
| S1 | Source `apply` writes new sources | Render `install` runs under the same writer lock, in one command |
| S2 | Render `install` runs | Host card `local` adds **This host**; `index` adds one line per host, marked "declared, confirm with fleet view" |
| S3 | Placement `classify` runs | Card `denies` first, then each required observation, then the existing axnet-load ranking |
| S4 | `doctor` runs | Source `drift` against the canonical commit, plus Render status and the card being present |
| S5 | State backup `push` is requested | `select` then `scan`; any hit or a snapshot-budget breach holds before a commit exists |

```axstack-matrix
{"version":1,"split":"context-routing","parent":null,"claim":"ordered","columns":["source-sync","host-card","observation","placement","state-backup"],"rows":[
  {"fr":"R1-canonical","dp":"source-sync","cells":{"source-sync":"X","host-card":"0","observation":"0","placement":"0","state-backup":"0"}},
  {"fr":"R3-host-routing","dp":"host-card","cells":{"source-sync":"X","host-card":"X","observation":"0","placement":"0","state-backup":"0"}},
  {"fr":"R5-observed","dp":"observation","cells":{"source-sync":"0","host-card":"0","observation":"X","placement":"0","state-backup":"0"}},
  {"fr":"R6-placement","dp":"placement","cells":{"source-sync":"0","host-card":"X","observation":"X","placement":"X","state-backup":"0"}},
  {"fr":"R9-state-backup","dp":"state-backup","cells":{"source-sync":"0","host-card":"0","observation":"0","placement":"0","state-backup":"X"}}
],"evidence":"Sync delivers hosts/*.md (fixed layout) so it affects host routing. Placement consumes parsed cards and observations through the data contracts below. Observations never read sources or cards. Placement writes nothing back. State backup reads only ~/.local/state/axstack and writes only the separate state repo; it excludes the context writer state. No cycle."}
```

**Matrix check (manual; no shipped helper).** Edges: source-sync → host routing, host-card → placement, observation → placement. State backup has no off-diagonal mark. Acyclic, so the design is **ordered** and the claim matches. T1, T3 and T6 can start against the fixed layout and contracts.

## Requirements

| ID | Requirement | Acceptance |
|---|---|---|
| R1 | One canonical private, versioned source. One command per host previews, then applies | `sync` preview writes nothing; `sync --apply` writes sources at 0600 and renders. A repeat apply writes nothing |
| R2 | Each host reports drift against the canonical commit, without a daemon | doctor returns one source state from the table in Interfaces, with exit 0 only for `current` or `unmanaged`. All five hosts identically behind still read `behind` |
| R3 | The host card is the only host-specific source, and its routing reaches local agents | The rendered block holds **This host** from `hosts/<hostname>.md`. A missing card renders `This host: unknown` and doctor exits 2 |
| R4 | Every host holds every card offline | With the network unavailable, the fleet index renders exactly one line per card in `hosts/`, in host order, marked declared |
| R5 | Observations are read-time `{value, state, observedAt}` | Stale (>60 s), future, failed or mismatched identity reads `unknown`. Never written to disk or rendered |
| R6 | Placement fails closed | Precedence: unknown task → error; no card → `unknown`; `denies` → `excluded`; task not in `accepts` → `excluded`; missing, stale, future or other-host observation → `unknown`; a required fact observed `false` → `excluded`; a required fact missing or malformed → `unknown`; else `eligible`. axat-vps is excluded for browser and Teams even with Ardia observed |
| R7 | Policy text routes by capability | `core.md`, `fleet.md` and `ui.md` replace "io only" for browser tests. On all four rendered harness files, non-browser tests stay on io, the VOA browser sweep stays on io, and axat-vps is never used for browser tests or Teams reads |
| R8 | The writer's safety model holds | One writer lock shared by sync and render, 0600/0700, 24,000 B cap, preview default. Rollback is `sync --apply --revision <previousCommit>` alone, which re-renders. An end-to-end test of good → bad → rollback ends with good sources and good outputs |
| R9 | On-demand private backup of Axstack state text | `state backup` preview writes nothing. `--apply` commits to `host/<hostname>` in the private state repo. A repeat with no change makes no commit. Holds if the repo is not private or its visibility is unknown |
| R10 | All text state, minus secrets, settings copies, binaries, bundles and caches, within a size budget | Selects any UTF-8 text file without NUL bytes, regardless of topic, because Axat accepted work-derived content on 2026-12-18. Excludes binaries, archives and bundles, caches, writer backups, and settings, credential and instruction copies by name. Each exclusion is tested on its own in an otherwise eligible directory. A file above 1 MiB is skipped and listed in the result. A snapshot above 100 MiB holds and lists the largest paths. On axat-vps today this is about 21.6 MB |
| R11 | No credentials are ever committed | A built-in secret scan runs on the exact staged bytes before every commit, including structured credential fields in JSON, YAML, TOML and env files. Any hit holds the whole commit and reports path, line and rule, never the value |
| R12 | Network operations are bound to the approved private repositories | Identity is derived, never configured: `<login>/axstack-context` and `<login>/axstack-state`, where `<login>` is `gh api user`. Before every read or push, `gh api repos/<derived>` must return exactly that `full_name`, the same owner login, `private: true` and `fork: false`. Git uses a URL built from the verified name with global and system git config disabled, and visibility is rechecked immediately before push. Fixtures cover another private repository whose metadata matches its own name, a fork, a visibility flip before push and an `insteadOf` rewrite; the push must land in the verified destination |

## Interfaces

**Source layout** (private repo, allowlist; anything else holds the whole tree). Names are single path components matching `^[a-z0-9][a-z0-9-]{0,62}\.md$`, and a card's `host` equals its file stem:

```text
core.md  legacy.md  modules/<name>.md  hosts/<host>.md
```

**`axstack context sync [--revision <sha>] [--apply] [--json]`**

| Step | Behaviour |
|---|---|
| Resolve | Derive the repo per R12 and verify it, because only that repository was approved. Resolve `main` once to a commit via `gh api` with a 10 s timeout, or use `--revision` |
| Fetch | Fetch the complete tree and its blobs at that commit into memory. Validate every file before any write: links, non-regular entries, unknown paths, invalid names, invalid front matter or cards, and Axstack markers hold the whole sync |
| Preview | Diff against the local profile and run the existing render preview on the fetched bytes. Exit 0 preview, 2 hold |
| Apply | Take the writer lock once, because sync and render must not interleave. The lock directory holds `owner.json` `{pid, bootId, startedAt}`. Hold if a managed local source matches neither its last applied digest nor the target, because that is an unrecorded edit. Write the source pending record `source.json` `{version, state: "pending", target, previous, files: {path: {from, to}}}` before mutating, because recovery needs the target. Write sources at 0600, setting the mode even for identical bytes. Remove managed sources absent from the target, and hold on unmanaged extra files, because they may be someone's work. Render with the existing output transaction (its `writer/pending.json`), then mark the source record `applied` and release the lock |
| Recover | `axstack context recover [--apply]` replaces manual lock removal, because deleting the lock directory loses the output pending record. It proceeds only when `owner.json` names a process that is not alive on the same boot. It reads both pending records and validates every source against its `from` or `to` digest and every harness output against its before or after snapshot in `backups/`. If all match, apply completes the transaction forward: remaining outputs, then the manifest, then the source record, then lock removal. Any other state holds and lists the paths. Fault-injection fixtures crash after each harness replacement and before manifest publication |
| Adopt | With no record, `sync --apply --revision <seed>` adopts only when every local source equals the seed byte for byte, because anything else is a local edit. Modes are then fixed to 0600. Otherwise it holds with the differing paths. The seed is `axstack-context` commit `4e17d025`, made from the identical five-host bytes. A later `sync --apply` moves to the policy commit |

**`axstack context doctor`** gains `source: {commit, canonical, state}` and `hostCard`. `--offline` skips the single remote resolve. The first matching row wins:

| Source state | When | Exit |
|---|---|---|
| `interrupted` | The writer lock or a pending record exists | 2 |
| `locally-modified` | A managed source matches no applied digest | 2 |
| `pending-render` | Sources match the applied commit but an output is not `current` | 2 |
| `unmanaged` | No source record yet, before first adoption | 0 |
| `unknown` | The canonical commit cannot be resolved | 2 |
| `behind` | Applied commit differs from canonical | 2 |
| `current` | Applied commit equals canonical and outputs are current | 0 |

| `hostCard` | When | Exit |
|---|---|---|
| `absent` | No `hosts/` directory, before seeding | 0 |
| `missing` | `hosts/` exists but has no card for this host | 2 |
| `present` | The local card exists and validates | 0 |

**`axstack context restore`** keeps its current meaning: it undoes the last single apply. It is never combined with a revision rollback, because a sync replaces its restore point.

**Host card** `hosts/<host>.md`. Front matter is a closed set; the vocabulary is `browser-test`, `teams-read`, `android-emulator`, `heavy-cpu`, `gpu`, `unattended`.

```markdown
---
host: iosatellite
role: worker
summary: lid-closed laptop on AC, 8 CPU, 15 GB
accepts: browser-test, android-emulator
denies: teams-read, heavy-cpu
---
- Verify lid, AC, SSH and T3 before unattended use. No credentials or timers.
```

`hosts/axat-vps.md` carries `denies: browser-test, teams-read`. `hosts/io.md` notes that Teams sits in the Work container and that sign-in is Axat-only.

**`axstack state backup [--apply] [--json]`** (T6)

| Step | Behaviour |
|---|---|
| Select | Walk `~/.local/state/axstack` without following links. Keep every regular UTF-8 text file without NUL bytes; anything unreadable as text is excluded and counted, so nothing is committed unscanned |
| Exclude | Archives and bundles (`.tar .gz .tgz .zst .xz .bz2 .zip .7z .bundle .jar .whl .deb .rpm .AppImage .iso .dmg`), because they are not text evidence. Caches (`node_modules`, `.git` and trees containing it, `.cache`, `__pycache__`, `.venv`, `target`, `dist`), because they are reproducible. Writer backups (`backups/`, `context/`, `before-*/`, `orig/`), because they copy settings. Names are matched after stripping backup suffixes (`.orig .bak .old .backup .save .prev .tmp ~` and numeric or dated suffixes), case-insensitively: `claude.md`, `agents.md`, `gemini.md`, anything containing `settings`, `credential`, `secret`, `token`, `netrc` or `.env`, plus `config.toml`, `auth*.json`, `*.pem` and `*.key`. JSON whose top-level object has two or more of `permissions`, `env`, `hooks`, `mcpServers`, `apiKeyHelper`, `enabledPlugins`, `statusLine` or `model_providers` is a settings export and is excluded |
| Budget | Skip and list any file above 1 MiB. Hold when the snapshot exceeds 100 MiB |
| Scan | Built-in rules, no dependencies: GitHub, OpenAI, Anthropic, Google, AWS, Slack and npm token shapes, PEM private keys, JWTs, `op://` and `Authorization:` headers. Structured fields in JSON, YAML, TOML or env syntax are matched by key after lowercasing and removing `_`, `-` and `.`: a key containing `password`, `passwd`, `secret` or `privatekey` holds on any non-empty value; a key containing `token`, `apikey`, `accesskey`, `clientsecret`, `cookie`, `session` or `auth` holds on a value of 8 or more characters. Any hit holds, because a missed secret cannot be recalled from Git history |
| Push | Verify the repo per R12. Use an owned 0700 temp directory. `git ls-remote --exit-code` on `host/<hostname>`: exit 2 means the branch is absent, so start an orphan history; any other failure holds. Otherwise fetch it with depth 1. Mirror the selection, scan the staged bytes, commit, recheck visibility, then push without force. A rejected push, such as a concurrent branch creation, holds. Remove the temp directory afterwards |

The context sources are already in `axstack-context`, so T6 never copies `~/.config/axstack/context`.

**Capability contract** (`src/host-capabilities.js`, pure, no I/O):
- `PROBE`: one read-only POSIX command printing `hostname` first, then using `pgrep -x ardia`, the absolute Ardia CLI path, the Wayland socket, `/dev/kvm`, `/dev/nvidiactl`, lid and AC state, `nproc` and `/proc/meminfo`.
- `parseObservation(text, receivedAtMs)` returns the facts.
- `classify({card, observation, routes, task, nowMs})` returns a placement state and a reason.

| Task | Required observed facts (missing or malformed means unknown, observed `false` excludes) | Task order |
|---|---|---|
| browser-test | Ardia running, CLI present, display | iosatellite, iobox, io, iobook |
| teams-read | `ardia.cli`, `display` and `container-access`. Container access is **unobservable today**, so the best result is `unknown`; an observed `false` prerequisite still excludes | io, iobook |
| android-emulator | `/dev/kvm` | iobox, iosatellite, io |
| heavy-cpu | `cpus` and `mem.available.kib` | existing axnet-load ranking |
| gpu | `gpu` (`/dev/nvidiactl` present) | existing axnet-load ranking |
| unattended | `ac` (true when on mains or when the host has no battery) | existing axnet-load ranking |

**`axstack fleet view [--task <class>] [--host <h>] [--json]`**: owned by the fan-out driver (HOLD for sequencing). It joins `fleet.json`, `fleet-routing.json` routes, cards and one probe per host, with collector-side timestamps. Per host it returns `{declared, observed, context.commit, tasks[class]: {state, reason}}`. It dispatches nothing and grants nothing. Card `denies` overrides `fleet-routing.json` `taskOrders`.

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
| A bad commit reaches every host | Preview first. Apply binds the resolved commit. Roll back with `sync --apply --revision <previousCommit>` alone, which re-renders the good revision. Do not run `context restore` after it |
| Crash mid-apply | The pending record names the target and both digests per file. Doctor reports `interrupted`, and a guarded resume completes or holds |
| Agent trusts a declared `accepts` | Rendered lines say "declared, confirm with fleet view". Placement fails closed on unknown |
| Locked keyring blocks `gh` over SSH | Doctor reads `unknown`; no write happens |
| Private repo leak | Branch protection is unavailable on the free plan (403). Axat stays sole collaborator; changes are reviewed in PRs |
| Secret reaches the state repo | Fail-closed scan of staged bytes, including structured credential fields, plus settings and credential name exclusions. If one slips through, rotate the secret first, then rewrite the branch with Axat's consent |
| Work-derived content on personal GitHub | Axat accepted this trade-off over restic on 2026-12-18. The repo stays private, and push holds if its visibility is not `private` |

## Decisions (approved 2026-12-18)

1. **D1**: create a private `axatbhardwaj/axstack-context`.
2. **D2**: an AGENTS.md Interfaces exception for `gh` reads of that repo. T6 extends it to git fetch and push of the private `axstack-state` through the gh credential helper. Both identities are derived per R12, so no config file can redirect them.
3. **D3**: browser tests go to hosts where Ardia is observed ready, iosatellite first. All other tests stay on io.
4. **D4**: Teams reads stay `unknown` (a gap) until the Work container is reachable.
5. **D5**: drift checks run on demand only, with no timer.
6. **T6 repo (driver decision)**: a separate private `axstack-state`, for the reasons in Decision.
