# Resolve a model and plan a dispatch

## Parallel-first boundaries

Use the [workflow acceptance recipe](workflows.md#parallel-first-acceptance-outcomes-16)
for the full Outcomes 1–6 matrix and native gate. The following offline fixtures
exercise real shipped dispatch-plan/receipt interfaces, not a scheduling mock.
Retain the existing supported nonrepo and unavailable-role controls in this file;
same-binding package authorship changes neither configured seats nor provider
availability. Saved fixture MATCH is not proof of current native execution.

```bash
doctor > "$EVIDENCE/parallel-dispatch-doctor.log" 2>&1
bun run test tests/workflows/dispatch-plan.test.js \
  tests/workflows/fleet-artifact.test.js \
  tests/workflows/fleet-artifact-receipt.test.js \
  tests/workflows/fleet-artifact-contracts.test.js \
  tests/workflows/provider-bindings.test.js \
  > "$EVIDENCE/parallel-dispatch.log" 2>&1
```

For native engineering packages, verify each exact task/run, isolated worktree,
exclusive writer boundary, accepted prerequisite milestone and effective author
binding. Record every package/integration/repair contributor for independent
joined-candidate review; divergent or unknown unmapped provenance holds it.
Internal accepted terminal package outputs need no phantom package PR, but
cross-PR reviewed-parent and sensitive-action requirements remain. Same-binding
writer and distinct-brief nonwriter exceptions never replace phase-required
corroboration or review floors. First-binding rejection holds its configuration's
siblings; ambiguous identity is reconciled before another writer can launch.
Test these with bounded labelled controls, never real quota exhaustion or silent
substitution. Accept native outputs only after current terminal completion and
exact identities; stale/failed/partial outputs cannot unblock consumers.

The supported nonrepo fixture must use its configured artifact role, shared
native isolation and disjoint owned directories. Its receipts bind SHA-256 bytes;
changed artifacts invalidate affected evidence. Require neither synthetic Git
ancestry nor engineering author roles for that mode. Keep Correct/Cleanup/VOA
inline in nonrepo mode. Deterministic mode-selection and digest controls are
separate from any optional native artifact run and required live overlap checks.
Each concurrent run follows [Launch](../SKILL.md#launch) with a distinct state
root and fixture HOME; for command scratch use the
[repository command recipe](../../../../skills/axstack/references/workspace-hygiene.md#safe-deletion).
This offline recipe performs no actual dispatch or home edit.

Entry points: `skills/axstack/scripts/{resolve-models,dispatch-plan}.js`;
harness inputs: `tests/workflows/fixtures/{t3-capabilities,dispatch-plan}.json`.
Prerequisites: Launch; saved fixture catalogs only. Plans never dispatch work.
`--verify` takes `{thread: <t3_thread_read.thread>, task?: <task_status>}` from
structured native reads. `thread.threadId` is required. Task evidence must name
the same child through `childThreadId` or `remoteChild.threadId`; both IDs must
agree when returned. Remote reads require the envelope's `environmentId` to
match `task.remoteChild.environmentId`. Unreturned required fields stay
`unknown` and hold; never fill them from requested settings or the catalog.

```bash
doctor > "$EVIDENCE/dispatch-doctor.log" 2>&1
CAPS="$REPO/tests/workflows/fixtures/t3-capabilities.json"
ROLES="$REPO/tests/workflows/fixtures/dispatch-plan.json"
bun "$SCRIPTS/resolve-models.js" --provider codex --class sol \
  --capabilities "$CAPS" --effort high > "$EVIDENCE/model.json"
bun "$SCRIPTS/dispatch-plan.js" --role axstack-author --roles "$ROLES" \
  --capabilities "$CAPS" --kind task \
  --out "$EVIDENCE/plan.json" > "$EVIDENCE/plan.log"
# Independent synthetic native reads, retained with the verification evidence.
bun -e 'await Bun.write(process.env.EVIDENCE + "/native-reads.json", JSON.stringify({
  thread: {threadId: "fixture-child", providerInstanceId: "codex", model: "gpt-6.1-sol", runtimeMode: "full-access"},
  task: {childThreadId: "fixture-child", providerInstanceId: "codex", model: "gpt-6.1-sol",
    options: [{id: "reasoningEffort", value: "high"}]}}));'
bun "$SCRIPTS/dispatch-plan.js" --role axstack-author --roles "$ROLES" \
  --capabilities "$CAPS" --kind task \
  --verify "$EVIDENCE/native-reads.json" > "$EVIDENCE/plan-verify.log"
test "$(tail -n 1 "$EVIDENCE/plan-verify.log")" = MATCH
bun -e 'const p = await Bun.file(process.env.EVIDENCE + "/plan.json").json(); const m = await Bun.file(process.env.EVIDENCE + "/model.json").json(); const s = await Bun.file(process.env.EVIDENCE + "/plan.log").json(); if (m.model !== "gpt-6.1-sol" || p.target.providerInstanceId !== "codex" || p.target.model !== m.model || p.runtimeMode !== "full-access" || s.reportPath !== process.env.EVIDENCE + "/plan.json" || s.omittedPayloadFields !== 3 || p.isolation !== "worktree" || s.target !== undefined) throw Error("fixture binding or saved-payload summary mismatch");'
```

Proof: resolution outputs the fixture Sol model; the delegated task plan binds the
fixed Codex instance, full-access mode and worktree isolation; native thread/task
readback ends in MATCH. The fixture is independent of the requested plan.
With `--out`, stdout is a summary; copy dispatch fields from the saved JSON.
The resolver accepts Codex, Claude and Antigravity workflow providers;
Antigravity serves only plain `gemini-4-neon` with `thought_level` medium or high.
Legacy Grok resolution is kept only for a run pinned before v0.90.0. Run
`bun run test tests/installer/installed-preset-routing.test.js tests/workflows/resolve-models.test.js tests/workflows/dispatch-plan.test.js`
to verify unsupported-provider holds, saved bindings and readback mismatches.
Run `bun run test tests/workflows/legacy-local-dispatch.test.js tests/workflows/fleet-scope-legacy.test.js`
to verify that a fresh local or No-project plan from a copied old snapshot holds
for both retired IDs. Only the original run resumes: its saved dispatch-plan report
(role, kind, snapshot/catalog pointers, No-project scope) and requested arguments
(named once on Pending, role-labelled title) must equal the emitted target, mode,
isolation, destination and parent; the plan reuses that clientRequestId. Changed
workflow, project, kind, alternate same-root snapshot or missing evidence holds.
A repository dispatch holds too: v0.89.0 recorded no workflow for it.
Run `bun run test tests/workflows/dispatch-plan/first-run-closed.test.js tests/workflows/dispatch-plan/instance-pins.test.js`
to verify the closed T3 0.1.13 first-run join on local, fleet, lost-reply and stay launches and
that every pinned-run launch plan binds from the same facts.
Run `bun run test tests/workflows/dispatch-plan/configure-readback.test.js tests/workflows/dispatch-plan/driver-identity.test.js`
to verify that a `t3_thread_configure` envelope supplies options only for its own
thread, only `axstack-owner` takes a driver decision, and a local launch verifies only
with its submitted request, raw launch result and first run. These are settings reads.
Run `bun run test tests/workflows/research-web.test.js` to exercise mixed
Sol high web dispatch/readback and both provider-bounded explicit absences.
The resolver suite also proves the mixed tracker checker resolves to Claude
Sonnet with low effort; readiness rejects a checker lacking both model and class.
It resolves the mixed research-code, execution and visual-review seats to Sol
high, and the codex-only authored reviewer to Terra at exactly high effort.
Class-based and explicit Terra pins reject medium/xhigh/missing effort, including
through dispatch-plan; unavailable high holds without selecting an older model.
Effective non-high readback holds. The role readiness suite rejects Luna or a
wrong effort for that authored reviewer.
The installed-routing boundary installs the real mixed bundle and dispatches all
six rebound seats to Codex `gpt-6.2-sol` high/full-access from saved capabilities.
For the UI verifier, missing Sol or high effort holds even while other model
classes remain available. Browser execution is outside this fixture.
An omitted provider label is reported as unknown while the exact instance,
model, options and mode remain checked. Input paths remain in the complete JSON.
These fixture results grant no live dispatch authority. Missing models or
mismatched readback must hold, not substitute.


## Fleet recommendations and destination binding (C1)

Entry point: `skills/axstack/scripts/fleet-route.js`; internal config/fact modules
are packaged relative imports. Input/output contract:
`skills/axstack/references/fleet-route-schema.md`. Prerequisites: Launch and
Doctor, Bun >=1.3.14; synthetic fixture facts only, no network or live config.
The pure API, offline CLI and destination-bound plans are covered here.
Bounded sampling has its own [offline recipe](telemetry.md). C3a saved native inventory and receipt checks follow below; live acceptance remains driver-owned.

```bash
doctor > "$EVIDENCE/fleet-doctor.log" 2>&1
bun run test tests/workflows/fleet-route.test.js tests/workflows/fleet-route-eligibility.test.js > "$EVIDENCE/fleet-selector.log" 2>&1
bun -e 'import { recommend } from "./skills/axstack/scripts/fleet-route.js";
import { fixture, NOW } from "./tests/workflows/fleet-route-fixture.js";
const f = fixture(); const input = f.bind(); const before = JSON.stringify(input);
const result = recommend(input, NOW);
if (result.stage !== "balance" || result.selected.hostId !== "worker-a" || result.selected.environmentId !== "env-worker-a"
 || result.selected.projectId !== "project-worker-a" || JSON.stringify(input) !== before)
 throw Error("pure selector binding or mutation failure");
console.log(JSON.stringify(result, null, 2));' > "$EVIDENCE/fleet-recommendation.json"
```

Proof: fixture selection is host worker-a, environment env-worker-a and
project project-worker-a, with destination model
settings, exact config digest and provenance; input bytes remain unchanged.
Tests prove all four ordered stages, 20/35/40 sequential batch spread,
assignment/pending de-duplication, unknown inventory, required actual sessions,
capability/project/access/target exclusions, local-only authors on both personal
fixture hosts, disabled/version-bound remote authors, overload continuation,
clock freshness, basis-point precision and explicit schema/digest errors.
The disabled coordinator has complete valid proof; directed-origin, each proof
field and both endpoint versions are checked independently. Additional tables
isolate execution availability/provider/mode/options, evidence and observation
times, config/join ambiguity and assignment conflicts; result mutation checks
protect the supplied snapshot from output aliases.
No credential, personal host configuration, T3 launch or live telemetry is used.
Preserve JSON and logs outside scratch selected for deletion. Repeat this drive
when selector/schema changes; later integration recipes must verify the actual
destination readback independently rather than treating this output as authority.

Drive the installed-style command and adapter with saved synthetic facts:

```bash
doctor > "$EVIDENCE/fleet-cli-doctor.log" 2>&1
bun run test tests/workflows/fleet-route-cli.test.js tests/workflows/dispatch-plan/fleet.test.js \
  tests/workflows/resolve-models.test.js > "$EVIDENCE/fleet-cli-tests.log" 2>&1
bun -e 'import { fixture, NOW } from "./tests/workflows/fleet-route-fixture.js";
const f = fixture(); const root = process.env.EVIDENCE;
const capsText = await Bun.file("tests/workflows/fixtures/t3-capabilities.json").text();
const request = f.input.request;
request.providerInstanceId = "codex"; request.model = "gpt-6.1-sol";
request.options = {reasoningEffort: "high"};
const digest = new Bun.CryptoHasher("sha256").update(capsText).digest("hex");
for (const d of f.input.destinations) {
  d.execution = {available: true, providerInstanceId: request.providerInstanceId,
    model: request.model, options: request.options, runtimeMode: request.runtimeMode};
  d.capabilitiesDigest = digest;
}
const input = f.bind();
await Bun.write(root + "/fleet-input.json", JSON.stringify(input));
await Bun.write(root + "/fleet-config.json", input.configText);
await Bun.write(root + "/destination-capabilities.json", capsText);
await Bun.write(root + "/fleet-roles.json", JSON.stringify({version: 1, roles: [
  {id: "fixture-reader", provider: "codex", model: "gpt-6.1-sol",
    thinkingOptionId: "high", modeId: "full-access"}]}));
await Bun.write(root + "/fleet-pin.txt", input.configDigest);
await Bun.write(root + "/fleet-readback.json", JSON.stringify({environmentId: "env-worker-a",
  projectId: "project-worker-a",
  thread: {threadId: "fleet-child", providerInstanceId: "codex", model: "gpt-6.1-sol", runtimeMode: "full-access"},
  task: {childThreadId: null, remoteChild: {environmentId: "env-worker-a", threadId: "fleet-child"},
    providerInstanceId: "codex", model: "gpt-6.1-sol", options: [{id: "reasoningEffort", value: "high"}]},
  fleetBinding: {configDigest: input.configDigest, destinationSnapshotId: "snapshot-worker-a",
    destinationCapabilitiesDigest: digest}}));
if (NOW !== 100000) throw Error("fixture evaluation time drift");'
bun "$SCRIPTS/fleet-route.js" --help > "$EVIDENCE/fleet-help.txt"
bun "$SCRIPTS/fleet-route.js" recommend --input "$EVIDENCE/fleet-input.json" \
  --config "$EVIDENCE/fleet-config.json" --now 100000 --json > "$EVIDENCE/fleet-cli.json"
PIN=$(cat "$EVIDENCE/fleet-pin.txt")
bun "$SCRIPTS/dispatch-plan.js" --role fixture-reader --roles "$EVIDENCE/fleet-roles.json" \
  --capabilities "$EVIDENCE/destination-capabilities.json" --kind task \
  --recommendation "$EVIDENCE/fleet-cli.json" --fleet-input "$EVIDENCE/fleet-input.json" \
  --now 100000 --config-digest "$PIN" --out "$EVIDENCE/fleet-plan.json" > "$EVIDENCE/fleet-plan.log"
bun "$SCRIPTS/dispatch-plan.js" --role fixture-reader --roles "$EVIDENCE/fleet-roles.json" \
  --capabilities "$EVIDENCE/destination-capabilities.json" --kind task \
  --recommendation "$EVIDENCE/fleet-cli.json" --fleet-input "$EVIDENCE/fleet-input.json" \
  --now 100000 --config-digest "$PIN" --verify "$EVIDENCE/fleet-readback.json" > "$EVIDENCE/fleet-verify.log"
test "$(tail -n 1 "$EVIDENCE/fleet-verify.log")" = MATCH
bun -e 'const root = process.env.EVIDENCE;
const plan = await Bun.file(root + "/fleet-plan.json").json();
const rec = await Bun.file(root + "/fleet-cli.json").json();
if (rec.selected.hostId !== "worker-a" || rec.selected.environmentId !== "env-worker-a"
 || plan.target.environmentId !== "env-worker-a" || plan.target.projectId !== "project-worker-a"
 || plan.fleetBinding.configDigest !== rec.configDigest
 || plan.fleetBinding.destinationCapabilitiesDigest !== rec.selected.destinationCapabilitiesDigest
 || plan.target.model !== "gpt-6.1-sol" || plan.target.options[0].value !== "high")
 throw Error("fleet CLI destination binding mismatch");'
```

Proof: the real CLI selects host worker-a and targets env-worker-a/project-worker-a; saved task target and
MATCH bind exact config/catalog bytes and requested settings. Tests cover
current T3 `options.values[]` and legacy `options.options[]`, extra option
preservation, explicit missing/schema/digest errors, exclusions and mismatch
holds. Valid positive controls precede independent run-pin, configured role/settings,
fully proven coordinator, catalog ambiguity/unsupported option and no-route holds.
Changed catalogs are re-digested and destination execution agrees with the request,
so earlier selector/digest failures cannot mask those binding checks. These
pre-plan holds assert exact errors and empty stdout. The default config-path test uses
only a temporary account. Network
isolation plus before/after fixture bytes guard the offline/no-mutation contract.
`fleetBinding` is evidence, not a supported T3 dispatch parameter. Live C3 must
collect host-qualified readback independently; fixture MATCH grants no authority.

Current catalog compatibility also covers null or absent model options: an
optionless sibling does not block a usable model, while selecting an optionless
model holds for unsupported effort. The resolver regression tests exercise both
cases through its CLI.

Saved-catalog drives must check emitted model IDs and settings, not only exit
codes. Legacy pinned Grok null-model roles hold when the first advertised ID lacks `grok-`;
they never skip to a later model. Count valid plans and expected identity holds
separately. A family prefix is not proof of live X access.

Malformed non-null sibling options must hold with the specific malformed-model
diagnostic; a generic hold or TypeError does not prove validation. The resolver
tests keep a valid first model so the family guard cannot mask this boundary.


## Whole-task intake plan and driver launch (CR-3)

Entry points: `skills/axstack/scripts/fleet-route.js plan`, `fleet-route-plan.js`
and `dispatch-plan.js --kind launch` / `--verify`. Prerequisites: offline
Launch/Doctor, synthetic `tests/workflows/fleet-route-intake-fixture.js` only.
The schema-1 request role is `driver`; authors and reviewers run locally on the
selected host. This drive changes no account policy and makes no T3 launch.
Its fixture enables intakeRouting only in the evidence-owned saved config.

```bash
doctor > "$EVIDENCE/intake-doctor.log" 2>&1
bun run test tests/workflows/fleet-route-intake.test.js \
  tests/workflows/dispatch-plan/intake.test.js tests/workflows/intake-contracts.test.js \
  tests/installer/fleet-instructions.test.js > "$EVIDENCE/intake-tests.log" 2>&1
mkdir -m 700 "$EVIDENCE/intake-facts"
mkdir -m 700 "$EVIDENCE/pilot-facts"
bun -e 'import { intakeFixture, NOW } from "./tests/workflows/fleet-route-intake-fixture.js";
const input = intakeFixture().bind(), root = process.env.EVIDENCE;
const capsText = input.nativeDestinations["env-worker-a"].capabilities.valueText;
await Bun.write(root + "/intake-facts/input.json", JSON.stringify(input));
await Bun.write(root + "/intake-config.json", input.configText);
await Bun.write(root + "/intake-catalog.json", capsText);
await Bun.write(root + "/intake-pin.txt", input.configDigest);
const pilotFixture = intakeFixture();
pilotFixture.config.intakeRouting = false;
delete pilotFixture.config.intakeSupport;
pilotFixture.input.intake.namedHost = "worker-a";
const pilot = pilotFixture.bind();
await Bun.write(root + "/pilot-facts/input.json", JSON.stringify(pilot));
await Bun.write(root + "/pilot-config.json", pilot.configText);
await Bun.write(root + "/pilot-pin.txt", pilot.configDigest);
await Bun.write(root + "/intake-roles.json", JSON.stringify({version: 1, roles: [
  {id: "fixture-driver", provider: "codex", model: "gpt-6.1-sol",
    thinkingOptionId: "high", modeId: "full-access"}]}));
// Independent synthetic native thread/recentRuns reads, not requested launch settings.
const native = {environmentId: "env-worker-a", projectId: "project-worker-a",
  fleetBinding: {configDigest: input.configDigest, destinationSnapshotId: "snapshot-worker-a",
    destinationCapabilitiesDigest: new Bun.CryptoHasher("sha256").update(capsText).digest("hex")},
  thread: {threadId: "fixture-driver-child", projectId: "project-worker-a",
    title: "Implement task [run:driver:task:a1]", providerInstanceId: "codex", model: "gpt-6.1-sol",
    runtimeMode: "full-access", options: [{id: "reasoningEffort", value: "high"}], latestRunId: "acceptance-run"},
  recentRuns: [{runId: "acceptance-run", startedAt: "2026-11-03T00:00:00Z", status: "running"}]};
await Bun.write(root + "/intake-native.json", JSON.stringify(native));
delete native.recentRuns;
await Bun.write(root + "/intake-native-missing-run.json", JSON.stringify(native));
if (input.request.role !== "driver" || NOW !== 100000) throw Error("intake fixture drift");'
INTAKE_PIN=$(cat "$EVIDENCE/intake-pin.txt")
bun "$SCRIPTS/fleet-route.js" plan --facts "$EVIDENCE/intake-facts" \
  --config "$EVIDENCE/intake-config.json" --config-digest "$INTAKE_PIN" \
  --now 100000 --json > "$EVIDENCE/intake-plan.json"
PILOT_PIN=$(cat "$EVIDENCE/pilot-pin.txt")
bun "$SCRIPTS/fleet-route.js" plan --facts "$EVIDENCE/pilot-facts" \
  --config "$EVIDENCE/pilot-config.json" --config-digest "$PILOT_PIN" \
  --now 100000 --json > "$EVIDENCE/pilot-plan.json"
bun "$SCRIPTS/dispatch-plan.js" --role fixture-driver --roles "$EVIDENCE/intake-roles.json" \
  --capabilities "$EVIDENCE/intake-catalog.json" --kind launch \
  --recommendation "$EVIDENCE/intake-plan.json" --fleet-input "$EVIDENCE/intake-facts/input.json" \
  --now 100000 --config-digest "$INTAKE_PIN" \
  --out "$EVIDENCE/intake-launch.json" > "$EVIDENCE/intake-launch.log"
bun "$SCRIPTS/dispatch-plan.js" --role fixture-driver --roles "$EVIDENCE/intake-roles.json" \
  --capabilities "$EVIDENCE/intake-catalog.json" --kind launch \
  --recommendation "$EVIDENCE/intake-plan.json" --fleet-input "$EVIDENCE/intake-facts/input.json" \
  --now 100000 --config-digest "$INTAKE_PIN" \
  --verify "$EVIDENCE/intake-native.json" > "$EVIDENCE/intake-verify.log"
test "$(tail -n 1 "$EVIDENCE/intake-verify.log")" = MATCH
INTAKE_HOLD=0
bun "$SCRIPTS/dispatch-plan.js" --role fixture-driver --roles "$EVIDENCE/intake-roles.json" \
  --capabilities "$EVIDENCE/intake-catalog.json" --kind launch \
  --recommendation "$EVIDENCE/intake-plan.json" --fleet-input "$EVIDENCE/intake-facts/input.json" \
  --now 100000 --config-digest "$INTAKE_PIN" --verify "$EVIDENCE/intake-native-missing-run.json" \
  --out "$EVIDENCE/intake-hold.json" > "$EVIDENCE/intake-hold.log" || INTAKE_HOLD=$?
test "$INTAKE_HOLD" -eq 2
bun -e 'const root = process.env.EVIDENCE;
const input = await Bun.file(root + "/intake-facts/input.json").json();
const plan = await Bun.file(root + "/intake-plan.json").json();
const pilot = await Bun.file(root + "/pilot-plan.json").json();
const pilotConfig = await Bun.file(root + "/pilot-config.json").json();
const launch = await Bun.file(root + "/intake-launch.json").json();
const hold = await Bun.file(root + "/intake-hold.json").json();
const brief = JSON.parse(launch.message);
if (pilot.disposition !== "launch" || pilot.selected.hostId !== "worker-a"
 || pilotConfig.intakeRouting !== false || "intakeSupport" in pilotConfig
 || plan.request.role !== "driver" || plan.disposition !== "launch"
 || plan.selected.environmentId !== "env-worker-a" || launch.environmentId !== "env-worker-a"
 || launch.projectId !== "project-worker-a" || launch.runtimeMode !== "full-access"
 || launch.modelSelection.instanceId !== "codex" || launch.modelSelection.model !== "gpt-6.1-sol"
 || JSON.stringify(launch.modelSelection.options) !== JSON.stringify([{id:"reasoningEffort",value:"high"}])
 || launch.clientRequestId !== "run:driver:task:a1" || !launch.title.includes(launch.clientRequestId)
 || launch.delegatedFrom.environmentId !== "env-personal-a" || launch.delegatedFrom.threadId !== "origin-thread"
 || launch.delegatedFrom.title !== "Implement task" || brief.routed !== true
 || brief.taskText !== input.intake.taskText || JSON.stringify(brief.scope) !== JSON.stringify(input.intake.scope)
 || brief.authority !== input.intake.authority || brief.grantCitation !== input.intake.grantCitation
 || !brief.acceptanceOnly.includes("AXSTACK-ACCEPT") || !brief.acceptanceOnly.includes("AXSTACK-HANDBACK")
 || !hold.terms.some(t => t.code === "run-started" && t.state === "unknown") || !hold.mismatches.length)
 throw Error("intake driver launch/readback contract mismatch");
console.log("PASS named-host pilot without support, automatic driver plan, keyed launch, MATCH and missing-run hold");'
```

Launch verification extends T1's `{thread,task?}` native-read input with
`recentRuns` from the same thread read and environmentId/projectId/fleetBinding
evidence. It checks thread identity/title/project, model/options/full-access and
latestRunId joined to a run with startedAt. Unreturned required fields stay
unknown; the negative drive must exit 2 rather than infer a started run.
The input snapshot, raw catalog, plan, launch and both verification reports stay
in EVIDENCE. Tests cover automatic-switch default false, explicit named host (pilot) without a
support record, unnamed support-record gating,
second-routing prevention, local staffing, native preflight exclusions and
semantic acceptance/hand-back/ambiguous-launch rules. Fixture MATCH proves only
saved-input binding: live runtime-grant support, cross-host same-key retry,
exact acceptance marker and one idempotent proceed remain driver-owned pilot
checks under fleet-verification.md. This recipe never dispatches or enables routing.

## Native inventory and terminal receipts (C3a)

Entry points: fleet-inventory.js (via selector), fleet-destination.js (via
fleet-dispatch.js), fleet-native-receipt.js and fleet-receipt.js (via dispatch-plan --verify).
Prerequisites: offline Launch/Doctor and synthetic saved native envelopes only.
No actual T3 call, credential, config edit, SSH agent or installed routing change.

```bash
doctor > "$EVIDENCE/fleet-receipt-doctor.log" 2>&1
bun run test tests/workflows/fleet-inventory.test.js \
  tests/workflows/dispatch-plan/fleet.test.js tests/workflows/fleet-contracts.test.js \
  > "$EVIDENCE/fleet-receipt-tests.log" 2>&1
bun "$SCRIPTS/dispatch-plan.js" --help > "$EVIDENCE/fleet-receipt-help.txt"
```

Proof: independent host/environment/project identities, remoteChild with null
local child, origin collisions/nested/pending dedup and unknown totals; valid
native destination controls then single-fact holds; T3 0.1.5 optional native
provider mode restrictions and cold project-read identity joined to complete
host-bound project-list pages, with conflict/pagination/access/provider holds
and unchanged exact catalog digests; current terminal continuation
versus old summary/run, pending children/questions, settings and host-qualified
candidate/base/path holds through real CLI subprocesses. Semantic runtime pins
reject removal/inversion and survive rewording. Tests neither authenticate saved
input nor grant aggregate authority. Run the package recipe to verify relative
import closure and no archive side effects. Repeat affected tests on the cached
minimum Bun. The [live procedure](../../../../skills/axstack/references/fleet-verification.md)
is a separate later C3/C6 action; remote authors stay DISABLED after checkpoint-ref
pilot failure. Effective fields unavailable from native APIs remain unknown.

The native inventory/receipt suite must spread a pending batch even when native totals are unknown, and accept a single completion marker followed by the required T3 PR trailer while rejecting conflicting markers.

The receipt drive also covers the T3 0.1.5 remote emitter's omitted options/null
result-run ID through a host/version/argument-bound native family observation.
Only a sole initial run with exact origin/destination final text can use that
join; continuations, conflicting settings, unknown facts and live/unknown family
members hold. The driver-owned acquisition procedure is in
[fleet dispatch](../../../../skills/axstack/references/fleet-dispatch.md#t3-015-initial-remote-receipt).
Read-only authenticated native RPC is distinct from agent execution. Offline
saved-live replay preserves raw bytes and uses labelled synthetic envelopes; it
proves no fresh dispatch, authentication, recovery or session lifecycle. Retain
named negative/mutation logs and rerun restored source green after the probes.

## Explicit local non-repository report workflows

Use the run's trusted protected offline launcher when the ordinary Launch recipe
is unsuitable; never run old root fixtures or use /dev/null as Git configuration.
With its private HOME, owned TMPDIR and read-only source/Git mounts, run:

```bash
bun run test tests/workflows/fleet-report-matrix.test.js \
  tests/workflows/fleet-brainstorm.test.js \
  tests/workflows/fleet-artifact.test.js \
  tests/workflows/fleet-artifact-receipt.test.js \
  tests/workflows/fleet-artifact-contracts.test.js \
  tests/workflows/fleet-route.test.js tests/workflows/fleet-route-eligibility.test.js \
  tests/workflows/dispatch-plan/fleet.test.js > "$EVIDENCE/local-artifact-tests.log" 2>&1
```

Proof: the actual dispatch-plan CLI emits a shared task for a synthetic No-project
article, with exact native environment/project/provider/model/options/runtime.
Absent scope, engineering/code-review roles, remote routes, mismatched native
reads, unsafe/overlapping ownership and changed artifact bytes hold. SHA-256
receipts need no fabricated Git revision; existing engineering tests remain.
Semantic instruction checks reject boundary removal/inversion and permit equivalent
wording. Helpers cannot prove filesystem ownership or authenticate supplied facts.
The driver's real No-project canary, installed support, Playwright exact-byte
publication review and live publication remain separately unverified.

Live nonrepo regression: include fleet-artifact-receipt tests for T3 0.1.5
shared parent scratch inheritance and deduplicated local task summaries. Preserve
raw native observations; require parent/path/run/byte bindings and reject stale
or conflicting evidence. Replay is not a new live dispatch.
Cover exact native title clipping at 72/73 UTF-16 units, the observed auditor
title, wrong projections, and independent version/remote/engineering exclusions.
A clipped title never replaces exact task/child/run/marker identity.

Brainstorm proof includes configured candidate and applicable judge roles through
selector/dispatch-plan/SHA-256 receipt, unavailable Opus/Fable holds and a
disclosed Neon absence without substitution, retired Grok holds for fresh runs, and isolated wrong workflow/role, null-repo engineering, local-only,
settings and ownership negatives. Rung/round triggers and independence remain
procedural; these synthetic saved catalogs prove no live provider execution.
After recipe edits, run `tests/workflows/public-docs.test.js` and
`tests/installer/package.test.js`, and execute the package dry-run recipe so the
inventory fixture stays synchronized. The driver's real native No-project
canary and independent review remain separate acceptance obligations.

The explicit matrix also drives pre-repository Align advice, standalone and
inherited auditor pairs on supported parent workflows (never the advice alias), nonversioned Improve
code/UI discovery and conditional shared advice. Direct caller roles and
inherited auditor roles stay distinct; cross-workflow leakage and unsupported
Spec/Tickets/Scout/Debug/Implement/Review-code/Verify/Watch workflows are rejected.
Improve routing was ambiguous before this mapping, not a proven runtime failure.
Nested Anatomy/Perf and article-review calls inherit only their routed phase.
Correct/Cleanup/VOA remain inline. Parent store/tracker/repository duties and
advice/arena triggers remain procedural prerequisites. See the shipped
[twenty-skill boundary matrix](../../../../skills/axstack/references/local-artifacts.md#workflow-and-inherited-role-matrix).
Positive fixture plans/receipts and semantic instruction mutation checks do not
prove any native dispatch, independent model execution or browser capture.
