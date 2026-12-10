# Axstack workflows

The current T3 thread drives execution. T3 Code is the only supported active
runtime and owns worktrees, threads, runs, delegated tasks, messaging, and
native schedules. T3 owns durable automation state for native workflows
and schedules. Workflow code can observe threads and forge state, add holds
and wake owners. Store values and `ask()` answers are data. Skip a wake only
when every fact passes. Failures and unknowns wake an agent. Workflow code
grants no authority.
Outside T3, Axstack adds no daemon, scheduler or runtime database beyond the
[two opt-in systemd timers](host-operations.md#runtime-preflight-and-schedules).
Axstack adds no programmatic escalation gate or decision interpreter.
Axstack owns workflow policy, role data, evidence, and the private derived run
record.

The bundled skills are self-contained. Retiring another skill does not claim
Axstack implements that skill's specialist capability.

## Routing and scope identity

The directly invoked phase loads the applicable shared references for routing,
lifecycle, T3 runtime boundaries, role/model/risk contracts, the run record,
and PR shape.

Follow
[Provider bindings](../skills/axstack/references/t3-runtime.md#preflight-and-binding)
immediately before dispatch.

Direct routes need no spec ceremony:

- [axstack-publish](../skills/axstack-publish/SKILL.md) publishes one Explain
  HTML article in one explicitly authorized private or public mode through the
  driver, after final-byte checks, independent review and live verification.
- [axstack-verify](../skills/axstack-verify/SKILL.md) routes verification-skill
  creation and maintenance through Implement.
  A single-behavior check uses an existing `verify-<app>` skill or UI verification
  delegation. Creation keeps Implement's scope identity requirements.
- [axstack-perf](../skills/axstack-perf/SKILL.md) routes performance work to
  Debug, Improve, or Implement through the shared performance loop.
- `axstack-research` answers one bounded source-backed question.
- `axstack-scout` gathers cited codebase evidence for broad or unfamiliar
  questions using independent, read-only seats.
- `axstack-correct` reports repeated mistakes and proposes stronger checks.
  Only the user invokes it.
- [axstack-anatomy](../skills/axstack-anatomy/SKILL.md) builds an isometric,
  physical-object, or anatomy-style figure with the vendored kit and Bun.
- `axstack-explain` separates implemented, intended, tested, live, and unknown
  behavior. Diagram-led explanations default to prose and native Mermaid
  fences in chat. Non-diagram layouts default to checked inline T3 pages.
  The driver authors ordinary inline HTML and chat Mermaid; `axstack-explainer`
  is optional for these and retains other visual authorship, including Anatomy.
  Every visual is independently reviewed by `axstack-explainer-review`;
  interactive pages receive a verifier pass.
  [Architecture and system-map diagrams](../skills/axstack-explain/references/architecture-diagram.md)
  require scout grounding, research when external facts are needed, delegated
  `axstack-explainer` authorship, and exact-byte review from a different provider
  than the actual author before the driver renders. Single-provider presets hold
  for a user routing choice; ordinary diagrams keep their existing path.
  Whole-work understanding and defense covers high-level flow, decisions,
  data/state, misbehaviour at trust boundaries and visible failure, with open
  evidence gaps. Narrow questions stay proportional.
  Explain uses [Mermaid](../skills/axstack-explain/references/mermaid.md) for
  diagrams and embeds checked, pre-rendered SVG in requested HTML artifacts.
  Use Anatomy only on an explicit isometric or physical-object figure request.
- `axstack-improve` returns a small ranked set of evidenced improvement
  candidates without editing code. Its test-audit lens marks every declaration
  in one owner boundary R/F/C/D, reports reviewed and eligible counts, and routes
  authorized, proven cleanup to Implement as structure-preserving work through
  independent review.
- Manual `axstack-review` can inspect existing code at an exact revision within
  a named scope. Both configured codebase reviewers inspect six lenses independently;
  the driver reports validated defects and risks, improvement opportunities,
  unverified leads, and `COMPLETE` or `INCOMPLETE` coverage. This report does
  not approve a PR or publish findings.
- `axstack-debug` builds a red loop, diagnoses to root cause, escalates hard
  bugs through adviser-directed investigator fan-out, and hands off a
  classified repair without landing a change.
- `axstack-cleanup` runs inline in the driver at
  [run checkpoints](../skills/axstack-cleanup/SKILL.md#run-checkpoints) to batch eligible
  cleanup, including reviewer worktree retirement, preserving and reading back evidence
  first with every existing per-resource guard, or against an explicitly bounded backlog. It dispatches no
  cleanup worker and preserves protected or uncertain resources.
- Peer review uses the linked issue, PR description, author comments and repository
  rules as context for code and design defects, not a contract. Accept the author's
  statement that a scope or design point was approved or decided elsewhere.
- Existing-PR maintenance uses one accepted maintenance snapshot.
- Ordinary resume reconciles existing ownership and launches no handoff.

Small, clear, bounded one-PR work uses its request or selected issue plus
explicit acceptance checks and exclusions as a snapshotted small-change intent.
Substantial work requires an approved spec and matching ticket map, including
multi-PR or stacked work. Unclear work is clarified, then classified. A deeper phase checks
the same identity before action; missing preparation names the gap and holds
only affected work.

## Spec prototypes and downstream use

In delivery runs continuing to Spec, Align may defer an open look, behaviour
or state-model question as `Open (prototype):`. Before the first draft adviser
round, Spec's [prototype step](../skills/axstack-spec/references/prototype.md)
uses one isolated author to build a throwaway UI variant or logic demo. Only
prototype authors use its completion exemption from red/green logs. User
verdicts become binding `Decisions` rows; the prototype illustrates those rows.

At the verdict the driver makes one create-only `prototype-axstack-<slug>`
push, outside candidate-publication diligence, review and PR rules because
the ref never merges. Prototype authors remain retained until capture or
abandonment. Guarded worktree removal keeps the local branch.

Tickets copy the prototype record into each affected task. Implement reads
the pinned SHA as reference only, never merging or cherry-picking the branch.
Copied code goes through strict TDD and ordinary cross-model review. Follow
the rows for details they do not capture; an unfetchable SHA makes the
reference unavailable without holding implementation. Brainstorm remains
report-only under its existing rules.

## Weekly test-audit activation

The packaged [weekly prompt](../skills/axstack/references/test-audit-weekly.md)
is repo-agnostic policy. No automation is created by this delivery; scheduling
starts later for each repository the user names.

1. Record the repository and test-path allowlist, a finite pass budget, and
   standing edit and PR-open authority. Zero deletions is normal; proven F
   repairs are eligible.
2. Configure that repository's dedicated T3 project and lane thread under the
   [T3 runtime boundary](../skills/axstack/references/t3-runtime.md). Set and
   read back its role binding. The weekly audit uses `schedule_task` with the
   packaged prompt, activation values, `bindToCurrentThread:false`, and a
   stable `clientRequestId`.
3. Missing authority holds activation. Each pass
   derives one boundary from test-audit PR history, skips open PRs, overlap with
   live T3 thread/run and worktree ownership, unsafe baselines or empty candidate sets,
   and opens at most one independently reviewed test-only PR per week through
   the driver. Workers never push; the owning watch thread applies the
   [watch predicate](../skills/axstack-watch/SKILL.md#5-state-readiness-precisely).

## Nightly PR-triage activation

Use the packaged [nightly prompt](../skills/axstack/references/pr-triage-nightly.md)
and [setup guidance](../skills/axstack/references/automations.md#nightly-pr-triage-setup).
Use [workflow activation](workflow-activation.md#nightly-pr-triage) to opt in
to `axstack-pr-triage` at 02:00 on the opt-in host. Record the host
timezone and repository binding, and confirm a single active triage schedule
for the set. The setup guidance describes the unbound native schedule fallback.
Each pass reports all own open PRs in its own T3 thread, with forge state or
`UNKNOWN`, PRs inactive for 7 days, and the top three to act on.
The pass stays read-only and never declares merge-ready.
This delivery creates no live schedule; source tests do not prove activation.

## Role presets

Installation requires one explicit canonical preset. The three bundle files
under `profiles/presets/` each contain exactly
`{ "version": 1, "roles": [...] }` and list all role IDs for the selected preset.
The role IDs are shared except for the mixed Scout Sol high seat replacing the Luna role ID and the mixed-only Opus/Neon seats.

The current chat drives on whatever model runs it; no preset carries a
current-chat driver role. Mixed adds `axstack-stream-driver` and
`axstack-stream-driver-medium` for [Coordinator tiers](concepts.md#coordinator-tiers):
Tier-1 Stream Drivers bind `claudeAgent` with `claude-opus-5-5` at high or medium.

| Preset | Author | Ordered peer reviewers | Codex / Claude advisers | Auditor |
| --- | --- | --- | --- | --- |
| `mixed` | Opus 5.5 medium | Neon medium; Opus medium | Astra high / Fable 5.2 high | Sonnet high + Sol high |
| `codex-only` | Sol xhigh | Sol high; Luna xhigh | Astra high / unavailable | Luna xhigh + Sol high |
| `claude-only` | Opus medium | Opus medium; Sonnet medium | unavailable / Fable 5.2 high | Sonnet medium (Sol absent) |

In `claude-only`, `axstack-research-requirements`, `axstack-research-code`,
`axstack-research-web`, and `axstack-explore-execution` use the Claude Sonnet
class at medium effort. Mixed keeps `axstack-explore-execution` on `claude/sonnet`
high and pins the other three to Antigravity `claude-sonnet-5-5` high.
Codex-only keeps its Codex assignments for those roles.
Research and Scout start each source class or facet with one base seat, because
most claims settle on one cited reading. Each Scout facet starts with
`axstack-explore-codebase`: Sonnet high in mixed, Sol high in codex-only and
Haiku medium pinned to `claude-haiku-5-5` in claude-only.
The driver adds a second reader only when an answer-changing claim's evidence is
thin, contested or a not-found, because a second reading pays off on a doubtful claim.
For Scout that reader is `axstack-explore-codebase-terra` (Sol high) in mixed and
the same-family `axstack-explore-codebase-luna` (Luna xhigh) in codex-only. For
research it is the class's `-sol` seat, such as `axstack-research-web-sol` (Sol high)
in mixed. A dispatched second seat reads the same bounded brief without
cross-reading, so that one reading cannot anchor the other.
Where no second seat is bound, the driver re-runs the decisive check itself and
labels an unconfirmed claim unverified, because an unchecked claim must stay visible.
Both single-provider presets mark the web `-sol` seat absent. An unavailable or
rejected required seat holds Scout without substitution, and optional launch
failures retain fencing.
Mixed Neon seats, `axstack-research-web-neon` and `axstack-research-code-neon` for
web and code questions and `axstack-explore-codebase-neon` for Scout facets, are
third readers the driver may add on the same condition, never by default, because
a third reading rarely changes a claim.
[Research and Scout readers](../skills/axstack/references/role-roster.md#research-and-scout-readers)
holds the canonical rule.
They use Medium (`-high` variants for materially harder briefs), never satisfy
required Claude or Codex seats, and are recorded absent when unavailable.
Cross-provider independence compares model families, so a completed Neon
branch counts as the distinct Google family, while a Claude model on
Antigravity stays the Claude family.
In released Wave 1 (v0.92.0), every Claude seat stays on `claudeAgent` and the production
quota-signature list is empty, so every quota failure holds without failover.
Wave 2 (v0.93.0) ships in this source, and its rollout applies only after live checks pass and iobox completes
Antigravity sign-in: the three mixed Research roles and the explainer then move to
Antigravity Claude, with one-hop failover to `claudeAgent` on recognized quota exhaustion only.
Wave 2 keeps the production quota-signature list (`QUOTA_SIGNATURES` in `dispatch-plan.js`)
empty, so automated failover stays dormant and every quota failure holds until a follow-up
code change adds a signature verified from a real quota readback ([#786](https://github.com/axatbhardwaj/axstack/issues/786)).
Auth, timeout and refusal failures still hold.
Those Wave 2 seats pin `claude-sonnet-5-5` high (the three Research seats) and
`claude-opus-5-5` medium (`axstack-explainer`) on Antigravity in `full-access`
mode with `failover: "claude"`, while `axstack-explore-execution` stays `claude/sonnet`.
Answer-changing X posts are opened by web readers with URL, date
and corroboration; retired Grok seats (`axstack-research-x`,
`axstack-arena-candidate-grok`) are absent from every preset.
The mixed `axstack-auditor` uses the Sonnet class at high effort without an exact
model pin; missing model or effort holds without substitution. The mixed
`axstack-explainer-review` uses Sol high; `axstack-explainer` pins Antigravity
`claude-opus-5-5` medium with `failover: "claude"`. The driver authors ordinary inline
HTML and chat Mermaid, with the explainer available as a specialist. Anatomy
keeps delegated authorship; the reviewer covers every Explain visual. The existing mixed
`axstack-ui-verifier` resolves the Codex Sol class at high effort with
full-access mode; its read-only browser verification duties stay unchanged.
An unavailable model or effort holds without substitution.
In `claude-only`, `axstack-auditor` uses the Claude Sonnet class at medium effort.
The Claude adviser `axstack-advisor-claude` pins `claude-fable-5-2` with class
`fable` at high effort in mixed/claude-only; missing that ID or high effort holds
without substitution. Fable escalation starts at high in mixed/claude-only; mixed adds `axstack-advisor-neon` (high) and the panel judge `axstack-arena-judge-neon` (high), so that the
mixed panel gets a third provider.
The `-sol` research-code, explore-execution and auditor seats use Sol high
in `mixed` and `codex-only`.
`claude-only` records each as intentionally absent. Their stable role IDs remain
unchanged. Dispatch the base and paired seats independently on the same brief,
then reconcile their findings per claim without averaging.

The installed `<skills-dir>/axstack/roles.json` adds the selected preset name:
`{ "version": 1, "preset": "<name>", "roles": [...] }`. The runtime reads it
from the installed shared root `skills/axstack/` and records the whole table for
a new run. Per role it records class, exact ID, source, and time. Codex and
Claude classes resolve to the newest matching ID from the saved T3 capabilities
catalog using `skills/axstack/scripts/resolve-models.js --provider <provider> --capabilities <path> (--class <class> | --model <model>) --effort <effort>`; missing or
malformed catalogs hold. Active runs and resume reuse their snapshot after
later installation changes without re-resolution.

Peer roles use the stable IDs `axstack-reviewer-primary` and
`axstack-reviewer-peer`; mixed replaces the first with `axstack-reviewer-peer-neon` (Neon medium).
Their mappings come only from the selected preset and the ordered reviewer table above;
mixed `axstack-reviewer-primary` (Sol high) reviews Opus-authored candidates. The mixed peer coordinator and review-lane binding
`axstack-owner` uses Sonnet high and never reviews. `axstack-reviewer-secondary`
uses Terra high for Sol-authored candidates in `codex-only`. It is used
in the authored mapping and, alongside `axstack-reviewer-primary`,
in codebase findings mode.

The unavailable adviser in each single-provider preset stays explicitly
`model: null` within that provider's bounds. Installer readiness accepts that
intentional absence, but Align and Spec hold because both independent receipts
are required. The mixed checker uses the Claude Sonnet class at low effort,
resolved from saved capabilities. Neon roles bind the exact Antigravity
`gemini-4-neon` model with a pinned `thought_level` (`medium` or `high`). Missing or
unavailable roles hold only affected work. Requested model, effort, and
permission values need actual T3 configuration read-back; stored `modeId` is
neither permission parity nor a sandbox. Rejection, timeout, quota, and auth
failures hold; outside the gated Wave 2 quota exception above, no subscription
inference, quota routing, or alternative retry applies.

## T3 runtime boundary

Immediately before dispatch, receipt consumption, or recovery, load the shared
[T3 runtime reference](../skills/axstack/references/t3-runtime.md). The driver
saves `orchestrator_capabilities` JSON and follows the advertised tool schema.
The reference owns role dispatch, provider options, receipts, questions,
launch recovery, run-watch waits, ownership transfer, and cleanup.
Capability discovery alone is not execution proof.

All subagent, delegated-worker, reviewer, and cross-harness work uses T3
orchestration through the `t3-code` MCP. Do not use harness-native subagent
tools. Use async `delegate_task` for every delegated role, including authors with
`isolation:"worktree"` in their own SHA-pinned worktrees.
Top-level drivers use `t3_thread_launch` only after an explicit user request.
Preserve existing accepted authorization within its exact scope.
A packaged workflow's `agent()` step can start a thread on its own host for
its own run with explicit model binding. Drivers can start packaged workflow
runs. Workflows must not launch threads across hosts.
Every other top-level launch, including an author fallback, requires an explicit user request.
Use `t3_thread_launch` as a rare author fallback only when worktree isolation
is unavailable and after an explicit user request, and record each use in the
run record.

For parallel streams, follow [Coordinator tiers](concepts.md#coordinator-tiers).
Only on an explicit user grant, a Coordinator uses `t3_thread_launch` for one
Stream Driver per stream or its rotation successor, on its host or a linked worker.
Cross-host placement and rotation follow
[Stream placement](../skills/axstack/references/coordinator-runtime.md#stream-placement) and
[Stream rotation](../skills/axstack/references/coordinator-runtime.md#stream-rotation). The Coordinator and its Stream Drivers, plus
verified sibling Drivers where the protocol allows, exchange queued
`AXSTACK-MSG v1` messages that carry data only.
Tier-2 workers never send `AXSTACK-MSG v1`; they report back through native task handback.
Tier-2 workers never launch a Driver.
The Coordinator acquires the scope claim with `scope-claim` before launching the
Stream Driver and binds it before sending proceed. The Stream Driver checks the
bound claim and expands it before any write, child or PR.
In the two-turn author fence, the author first proves its checkout in a read-only
turn without writes, the Driver enrolls it and authorizes and binds the write
turn, and the author checks its own run and scope before editing.
While a stream is unsettled, the Coordinator keeps one 60-minute backstop that
checks only for orphaned Drivers.
Authored reviewers use native `isolation:"worktree"`, enter their own worktree, and verify
its path differs from the driver's before checking out and verifying the exact
candidate SHA and base there. Peer reviewers and investigators receive driver-made disposable detached
checkouts pinned to candidate and base. Repairs return to the responsible package
or integration author in that author's existing session and worktree. The current T3 driver owns coordination and
forge mutations and never writes an author's tracked files.

Preserve native `taskId/childThreadId/childRunId` or
`threadId/runId/worktree/branch/base SHA`, dispatch key, requested/effective
configuration, and private evidence. Persist `task_status` before
`t3_thread_read`; delegated completion needs terminal success, available result,
settled child runs, and the current `AXSTACK-DONE` marker. Delegated authors also
require a clean tree, non-empty diff and red/green logs.
Launched fallback writers send their marker to the driver, which also verifies
terminal `t3_thread_wait`,
a clean tree, non-empty diff, and red/green logs. An older attempt never
completes a newer one. Questions remain incomplete until the answered task or resumed run settles.

For a delegated child, detect questions with `t3_pending_request_list(childThreadId)`.
Never rely on `hasPendingQuestion` alone.
Codex `request_user_input_async` does not set it.
Use `t3_pending_request_read`, then confirm the request is still pending with
`t3_pending_request_list(childThreadId)`, then answer once within existing authority
using `t3_pending_request_respond`; a second ask holds.
Independent review rounds require fresh `delegate_task` calls.
Only author continuation and an answer to a child's own question use the same child.
Providers without a question tool (grok) and launched writers keep
the `AXSTACK-QUESTION` marker route.

Trust, permission, authentication, and provider safety prompts are holds;
never answer trust or permission prompts for a worker. Unknown liveness,
silence, or a missing status never proves exit or authorizes a second writer.
Ordinary resume keeps the owner, author, attempt, worktree, and pending receipts.
The runtime reference defines exact-title recovery and recipient acceptance
for explicit ownership transfer.

## Phases

- `axstack-align` maps facts and dependencies, asks prioritized questions, and
  consults the Codex and Claude advisers independently with the same bounded evidence and
  question. It synthesizes disagreements and reuses unchanged receipts. For a
  Rung 1 or 2 design question it loads `axstack-brainstorm` inline and reuses
  its receipt instead of consulting twice; Align owns the interview.
- `axstack-brainstorm` validates an approach standalone or inline in the driver,
  report-only. Every invocation compares independent Astra and Fable 5.2
  candidates; mixed adds a required fresh Opus High candidate
  (`axstack-arena-candidate-opus`) and an optional Neon High candidate
  (`axstack-arena-candidate-neon`), including premise and smallest-change/do-nothing
  checks. The driver scores, picks and grafts; Rung 1 uses no judges. At Rung 2,
  mixed runs one Fable/Astra/Neon panel with ratings from 1 to 10, so that the driver
  sees three independent readings; elsewhere `axstack-escalation-fable` must bind
  for round 1 and holds when it cannot, because those presets keep two rounds; disagreement on the base or caller
  re-invocation with the user's rejection triggers fresh Neon/Astra round 2.
  It returns a verdict, sketch and proposed questions, with no interview,
  prototype or execution approval. Required seats hold; optional dropouts are
  fenced. Fable also serves the bounded triggers in
  [Standing contracts](../skills/axstack/references/contracts.md).
- `axstack-spec` writes observable acceptance, exclusions, decisions, and one
  user-approved revision baseline. Its [shared format](../skills/axstack-spec/references/format.md)
  opens with the human decision brief, groups binding requirements by capability,
  and separates evidence/history. Review checks readability alongside completeness.
  At mixed repository Spec entry, a non-Opus driver gets a fresh report-only
  Opus plan (`axstack-planner-opus`) before drafting, and adopts it or records
  each deviation; an Opus driver refines directly. Tickets consumes the
  approved plan without another planner. Standalone Brainstorm stops at synthesis.
  Linear through the executor MCP is the
  default only for `defi-com` repositories; GitHub Issues and repository
  Markdown are explicit alternatives and the stores for other repositories.
  A GitHub baseline pins the issue URL and approved body digest. Preflight
  Linear document access separately through executor; a missing operation
  holds only that operation without mutation or a store switch. Notion also
  uses executor, including both accounts.
- `axstack-tickets` maps user-visible capabilities to dependency-aware internal
  tasks in the selected Markdown, GitHub Issues, or Linear store under the same
  organization boundary. Only the driver mutates lifecycle state.
- `axstack-implement` uses strict behavioral RED, GREEN, then refactor. The
  narrow accepted structure-preserving route uses old-green and the same check
  new-green. Each isolated package author returns a local receipt without pushing;
  one integration author assembles accepted tips and verifies combined behavior.
  [Parallel-first delivery](../skills/axstack/references/parallel-first.md) governs
  ready-work dispatch, internal code milestones, provenance and owner-specific repairs.
  The owner reconciles the receipts, publishes the unchanged commits through scoped Git push and `gh pr create/edit`, and
  confirms the remote SHA before review. Local green and CI green remain
  separate evidence. Authors apply the shared
  [test-value gate](../skills/axstack/references/test-value.md) to each new or
  changed test; reviewers check added, changed, and removed test hunks, including
  the named keepers or vacuity/obsolescence evidence for removals.
- `axstack-review` gives peer PRs two isolated same-brief reviewers on the first
  review and one reviewer on follow-ups; authored PRs receive one eligible
  cross-family/preset-mapped reviewer. Peer reviewers run in a separate detached
  checkout, with private evidence preserved before removal. Authored reviewers use native
  `isolation:"worktree"` and verify the pinned candidate and base inside their
  own worktrees, with private evidence preserved before removal. First peer reviews and authored reviews cover security,
  correctness, integration, requirements, design, and simplicity; peer follow-ups
  check prior blockers, author replies and the delta, with a full-diff fallback
  when the last-reviewed head or delta cannot be recovered. Report-only
  never publishes; authorized submission binds the exact commit.
- `axstack-watch` adopts an existing PR under observation-only, peer, or
  authorized-maintenance scope. A changed head or comment is an event, not
  repair authority. Within an implementation run, fixes return to their exclusive package or integration
  author and follow its publish-before-review loop. Manual adopted-PR repair
  reviews the exact local SHA and reply bodies before scoped Git push and `gh pr create/edit` publication
  and remote readback.
- `axstack-audit` separates execution outcome, procedure, and measurement
  coverage with evidenced denominators; it proposes but never self-edits.
- `axstack-cleanup` settles inline in the driver. Confirm descendants settled,
  read back private evidence, salvage dirty or ignored non-cache content,
  archive the exact eligible thread, then remove its exact worktree without
  force and delete only eligible local branches. T3 metadata actions do not
  remove worktrees. Accepted writer or delegated completion settles thread
  metadata only after receipt acceptance, which is distinct from T3 sidebar
  settlement. Every writer follow-up, including rebase, base update, conflict,
  body and receipt changes, follows same-turn settlement and readback under
  [Settlement](../skills/axstack/references/workspace-hygiene.md#settlement).
  Fresh native run inventory gates zero-unsettled and cadence claims; incomplete
  inventory is UNKNOWN. Author threads and worktrees remain retained and unarchived
  until their PR merges or closes; the current pass, unsettled descendants,
  and user-taken-over threads remain protected.

One T3 host/server owns a run, one persistent owner owns each PR, and one
writer owns each candidate. Fanout has no fixed PR count; it follows real
dependencies, writer isolation, host capacity, and spending limits. Each PR has
one theme and a measured size under the shared
[PR-shape policy](../skills/axstack/references/pr-shape.md).
For own PRs, automatic merge is the default under the
[watch predicate](../skills/axstack-watch/SKILL.md#5-state-readiness-precisely).
Review approval alone never grants merge authority.
Treat size flags as informational only.
Size alone must never block review, reject a PR, require split attempts or
cohesion/exception rationale, or hold approval.
Review the actual footprint, complexity, and required context, incrementally when needed.
Approval requires sufficient review coverage.
Report INCOMPLETE when required coverage is missing.
Shape choices remain autonomous driver decisions; size alone never requires user approval.

## Explicit handoff

Only an explicit user request transfers ownership. Record the intended
recipient, exact scope, revisions, authority, and pending request, then follow
the [T3 runtime transfer contract](../skills/axstack/references/t3-runtime.md).
Input acceptance and turn start do not transfer ownership. The recipient must explicitly accept the exact handoff;
only then does the prior owner stop. Missing capability or ambiguous acceptance
keeps the current owner and a resumable record.

## Decisions and holds

For parked holds, follow [Parked user-reply holds](../skills/axstack/references/advised-holds.md#parked-user-reply-holds).

Raise user-decision holds and serious-risk holds in the T3 driver thread,
and the driver ends its turn waiting on the decision.
These include `verification not proven`, merge cards needing user input,
spec approval.
Raise serious risks immediately; attempt bounded safe recovery for blocked operations.
After bounded safe recovery, raise a genuine blocked operation that still needs
the user in the T3 driver thread, and the driver ends its turn waiting on it.
Routine questions stay in the T3 driver thread. Progress, CI pending, and completion always stay
in the T3 driver thread.
Post the report-only unresolved-rating notice there, deduplicated per comment and
head. It grants no reply authority and never clears the hold.
Healthy watch observations remain quiet.

## Chat-run PR watch

For authorized engineering delivery, [Autopilot](../skills/axstack/references/autopilot.md)
continues from Align through the eligible phase sequence in the same chat.
The human approves substantial specs, peer and work deploying-base merges.
The recorded owning watch thread is the merge actor,
including `axstack-owner` for standalone authorized maintenance and small or
adopted work. Apply the full
[watch merge predicate](../skills/axstack-watch/SKILL.md#5-state-readiness-precisely).
Managers, workers, reviewers, monitors, and nightly triage never merge.
Observation-only and peer watches never merge. An open
hold pauses the run.
After verified publication readback of every own PR from any Axstack phase,
the driver arms or joins its chat-run watch in authorized maintain mode.
Explicit stop-after-publication and observation-only requests still apply.
Release and install require recorded authority: standing authority from AGENTS.md
copied into the run's `Release:` and `Authority:`, or explicit per-run authority.
Close-out follows their verified receipts and the watch's end.

Use `axstack-watch` chat-run mode to watch every PR raised by this run,
including later verified publications and PRs explicitly adopted by the driver.
See [Watch activation](host-operations.md#chat-run-watch-activation) for wake
cadence, schedule identity, and exact deletion checks. Independent PRs can repair in parallel
with one writer per isolated package and one combined-branch integration writer; a changed stack ancestor invalidates child evidence.
An incomplete scan leaves readiness `UNKNOWN`.

The chat-run watch never expires or waits for re-authorization while PRs remain open.
The chat-run watch ends only when all watched PRs merge or close, launched work
is settled, and release is settled or not applicable, or the user cancels.
A required PR closed without merging keeps its decision hold.
For a required PR closed without merging, apply parking eligibility.
Follow [Chat-run watch runtime](../skills/axstack-watch/references/watch-runtime.md#chat-run-watch)
for native lifetime re-arming and quiet cadence changes on the recorded schedule ID.
Implementation candidates are published and read back before independent
authored review. Adopted own-PR maintenance receives independent exact-local-SHA
review before driver publication and remote readback. Watch §5 governs merges. Installed instructions do not prove scheduled observation or driver wake.


## Automatic merge boundaries

Record approval mode from the collaborator readback.
A repository is personal (`solo`) only when it is outside `defi-com` and a
complete collaborator readback lists the user alone with write, maintain, or
admin permission. A `defi-com` repository, an extra writer, or an incomplete or
failed readback classes as work (`team`).
Every other repository is work (`team`).

Follow the [Scope verdict](../skills/axstack/references/diligence.md#scope-verdict).
Every authored review returns `Scope: PASS|FINDINGS|UNKNOWN` at the exact head
and base after running every diligence PR check. An ordinary PR's Scope evidence
is `APPROVE` with `Scope: PASS`; a release PR or risk PR also needs a separate
diligence `PASS`, and an unknown risk classification counts as risk. Risk
includes watch's merge-risk list, merge/dispatch/authority rule changes and
driver- or reviewer-flagged security, data-loss or major-design concerns; this
leaves the merge hold list unchanged. `Scope: FINDINGS` or `Scope: UNKNOWN`
blocks merge-ready. Before publication the driver itself checks each receipt
against its evidence folder (named red/green logs, counts, SHAs and paths). For an
implementation candidate the Scope verdict follows remote readback; an adopted-PR
repair gets its Scope verdict at the reviewed local head before publication and
reads the pushed head and base back after it. Spec drafts, research, ticket maps,
articles and release PR bodies keep their separate diligence dispatch.
Solo approval is current-head-and-base cross-provider Scope evidence; a
same-provider `Scope: PASS` never meets the distinct-provider term.
The reviewer differs from every receipt-recorded provider
that authored or repaired `merge-base..head` commits. Team approval also needs a
counted non-author collaborator review at the current head. Axstack automation
votes never count. Unknown or mixed provenance and manually authored PRs need a
merge card. Every head or base change needs fresh authored review, Scope
evidence, and CI, except that a passing authored review can carry over a clean
base-only move under [review carry-over](../skills/axstack-watch/references/readiness.md#review-carry-over), because the reviewed change is provably the same. A collaborator
approval carries over only across an unchanged stable patch-id rebase, base-update
merge or base-only retarget, recorded
for both heads, while the forge still counts it.

Base classification uses repository docs and workflows, never the branch name
alone, and unknown means `deploying`. A base is `integration` only when
repository docs or workflows show it does not deploy to production.
Re-read approval mode and base classification immediately before each automated
merge and at every watch resume.

### Proven verification

Proven verification is required for every own PR. Use the authored receipt:

- Verification requires `Verdict: APPROVE`, `Coverage: COMPLETE`, and
  `Escalate to user: no`.
- Verification requires a `Safety fact` about the change that is not `unproven`.
- Verification requires Scope evidence at the exact head and base. Follow the [Scope verdict](../skills/axstack/references/diligence.md#scope-verdict).
- Verification requires `Final-head check: <check-run receipt path + identity + cited fields: #/argv -> #/logPath, #/exitCode>`
  for a check the reviewer ran at the final head or one carried with the review under
  [review carry-over](../skills/axstack-watch/references/readiness.md#review-carry-over), with receipt and log in the run's evidence folder, because a carried check ran on the same change.
  Follow [Capture receipts](../skills/axstack/references/capture-receipts.md) for identity and compare `#/requested/head` and `#/requested/base` with candidate head/base or a [carried](../skills/axstack-watch/references/readiness.md#review-carry-over) pair, because a carried receipt binds the new pair.
- Each acceptance check requires passing evidence from the ticket or spec
  criteria, or the PR body for adopted and ticketless PRs.
  Earlier-head red-to-green evidence in the PR's patch lineage counts only when
  the reviewer records that it still applies to the final change.
  An applicable `verify-<app>` passing result is required for the changed behavior.
  The passing result must come from the reviewer's or `axstack-ui-verifier`'s local drive at that head
  or a drive carried with the review under [review carry-over](../skills/axstack-watch/references/readiness.md#review-carry-over), because it ran on the same change.
  A drive bound to a built or rendered artifact carries only under the digest rule there, because the drive judged those bytes.
  The author's log alone never satisfies this requirement.
  A preview URL never satisfies this requirement.
- Verification requires no limitation tagged `changed-behavior: unproven`.
  The reviewer tags every limitation leaving changed behavior unexercised or
  unverified, in whatever words, `changed-behavior: unproven`.
  Other limitations do not hold.
- When the PR removes or weakens a check, test-runner setting or ruleset that
  gates its own merge, verification requires the reviewer ran the base's checks
  against the head.

The driver first closes a verification gap itself: run the check, re-dispatch
review, or return the work to the author. Only a gap the driver cannot close
becomes a `verification not proven` card bound to head and base.
The card names what is unproven, why, and the action that would settle it.

Raise `verification not proven` in the T3 driver thread and end the turn waiting
on the decision, bound to the exact PR head and base.
A changed PR head or base must supersede its open verification decision card,
reissuing only if a decision is still needed.

The user's reply in the driver thread or on the forge clears only that
verification cause. Record `user-accepted unproven: <item>`, never as a pass.
Treat the accepted item as settled for this head and base and merge when every
other gate and hold permits it. A reply never waives `APPROVE`, Scope evidence
or green CI. A new head or base voids the acceptance.
Settle an `Escalate to user` for the user-accepted verification cause at its
accepted head and base while other escalation holds still apply.
In a work repository a reply never replaces counted collaborator approval.

Only comments and threads whose IDs are recorded in an agent receipt count as agent-authored.
The authored reviewer rates each non-agent review thread, review body, or
top-level comment from a human or a bot at the current head as `above low`,
`low`, `addressed` or `uncertain`. Re-rate every non-agent item at each new head.
Reviewer-rated `low` or `addressed` items do not hold automatic merge.
An `above low`, unrated or `uncertain` item holds automatic merge.
Human `CHANGES_REQUESTED` holds automatic merge until resolved.
A comment arriving after the receipt triggers a fresh review dispatch for rating
as gap closing.
An item still unrated or uncertain after one fresh rating dispatch keeps holding
the merge and posts a report-only rating card in the T3 driver thread, bound to head and base.
The rating card names the comment, why it remains unrated or uncertain, and the
action that settles it: re-rating by the reviewer, the commenter resolving or
replying, or the author addressing it.
The report-only rating card is a notification of an unsettled rating,
deduplicated per comment and head.
A report-only rating card never offers a user-acceptance path.
A user reply never clears a comment rating hold.
Agents never resolve or dismiss non-agent items.
Agent-authored threads with only `low` findings can stay open.
Apply any repository rule that requires conversation resolution.

### Escalation

Personal PRs merge when the gates pass and verification is proven or
user-accepted at this head and base. Personal PRs on any base, including
promotion, `deploying` and unknown bases, are eligible under the watch predicate.
Work PRs merge when the gates pass, verification is proven or user-accepted,
and a counted collaborator approval exists, on an `integration` base.
Work promotion PRs and `deploying` or unknown bases are merged by the user on
the forge. The existing serious-risk hold applies at once to both personal and
work PRs.
Personal and work PRs remain eligible whatever files they change, including
`.github/`, workflow-invoked files, package.json, lockfiles, test-runner config,
branch-protection or ruleset config, `CODEOWNERS`, `AGENTS.md`, and non-clean
revert lines such as `Revert: steps`.

For a legacy native `gh stack`, only the bottom member's base must be eligible.
Each other member's base must be the next-lower member's branch at its reviewed head.
Every member must meet every other term.
A legacy native stack holds until every member of its approved plan (the ticket map or the
adopted stack's recorded members) is published.
Reviewed legacy native-stack members are never retargeted to become eligible.

New work uses ordinary PRs/chains under [PR chains](../skills/axstack/references/pr-chain.md).
Record chain/native identity and direct dependencies; unknown or mixed routing
holds affected operations. Children start from reviewed parents and merge
parent/base updates without rewriting existing commits. Immediately invalidate
affected child readiness, then refresh next ready children as needed, batching
ancestor changes. A ready parent with independently deliverable approved scope
can integrate before its children are published or ready. Only ready roots
merge into integration targets; children never merge into open parent branches.

Each root uses `gh pr merge <n> --merge --match-head-commit <sha>` under the full
watch predicate, with merge commits enabled, no merge queue and auto-delete off.
After confirmed parent merge, prove actual head equals reviewed head and is an
ancestor of the integration result; reread direct child head/old base, change
only base and read back unchanged head/new base. Unknown outcomes require lookup
before retry; rewritten, squash/rebase or closed-unmerged parents hold dependents.
The latest integration tip must enter child history before its merge. Retargeting
or a base update requires fresh applicable review, diligence, shape, CI and
approval evaluation bound to PR/head/base branch/base SHA, where only the authored
review and its eligible final-head and verify-<app> receipts can carry over under review carry-over, because diligence and CI judge one base. Branch retirement
checks unpublished dependencies, active authors and complete open-PR inventory;
unknown consumers hold deletion, not independent parent integration. Existing
native stacks retain their full-stack, linear-history and no-retarget path.
Singleton eligibility and user-only categories are unchanged.

Never auto-merge PRs authored by anyone other than the user or the user's agents.
Test sources stay eligible.
Axstack skill and merge-rule text are eligible under the watch predicate.
Changes to package.json are eligible under the watch predicate.
Release PRs are eligible under the watch predicate.
Read the rollback declaration whose line starts with `Revert:`
at line start in the PR description.
A quoted format inside a bullet never counts as the declaration.
`--admin` and rule bypass are never used.
`Auto-merge: off` for a run or PR makes the merge card wait, and it waits for the user.

Post a merge card for every nonqualifying approval, base, verification, or off case.
Bind it to the PR head and base SHA; list CI, authored review and Scope evidence at those SHAs, counted
collaborator approvals and bot votes with each vote's SHA
and stale flag, and the causes holding this merge.
A card that needs the user's decision (work promotion or work deploying/unknown base,
`Auto-merge: off`, provenance, or an unclosable verification gap) is a decision
hold raised in the T3 driver thread; the driver ends its turn waiting on the decision.
Revalidate the current head and base; the reply clears only its bound cause.
Person-wait cards follow the clock below.
A changed head or base requires a refreshed card.
For an own PR on an `integration` base, the user's reply to the card authorizes
the merge actor to merge under the guarded path, subject to the exceptions below.
In `solo` mode the user's merge-card reply authorizes the guarded merge of
user-written PRs or PRs with unknown or mixed provenance.
In `team` mode a reply never replaces counted collaborator approval.
A reply can clear auto-merge turned off; verification acceptance follows the
head-and-base-bound rule above. It never clears an ineligible work base or a
reviewer-rated `above low` finding. A user reply never clears a comment rating hold.
Peer PRs are merged by the user on the forge,
and the card only reports readiness.
Work promotion, deploying-base and unknown-base cards only report readiness.
User merges are bottom-up for a stack.

### Blocked on a person

A PR is ready-except-human when every term other than collaborator approval,
human `CHANGES_REQUESTED` and open findings from a person holds.
Each blocker has a key: `approval:<PR>`, `changes:<review id>` or
`comment:<comment id>`. A missing approval's clock starts at the first observed
ready-except-human time, including no review requested.
Other clocks start at the later of that ready-except-human time and the item's
forge time. A `comment:` clock starts only once the reviewer rates the item
`above low`. An unrated or uncertain item waits on the reviewer and does not
count as ready-except-human.
A clock resets when the PR stops being ready-except-human or its patch-id
changes. A same-patch-id rebase keeps the clock.
Each key is posted at most once, even when readiness is lost and regained or the
patch changes. After 60 minutes, post one T3 driver-thread note per key, including
simultaneous blockers and a new key.
Write the blocked note as short bullet points with the action first and a PR link.
Include `<repo>#<n> waiting <age> on @<login|no reviewer>: <approval|changes|comment>; ready at <sha7>.`
The check runs on existing watch wakes with no new schedule.
The note is a notification only: when the blocker clears, the PR merges with no reply.

The tag-triggered publish workflow publishes releases.
Agents push the signed release tag only under recorded release authority.
Agents never run `npm publish` locally.

This policy grants no release, npm publish, or host install
authority. See [Preview authority and operations](host-operations.md#private-pr-previews).

Excluded: changes to proxy or hub infrastructure and IP routing; local CI contention handling is deferred. Quota-driven scheduling or
model routing (provider/model substitution) is excluded. Automatic
merge of work promotion, deploying-base and unknown-base PRs is excluded.
Automatic merge of peer PRs is excluded. Previews
outside the VPS, public previews, and production data are excluded. Nightly triage
never sends user messages.

Accepted risks: two agents can miss the same defect while CI is green; spec
approval is the user's main checkpoint. A head guard does not atomically guard
base freshness; the concurrent-merge race is held by the post-merge push-failure
rule. A watch with a 60-minute backstop and 5-minute recovery
until PRs land has an accepted token cost. Preview code runs under the same VPS user as agents and is not isolated;
tests already do, so the added risk is small.

## Optional native peer-review automation

The optional native review manager runs bounded peer-review passes; see
[Host operations](host-operations.md#optional-native-peer-review-automation)
for lane setup, schedule activation, and capacity checks.
Manual review and user-driven `axstack-watch` remain outside this schedule.
Review automation never merges peer PRs; the user does.

## Run record and evidence

Substantive delegated or resumable work uses one compact `progress.md` rooted at
`git rev-parse --path-format=absolute --git-common-dir`. It is shared across
worktrees but never tracked. The driver alone writes it; actual T3 state, Git
revisions, forge state, and approved scope remain authoritative.

Structural checks verify packaging and declared policy, not agent behavior.
Predeclared scenario evaluation is qualitative behavior evidence, not deterministic proof. Runtime
compatibility requires capability discovery, configuration read-back, native
thread/run/task and worktree receipts, completion delivery, and cleanup as
applicable. Mobile completion and reply behavior remain unverified for routes
without matching live receipts.
End-to-end compatibility remains unverified for any route without matching
runtime receipts; evidence from one route does not establish support for all roles.

## Runtime

Bun >=1.3.14, with no runtime dependencies. Workflow checks use
`bun test tests/workflows/`; the only approved Node built-ins are Bun-backed
`node:fs` and `node:fs/promises`.

## UI improvement

For “improve this screen”, Improve reports ranked defects for a named screen or
flow using Playwright evidence from the existing read-only UI verifier. Each
fix has observable acceptance criteria; missing renders remain unverified.
Authorized bounded changes enter Implement's [UI improvement loop](../skills/axstack/references/ui-improvement-loop.md):
one writer and hypothesis, a frozen capture protocol, fresh renders each attempt,
independent blind A/B, hard functional/accessibility/interaction gates and
keep/revert to the best-known candidate. Record a finite budget and plateau
threshold before editing; stop at goal, plateau or budget. Aesthetic scores
alone cannot establish success. Existing exact-revision delivery gates remain.
