# Concepts

Axstack provides engineering instructions and evidence conventions. T3 Code
provides the active runtime. Start with [getting started](getting-started.md);
use [guides](guides.md) to choose a journey and [workflows](workflows.md) for policy.

## Driver thread

Your current T3 conversation is the driver. It owns scope, coordination,
integration coordination and forge actions. Workers return evidence to it; one author writes
each candidate in an isolated worktree. A different idle thread does not inherit
ownership. Independent isolated packages can feed one PR with a sole integration
writer; the driver dispatches useful ready work before waiting under
[Parallel-first delivery](../skills/axstack/references/parallel-first.md).
Explicit transfer requires a recorded recipient acceptance.
In the Align, Spec, Tickets, Implement, Review, Debug, Improve, Watch, Audit and Perf phases, the driver follows the [OODA loop](../skills/axstack/references/ooda.md) at each step.

## Phases

The delivery path is Align → Spec → Tickets → Implement → Review → Watch.
Align settles what to build; Spec records an approved baseline; Tickets makes
that baseline executable. Implement builds and repairs; Review assesses an exact
revision; Watch reconciles PR state. You can enter directly for research,
explanation, peer review or a bounded codebase review.

## Small and substantial work

A small, clear one-PR change starts from your request or selected issue. The
driver snapshots its acceptance checks and exclusions as a small-change intent.
Substantial work needs an approved spec and matching ticket map before a build.
An unsettled material design question goes through Align. Ordinary sequential
test and implementation steps do not turn a small change into substantial work.

## Roles and presets

A role is a named responsibility such as author, reviewer or adviser. A preset
assigns those roles to provider, model class, effort and permission intent.
Choose `mixed`, `codex-only` or `claude-only` explicitly at installation.
The installer writes the selected preset and complete role table to
`<skills-dir>/axstack/roles.json`. The driver snapshots it for a new run, resolves
exact models from saved T3 capabilities, and reuses the snapshot on resume.
The running conversation supplies the current driver's model; presets have no
current-chat driver role. Only `mixed` adds the Stream Driver roles that
[Coordinator tiers](#coordinator-tiers) use.

See [Role presets](workflows.md#role-presets) for the role table. Installing a
preset does not demonstrate that its providers can authenticate or execute.

## Holds

A hold stops affected work when authority, scope, provider availability or
required evidence is missing. A serious risk stops the dependent dangerous
action. The driver records the reason and resume condition. Waiting, silence or
a tool's acceptance response does not prove completion.

## Run record

A substantive or resumable run has a private `progress.md` beneath the absolute
Git common directory. The driver alone writes its decisions, owners, exact
revisions and evidence pointers. It is a derived record: T3 state, Git, forge
state and approved scope remain authoritative. Credentials and private prompts
do not belong in it.

## T3 runtime boundary

Delegation uses the `t3-code` MCP. Use async `delegate_task` for every delegated role, including authors with
`isolation:"worktree"` in their own SHA-pinned worktrees.
Every other top-level launch, including an author fallback, requires an explicit user request.
Top-level drivers use `t3_thread_launch` only after an explicit user request.
Preserve existing accepted authorization within its exact scope.
Use `t3_thread_launch` as a rare author fallback only when worktree isolation
is unavailable and after an explicit user request, and record each use in the
run record. Configuration read-back,
run receipts and revision-bound completion are separate from capability
discovery. Read the [runtime contract](../skills/axstack/references/t3-runtime.md)
immediately before dispatch, receipt consumption or recovery.

## Coordinator tiers

An optional three-tier shape runs parallel streams; single-driver runs stay unchanged.
The Tier-0 Coordinator binds `antigravity` with `gemini-4-neon` at `high`, or
`claudeAgent` with `claude-opus-5-5` at `high`.
The Coordinator never runs `claude-opus-5-5` on `antigravity`.
It coordinates and triages only: it runs no authors, reviewers or watches.
Only on an explicit user grant, a Coordinator uses `t3_thread_launch` for one
Stream Driver per stream or its rotation successor, on its host or a linked worker;
it never launches one spontaneously. A standing backlog grant names one backlog
and covers one fresh Stream Driver per spec in it. Each Stream Driver keeps one
immutable spec. The Coordinator orchestrates Driver rotation, and rotates itself
only on an explicit user request; see
[Stream rotation](../skills/axstack/references/t3-runtime.md#stream-rotation).
Tier-1 Stream Drivers bind `claudeAgent` with `claude-opus-5-5` at high or medium.
Each owns its stream's PR, branch, worktree, watch and run record.
Tier-2 workers, reviewers and advisers start through `delegate_task`.
Tier-2 workers never launch a Driver.

The Coordinator and its Stream Drivers, plus verified sibling Drivers where the
protocol allows, exchange queued `AXSTACK-MSG v1` messages that carry data only;
a message never grants authority, launches work or mutates state.
Tier-2 workers never send `AXSTACK-MSG v1`; they report back through native task handback.

The Coordinator acquires the stream's scope claim with `scope-claim` before
launching its Stream Driver, and binds it before sending proceed.
The Stream Driver checks the bound claim and expands it before any write, child or PR.
Each author then runs the two-turn author fence: first, the author proves its
checkout in a read-only turn without writes.
The Driver enrolls that checkout, then authorizes and binds the write turn.
Finally, the author checks its own run and scope before editing.
While a stream is unsettled, the Coordinator keeps one 60-minute backstop
schedule that checks only for orphaned Drivers; queued handbacks remain the
primary wake, and an orphan becomes a user hold without relaunch.

## Provider bindings

Claude binds to T3 instance `claudeAgent`, apart from the four Wave 2 Antigravity
Claude seats below; Codex binds to `codex`.
Neon binds to `antigravity` with the plain `gemini-4-neon` model and an explicit
`thought_level` of `medium` or `high`; no other Google model is eligible.
Cross-provider independence compares model families: a Claude model is the
Claude family on `claudeAgent` or `antigravity`.
A usage-limited instance holds the work without failover, except under the
gated Wave 2 quota rule below.
In released Wave 1 (v0.92.0), every Claude seat stays on `claudeAgent` and the production
quota-signature list is empty, so every quota failure holds without failover.
Wave 2 (v0.93.0) ships in this source, and its rollout applies only after live checks pass and iobox completes
Antigravity sign-in: the three mixed Research roles and the explainer then move to
Antigravity Claude, with one-hop failover to `claudeAgent` on recognized quota exhaustion only.
Wave 2 keeps the production quota-signature list (`QUOTA_SIGNATURES` in `dispatch-plan.js`)
empty, so automated failover stays dormant and every quota failure holds until a follow-up
code change adds a signature verified from a real quota readback ([#786](https://github.com/axatbhardwaj/axstack/issues/786)).
Auth, timeout and refusal failures still hold.
See [Provider bindings](../skills/axstack/references/t3-runtime.md#preflight-and-binding).
