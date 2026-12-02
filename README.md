# Axstack

Engineering workflows for AI agents, from a first question to a reviewed PR.

```text
align → spec → tickets → implement → review → watch
```

Axstack gives your current T3 thread a way to scope work, build it with tests, and
review the exact result. T3 Code provides worktrees, agent threads, and visible
coordination. You can start at the phase you need.

## Why Axstack

| Failure mode | How Axstack responds |
| --- | --- |
| Wrong thing built | Align rounds clarify the request; every brainstorm runs a light arena across configured families. Use judges only for Rung 2 hard-to-reverse choices. |
| Nobody really reviewed it | Strict TDD checks behavior first; mixed authored review is cross-provider, and the first mixed peer review pairs Sol high with Opus medium in isolated sessions at the exact revision. Peer follow-ups use one reviewer. |
| Design rot | The design lens sketches boundaries before a build; Improve surfaces evidenced changes later. |
| Agents left a mess | T3 makes delegation visible, one writer owns each isolated candidate, cleanup stays bounded, and watched own PRs merge under guarded rules. |

## Prerequisites

Axstack supports only Linux hosts. You need Bun >=1.3.14, Git, the GitHub
CLI (`gh`), and T3 Code stable `0.1.0` or newer
on PATH. Nightly and other prerelease builds are unsupported. The providers
selected by your preset must be available inside T3.

Choose one explicit preset (each lists all role IDs for its routes): [mixed](profiles/presets/mixed.json)
(recommended), [codex-only](profiles/presets/codex-only.json), or
[claude-only](profiles/presets/claude-only.json). Mixed supports cross-provider
implementation review; single-provider presets have workflow limits and are
not automatic cross-class or cross-provider fallbacks when a model is unavailable. See
[workflow and routing details](docs/workflows.md).

## Quick start

Install the CLI and skills, then check your host. This example targets Codex:

```sh
bun add --global axstack
export PATH="$HOME/.bun/bin:$PATH"
axstack install --harness codex --preset mixed --yes
axstack check --harness codex
```

Reload the harness's skills in T3 after installation. A green check verifies
local capabilities and installed files; it does not prove live provider readiness,
schedule activation or mobile delivery. See [installation](docs/installation.md)
for other harnesses, custom paths, upgrades, conflicts and uninstalling.

### First task

Open your repository as a T3 project and start a driver thread.
Codex invokes skills with `$skill`, and Claude uses `/skill`.
For a small repair, send this request (replace `$` with `/` in Claude):

```text
$axstack-implement Fix the empty-state message in the existing list view within one PR, preserve list behavior, and verify the displayed result.
```

Small, bounded changes can begin with your request or an existing issue;
substantial work needs an approved spec and matching tickets before
implementation. Research, explanation, and peer review can start directly.
The driver returns a candidate revision, test evidence and unverified boundaries.
You make decisions at holds and substantial-spec approval.
Follow [getting started](docs/getting-started.md) for the full first-task journey
and [guides](docs/guides.md) for features, reviews, watches, debugging and releases.

## What you can do (22 skills)

| Layer | Skill | What it does |
| --- | --- | --- |
| Plan | [axstack-align](skills/axstack-align/SKILL.md) | Settle scope through questions, a design lens sketch, and inline brainstorm validation. |
| Plan | [axstack-brainstorm](skills/axstack-brainstorm/SKILL.md) | Validate an approach with independent candidates; judges for hard choices. |
| Plan | [axstack-spec](skills/axstack-spec/SKILL.md) | Write and approve an observable specification. |
| Plan | [axstack-tickets](skills/axstack-tickets/SKILL.md) | Break approved scope into executable tasks. |
| Build | [axstack-implement](skills/axstack-implement/SKILL.md) | Build with strict TDD and an author → review → repair loop. |
| Build | [axstack-debug](skills/axstack-debug/SKILL.md) | Diagnose a bug with a failing check and hand off a bounded repair. |
| Build | [axstack-test-fixing](skills/axstack-test-fixing/SKILL.md) | Repair existing failing, flaky, or weak tests and preserve their regression coverage. |
| Build | [axstack-perf](skills/axstack-perf/SKILL.md) | Route measured performance work to Debug, Improve, or Implement. |
| Verify | [axstack-review](skills/axstack-review/SKILL.md) | Review a PR or bounded codebase at an exact revision. |
| Verify | [axstack-verify](skills/axstack-verify/SKILL.md) | Create, prove and maintain a repository verification skill. |
| Verify | [axstack-improve](skills/axstack-improve/SKILL.md) | Find evidenced codebase improvements without editing code. |
| Verify | [axstack-audit](skills/axstack-audit/SKILL.md) | Measure a run's outcomes and evidence gaps. |
| Verify | [axstack-correct](skills/axstack-correct/SKILL.md) | Report repeated mistakes and propose stronger checks when invoked by the user. |
| Operate | [axstack-watch](skills/axstack-watch/SKILL.md) | Observe or maintain an existing PR within its authority. |
| Operate | [axstack-cleanup](skills/axstack-cleanup/SKILL.md) | Retire eligible completed agent resources. |
| Operate | [axstack-publish](skills/axstack-publish/SKILL.md) | Publish one checked Explain article in the explicitly authorized private or public mode. |
| Understand | [axstack-research](skills/axstack-research/SKILL.md) | Answer one bounded question with sources. |
| Understand | [axstack-scout](skills/axstack-scout/SKILL.md) | Gather codebase evidence for an agent across several areas. |
| Understand | [axstack-explain](skills/axstack-explain/SKILL.md) | Explain a system and separate known behavior from gaps. |
| Understand | [axstack-anatomy](skills/axstack-anatomy/SKILL.md) | Build an isometric physical-object figure with the vendored anatomy kit. |
| Understand | [axstack-work-chat](skills/axstack-work-chat/SKILL.md) | Read Slack or Teams channels, threads, messages or transcripts on request. For a requested post, Sol checks the draft and the user sees it before sending. |

