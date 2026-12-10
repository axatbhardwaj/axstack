# Shared routing (every owned phase loads this)

Follow [Parallel-first delivery](parallel-first.md) at intake and each meaningful
transition; dispatch independent ready work before waiting, within current authority.

Choose a route; load only the phase and references needed next.
Driver entry sweep follows [Workspace hygiene](workspace-hygiene.md).
For work spanning project drivers, follow
[Coordinating multiple drivers](t3-runtime.md#coordinating-multiple-drivers).

## Role routing

Presets: `mixed`, `codex-only`, `claude-only`. For new runs, read the `preset`
from installed `skills/axstack/roles.json` at the actually loaded skills root,
or use an explicit user selection in the run record. The legacy manifest
`profiles.preset` is inert and ignored, including stale values. A stale
manifest value does not create a contradiction. Missing or contradictory installed
preset / explicit user selection: setup gap, hold. Never infer from live profiles, harness,
tools, credentials, quota, subscription, or default to `mixed`.
Follow [Provider bindings](t3-runtime.md#preflight-and-binding);
provider/model substitution still requires the user's decision.

At start, snapshot all role IDs from installed `skills/axstack/roles.json`,
including provider/modelClass/model/mode/effort and intentional absences.
Absent or unconfigured roles are recorded explicitly; such a role holds only
its work under the required/optional seat rules.
Later installed or changed roles need an explicit user decision to enter the snapshot.
For each role record class, resolved exact ID, source (`capabilities`), and time.
Read the [T3 runtime boundary](t3-runtime.md) before dispatch, receipt consumption
or recovery; use its permitted-write role split, completion checks and run watch.
Resolve Codex and Claude classes with
`skills/axstack/scripts/resolve-models.js --provider <provider> --capabilities <path> (--class <class> | --model <model>) --effort <effort>`
using saved T3 capabilities JSON; missing or malformed capabilities holds.
Claude exact IDs come from capabilities, replacing transcript read-back.
Use an explicit model as given; for `model:null` without a class, grok uses the
provider's first listed model from saved capabilities and records its exact ID.
A first listed ID without the `grok-` prefix holds that role with no substitution;
the prefix checks family, not X access or other live capability.
A Codex or Claude role with neither model nor class is an intentional absence
and holds.
Resume must reuse the saved capabilities and role snapshot with no re-resolution; changes require the user’s explicit decision.
Every Terra class or explicit Terra model pin requires exactly high effort.
Missing high effort holds without substitution or silently coercing the request.
An unavailable provider, model, role, mode or effort holds that role with no substitution.
Preset changes apply to new runs only; an active run keeps its snapshot.
Replacing a session needs an explicit user decision and revalidation.
Timeout, quota, auth and rejection hold affected work.
Follow [Provider bindings](t3-runtime.md#preflight-and-binding).
[Model discipline](contracts.md#model-discipline) governs optional seats,
auditor preflight, and required holds; [Role roster](role-roster.md) governs
single-provider absence, required corroboration teams and the scoped
same-binding writer/distinct-brief nonwriter exceptions to blanket provider floors.
Every other mixed fan-out, except precisely same-binding writers and
distinct-brief nonwriter packages, retains at least one Codex and one Claude
seat; otherwise hold that fan-out. Arena judges,
peer first-pass reviewers and audit pairs remain required under their configured
independence and absence rules instead of that floor, because independent corroboration is their purpose.
Research and Scout readers follow [their rule](role-roster.md#research-and-scout-readers)
instead, because they are sized per claim.
Bundled presets are setup inputs, not runtime readiness proof.

Load the [Role roster](role-roster.md) for configured roles and authored-review pairings.

Provenance is matched on provider/model class derived from the recorded exact ID;
effort never maps. Missing table-row
provenance is unsupported and `INCOMPLETE`; report it and ask the user. Never
infer from slot, driver, owner, or provider. Every contributing package,
integration and repair author and the owner never
review their joined candidate; validate all actual provenance against the mapping.

`axstack-implement` requires `mixed`; single-provider presets hold at
step (3) for user routing: no substitution or same-provider review.

## Fleet destinations (C3a)

For fleet nonwriters, follow [Fleet dispatch and receipts](fleet-dispatch.md):
C2 sampling and current native assignment inventory feed C1; the driver explicitly
binds the selected environment/project/settings to native T3 delegation and reads
terminal facts on the actual destination. Origin catalogs, SSH agent commands and
legacy worker/control-center host labels grant no execution route. Any configured
host may originate or receive proven nonwriter work; personal policy/deployment
changes remain C4/C6. Remote authors stay disabled; keep local isolated fallback.

## Direct routes (no spec ceremony)

- Route requests to create or maintain a verification skill to `axstack-verify`.
- Route "make X faster" to `axstack-perf`.
- Validate an approach -> `axstack-brainstorm`: inline, report-only independent
  candidates; light arena always, judges only at Rung 2; return to the caller.
- Bounded research -> `axstack-research`: verify primary sources and code,
  cite limits, and fan out distinct questions.
- Understand a system or gap -> `axstack-explain`:
  current/intended behavior and bounded gaps from docs and renders.
  "What could this break" follows
  [Blast radius](blast-radius.md). Publication needs separate authority.
- Teach, tutor, quiz, or drill a topic to mastery -> `axstack-teach`:
  Socratic tutoring loop with adversarial review and T3 inline visuals when possible.
- A bug, failing test, regression, or wrong behavior, red loop wanted ->
  `axstack-debug`: diagnose, escalate via adviser-directed investigators, hand
  off a classified repair (explain: how; debug: what's wrong).
- Code quality/refactor, test-suite audit/pruning, or named UI screen/flow discovery -> `axstack-improve`: rank bounded
  candidates with evidence; report only, no source edits.
- Repeated mistakes need evidence and stronger checks -> `axstack-correct`:
  user-invoked, report only. In repository-mode Correct and Cleanup, permit
  bounded read-only evidence analysis using existing research/exploration roles.
  Correct retains selected-records/no-transcripts limits and no implementation
  authority; Cleanup mutation remains driver-only with fresh preservation checks.
- Accepted worker/task/run completion or bounded backlog request -> driver invokes
  `axstack-cleanup` inline; never dispatch cleanup mutation or leaf cleanup.
  Nonrepo Correct/Cleanup/VOA remains inline-only under Local artifacts.
- Preparation completion, watch expiry, resume, or reconciliation -> the
  [lifecycle](lifecycle.md#native-handoff-and-resume): reconcile run record,
  keep owner, launch no native handoff.
- Explicit user-requested ownership transfer -> the same lifecycle section.
  Load the [T3 runtime boundary](t3-runtime.md), follow its ownership-transfer
  contract, and require explicit recipient acceptance before ownership
  changes. Missing capability is a setup gap; never invent one.
- Coordinator-orchestrated Stream Driver rotation -> [Stream rotation](coordinator-runtime.md#stream-rotation).
- Colleague PR review -> `axstack-review`, peer mode.
- Codebase review -> `axstack-review` codebase mode, report only.
- A status question about an own open PR or stack ("check now", "what's left",
  "are we done", or "is it approved") -> `axstack-watch` observation-only
  mode when it does not ask to watch.
- A user request to watch, babysit, keep watching, maintain, address, patch, or fix
  own PRs authored by the authenticated `gh api user` login or the user's agents
  grants authorized maintenance by default.
  Snapshot the maintenance intent once without extra approval.
  Observation-only applies only to explicit observe-only requests, status
  questions without a watch request, or peers' PRs.
  Explicit observe-only includes "monitor only" or "do not change anything".
- Chat-run PR watch -> `axstack-watch`: original driver; verified run PRs and
  explicit adoptions only.
- Other own PR work -> `axstack-review` authored mode or `axstack-watch`
  adoption.

## Proportional scope identity

Classify new work as substantial, small, or unclear; record it with brief
reason in the run record, or in the brief for tiny direct work.

- **Substantial:** substantial features, multi-PR work, or stacked work; a
  bounded small feature is not substantial because it is labelled one.
  Require an approved spec plus a ticket map tied to that exact spec
  revision, with acceptance checks and dependencies in the explicitly selected
  Markdown, GitHub Issues, or Linear store. Prepare via `axstack-align` -> `axstack-spec`
  (one approval) -> `axstack-tickets` -> handoff, then continue under autopilot when eligible.
- **Small:** clear, bounded one-PR work, including useful isolated packages;
  package count alone requires neither escalation nor separate diligence.
  The driver captures the named
  **small-change intent** from the current request or user-chosen existing
  issue plus explicit acceptance checks and exclusions, snapshots it once, and
  proceeds. No prior snapshot, spec, tickets, or second approval is required; do not route
  to `axstack-align` solely because the snapshot is not yet written. Strict TDD,
  mode-specific review, model, risk, and merge-authority contracts still apply.
  Own PRs default to automatic merge under watch §5 predicate.
- **Unclear:** clarify via `axstack-align` or a bounded question, then
  classify small or substantial; it does not force substantial-work paperwork.
  Only an unsettled material Rung 1 design question is Unclear; use `axstack-align`
  ([Design lens](design-lens.md)).

Reassess size when growth adds an additional PR, a new execution dependency
that materially expands scope, an unsettled material design question, or a
security/infrastructure boundary crossing. An ordinary
test-then-code sequence is not multi-task growth; a minor file dependency is
not alone a formal spec trigger. Hold affected unsafe work while reassessing.

## Lifecycle routes (mode-specific scope identity required)

- Preparation: substantial work follows the align -> spec -> tickets ->
  handoff path above, then continues under autopilot when eligible; small work uses the driver-captured
  small-change intent.
- Execution: with its identity present, `axstack-implement` ->
  `axstack-review` -> `axstack-watch`.
- Peer review: `axstack-review` uses the linked issue, PR description, and
  author comments as context for code and design defects; accept author-stated
  scope/design decisions under [Peer mode](../../axstack-review/SKILL.md#peer-mode-colleague-pr),
  without an Axstack-created approved spec.
- Adopted authored PR: snapshot the user-authorized maintenance intent once —
  accepted scope, exact head/base, verified writable ownership, and actual
  author provenance — then use `axstack-review` and `axstack-watch` without
  repeated approval or new spec ceremony. Never infer the author from the
  orchestrator or assume an imported own PR's author.
  Before pushing a stale or external PR, follow [adoption dispositions](../../axstack-watch/SKILL.md#stale-or-external-prs).
- Direct later phase: start there and pass that phase's identity check.
