# Context single source of truth, host cards and state backup · r2

Status: **approved r1 by Axat 2026-12-18 with all recommended decisions (D1 to D5)**. r2 adds T6 state backup at Axat's request; its repo choice is a driver decision recorded below.
Base: `origin/main` 8d2574946. Ticket map: [context-sot-host-routing-tasks.md](../plans/context-sot-host-routing-tasks.md).

**Outcome.** Axat edits the Context once, in one private repository, and each host converges with one previewed command.
Every host carries a declared **host card** for every host. Agents choose a host from live observations, never from assumptions.

**Example.** An agent on axat-vps needs a browser test. It runs `axstack fleet view --task browser-test --json`. Then:
- **axat-vps** is `excluded` because its card denies the class.
- **iosatellite** is `unknown` until a probe sees Ardia's CLI. After the Haoshoku rollout it becomes `eligible` and wins on task order.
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
| S5 | State backup `push` is requested | `select` then `scan`; any hit or budget breach holds before a commit exists |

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
| R2 | Each host reports drift against the canonical commit, without a daemon | doctor says `current`, `behind`, `locally-modified`, `pending-render` or `unknown`. All five hosts identically behind still read `behind` |
| R3 | The host card is the only host-specific source, and its routing reaches local agents | The rendered block holds **This host** from `hosts/<hostname>.md`. A missing card renders `This host: unknown` and doctor exits 2 |
| R4 | Every host holds every card offline | A fleet index renders one line per card, marked declared |
| R5 | Observations are read-time `{value, state, observedAt}` | Stale (>60 s), future, failed or mismatched identity reads `unknown`. Never written to disk or rendered |
| R6 | Placement fails closed | `denies` → `excluded`. A required fact false → `excluded`; unknown → `unknown`. axat-vps is excluded for browser and Teams even with Ardia observed |
| R7 | Policy text routes by capability | `fleet.md` and `ui.md` replace "io only" for browser tests. All other tests stay on io |
| R8 | The writer's safety model holds | Same lock, 0600/0700, 24,000 B cap, preview default. Sources roll back by `sync --apply --revision <previous>` and outputs by `context restore` |
| R9 | On-demand private backup of Axstack state text | `state backup` preview writes nothing. `--apply` commits to `host/<hostname>` in the private state repo. A repeat with no change makes no commit. Holds if the repo is not private or its visibility is unknown |
| R10 | Only text artifacts within a size budget | Allowlisted extensions only. Excludes writer backups, settings and instruction copies, archives, binaries and worktree caches. A file above 1 MiB is skipped and listed in the result. A snapshot above 100 MiB holds and lists the largest paths. Today io-scale state selects 1,422 files and 27.7 MiB, with four files skipped |
| R11 | No credentials are ever committed | A built-in secret scan runs on the exact staged bytes before every commit. Any hit holds the whole commit and reports path, line and rule, never the value |

## Interfaces

**Source layout** (private repo, allowlist; anything else holds):

```text
core.md  legacy.md  modules/<name>.md  hosts/<host>.md
```

**`axstack context sync [--revision <sha>] [--apply] [--json]`**

| Step | Behaviour |
|---|---|
| Resolve | Read the repo and ref from `~/.config/axstack/context-source.json` (0600). Resolve the ref once to a commit via `gh api`, with a 10 s timeout |
| Fetch | Fetch the tree and allowlisted blobs at that commit into memory. Reject links, non-regular entries, unknown paths, invalid front matter and Axstack markers |
| Preview | Diff against the local profile and run the existing render preview on the fetched bytes. Exit 0 preview, 2 hold |
| Apply | Take the writer lock. Hold if local sources match neither the last synced digests nor the target. Write sources at 0600, render, then record `~/.local/state/axstack/context/source.json` `{version, repo, commit, previousCommit, files}`. The v1 manifest is untouched |
| Adopt | On first run, adopt local bytes equal to canonical. Otherwise hold with the differing paths |

**`axstack context doctor`** gains `source: {commit, canonical, state}` and `hostCard: present|missing`. `--offline` skips the single remote resolve.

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
| Select | Walk `~/.local/state/axstack` without following links. Keep `.md .txt .json .jsonl .log .yaml .yml .csv .mmd .html` |
| Exclude | `backups/`, `context/`, `before-*/` and `orig/` trees; any tree holding `.git` or `node_modules`; copies of `CLAUDE.md`, `AGENTS.md`, `GEMINI.md`, `settings*.json`, `config.toml` and `*.bak*` |
| Budget | Skip and list any file above 1 MiB. Hold when the snapshot exceeds 100 MiB |
| Scan | Built-in rules, no dependencies: GitHub, OpenAI, Anthropic, Google, AWS, Slack and npm token shapes, PEM private keys, JWTs, `op://` and `password=`/`token=` assignments with long values. Any hit holds |
| Push | Check the repo is private via `gh api`. Use an owned 0700 temp directory, a depth-1 fetch of `host/<hostname>`, then one commit and a non-force push through the gh credential helper. Remove the temp directory afterwards |

The context sources are already in `axstack-context`, so T6 never copies `~/.config/axstack/context`.

**Capability contract** (`src/host-capabilities.js`, pure, no I/O):
- `PROBE`: one read-only POSIX command using `pgrep -x ardia`, the absolute Ardia CLI path, the Wayland socket, `/dev/kvm`, lid and AC state, `nproc` and `/proc/meminfo`.
- `parseObservation(text, receivedAtMs)` returns the facts.
- `classify({card, observation, routes, task, nowMs})` returns a placement state and a reason.

| Task | Required observed facts | Task order |
|---|---|---|
| browser-test | Ardia running, CLI present, display | iosatellite, iobox, io, iobook |
| teams-read | Ardia CLI plus container access, which is **unobservable today**, so the result is `unknown` | io, iobook |
| android-emulator | `/dev/kvm` | iobox, iosatellite, io |
| heavy-cpu | reachable | existing axnet-load ranking |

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
| A bad commit reaches every host | Preview first. Apply binds the resolved commit. Roll back with `sync --apply --revision <previousCommit>` and recover outputs with `context restore` |
| Agent trusts a declared `accepts` | Rendered lines say "declared, confirm with fleet view". Placement fails closed on unknown |
| Locked keyring blocks `gh` over SSH | Doctor reads `unknown`; no write happens |
| Private repo leak | Branch protection is unavailable on the free plan (403). Axat stays sole collaborator; changes are reviewed in PRs |
| Secret reaches the state repo | Fail-closed scan of staged bytes, an extension allowlist and settings-copy exclusions. If one slips through, rotate the secret first, then rewrite the branch with Axat's consent |
| Work-derived content on personal GitHub | Axat accepted this trade-off over restic on 2026-12-18. The repo stays private, and push holds if its visibility is not `private` |

## Decisions (approved 2026-12-18)

1. **D1**: create a private `axatbhardwaj/axstack-context`.
2. **D2**: an AGENTS.md Interfaces exception for `gh` reads of that repo. T6 extends it to git fetch and push of the private `axstack-state` through the gh credential helper.
3. **D3**: browser tests go to hosts where Ardia is observed ready, iosatellite first. All other tests stay on io.
4. **D4**: Teams reads stay `unknown` (a gap) until the Work container is reachable.
5. **D5**: drift checks run on demand only, with no timer.
6. **T6 repo (driver decision)**: a separate private `axstack-state`, for the reasons in Decision.