Diagram-led explanations default to prose and native Mermaid fences in chat.
Non-diagram layouts default to checked inline T3 pages.
Use Anatomy only on an explicit isometric or physical-object figure request.
Every Explain visual is authored and independently reviewed; plain prose stays proportional.
[Architecture diagrams](skills/axstack-explain/references/architecture-diagram.md) add scout grounding,
conditional research, specialist authorship and review by a different provider than the actual author.

## How work stays controlled

- The current T3 thread drives scope, coordination, and publication. Delegation uses
  visible T3 orchestration via the `t3-code` MCP; harness-native subagent
  tools are forbidden. Separate worktrees keep one writer on each candidate. Useful isolated packages
  can feed one PR with one integration writer; dispatch independent ready work
  before waiting under [Parallel-first delivery](skills/axstack/references/parallel-first.md).
  See the [T3 runtime boundary](skills/axstack/references/t3-runtime.md).
- For parallel streams, a Tier-0 Coordinator runs on `antigravity`
  with `gemini-4-neon` high or on `claudeAgent` with `claude-opus-5-5` high.
  The Coordinator never runs `claude-opus-5-5` on `antigravity`. On an explicit
  user grant it launches one Tier-1 Stream Driver per stream; Stream Drivers bind
  `claudeAgent` with `claude-opus-5-5` at high or medium and delegate Tier-2
  workers, which report through native task handback. The Coordinator and its
  Stream Drivers exchange queued `AXSTACK-MSG v1` messages that carry data only.
  Tier-2 workers never send `AXSTACK-MSG v1`. See
  [Coordinator tiers](docs/concepts.md#coordinator-tiers).
- Peer PRs receive two independent reviews on the first review and one reviewer
  on follow-ups. Authored changes receive a reviewer
  selected from the author's configured pairing. Reviews bind to exact revisions.
  Cross-provider independence compares model families, so Claude on Antigravity
  stays the Claude family.
- Agents keep accepted decisions and evidence for resume. Missing authority,
  unavailable models, and serious risks surface as holds. For own PRs, automatic
  merge is the default under the
  [watch predicate](skills/axstack-watch/SKILL.md#5-state-readiness-precisely).

## Optional PR automation

Manual review works without a schedule.
Every verified own-PR publication arms or joins the driver's chat-run watch,
subject to explicit stop-after-publication or observation requests.
See [Host operations](docs/host-operations.md#chat-run-watch-activation) for wake activation and cadence.
See [Chat-run PR watch](docs/workflows.md#chat-run-pr-watch) for the lifecycle and quiet cadence.

An optional native T3 review manager runs finite peer-review passes every 30 minutes
(`everyMs:1800000`); the review automation never merges for you. Installed guidance
does not prove live behavior. See [PR-manager setup and safety](docs/host-operations.md#optional-native-peer-review-automation).


## Automatic merge boundaries

Eligible own PRs use guarded automatic merge; see [merge boundaries, exclusions and accepted risks](docs/workflows.md#automatic-merge-boundaries).

## Some notes

- T3 Code is the only supported active runtime. T3 owns durable automation state
  for native workflows and schedules. The two opt-in systemd user timers
  run stateless host maintenance. See [Runtime preflight and schedules](docs/host-operations.md#runtime-preflight-and-schedules).
- The recorded owning watch thread merges eligible own PRs; excluded PRs use a merge card.
- This is an early project; expect the workflows to evolve.

## Documentation

| Page | Use it for |
| --- | --- |
| [Getting started](docs/getting-started.md) | Install, understand `check`, and run a first bounded task. |
| [Concepts](docs/concepts.md) | Driver threads, phases, roles, presets, holds, evidence and provider bindings. |
| [Guides](docs/guides.md) | Step-by-step journeys for features, fixes, reviews, watches, debugging and releases. |
| [Workflows](docs/workflows.md) | Routing, review policy, merge boundaries, exclusions and accepted risks. |
| [Installation](docs/installation.md) | CLI commands, harness paths, configuration, upgrades and troubleshooting. |
| [Host operations](docs/host-operations.md) | Configure your host, provider runtimes, remote access and automations. |
| [Skill writing](docs/skill-writing.md) | Contribute self-contained skills and contract tests. |

See [PR scope and sizing](skills/axstack/references/pr-shape.md) for candidate
shape and [Releases](https://github.com/axatbhardwaj/axstack/releases) for release history.

## Development

```sh
bun install --frozen-lockfile
bun run lint
bun run typecheck
git config core.hooksPath .husky
```

The hook is opt-in per clone via `git config core.hooksPath .husky` and requires
`bun install`. Without dev tools it prints a setup hint and skips the checks.
The hook runs lint and typecheck only. Biome formatting is optional for editors
or manual use; commits do not enforce formatting. TypeScript checks JavaScript
in `src/` and `bin/` without emitting files. All tooling is development-only and
is excluded from packed assets by `package.json.files`.
Regenerate `bun.lock` with the minimum Bun version in `package.json.engines`
(currently 1.3.14); newer Bun versions can write an incompatible lockfile format.

## License

[MIT](LICENSE) © 2026 Axat Bhardwaj.

The [opt-in saved New-chat default script](skills/axstack/references/default-routing.md)
uses subscription capacity and preserves project overrides; its five-minute timer
is never enabled by installation. Role-labelled title instructions need T3 >=0.1.3.
