import { lstatSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { agreedClock, COMPAT_LOCAL_VERSIONS, inspectFleetReceipt, projectedTitle, REQUEST_CLOCKS, START_CLOCKS }
  from './fleet-receipt.js';
import { bindFleet } from './fleet-dispatch.js';
import { canonical, record, time } from './fleet-config.js';
import { inside, isArtifact, normalizePath, overlaps } from './fleet-scope.js';
import { bindIntakePlan } from './fleet-route-plan.js';
import { ANTIGRAVITY_CLAUDE_ROLE_IDS, antigravityEfforts, modelFamily } from './model-binding.js';

const fleetFlags = ['--recommendation', '--fleet-input', '--now', '--config-digest'];
const tierFlags = ['--caller', '--caller-project-id', '--launch-context'];
const poolFlags = ['--pool', '--attempt-record', '--exhaustion', '--at'];
const receiptFlags = ['--failover-receipt', '--submission', '--expected-admission-digest'];
const flags = ['--role', '--roles', '--capabilities', '--kind', '--verify', '--out', ...fleetFlags, ...tierFlags,
  ...poolFlags, '--dispatch-key', '--environment', '--source-recommendation', ...receiptFlags];
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
// Tier-1 Stream Driver rows and their only effort (ROL-2 bundle shape).
const STREAM_DRIVER_EFFORTS = Object.freeze({ 'axstack-stream-driver': 'high', 'axstack-stream-driver-medium': 'medium' });
const isStreamDriver = (id) => Object.hasOwn(STREAM_DRIVER_EFFORTS, id);
// TIR-2: the closed mixed.json report-only triage seats a Tier-0 coordinator may task.
const COORDINATOR_TRIAGE_ROLE_IDS = Object.freeze(['axstack-research-requirements',
  ...['code', 'web'].flatMap((kind) => ['', '-sol', '-neon', '-neon-high'].map((s) => `axstack-research-${kind}${s}`)),
  ...['', '-terra', '-neon', '-neon-high'].map((s) => `axstack-explore-codebase${s}`),
  'axstack-advisor-codex', 'axstack-advisor-claude', 'axstack-advisor-neon', 'axstack-escalation-fable']);
// TIR-2: the only seats a coordinator may fail over, and only in repo scope.
const COORDINATOR_FAILOVER_ROLE_IDS = Object.freeze(['axstack-research-requirements', 'axstack-research-code',
  'axstack-research-web']);
const help = `Usage: bun dispatch-plan.js --role <id> --roles <roles.json>
  --capabilities <saved.json> --kind task|launch
  [--verify <native-reads.json>] [--out <report.json>]
  [--caller coordinator|driver [--caller-project-id <id>] [--launch-context <json>]]
  [--pool failover --attempt-record <a> --exhaustion <e> --at <ms> --dispatch-key <run:role:task>
   (--environment <env> | --source-recommendation <src> <fleet flags>)]
  [--verify <reads> --failover-receipt <admission> --submission <sub>
   (--dispatch-key <key> | --expected-admission-digest <sha256>)]
Example: bun dispatch-plan.js --role axstack-author --roles roles.json --capabilities capabilities.json --kind task

--role          Role ID from the supplied snapshot
--roles         Installed-style roles.json (version 1, roles array)
--capabilities  Saved orchestrator_capabilities JSON; reuse the run's saved snapshot
--kind          task emits target and, for axstack-author, isolation:"worktree"; launch emits modelSelection
--verify        Compare saved native thread/task reads; print evidence then MATCH or each mismatch
--out           Save the payload as full JSON here; stdout is an input/path/omitted-count summary
--recommendation Saved fleet-route recommendation; requires all following fleet flags
                 Also accepts a fleet-route plan result for a driver intake launch
--fleet-input   Saved complete selector input, including exact reviewed config bytes
--now           Injected nonnegative epoch-ms evaluation time matching the recommendation
--config-digest Run-pinned config SHA-256; must match facts and recommendation
--caller        Calling tier: coordinator (Tier 0) or driver (Tier 1); omitted keeps untiered plans.
                Stream Drivers (axstack-stream-driver, -medium) never take --kind task and
                launch only for --caller coordinator: same host without --recommendation, or
                remote with a fleet-route plan whose purpose is "stream-placement". Every other
                caller, kind or role given a stream-placement plan holds (tier-stream-placement).
                coordinator --kind task: only report-only triage seats (research-requirements,
                research-{code,web}{,-sol,-neon,-neon-high}, explore-codebase{,-terra,-neon,-neon-high},
                advisor-{codex,claude,neon}, escalation-fable).
                driver --kind launch: only a fleet-route intake plan (never stream-placement)
                or axstack-author.
--caller-project-id Coordinator's own projectId; with fleet inputs a coordinator --kind task must
                select its own environment (originEnvironmentId) and this project (local-only)
--launch-context Saved Stream Driver launch expectations; required for, and only valid with,
                --caller coordinator --role <Stream Driver> --kind launch --verify. JSON object:
                expectedEnvironmentId, expectedThreadId, expectedProjectId, expectedTitle,
                expectedStreamKey, expectedFirstRunId (non-empty strings) and
                expectedWorkspaceStrategy "worktree"|"existing_worktree"|"root".
                worktree also requires expectedRepoRoot, expectedWorktreePath, expectedBranch
                (not equal to optional expectedBaseRef) and 40-hex expectedBaseCommit;
                existing_worktree requires expectedWorktreePath; root requires expectedRepoRoot.
                Optional expectedBranch/expectedBaseCommit pin checkoutHead in any strategy.
                Optional expectedOriginCoordinatorId (non-empty) is required with --recommendation
                (a stream-placement plan) and must equal the plan's intake.coordinatorThreadId.
                With --recommendation, expectedWorktreePath/expectedRepoRoot are remote paths:
                verification classifies them (malformed fails remote-path; null or omitted is unknown).
--pool          failover: admit one quota-only hop from an Antigravity Claude seat (failover
                "claude") to claudeAgent at the same model and effort. Requires --attempt-record,
                --exhaustion, --at and --dispatch-key and --kind task (launch: failover-task-only).
                Partial or unknown pool flags exit 1; excludes --verify and --failover-receipt.
--attempt-record Saved primary attempt record: stage "submitted" (an "intent" record holds),
                scopeKind repo|local-artifact, dispatchKey, roleId, environmentId, serverVersion,
                projectId, primaryClientRequestId, expectedTitle, ownedEvidenceRoot,
                submittedTaskId, submittedChildThreadId, submittedChildRunId?; repo adds
                ownedRunEvidenceRoot; local-artifact adds ownedArtifactRoot, sourceWorkflow,
                sourceRecommendationDigest and sourceReservedRoots.
--exhaustion    Saved exhaustion evidence: dispatchKey, runId, roleId, failedAttempt {attemptId,
                taskStatus, threadRead, threadConfig, evidenceRoot, attemptRoot?}, successorKey
                ("<dispatchKey>:a<attempts+1>"), expectedTitle, nextEvidenceRoot, nextAttemptRoot?,
                attempts [{attemptId, taskId, providerInstanceId, model, status, evidenceRoot?}]
                and lineageComplete.
--at            Failover decision time in epoch ms (digits only); at most one hour after the
                native failure time (task_status or failed run completedAt/endedAt/failedAt)
--dispatch-key  run:role:task key; with --failover-receipt it must equal pool.dispatchKey
--environment   Saved t3_environment_read value {environmentId, serverVersion}. Repo admission
                requires it (environment-required); local-artifact admission may pass it and it
                must equal fleet-input nativeDestination.environment.value (environment-mismatch).
--source-recommendation Primary local-artifact recommendation whose SHA-256 equals
                sourceRecommendationDigest. Local-artifact admission also needs the successor
                claudeAgent --recommendation with --fleet-input, --now and --config-digest
                (any missing: artifact-failover-inputs-required); it must place on the origin host.
                Repo admission and verification reject fleet inputs (repo-mode-no-fleet-inputs).
--failover-receipt Frozen admission report (its exact bytes) for split --verify of the first
                send; requires --verify, --submission (failover-submission-required) and
                --dispatch-key or --expected-admission-digest (admission-key-required).
                Local-artifact verification also requires the successor fleet flags.
--submission    Saved {clientRequestId, expectedAdmissionDigest, environmentId, projectId,
                nativeResponse {taskId, childThreadId, childRunId}} of the successor send.
--expected-admission-digest SHA-256 of the frozen admission bytes, instead of --dispatch-key
--help          Show all flags and exit codes

Read-only inputs: reads supplied JSON, spawns adjacent resolve-models.js, writes stdout/stderr.
Local launch-context verification also resolves supplied paths with realpath (metadata reads only);
remote stream-placement paths are compared lexically and never resolved on this host.
Writes only the caller's --out path when supplied; no retained state.
Results name input paths. Plan output over 4096 bytes requires --out.
Large verification retains its exit code, prints mismatches and advises --out on stderr.
An unwritable --out still prints verification mismatches and retains exit 2.
An omitted provider label is unknown; exact instance/model/options/mode checks still apply.
Verification input: {"thread": <t3_thread_read.thread>, "task": <task_status (optional)>}.
Save structured native data, not message text or requested dispatch settings.
thread fields: threadId (required non-empty ID), providerInstanceId, model, runtimeMode, options (if returned).
task fields: childThreadId (or remoteChild.threadId), providerInstanceId, model, options (if returned).
When task is supplied, its child thread ID must equal thread.threadId.
Local and remote child IDs must agree when both are returned.
Remote reads also require envelope environmentId matching task.remoteChild.environmentId.
Compare every returned setting; conflicting reads hold. Unreturned fields are unknown
and hold required checks; never fill them from the plan or catalog.
Never dispatches or changes snapshots. Reuse recorded exact model pins as given.
Fleet --capabilities is the selected destination's raw saved catalog, digest-bound
by its destination facts. It is never the origin catalog by default.
Fleet verification requires environmentId/projectId and fleetBinding alongside
the native thread/task reads. C3 collects that host-qualified evidence envelope.
Optional input.nativeDestination validates saved native forwarded reads.
Explicit local-artifact scope requires those reads and kind task; emits isolation:"shared".
artifactScope is preserved evidence only, never a native tool argument.
Artifact verification also requires artifactScope and independently checked isolation.
Optional --verify fleetAttempt/fleetReceipt validates host-qualified terminal facts;
--out retains per-term receipt evidence. Synthetic bindings cannot authenticate reads.
--caller coordinator checks Tier-0 Stream Driver launches (same host, or remote only through a stream-placement intake plan) and report-only triage; --kind task stays local-only. A plan grants no launch authority.
Driver intake launches emit environmentId/projectId, delegatedFrom (including title),
clientRequestId, title and an acceptance-only message from the checked intake plan.
Driver --verify additionally uses native thread.title/projectId/latestRunId and
recentRuns from t3_thread_read (runId and nonempty startedAt); missing stays unknown.
Stream Driver --launch-context verification reads: environmentId, thread (with branch and
worktreePath), threadConfig {environmentId, result: read-only t3_thread_configure},
checkoutHead {environmentId, worktreePath, headSha, symbolicBranch}, recentRuns,
projectWorkspaceRoot (root strategy) and firstRun {runId, status, finalResponse, textTruncated}
or complete first-run items with hasMore false. Paths compare by realpath on this host;
an unresolvable path stays unknown. A required checkoutHead must be attached (symbolicBranch).
With a stream-placement --recommendation, verification also requires reads.fleetBinding
{configDigest, destinationSnapshotId, destinationCapabilitiesDigest} equal to the plan's and
the saved native reads.launchReceipt {submittedClientRequestId (the t3_thread_launch
clientRequestId), threadId, firstRunId (returned thread and run)} equal to the plan's
clientRequestId, expectedThreadId and expectedFirstRunId; the context's environment, project,
title, stream key and origin Coordinator must equal the plan's. When expectedEnvironmentId is
not the plan's originEnvironmentId, paths are remote: every supplied path (expectedWorktreePath,
expectedRepoRoot, thread.worktreePath, projectWorkspaceRoot, checkoutHead.worktreePath), in any
strategy, must be canonical absolute (non-empty; no NUL, C0, DEL or C1 control character,
relative, ., .., // or trailing /) or remote-path fails; an omitted or null one stays unknown,
except a root strategy's native null thread.worktreePath.
After trailing checkpoint items, the last first-run item must be a completed assistant_message
with sourceThreadId expectedThreadId, visibility "local" and createdBy "agent" (and any
senderThreadId equal to expectedThreadId): a missing field is unknown, a conflicting one fails.
It requires one standalone AXSTACK-ACCEPT <expectedStreamKey> <expectedThreadId> line
and no AXSTACK-HANDBACK.
Pool failover admission reports 10 terms in order: role-failover, exhaustion-run,
exhaustion-binding, exhaustion-class, exhaustion-attempt, exhaustion-fresh, single-hop,
parity-model, parity-effort, artifact-isolation. Only 10/10 pass emits the claudeAgent target
(resolve-models.js --provider claude --model <role.model> --effort <role thinking>; one effort
option, no fastMode or ultracode) with pool metadata {requested, effective, reason, dispatchKey,
scopeKind, environmentId, serverVersion, capabilitiesDigest, projectId, sourceAttemptId,
sourceTaskId, sourceChildThreadId, nativeFailureMs, firstSendDeadlineMs (+1 hour),
successorKey, expectedTitle, nextEvidenceRoot, sourceWorkflow?, successorRecommendationDigest?,
evidence}; any fail or unknown exits 2 with no target. exhaustion-class matches task_status
error/code against built-in quota signatures. This release ships none, so it stays unknown;
no flag adds one. Auth, timeout, refusal and permission errors fail.
Primary evidence needs the primary title and clientRequestId, non-empty string task, child
thread and run IDs bound to the submission (a populated remoteChild must be an object naming
the attempt host and submitted child), non-empty string host environmentId and
serverVersion joins (an unreturned side is unknown; a populated null, empty or non-string value
fails), and one failed native row for the submitted run. A populated thread status other than
idle/failed/error contradicts the failure, as does any populated task workState other than
result_available, hasPendingQuestion or thread blockedOnThreadWait other than false,
pendingApproval, pendingBackgroundTasks other than [] or pendingRequestCount other than 0. Every populated
providerInstanceId, provider label, model and executedModel on the task, thread, thread config
(a malformed wrapper holds), matched run row, lineage row and local-artifact source must bind
Antigravity and the role model; any claudeAgent row fails. The submitted run must be the latest
visible run in any array order: populated task latestTerminalRunId/Status and thread latestRunId
name that failure, no other row has an equal or higher ordinal or a later terminal, request or
start time, a runCount below the distinct visible rows fails, and an unordered row or a runCount
beyond them holds unless a native pointer names the run. Otherwise task error, code and time are not attributed (class and
freshness stay unknown); a run-row error/code must agree with the task's. Lineage rows need
attemptId, provider and status (duplicate IDs fail), and every returned option map is exact.
Repo nextEvidenceRoot is <ownedRunEvidenceRoot>/failover-<sha256(successorKey)>, absent or empty;
a link entry (even dangling) or linked ancestor on a successor root holds. Every prior, source
and reserved root (source and successor-only, normalized) is compared after resolving links
(realpath of its deepest entry plus the missing tail), where / contains every path; repo
failed and next evidence roots must also resolve inside ownedRunEvidenceRoot;
local-artifact successors reserve the primary roots and keep its workflow and request.
--caller coordinator fails over only repo axstack-research-{requirements,code,web}
(else tier-coordinator-no-failover). Successor root probes read path metadata only.
Split --verify (no plan) checks admission identity and catalog digest, submission identity,
4-source executedModel agreement (task, thread, matched recent run, receipt status and thread;
any populated provider label must be claude/claudeAgent;
absent falls back to configured model and effort; duplicate run rows hold), one joined successor
run (every populated requestedAt/requestedAtMs and startedAt/startedAtMs on the top-level and
receipt rows agrees; every populated childRunId/latestTerminalRunId names it), the expected title (72-unit
projection only for 0.1.5/0.1.13 local-artifact or 0.1.13 repo), and native requestedAt within [nativeFailureMs, firstSendDeadlineMs], even
when verified later. Local-artifact verification replays the recommendation at its evaluatedAt
(not after --now), binds selected, native destination and pool T3 versions, and joins
fleetAttempt/fleetReceipt before promotion; without a receipt it is config-only.
Terms report pass/fail/unknown/n/a with evidence; never an authority verdict.
Exit codes: 0 ok, 1 error, 2 hold (including incomplete read-back).
`;

function hold(message) {
  throw Object.assign(new Error(message), { exitCode: 2 });
}

function argumentsFrom(args) {
  const options = {};
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i];
    if (!flags.includes(flag)) throw new Error(`unexpected argument ${flag}; use --help`);
    const value = args[i + 1];
    if (!nonempty(value) || value.startsWith('--')) throw new Error(`expected value after ${flag}; pass ${flag} <value>`);
    if (flag in options) throw new Error(`duplicate argument ${flag}; pass it once`);
    options[flag] = value;
  }
  for (const flag of ['--role', '--roles', '--capabilities', '--kind']) {
    if (!options[flag]) throw new Error(`expected ${flag}; pass ${flag} <value>`);
  }
  if (poolFlags.some((flag) => options[flag])) {
    for (const flag of [...poolFlags, '--dispatch-key']) if (!options[flag]) throw new Error(`expected ${flag} for --pool failover`);
    if (options['--pool'] !== 'failover') throw new Error('expected --pool failover');
    if (!/^\d+$/.test(options['--at'])) throw new Error('expected --at <nonnegative integer epoch ms>');
    for (const flag of ['--verify', ...receiptFlags]) if (options[flag]) throw new Error(`--pool failover excludes ${flag}`);
  } else {
    // Failover admission and split verification hold partial fleet inputs themselves
    // (local-artifact needs them all; repo none), so only ordinary plans exit 1 here.
    if (!options['--failover-receipt'] && fleetFlags.some((flag) => options[flag])) {
      for (const flag of fleetFlags) if (!options[flag]) throw new Error(`expected ${flag} for fleet binding`);
    }
    for (const flag of ['--environment', '--source-recommendation']) {
      if (options[flag]) throw new Error(`${flag} requires --pool failover`);
    }
    if (options['--dispatch-key'] && !options['--failover-receipt']) {
      throw new Error('--dispatch-key requires --pool failover or --failover-receipt');
    }
  }
  if ((options['--submission'] || options['--expected-admission-digest']) && !options['--failover-receipt']) {
    throw new Error('--submission and --expected-admission-digest require --failover-receipt');
  }
  if (options['--failover-receipt'] && !options['--verify']) throw new Error('--failover-receipt requires --verify <reads>');
  if (!['task', 'launch'].includes(options['--kind'])) throw new Error('expected --kind task|launch; pass --kind task or --kind launch');
  const caller = options['--caller'];
  if (caller !== undefined && !['coordinator', 'driver'].includes(caller)) {
    throw new Error('expected --caller coordinator|driver; pass --caller coordinator or --caller driver');
  }
  if (options['--caller-project-id'] && caller !== 'coordinator') {
    throw new Error('--caller-project-id requires --caller coordinator');
  }
  if (options['--launch-context'] && !(caller === 'coordinator' && isStreamDriver(options['--role'])
    && options['--kind'] === 'launch' && options['--verify'])) {
    throw new Error('--launch-context requires --caller coordinator --role <Stream Driver> --kind launch --verify');
  }
  return options;
}

// TIR-1 (2) and TIR-2 caller tiers; omitted --caller leaves non-Stream-Driver plans unchanged.
function tierGap(args, readRecommendation) {
  const { '--caller': caller, '--kind': kind, '--role': role } = args;
  // TIR-2: a coordinator failover request takes the failover-specific hold before any generic seat gate.
  if (caller === 'coordinator' && (args['--pool'] || args['--failover-receipt'])) {
    const scopeKind = args['--pool'] ? readJSON(args['--attempt-record'])?.scopeKind
      : readJSON(args['--failover-receipt'])?.pool?.scopeKind;
    if (kind !== 'task' || !COORDINATOR_FAILOVER_ROLE_IDS.includes(role) || scopeKind !== 'repo') {
      return 'tier-coordinator-no-failover';
    }
  }
  // PLC-2: only a Coordinator Stream Driver launch binds a stream-placement intake plan. Failover
  // requests keep their own fleet-input holds, so their recommendation is not read here.
  const failover = Boolean(args['--pool'] || args['--failover-receipt']);
  const saved = readRecommendation && !failover ? readRecommendation().value : null;
  const placement = saved?.kind === 'intake-plan' && saved?.purpose === 'stream-placement';
  if (isStreamDriver(role)) {
    if (kind === 'task') return 'tier-launch-only';
    if (caller !== 'coordinator') return 'tier-coordinator-only';
  }
  if (caller === 'coordinator') {
    if (kind === 'launch' && (!isStreamDriver(role) || (args['--recommendation'] && !placement))) return 'tier-coordinator-launch';
    if (kind === 'task' && !COORDINATOR_TRIAGE_ROLE_IDS.includes(role)) return 'tier-coordinator-report-only';
  }
  if (saved?.purpose === 'stream-placement' && !(caller === 'coordinator' && kind === 'launch' && isStreamDriver(role))) {
    return 'tier-stream-placement';
  }
  if (caller === 'driver' && kind === 'launch' && !(args['--recommendation']
    ? (saved ?? readRecommendation().value)?.kind === 'intake-plan' : role === 'axstack-author')) return 'tier-driver-launch';
  return null;
}

// Mirror the installed bundle allowlist (src/roles.js) for the row this plan or verification uses.
function roleBindingGap(role) {
  const effort = isStreamDriver(role.id) ? STREAM_DRIVER_EFFORTS[role.id] : null;
  if (effort && (role.provider !== 'claude' || role.modelClass !== 'opus' || role.model !== 'claude-opus-5-5'
    || role.thinkingOptionId !== effort || role.modeId !== 'bypassPermissions')) {
    return `Stream Driver requires claude/opus claude-opus-5-5 ${effort} bypassPermissions`;
  }
  const antigravity = role.provider === 'antigravity';
  const claude = antigravity && modelFamily(role.model) === 'claude';
  if (antigravity) {
    if (Object.hasOwn(role, 'modelClass')) return 'Antigravity takes no modelClass';
    if (role.modeId !== 'full-access') return 'Antigravity requires modeId full-access';
    if (!antigravityEfforts(role.model)?.includes(role.thinkingOptionId)) return 'Antigravity requires an allowlisted pin and effort';
    if (claude && !ANTIGRAVITY_CLAUDE_ROLE_IDS.includes(role.id)) return 'not an Antigravity Claude seat';
  }
  if (claude ? role.failover !== 'claude' : Object.hasOwn(role, 'failover')) {
    return 'failover "claude" is required on, and only on, Antigravity Claude seats';
  }
  const keys = Object.keys(role);
  if (claude && keys.indexOf('failover') < keys.indexOf('model')) return 'failover must follow model';
  return null;
}

// Antigravity child tasks need the catalog's execution facts: Claude pins need all of them
// proven; Neon keeps catalogs that omit them and rejects only explicit denials.
function antigravityCatalogGap(catalog, model) {
  const provider = catalog?.providers?.find((p) => p?.providerInstanceId === 'antigravity');
  const { canRunChildTask, constraints, runtimeModes } = provider ?? {};
  const noConstraints = Array.isArray(constraints) && constraints.length === 0;
  const fullAccess = Array.isArray(runtimeModes) && runtimeModes.includes('full-access');
  if (modelFamily(model) === 'claude') {
    return canRunChildTask === true && noConstraints && fullAccess && catalog.runtimeMode === 'full-access' ? null
      : 'Antigravity Claude requires canRunChildTask, no constraints and full-access runtime modes';
  }
  return canRunChildTask === false || (constraints !== undefined && !noConstraints)
    || (runtimeModes !== undefined && !fullAccess) ? 'Antigravity denies full-access child tasks' : null;
}

// PLC-2: one read of --recommendation; the tier gate and the binder share this snapshot.
function recommendationSnapshot(path) {
  let snapshot;
  return () => {
    if (!snapshot) {
      try {
        const text = readFileSync(path, 'utf8');
        snapshot = { text, value: JSON.parse(text) };
      } catch (error) { throw new Error(`${error.message}; pass a readable, valid JSON file: ${path}`); }
    }
    return snapshot;
  };
}

function readJSON(path) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw new Error(`${error.message}; pass a readable, valid JSON file: ${path}`); }
}

function normalizedOptions(options) {
  const entries = Array.isArray(options) ? options.map((option) => [option?.id, option?.value])
    : options && typeof options === 'object' ? Object.entries(options) : null;
  if (!entries || entries.some(([id, value]) => typeof id !== 'string' || !id.trim()
    || !['string', 'boolean'].includes(typeof value))
    || new Set(entries.map(([id]) => id)).size !== entries.length) return null;
  return JSON.stringify(entries.sort(([left], [right]) => left.localeCompare(right)));
}

function verify(configuration, provider, model, options, fleet) {
  const mismatches = [];
  const terms = [];
  const { thread, task } = configuration ?? {};
  const sources = [thread, task].filter((source) => source && typeof source === 'object');
  const compare = (field, expected, observed, equal = expected === observed) => {
    if (fleet?.launch) terms.push({ code: field, state: equal ? 'pass' : observed == null || expected == null ? 'unknown' : 'fail',
      evidence: { expected, observed: observed ?? null } });
    if (!equal) mismatches.push(`${field}: ${observed == null || expected == null ? 'unknown' : 'fail'}; `
      + `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed) ?? 'missing'}`);
  };
  compare('threadId', 'non-empty native thread ID', thread?.threadId, nonempty(thread?.threadId));
  // A field is unknown only when neither native read returns it.
  for (const [field, nativeField, expected] of [
    ['instanceId', 'providerInstanceId', provider], ['model', 'model', model],
    ['options', 'options', options], ['runtimeMode', 'runtimeMode', 'full-access'],
  ]) {
    const observed = sources.map((source) => source[nativeField]).filter((value) => value != null);
    if (!observed.length) compare(field, expected, undefined);
    for (const value of observed) compare(field, expected, value,
      field === 'options' ? normalizedOptions(expected) === normalizedOptions(value) : expected === value);
  }
  if (task != null) {
    if (task.childThreadId != null && task.remoteChild?.threadId != null) {
      compare('childThreadId', task.remoteChild.threadId, task.childThreadId);
    }
    if (task.remoteChild != null) {
      compare('remoteChild.environmentId', configuration?.environmentId, task.remoteChild.environmentId,
        nonempty(configuration?.environmentId) && task.remoteChild.environmentId === configuration.environmentId);
    }
    const childId = task.remoteChild?.threadId ?? task.childThreadId;
    compare('childThreadId', thread?.threadId, childId,
      nonempty(thread?.threadId) && childId === thread.threadId);
  }
  // T3 may omit the provider label: the exact instance ID is its binding.
  const labels = sources.map((source) => source.provider).filter((value) => value != null);
  for (const label of labels) compare('provider', provider, label,
    (label === 'claude' ? 'claudeAgent' : label) === provider);
  if (fleet) {
    for (const [field, expected] of Object.entries(fleet.destination)) compare(field, expected, configuration?.[field]);
    for (const [field, expected] of Object.entries(fleet.fleetBinding)) compare(field, expected, configuration?.fleetBinding?.[field]);
    if (fleet.launch) {
      compare('launch-title', fleet.launch.title, thread?.title);
      compare('launch-project', fleet.destination.projectId, thread?.projectId);
      const runs = configuration?.recentRuns;
      const run = Array.isArray(runs) ? runs.find((r) => r.runId === thread?.latestRunId) : null;
      const runEvidence = thread?.latestRunId === undefined || (run && run.startedAt === undefined) ? undefined : runs;
      compare('run-started', 'native latest run with startedAt', runEvidence,
        nonempty(thread?.latestRunId) && nonempty(run?.startedAt));
    }
    if (fleet.artifactScope) {
      compare('artifactScope', fleet.artifactScope, configuration?.artifactScope,
        canonical(fleet.artifactScope) === canonical(configuration?.artifactScope));
      compare('isolation', 'shared', configuration?.isolation);
    }
  }
  let receiptTerms;
  if (fleet && configuration?.fleetReceipt !== undefined) {
    receiptTerms = inspectFleetReceipt(configuration.fleetReceipt, {
      attempt: configuration.fleetAttempt, recommendation: fleet.recommendation,
      recommendationJSON: fleet.recommendationJSON, now: fleet.now, ...fleet.failover,
    });
    for (const term of receiptTerms) if (term.state !== 'pass') mismatches.push(`${term.code}: ${term.state}; evidence ${JSON.stringify(term.evidence)}`);
  }
  return { mismatches, ...(fleet?.launch ? { terms } : {}), ...(receiptTerms ? { receiptTerms } : {}), ...(!labels.length ? {
    providerEvidence: `provider: unknown; expected ${JSON.stringify(provider)}; observed missing; `
      + 'provider binding checked via instanceId and saved capabilities',
  } : {}) };
}

const LAUNCH_CONTEXT_FIELDS = ['expectedEnvironmentId', 'expectedThreadId', 'expectedProjectId', 'expectedTitle',
  'expectedStreamKey', 'expectedFirstRunId'];
const WORKSPACE_FIELDS = { worktree: ['expectedRepoRoot', 'expectedBranch', 'expectedWorktreePath', 'expectedBaseCommit'],
  existing_worktree: ['expectedWorktreePath'], root: ['expectedRepoRoot'] };

// expectedOriginCoordinatorId is optional locally and required with a stream-placement --recommendation.
function launchContext(path, placement) {
  const lc = readJSON(path);
  const invalid = (reason) => { throw new Error(`launch-context ${reason}; pass a valid --launch-context <json>`); };
  if (!lc || typeof lc !== 'object' || Array.isArray(lc)) invalid('must be an object');
  const strategy = lc.expectedWorkspaceStrategy;
  const required = typeof strategy === 'string' && Object.hasOwn(WORKSPACE_FIELDS, strategy) ? WORKSPACE_FIELDS[strategy]
    : invalid('expectedWorkspaceStrategy must be worktree, existing_worktree or root');
  // A stream-placement context's paths are remote: verifyLaunch classifies them (malformed fails
  // remote-path, null or omitted is unknown) instead of this local shape check.
  const remotePaths = placement ? ['expectedWorktreePath', 'expectedRepoRoot'] : [];
  for (const field of [...LAUNCH_CONTEXT_FIELDS, ...required]) {
    if (!remotePaths.includes(field) && !nonempty(lc[field])) invalid(`requires ${field}`);
  }
  if (placement && !nonempty(lc.expectedOriginCoordinatorId)) invalid('requires expectedOriginCoordinatorId with --recommendation');
  for (const field of ['expectedWorktreePath', 'expectedRepoRoot', 'expectedBranch', 'expectedBaseRef', 'expectedBaseCommit',
    'expectedOriginCoordinatorId']) {
    if (!remotePaths.includes(field) && lc[field] !== undefined && !nonempty(lc[field])) {
      invalid(`${field} must be a non-empty string`);
    }
  }
  if (lc.expectedBaseCommit !== undefined && !/^[0-9a-f]{40}$/.test(lc.expectedBaseCommit)) invalid('expectedBaseCommit must be 40 hex');
  if (lc.expectedWorkspaceStrategy === 'worktree' && lc.expectedBranch === lc.expectedBaseRef) {
    invalid('expectedBranch must differ from expectedBaseRef');
  }
  return lc;
}

const realpath = (path) => {
  if (!nonempty(path)) return null;
  try { return realpathSync(path); } catch { return null; }
};
// PLC-3: a remote host's path is never resolved here; a present path must be canonical absolute
// (no relative, ., .., // or trailing /) and resolves to itself, else false (a fail, never unknown).
// An empty string, NUL or other C0/DEL/C1 control character is present and malformed; only null/undefined is omitted.
const lexical = (path) => {
  if (path == null) return null;
  return typeof path === 'string' && path.startsWith('/')
    && [...path].every((c) => c.charCodeAt(0) > 31 && !(c.charCodeAt(0) >= 127 && c.charCodeAt(0) <= 159))
    && (path === '/' || path.slice(1).split('/').every((s) => s !== '' && s !== '.' && s !== '..')) ? path : false;
};
// Observed path evidence is unknown unless the observed and expected paths all resolve.
const pathSeen = (observed, ...resolved) => (observed == null || resolved.every((v) => v !== null) ? observed : undefined);
const samePath = (a, b) => typeof a === 'string' && a === b;

// Native activity metadata that may follow the final outbound message of a completed run.
const TERMINAL_ITEM_TYPES = ['checkpoint'];
// A Driver's own outbound message needs all three native provenance fields: a returned conflict
// (including a foreign senderThreadId) fails; any missing field is unknown.
function provenance(item, threadId) {
  const fields = [[item.sourceThreadId, threadId], [item.visibility, 'local'], [item.createdBy, 'agent']];
  if (fields.some(([seen, want]) => seen !== undefined && seen !== want)
    || (item.senderThreadId !== undefined && item.senderThreadId !== threadId)) return 'fail';
  return fields.some(([seen]) => seen === undefined) ? 'unknown' : 'pass';
}

// The Driver's final first-run response: a firstRun summary or complete native items.
function firstResponse(reads, runId, threadId) {
  const run = reads.firstRun;
  if (run !== undefined) {
    const evidence = { runId: run?.runId, status: run?.status, textTruncated: run?.textTruncated };
    if (run?.runId !== runId || (run.status !== undefined && run.status !== 'completed')) return { state: 'fail', evidence };
    const complete = run.status === 'completed' && typeof run.finalResponse === 'string' && run.textTruncated !== true;
    return { state: complete ? 'pass' : 'unknown', evidence, text: complete ? run.finalResponse : undefined };
  }
  if (!Array.isArray(reads.items)) return { state: 'unknown', evidence: null };
  const items = reads.items.filter((item) => item?.runId === runId).sort((a, b) => a.position - b.position);
  let end = items.length;
  while (end > 0 && TERMINAL_ITEM_TYPES.includes(items[end - 1].type)) end -= 1;
  const last = items[end - 1];
  const evidence = { hasMore: reads.hasMore, trailingTerminal: items.length - end, last: last ? { position: last.position,
    type: last.type, status: last.status, sourceThreadId: last.sourceThreadId, visibility: last.visibility,
    createdBy: last.createdBy, senderThreadId: last.senderThreadId, textTruncated: last.textTruncated,
    nextTextOffset: last.nextTextOffset } : null };
  if (reads.hasMore !== false || !last) return { state: 'unknown', evidence };
  const origin = provenance(last, threadId);
  if (last.type !== 'assistant_message' || origin === 'fail') return { state: 'fail', evidence };
  const complete = origin === 'pass' && last.status === 'completed' && typeof last.text === 'string'
    && last.textTruncated !== true && last.nextTextOffset == null;
  return { state: complete ? 'pass' : 'unknown', evidence, text: complete ? last.text : undefined };
}

// Each pair is [matches, observed]: any observed conflict fails, else an unreturned value is unknown.
const pairState = (pairs) => (pairs.some(([ok, seen]) => seen !== undefined && !ok) ? 'fail'
  : pairs.some(([, seen]) => seen === undefined) ? 'unknown' : 'pass');
// Observed value for a pair over several inputs: unknown when any is unreturned.
const seenOf = (...values) => (values.some((v) => v === undefined) ? undefined : values[0]);

// Non-passing terms as mismatch lines (code: state; evidence).
const failedTerms = (terms) => terms.filter((t) => !['pass', 'n/a'].includes(t.state))
  .map((t) => `${t.code}: ${t.state}; evidence ${JSON.stringify(t.evidence) ?? 'null'}`);

// TIR-3: a coordinator's Stream Driver launch verification over saved native reads.
function verifyLaunch(reads, lc, provider, model, options, fleet) {
  const r = reads ?? {};
  const t = r.thread ?? {};
  const terms = [];
  // Each pair is [matches, observed]; any observed conflict fails, else an unreturned value is unknown.
  const check = (code, pairs, evidence) => terms.push({ code, evidence: evidence ?? null, state: pairState(pairs) });
  const same = (code, expected, observed) => check(code, [[observed === expected, observed]], { expected, observed });
  same('environment', lc.expectedEnvironmentId, r.environmentId);
  same('thread-id', lc.expectedThreadId, t.threadId);
  same('thread-project', lc.expectedProjectId, t.projectId);
  same('thread-title', lc.expectedTitle, t.title);
  same('thread-instance', provider, t.providerInstanceId);
  same('thread-model', model, t.model);
  same('runtimeMode', 'full-access', t.runtimeMode);
  if (fleet) {
    // PLC-3: the context, the stream-placement plan and the native launch receipt name one launch.
    same('plan-environment', fleet.destination.environmentId, lc.expectedEnvironmentId);
    same('plan-project', fleet.destination.projectId, lc.expectedProjectId);
    same('plan-title', fleet.launch.title, lc.expectedTitle);
    same('plan-stream-key', fleet.intake.streamKey, lc.expectedStreamKey);
    same('plan-coordinator', fleet.intake.coordinatorThreadId, lc.expectedOriginCoordinatorId);
    const binding = r.fleetBinding;
    check('fleet-binding', Object.entries(fleet.fleetBinding).map(([field, want]) => [binding?.[field] === want, binding?.[field]]),
      { expected: fleet.fleetBinding, observed: binding ?? null });
    const receipt = r.launchReceipt;
    check('launch-receipt', [[receipt?.submittedClientRequestId === fleet.launch.clientRequestId, receipt?.submittedClientRequestId],
      [receipt?.threadId === lc.expectedThreadId, receipt?.threadId],
      [receipt?.firstRunId === lc.expectedFirstRunId, receipt?.firstRunId]],
    { expected: { submittedClientRequestId: fleet.launch.clientRequestId, threadId: lc.expectedThreadId,
      firstRunId: lc.expectedFirstRunId }, observed: receipt ?? null });
  }
  const remote = Boolean(fleet) && lc.expectedEnvironmentId !== fleet.originEnvironmentId;
  if (remote) {
    // Every supplied remote path is checked, whatever the strategy compares below.
    const supplied = { expectedWorktreePath: lc.expectedWorktreePath, expectedRepoRoot: lc.expectedRepoRoot,
      'thread.worktreePath': t.worktreePath, projectWorkspaceRoot: r.projectWorkspaceRoot,
      'checkoutHead.worktreePath': r.checkoutHead?.worktreePath };
    const malformed = Object.entries(supplied).filter(([, path]) => lexical(path) === false).map(([field]) => field);
    terms.push({ code: 'remote-path', state: malformed.length ? 'fail' : 'pass', evidence: { malformed } });
  }
  const resolve = remote ? lexical : realpath;
  // Remote path evidence: null is missing like omitted (unknown); a root thread's native null stays below.
  const evidence = (path) => (remote && path === null ? undefined : path);
  const strategy = lc.expectedWorkspaceStrategy;
  const threadPath = evidence(t.worktreePath);
  const projectPath = evidence(r.projectWorkspaceRoot);
  const vcp = resolve(strategy === 'root' ? lc.expectedRepoRoot : lc.expectedWorktreePath);
  const checkout = resolve(threadPath);
  const repoRoot = strategy === 'worktree' ? resolve(lc.expectedRepoRoot) : null;
  const projectRoot = resolve(projectPath);
  check('workspace', strategy === 'root'
    ? [[t.worktreePath === null, t.worktreePath],
      [samePath(projectRoot, vcp), pathSeen(projectPath, projectRoot, vcp)]]
    : strategy === 'worktree'
      ? [[samePath(checkout, vcp) && typeof repoRoot === 'string' && checkout !== repoRoot,
        pathSeen(threadPath, checkout, vcp, repoRoot)], [t.branch === lc.expectedBranch, t.branch]]
      : [[samePath(checkout, vcp), pathSeen(threadPath, checkout, vcp)]],
  { strategy, verifiedCheckoutPath: vcp, worktreePath: t.worktreePath, branch: t.branch,
    projectWorkspaceRoot: r.projectWorkspaceRoot });
  if (strategy === 'worktree' || lc.expectedBranch !== undefined || lc.expectedBaseCommit !== undefined) {
    const head = r.checkoutHead ?? {};
    const headObserved = evidence(head.worktreePath);
    const headPath = resolve(headObserved);
    check('checkout-head', [[head.environmentId === lc.expectedEnvironmentId, head.environmentId],
      [samePath(headPath, vcp), pathSeen(headObserved, headPath, vcp)],
      [typeof head.symbolicBranch === 'string' && head.symbolicBranch.length > 0, head.symbolicBranch],
      ...(lc.expectedBranch === undefined ? [] : [[head.symbolicBranch === lc.expectedBranch, head.symbolicBranch]]),
      ...(lc.expectedBaseCommit === undefined ? [] : [[head.headSha === lc.expectedBaseCommit, head.headSha]])],
    { expectedBranch: lc.expectedBranch, expectedBaseCommit: lc.expectedBaseCommit, observed: r.checkoutHead });
  } else terms.push({ code: 'checkout-head', state: 'n/a', evidence: 'no branch or base commit expected' });
  const config = r.threadConfig ?? {};
  const selection = config.result?.modelSelection ?? {};
  check('thread-config', [[config.environmentId === lc.expectedEnvironmentId, config.environmentId],
    [config.result?.threadId === lc.expectedThreadId, config.result?.threadId],
    [selection.instanceId === provider, selection.instanceId], [selection.model === model, selection.model],
    [normalizedOptions(selection.options) === normalizedOptions(options), selection.options],
    ...(config.result?.runtimeMode === undefined ? [] : [[config.result.runtimeMode === 'full-access', config.result.runtimeMode]])],
  r.threadConfig);
  const runs = r.recentRuns;
  const run = Array.isArray(runs) ? runs.find((v) => v?.runId === lc.expectedFirstRunId) : undefined;
  check('first-run', Array.isArray(runs) && !run ? [[false, null]]
    : [[run?.status === 'completed', run?.status], [nonempty(run?.startedAt), run?.startedAt],
      ...(run?.ordinal === undefined ? [] : [[run.ordinal === 1, run.ordinal]])], run ?? null);
  // Populated run bindings must match; absent ones fall back to the thread and configure reads above.
  const bindings = [['providerInstanceId', provider], ['model', model], ['executedModel', model]];
  check('run-binding', run ? bindings.map(([field, expected]) => [run[field] == null || run[field] === expected, null])
    : [[false, undefined]], run ? { absent: bindings.filter(([field]) => run[field] == null).map(([field]) => field),
    conflicts: bindings.filter(([field, expected]) => run[field] != null && run[field] !== expected).map(([field]) => field) } : null);
  const response = firstResponse(r, lc.expectedFirstRunId, lc.expectedThreadId);
  terms.push({ code: 'first-response', state: response.state, evidence: response.evidence });
  const accept = `AXSTACK-ACCEPT ${lc.expectedStreamKey} ${lc.expectedThreadId}`;
  const text = response.text;
  const count = (pattern) => (text?.match(pattern) ?? []).length;
  const accepts = count(/AXSTACK-ACCEPT/g);
  const handbacks = count(/AXSTACK-HANDBACK/g);
  const standalone = text?.split(/\r?\n/).filter((line) => line.trim() === accept).length ?? 0;
  terms.push({ code: 'accept', evidence: { expected: accept, accepts, standalone, handbacks },
    state: text === undefined || (!accepts && !handbacks) ? 'unknown'
      : !handbacks && accepts === 1 && standalone === 1 ? 'pass' : 'fail' });
  return { mismatches: failedTerms(terms), terms };
}

// CAP-5 pool failover: one quota-only hop from an Antigravity Claude seat to claudeAgent at parity.
// Closed quota signatures [{field: "error"|"code", equals}] over the failed task_status. v0.92.0 ships
// none, so exhaustion-class stays unknown and every admission holds (FLV-4); no flag adds one.
export const QUOTA_SIGNATURES = Object.freeze([]);
const HOUR_MS = 3600000;
const NON_QUOTA = /\bauth|unauthori[sz]ed|forbidden|permission|timed?[ _-]?out|refus/i;
const FAILED = ['failed', 'error'];
const TERMINAL = ['completed', 'failed', 'error', 'cancelled', 'canceled', 'interrupted', 'rolled_back', 'rejected'];
// ROL-4 parity: T3 versions observed to omit runtimeModes for native drivers (fleet-destination.js).
const OMITTED_MODES_VERSIONS = ['0.1.5', '0.1.13', '0.1.14'];
const sha256 = (value) => new Bun.CryptoHasher('sha256').update(value).digest('hex');

// Path metadata probe: absent, empty, occupied, moved (a link entry, realpath differs or not a
// directory) or unknown. lstat sees a dangling link's own entry, which realpath reports as ENOENT,
// so only a missing entry under a real, unlinked directory is absent.
function probePath(path) {
  for (let p = path; ; p = p.slice(0, p.lastIndexOf('/')) || '/') {
    let entry;
    try { entry = lstatSync(p); } catch (error) {
      if (error.code === 'ENOENT' && p !== '/') continue;
      return 'unknown';
    }
    if (entry.isSymbolicLink() || !entry.isDirectory()) return 'moved';
    let real;
    try { real = realpathSync(p); } catch { return 'unknown'; }
    if (real !== p) return 'moved';
    if (p !== path) return 'absent';
    try { return readdirSync(p).length ? 'occupied' : 'empty'; } catch { return 'unknown'; }
  }
}

// Real location of a root on disk: the deepest existing entry's realpath plus the missing tail.
// undefined when unobservable; null for a dangling link entry, which resolves nowhere.
function realRoot(path, tail = '') {
  try { lstatSync(path); } catch (error) {
    if (error.code !== 'ENOENT' || path === '/') return undefined;
    const cut = path.lastIndexOf('/');
    return realRoot(path.slice(0, cut) || '/', `${path.slice(cut)}${tail}`);
  }
  try {
    const real = realpathSync(path);
    return real === '/' ? tail || '/' : `${real}${tail}`;
  } catch { return null; }
}

// Physical containment between canonical absolute realpaths (never fed back through the lexical
// scope grammar): "/" contains every other path, and segment boundaries keep /a1 apart from /a10.
const realInside = (root, target) => root !== target && target.startsWith(root === '/' ? '/' : `${root}/`);
const realOverlap = (a, b) => a === b || realInside(a, b) || realInside(b, a);
// Identity join: both sides are non-empty strings and equal; an unreturned side is unknown.
const idPair = (expected, observed) => [nonempty(expected) && nonempty(observed) && expected === observed,
  expected == null || observed == null ? undefined : observed];
// Host and version join: only an unreturned (undefined) side is unknown; a populated null, empty or
// non-string value fails even when both sides carry it.
const textPair = (expected, observed) => [nonempty(expected) && nonempty(observed) && expected === observed,
  expected === undefined || observed === undefined ? undefined : observed];
// Thread states compatible with a settled failed run; any other populated status contradicts it.
const SETTLED_THREAD = ['idle', 'failed', 'error'];
// Liveness allowlist: each populated (non-null) field must carry its one settled value and type;
// T3 task workState is working, waiting_for_children or result_available, and only the last is settled.
const SETTLED_TASK = { workState: (v) => v === 'result_available', hasPendingQuestion: (v) => v === false,
  pendingApproval: () => false };
const SETTLED_THREAD_FIELDS = { pendingBackgroundTasks: (v) => Array.isArray(v) && v.length === 0,
  blockedOnThreadWait: (v) => v === false, pendingRequestCount: (v) => v === 0 };
const settledPairs = (source, checks) => Object.entries(checks).filter(([key]) => source?.[key] != null)
  .map(([key, settled]) => [settled(source[key]), `${key}=${JSON.stringify(source[key])}`]);
const TERMINAL_CLOCKS = ['completedAt', 'endedAt', 'failedAt'];
const PRIMARY_BINDING = (model) => [['providerInstanceId', 'antigravity'], ['provider', 'antigravity'], ['model', model],
  ['executedModel', model]];

// Request identity apart from the provider binding and the attempt-owned roots.
function requestIdentity(request) {
  if (!record(request)) return null;
  const { providerInstanceId: _p, options: _o, scope, ...rest } = request;
  const { artifactRoot: _a, evidenceRoot: _e, reservedRoots: _r, ...kept } = scope ?? {};
  return canonical({ ...rest, scope: kept });
}

// FLV-2 (10): successor roots never reuse or nest a prior attempt's roots.
function isolationPairs(f, probe, resolve) {
  const { attemptRecord: ar = {}, exhaustion: e = {}, artifact } = f;
  const fail = e.failedAttempt ?? {};
  const roots = (value) => (value == null ? undefined : normalizePath(value));
  const valid = (value) => [typeof value === 'string', value];
  // Both sides resolve through links on disk (deepest entry plus missing tail) before the relation.
  const physical = (a, b, related) => {
    const [ra, rb] = [resolve(a), resolve(b)];
    if (ra === undefined || rb === undefined) return [false, undefined];
    return [typeof ra === 'string' && typeof rb === 'string' && related(ra, rb), { root: a, real: ra, other: b, otherReal: rb }];
  };
  // Disjoint lexically and physically.
  const apart = (a, b) => {
    if (typeof a !== 'string' || typeof b !== 'string') return [false, seenOf(a, b)];
    if (overlaps(a, b)) return [false, a];
    return physical(a, b, (ra, rb) => !realOverlap(ra, rb));
  };
  // Strictly inside lexically and physically.
  const within = (root, path) => {
    if (typeof root !== 'string' || typeof path !== 'string') return [false, seenOf(path, root)];
    if (!inside(path, root)) return [false, path];
    return physical(root, path, realInside);
  };
  const fresh = (path) => {
    const state = typeof path === 'string' ? probe(path) : undefined;
    return [['absent', 'empty'].includes(state), state === 'unknown' ? undefined : state];
  };
  const fer = roots(fail.evidenceRoot);
  const own = roots(ar.ownedEvidenceRoot);
  const ner = roots(e.nextEvidenceRoot);
  const prior = (Array.isArray(e.attempts) ? e.attempts : []).map((a) => a?.evidenceRoot).filter((v) => v != null)
    .map(normalizePath);
  const pairs = [valid(fer), valid(own), [fer === own, seenOf(fer, own)], valid(ner), apart(ner, fer),
    ...prior.map((root) => apart(ner, root)), fresh(ner)];
  if (!artifact) {
    const orer = roots(ar.ownedRunEvidenceRoot);
    const orerState = typeof orer === 'string' ? probe(orer) : undefined;
    return [...pairs, valid(orer), within(orer, fer), within(orer, ner),
      [ner === `${orer}/failover-${sha256(e.successorKey ?? '')}`, seenOf(ner, orer, e.successorKey)],
      [orerState !== 'moved', orerState === 'unknown' ? undefined : orerState]];
  }
  const src = artifact.sourceRecommendation?.request;
  const succ = artifact.recommendation?.request;
  const ss = src?.scope;
  const sc = succ?.scope;
  const far = roots(fail.attemptRoot);
  const nar = roots(e.nextAttemptRoot);
  const sorted = (value) => (Array.isArray(value) ? [...value].sort() : value);
  const reserved = Array.isArray(ss?.reservedRoots) ? [...ss.reservedRoots, ss.artifactRoot, ss.evidenceRoot] : null;
  // Source and successor-only reservations (deduplicated), each normalized and kept apart from both next roots.
  const reservations = [...new Set([ss?.reservedRoots, sc?.reservedRoots].filter(Array.isArray).flat())].map(normalizePath);
  return [...pairs, [isArtifact(src), ss?.kind ?? null], [isArtifact(succ), sc?.kind ?? null],
    [ss?.artifactRoot === roots(ar.ownedArtifactRoot), ar.ownedArtifactRoot ?? undefined],
    [ss?.evidenceRoot === own, own], [ss?.workflow === ar.sourceWorkflow, ar.sourceWorkflow],
    [canonical(sorted(ar.sourceReservedRoots)) === canonical(sorted(ss?.reservedRoots)), ar.sourceReservedRoots],
    valid(far), [far === ss?.artifactRoot, far], valid(nar), apart(nar, far), apart(nar, fer), apart(ner, far),
    apart(ner, nar), ...prior.map((root) => apart(nar, root)), fresh(nar),
    ...reservations.flatMap((root) => [apart(nar, root), apart(ner, root)]),
    [requestIdentity(src) === requestIdentity(succ), requestIdentity(succ) ?? null],
    [sc?.workflow === ar.sourceWorkflow, sc?.workflow], [sc?.artifactRoot === nar, sc?.artifactRoot],
    [sc?.evidenceRoot === ner, sc?.evidenceRoot],
    [reserved !== null && Array.isArray(sc?.reservedRoots) && reserved.every((root) => sc.reservedRoots.includes(root)),
      sc?.reservedRoots ?? null]];
}

/**
 * FLV-2 failover terms over supplied facts, pure except read-only path probes.
 * facts: {role, dispatchKey, at, attemptRecord, exhaustion, environment (repo t3_environment_read or
 * local-artifact nativeDestination value), catalog, capabilitiesDigest, resolution (resolve-models
 * --provider claude result or null), artifact?: {sourceRecommendation, recommendation, recommendationDigest}}.
 * Returns the 10 ordered terms and, only when all pass, the claudeAgent target and pool metadata.
 */
export function evaluateFailover(facts, { quotaSignatures = QUOTA_SIGNATURES, probe = probePath, resolve = realRoot } = {}) {
  const { role = {}, dispatchKey: dk, at, attemptRecord: ar = {}, exhaustion: e = {}, environment: env = {},
    catalog, resolution, artifact } = facts;
  const fail = e.failedAttempt ?? {};
  const ts = fail.taskStatus ?? {};
  const thread = fail.threadRead?.thread;
  const runs = fail.threadRead?.recentRuns;
  const selected = artifact?.recommendation?.selected;
  const source = artifact?.sourceRecommendation?.request;
  const successor = artifact?.recommendation?.request;
  const effort = role.thinkingOptionId;
  const exact = (observed, id) => [normalizedOptions(observed) === normalizedOptions([{ id, value: effort }]), observed];
  // Every populated primary option map is exact (no extra or duplicate entries); omitted maps stay unknown.
  const config = fail.threadConfig;
  // A supplied threadConfig must be a wrapper with a result; anything else holds without throwing.
  const configOk = config === undefined || (record(config) && record(config.result));
  const configResult = configOk ? config?.result : undefined;
  const selection = configResult?.modelSelection;
  const primaryOptions = [ts.options, thread?.options, selection?.options].filter((o) => o != null);
  // The submitted primary run binds to exactly one native row; duplicates never pick the first.
  const primaryRunId = ts.childRunId ?? ar.submittedChildRunId;
  const primaryRows = nonempty(primaryRunId) && Array.isArray(runs) ? runs.filter((r) => r?.runId === primaryRunId) : [];
  const failedRun = primaryRows.length === 1 ? primaryRows[0] : undefined;
  // One binding rule over every populated primary source; omitted fields are not evidence.
  const bound = (name, source) => (record(source) ? PRIMARY_BINDING(role.model).filter(([key]) => source[key] != null)
    .map(([key, want]) => [source[key] === want, `${name}.${key}=${JSON.stringify(source[key])}`]) : []);
  const bindings = [['taskStatus', ts], ['thread', thread], ['threadConfig.result', configResult],
    ['modelSelection', selection], ['recentRun', failedRun], ...(artifact ? [['sourceRecommendation', source]] : [])]
    .flatMap(([name, value]) => bound(name, value));
  // Attribution: the submitted run is the latest visible run. Every populated pointer names it, no
  // other row is ordered at or after it (ordinal, terminal, request or start instant), and missing
  // order evidence is unknown unless a native pointer names it. Omitted pointers never waive order.
  const pointers = [ts.latestTerminalRunId, thread?.latestRunId].filter((v) => v != null);
  const pointed = pointers.length > 0 && pointers.every((v) => v === primaryRunId);
  const ordinalOf = (r) => (Number.isSafeInteger(r?.ordinal) && r.ordinal >= 0 ? r.ordinal : undefined);
  const failedOrdinal = ordinalOf(failedRun);
  const rowClock = agreedClock([failedRun], TERMINAL_CLOCKS);
  const failedAt = rowClock === undefined ? agreedClock([ts], TERMINAL_CLOCKS) : rowClock;
  const later = (clock) => typeof failedAt === 'number' && typeof clock === 'number' && clock > failedAt;
  const orderPairs = !failedRun ? [] : runs.filter((r) => r !== failedRun).flatMap((r) => {
    const ordinal = ordinalOf(r);
    const ordered = pointed || (nonempty(r?.runId) && ordinal !== undefined && failedOrdinal !== undefined);
    return [[ordinal === undefined || failedOrdinal === undefined || ordinal < failedOrdinal, ordinal ?? null],
      ...[TERMINAL_CLOCKS, REQUEST_CLOCKS, START_CLOCKS].map((keys) => agreedClock([r], keys))
        .map((clock) => [clock !== null && !later(clock), clock ?? null]),
      [ordered, ordered ? 'ordered' : undefined]];
  });
  // A populated runCount beyond the failed ordinal (or visible rows) needs a native pointer.
  // A populated runCount covers every distinct visible row and the failed ordinal (checked
  // independently); one beyond both needs a native pointer naming the submitted run.
  const runCount = thread?.runCount;
  const visible = failedRun ? new Set(runs.map((r) => r?.runId)).size : 0;
  const limit = Math.max(failedOrdinal ?? 0, visible);
  const countPairs = !failedRun || runCount == null ? [] : !Number.isSafeInteger(runCount) ? [[false, runCount]]
    : [[runCount >= visible, runCount], [runCount >= (failedOrdinal ?? 0), runCount],
      [runCount <= limit || pointed, runCount <= limit || pointed ? runCount : undefined]];
  // Submitted versus native identity: the saved primary request (bound to the dispatch key, never the
  // successor key; omitted is unknown), a populated native client request and destination (remoteChild
  // host and thread; null or omitted is local, any other non-object fails). Unbound observations never
  // attribute task or row evidence.
  const primaryRequest = ar.primaryClientRequestId;
  const remote = ts.remoteChild;
  const submittedPairs = [idPair(ar.submittedTaskId, ts.taskId), idPair(ar.submittedChildThreadId, ts.childThreadId),
    ...(ar.submittedChildRunId === undefined ? [] : [idPair(ar.submittedChildRunId, ts.childRunId)]),
    [nonempty(primaryRequest) && primaryRequest !== e.successorKey && typeof dk === 'string'
      && primaryRequest.startsWith(`${dk}:`), primaryRequest],
    ...(ts.clientRequestId === undefined ? [] : [[ts.clientRequestId === primaryRequest, ts.clientRequestId]]),
    ...(remote == null ? [] : !record(remote) ? [[false, remote]] : [textPair(ar.environmentId, remote.environmentId),
      textPair(env.environmentId, remote.environmentId), idPair(ar.submittedChildThreadId, remote.threadId)])];
  const identityPairs = [...submittedPairs, idPair(ts.childThreadId, thread?.threadId)];
  // Native liveness: a non-settled thread status or any populated liveness field outside its settled
  // value and type contradicts a settled failure even when pointers agree; null or omitted adds nothing.
  const livenessPairs = [
    ...(thread?.status === undefined ? [] : [[SETTLED_THREAD.includes(thread.status), thread.status]]),
    ...settledPairs(ts, SETTLED_TASK), ...settledPairs(thread, SETTLED_THREAD_FIELDS)];
  const attemptPairs = [...identityPairs, ...livenessPairs, [FAILED.includes(ts.status), ts.status],
    [ts.hasPendingChildRuns === false, ts.hasPendingChildRuns], [thread?.activeRunId === null, thread?.activeRunId],
    // Each returned run is terminal: an explicit active status fails, an unreturned one stays unknown.
    ...(Array.isArray(runs) ? runs.map((r) => [TERMINAL.includes(r?.status), r?.status]) : [[false, undefined]]),
    [nonempty(primaryRunId), nonempty(primaryRunId) ? primaryRunId : undefined],
    [primaryRows.length === 1, primaryRows.length ? primaryRows.length : undefined],
    [FAILED.includes(failedRun?.status), failedRun?.status],
    ...pointers.map((v) => [v === primaryRunId, v]),
    ...(ts.latestTerminalStatus == null ? [] : [[FAILED.includes(ts.latestTerminalStatus), ts.latestTerminalStatus]]),
    ...orderPairs, ...countPairs];
  // Task-level error, code and time describe the submitted failure only once the attempt is proved.
  const attributed = pairState(attemptPairs) === 'pass';
  const terms = [];
  const add = (code, pairs, evidence) => terms.push({ code, state: pairState(pairs), evidence: evidence ?? null });
  add('role-failover', [[role.provider === 'antigravity' && role.failover === 'claude'
    && ANTIGRAVITY_CLAUDE_ROLE_IDS.includes(role.id), role.id ?? null]],
  { roleId: role.id, provider: role.provider, failover: role.failover });
  add('exhaustion-run', [[e.dispatchKey === dk, e.dispatchKey], [ar.dispatchKey === dk, ar.dispatchKey],
    [e.roleId === role.id, e.roleId], [ar.roleId === role.id, ar.roleId],
    [nonempty(e.runId) && typeof dk === 'string' && dk.startsWith(`${e.runId}:${role.id}:`), e.runId],
    [ar.stage === 'submitted', ar.stage], ...submittedPairs,
    idPair(ar.projectId, thread?.projectId),
    textPair(ar.environmentId, env.environmentId), textPair(ar.serverVersion, env.serverVersion),
    [ar.scopeKind === (artifact ? 'local-artifact' : 'repo'), ar.scopeKind],
    [nonempty(e.expectedTitle) && nonempty(ar.expectedTitle) && e.expectedTitle !== ar.expectedTitle,
      seenOf(e.expectedTitle, ar.expectedTitle)],
    ...(artifact ? [textPair(ar.environmentId, selected?.environmentId), textPair(ar.projectId, selected?.projectId),
      textPair(env.serverVersion, selected?.versions?.t3)] : [])],
  { dispatchKey: dk, stage: ar.stage, environment: env, expectedTitle: e.expectedTitle });
  add('exhaustion-binding', [[ts.providerInstanceId === 'antigravity', ts.providerInstanceId],
    [ts.model === role.model, ts.model], [thread?.providerInstanceId === 'antigravity', thread?.providerInstanceId],
    [thread?.model === role.model, thread?.model], idPair(ts.childThreadId, thread?.threadId),
    ...(config === undefined ? [] : !configOk ? [[false, undefined]] : [textPair(env.environmentId, config.environmentId),
      idPair(ts.childThreadId, configResult.threadId),
      [selection?.instanceId === 'antigravity', selection?.instanceId], [selection?.model === role.model, selection?.model]]),
    ...(primaryOptions.length ? primaryOptions.map((o) => exact(o, 'thought_level')) : [[false, undefined]]),
    ...bindings,
    // The source recommendation binds Antigravity itself, before request identity drops providers.
    ...(artifact ? [[source?.providerInstanceId === 'antigravity', source?.providerInstanceId ?? null],
      [source?.model === role.model, source?.model ?? null]] : [])],
  { taskStatus: { providerInstanceId: ts.providerInstanceId, model: ts.model, executedModel: ts.executedModel,
    options: ts.options }, thread, threadConfig: config ?? null,
  conflicts: bindings.filter(([ok]) => !ok).map(([, seen]) => seen) });
  const errors = { error: ts.error, code: ts.code };
  const signature = quotaSignatures.find((s) => ['error', 'code'].includes(s?.field)
    && errors[s.field] != null && errors[s.field] === s.equals);
  // A populated error or code on the matched run row is scanned too and never contradicts the task's.
  const runErrors = ['error', 'code'].filter((key) => failedRun?.[key] != null).map((key) => [key, failedRun[key]]);
  const nonQuota = [...Object.values(errors), ...runErrors.map(([, v]) => v)].some((v) => v != null && NON_QUOTA.test(String(v)));
  const split = runErrors.some(([key, v]) => errors[key] != null && errors[key] !== v);
  terms.push({ code: 'exhaustion-class', evidence: { ...errors, run: Object.fromEntries(runErrors), signature: signature ?? null,
    attributed }, state: !attributed ? 'unknown' : nonQuota || split ? 'fail' : signature ? 'pass' : 'unknown' });
  add('exhaustion-attempt', attemptPairs, { status: ts.status, hasPendingChildRuns: ts.hasPendingChildRuns,
    activeRunId: thread?.activeRunId, runId: primaryRunId, rows: primaryRows.length, pointers, ordinal: failedOrdinal ?? null,
    runCount: runCount ?? null });
  // Failure time: the matched row's own clock, plus task clocks only once attribution is proved.
  // The row clock counts only when the row belongs to the submitted failure (identity bound).
  const rowBound = failedRun !== undefined && pairState(identityPairs) === 'pass';
  const nfm = !rowBound ? undefined : agreedClock(attributed ? [ts, failedRun] : [failedRun], TERMINAL_CLOCKS);
  const age = typeof nfm === 'number' ? Number(at) - nfm : undefined;
  terms.push({ code: 'exhaustion-fresh', evidence: { nativeFailureMs: nfm ?? null, at, d: age ?? null, attributed },
    state: nfm === undefined ? 'unknown' : nfm !== null && age >= 0 && age <= HOUR_MS ? 'pass' : 'fail' });
  // Lineage: explicit claudeAgent, active or duplicate rows fail; unidentified rows or failed IDs stay unknown.
  const attempts = Array.isArray(e.attempts) ? e.attempts : [];
  const ids = attempts.map((a) => a?.attemptId).filter(nonempty);
  const claudeRun = (r) => r?.providerInstanceId === 'claudeAgent' || ['claude', 'claudeAgent'].includes(r?.provider);
  const conflict = new Set(ids).size !== ids.length || attempts.some((a) => claudeRun(a)
    || (a?.status != null && !TERMINAL.includes(a.status))) || (Array.isArray(runs) && runs.some(claudeRun));
  const incomplete = e.lineageComplete !== true || !attempts.length || !nonempty(fail.attemptId)
    || attempts.some((a) => !nonempty(a?.attemptId) || !nonempty(a?.providerInstanceId) || a?.status == null);
  const hop = incomplete ? undefined : attempts.find((a) => a.attemptId === fail.attemptId);
  terms.push({ code: 'single-hop', evidence: { attempts: e.attempts ?? null, lineageComplete: e.lineageComplete,
    failedAttemptId: fail.attemptId ?? null, successorKey: e.successorKey },
  state: conflict ? 'fail' : incomplete ? 'unknown'
    : hop && nonempty(ts.taskId) && hop.taskId === ts.taskId && hop.providerInstanceId === 'antigravity'
      && hop.model === role.model && bound('lineage', hop).every(([ok]) => ok) && FAILED.includes(hop.status)
      && e.successorKey === `${dk}:a${attempts.length + 1}` ? 'pass' : 'fail' });
  const instances = Array.isArray(catalog?.providers) ? catalog.providers.filter((p) => p?.providerInstanceId === 'claudeAgent') : [];
  const ca = instances.length === 1 ? instances[0] : undefined;
  const omitted = ca?.runtimeModes === undefined && ca?.driverKind === 'claudeAgent'
    && OMITTED_MODES_VERSIONS.includes(env.serverVersion);
  add('parity-model', [[resolution?.providerInstanceId === 'claudeAgent' && resolution?.model === role.model,
    resolution === undefined ? undefined : resolution?.model ?? null],
  [ca?.canRunChildTask === true, ca?.canRunChildTask], [Array.isArray(ca?.constraints) && !ca.constraints.length, ca?.constraints],
  [catalog?.runtimeMode === 'full-access', catalog?.runtimeMode],
  [omitted || (Array.isArray(ca?.runtimeModes) && ca.runtimeModes.includes('full-access')), omitted ? 'omitted' : ca?.runtimeModes],
  ...(artifact ? [[successor?.providerInstanceId === 'claudeAgent' && successor?.model === role.model,
    successor?.providerInstanceId ?? null]] : [])],
  { resolved: resolution ?? null, serverVersion: env.serverVersion, runtimeModes: ca?.runtimeModes ?? 'omitted' });
  add('parity-effort', [[resolution?.effortOption?.id === 'effort' && resolution.effortOption.value === effort,
    resolution?.effortOption ?? null], ...primaryOptions.map((o) => exact(o, 'thought_level')),
  ...(artifact ? [exact(source?.options, 'thought_level'), exact(successor?.options, 'effort')] : [])], { effort });
  add('artifact-isolation', isolationPairs(facts, probe, resolve), { nextEvidenceRoot: e.nextEvidenceRoot,
    nextAttemptRoot: e.nextAttemptRoot });
  if (terms.some((term) => term.state !== 'pass')) return { terms };
  return { terms,
    target: { providerInstanceId: 'claudeAgent', model: resolution.model, options: [resolution.effortOption],
      ...(artifact ? { environmentId: selected.environmentId, projectId: selected.projectId } : {}) },
    pool: { requested: 'antigravity', effective: 'claudeAgent', reason: 'quota', dispatchKey: dk, scopeKind: ar.scopeKind,
      environmentId: ar.environmentId, serverVersion: ar.serverVersion, capabilitiesDigest: facts.capabilitiesDigest,
      projectId: ar.projectId, sourceAttemptId: fail.attemptId, sourceTaskId: ts.taskId, sourceChildThreadId: ts.childThreadId,
      nativeFailureMs: nfm, firstSendDeadlineMs: nfm + HOUR_MS, successorKey: e.successorKey,
      expectedTitle: e.expectedTitle, nextEvidenceRoot: normalizePath(e.nextEvidenceRoot),
      ...(artifact ? { sourceWorkflow: ar.sourceWorkflow, successorRecommendationDigest: artifact.recommendationDigest } : {}),
      evidence: terms } };
}

// RES_CL and role resolution: the adjacent resolver against the supplied catalog.
function resolveRole(args, provider, modelArgs, effort, io) {
  const resolved = Bun.spawnSync([process.execPath, `${import.meta.dir}/resolve-models.js`,
    '--provider', provider, '--capabilities', args['--capabilities'], '--effort', effort, ...modelArgs],
  { stdout: 'pipe', stderr: 'pipe' });
  if (resolved.stderr.length) io.stderr(resolved.stderr.toString());
  return resolved.exitCode === 0 ? { resolution: JSON.parse(resolved.stdout.toString()) }
    : { exitCode: resolved.exitCode === 1 ? 2 : 1 };
}

// FLV-1.1: admission binds repo host facts or a local-artifact successor recommendation, then FLV-2/3.
function admitFailover(args, role, resolution, emit) {
  const ar = readJSON(args['--attempt-record']);
  if (!['repo', 'local-artifact'].includes(ar?.scopeKind)) {
    throw new Error('attempt-record scopeKind must be repo or local-artifact; pass a valid --attempt-record');
  }
  const capabilitiesText = readFileSync(args['--capabilities'], 'utf8');
  const facts = { role, dispatchKey: args['--dispatch-key'], at: Number(args['--at']), attemptRecord: ar,
    exhaustion: readJSON(args['--exhaustion']), catalog: JSON.parse(capabilitiesText),
    capabilitiesDigest: sha256(capabilitiesText), resolution };
  const fleetInputs = [...fleetFlags, '--source-recommendation'].filter((flag) => args[flag]);
  let fleet;
  if (ar.scopeKind === 'repo') {
    if (fleetInputs.length) hold('repo-mode-no-fleet-inputs');
    if (!args['--environment']) hold('environment-required');
    facts.environment = readJSON(args['--environment']);
  } else {
    if (fleetInputs.length !== fleetFlags.length + 1) hold('artifact-failover-inputs-required');
    if (!/^\d+$/.test(args['--now'])) throw new Error('evaluation-time');
    const sourceText = readFileSync(args['--source-recommendation'], 'utf8');
    if (sha256(sourceText) !== ar.sourceRecommendationDigest) hold('source-recommendation-digest');
    const recommendationJSON = readFileSync(args['--recommendation'], 'utf8');
    const recommendation = JSON.parse(recommendationJSON);
    const input = readJSON(args['--fleet-input']);
    fleet = bindFleet(input, recommendation, args['--config-digest'], Number(args['--now']), capabilitiesText,
      resolution, false, role.id, 'task');
    if (!isArtifact(recommendation.request)) hold('artifact-scope-required');
    if (recommendation.selected?.environmentId !== recommendation.originEnvironmentId) hold('artifact-failover-local-only');
    facts.environment = input.nativeDestination?.environment?.value;
    if (args['--environment'] && canonical(readJSON(args['--environment'])) !== canonical(facts.environment)) {
      hold('environment-mismatch');
    }
    facts.artifact = { sourceRecommendation: JSON.parse(sourceText), recommendation,
      recommendationDigest: sha256(recommendationJSON) };
  }
  const { terms, target, pool } = evaluateFailover(facts);
  if (!pool) {
    emit({ mismatches: failedTerms(terms), terms });
    return 2;
  }
  emit({ target, runtimeMode: 'full-access', pool,
    ...(fleet ? { artifactScope: fleet.artifactScope, isolation: fleet.isolation, fleetBinding: fleet.fleetBinding } : {}) });
  return 0;
}

// FLV-1.2 split --verify terms: the frozen admission, the submission and the successor's native reads.
function submissionTerms(c) {
  const { args, role, resolution, pool, sub, frozen, fleet } = c;
  const nr = sub?.nativeResponse ?? {};
  const r = c.reads ?? {};
  const thread = r.thread ?? {};
  const task = r.task;
  const terms = [];
  const add = (code, pairs, evidence) => terms.push({ code, state: pairState(pairs), evidence: evidence ?? null });
  const digest = sha256(frozen);
  const key = args['--dispatch-key'];
  const expectedDigest = args['--expected-admission-digest'];
  add('admission-identity', [...(key === undefined ? [] : [[pool.dispatchKey === key, pool.dispatchKey ?? null]]),
    ...(expectedDigest === undefined ? [] : [[digest === expectedDigest, digest]]),
    [nonempty(pool.dispatchKey) && pool.dispatchKey.includes(`:${role.id}:`), pool.dispatchKey ?? null],
    [sub?.expectedAdmissionDigest === digest, sub?.expectedAdmissionDigest ?? null],
    [nonempty(sub?.clientRequestId) && sub.clientRequestId === pool.successorKey, sub?.clientRequestId ?? null],
    [pool.requested === 'antigravity' && pool.effective === 'claudeAgent' && pool.reason === 'quota', pool.reason ?? null]],
  { dispatchKey: pool.dispatchKey, admissionDigest: digest, clientRequestId: sub?.clientRequestId });
  add('admission-binding', [[sha256(c.capabilitiesText) === pool.capabilitiesDigest, pool.capabilitiesDigest ?? null],
    [role.provider === 'antigravity' && role.failover === 'claude' && ANTIGRAVITY_CLAUDE_ROLE_IDS.includes(role.id), role.id],
    [resolution.providerInstanceId === 'claudeAgent' && resolution.model === role.model
      && normalizedOptions([resolution.effortOption]) === normalizedOptions([{ id: 'effort', value: role.thinkingOptionId }]),
    resolution.model],
    ...(fleet ? [[sha256(fleet.recommendationJSON) === pool.successorRecommendationDigest,
      pool.successorRecommendationDigest ?? null]] : [])],
  { capabilitiesDigest: pool.capabilitiesDigest, resolved: resolution });
  add('submission-destination', [[sub?.environmentId === pool.environmentId, sub?.environmentId],
    ...(r.environmentId === undefined ? [] : [[r.environmentId === pool.environmentId, r.environmentId]]),
    [sub?.projectId === pool.projectId, sub?.projectId], [thread.projectId === pool.projectId, thread.projectId]],
  { environmentId: pool.environmentId, projectId: pool.projectId });
  const runs = r.recentRuns;
  // The successor run must be one unambiguous row; duplicate rows never pick the first.
  const runRows = Array.isArray(runs) && nonempty(nr.childRunId) ? runs.filter((v) => v?.runId === nr.childRunId) : [];
  const run = runRows.length === 1 ? runRows[0] : undefined;
  const receipt = fleet ? r.fleetReceipt : undefined;
  // Locality reconciles once across every native capture; any populated remoteChild is remote evidence.
  const remoteCaptures = [['nativeResponse', nr], ['task', task], ['receiptSubmission', receipt?.submission],
    ['receiptStatus', receipt?.status?.value]].filter(([, v]) => v?.remoteChild != null).map(([name]) => name);
  const nativeLocal = remoteCaptures.length === 0;
  add('submission-identity', [[nonempty(nr.taskId) && task?.taskId === nr.taskId, task?.taskId],
    [nativeLocal, remoteCaptures],
    [nonempty(nr.childThreadId) && thread.threadId === nr.childThreadId, thread.threadId],
    ...['childRunId', 'latestTerminalRunId'].filter((key) => task?.[key] != null)
      .map((key) => [task[key] === nr.childRunId, task[key]]),
    [runRows.length === 1, Array.isArray(runs) && nonempty(nr.childRunId) ? runRows.length : undefined],
    [nr.taskId !== pool.sourceTaskId, nr.taskId], [nr.childThreadId !== pool.sourceChildThreadId, nr.childThreadId]],
  { nativeResponse: nr, sourceTaskId: pool.sourceTaskId, sourceChildThreadId: pool.sourceChildThreadId,
    remoteCaptures });
  // All four sources agree on every populated binding; absent ones fall back to the configured reads.
  const receiptRuns = receipt?.thread?.value?.recentRuns;
  const receiptRows = Array.isArray(receiptRuns) ? receiptRuns.filter((v) => v?.runId === nr.childRunId) : [];
  const sources = [['task', task], ['thread', r.thread], ...runRows.map((row) => ['recentRun', row]),
    ['receiptStatus', receipt?.status?.value],
    ['receiptThread', receipt?.thread?.value?.thread], ...receiptRows.map((row) => ['receiptRun', row])];
  const conflicts = [];
  const absent = [];
  for (const [field, expected] of [['providerInstanceId', 'claudeAgent'], ['model', role.model], ['executedModel', role.model]]) {
    const seen = sources.filter(([, source]) => source?.[field] != null);
    if (!seen.length) absent.push(field);
    for (const [name, source] of seen) if (source[field] !== expected) conflicts.push(`${name}.${field}`);
  }
  // A populated provider label names claudeAgent ("claude" is its label); an omitted label is not evidence.
  for (const [name, source] of sources) {
    if (source?.provider != null && !['claude', 'claudeAgent'].includes(source.provider)) conflicts.push(`${name}.provider`);
  }
  terms.push({ code: 'executed-model', state: conflicts.length ? 'fail' : 'pass', evidence: { conflicts, absent,
    executedModel: absent.includes('executedModel') ? 'absent' : role.model,
    fallback: absent.length ? 'configured thread/task model and effort' : null } });
  const t3 = fleet?.recommendation.selected?.versions?.t3;
  // Observed local children clip titles: 0.1.5/0.1.13 artifacts at version parity, 0.1.13 repo; else exact.
  const clipsTitles = fleet ? COMPAT_LOCAL_VERSIONS.includes(pool.serverVersion) && t3 === pool.serverVersion
    : pool.serverVersion === '0.1.13';
  const projected = nativeLocal && clipsTitles && projectedTitle(pool.expectedTitle, thread.title);
  add('submission-title', [[nonempty(pool.expectedTitle) && (thread.title === pool.expectedTitle || projected), thread.title]],
    { expectedTitle: pool.expectedTitle, title: thread.title, projected });
  // Timely first send: the native requestedAt (never startedAt) within [nativeFailureMs, firstSendDeadlineMs].
  const nfm = pool.nativeFailureMs;
  const fsd = pool.firstSendDeadlineMs;
  // One joined run: every populated clock alias on the top-level and receipt rows parses and agrees.
  const joined = [run, ...receiptRows].filter(Boolean);
  const requestedAtMs = agreedClock(joined, REQUEST_CLOCKS);
  const startedAtMs = agreedClock(joined, START_CLOCKS);
  add('first-send-deadline', [[time(nfm) && fsd === nfm + HOUR_MS, fsd ?? null],
    [requestedAtMs !== null && requestedAtMs >= nfm && requestedAtMs <= fsd, requestedAtMs],
    [startedAtMs !== null, startedAtMs ?? 'absent']],
  { nativeFailureMs: nfm, firstSendDeadlineMs: fsd, requestedAtMs: requestedAtMs ?? null, startedAtMs: startedAtMs ?? null });
  if (!fleet) return terms;
  const nd = fleet.failover.serverVersion;
  add('version-parity', [[t3 === nd, seenOf(nd, t3)], [t3 === pool.serverVersion, seenOf(pool.serverVersion, t3)]],
    { selected: t3, nativeDestination: nd, pool: pool.serverVersion });
  const attempt = r.fleetAttempt;
  if (attempt === undefined && receipt === undefined) {
    terms.push({ code: 'promotion', state: 'n/a', evidence: 'config-only MATCH; no fleetReceipt to promote' });
    return terms;
  }
  const terminalRun = receipt?.terminal?.value?.runId;
  // Every populated run ID on the receipt's status and submission names the submitted successor run.
  const receiptRunIds = [['status', receipt?.status?.value], ['submission', receipt?.submission]]
    .flatMap(([name, value]) => ['childRunId', 'latestTerminalRunId'].filter((key) => value?.[key] != null)
      .map((key) => [value[key] === nr.childRunId, `${name}.${key}=${value[key]}`]));
  add('promotion', [[attempt?.key === pool.successorKey, attempt?.key], [nativeLocal, remoteCaptures],
    [attempt?.clientRequestId === sub?.clientRequestId, attempt?.clientRequestId],
    [attempt?.origin?.taskId === nr.taskId, attempt?.origin?.taskId],
    [receipt?.submission?.childThreadId === nr.childThreadId, receipt?.submission?.childThreadId],
    [receipt?.thread?.value?.thread?.latestRunId === nr.childRunId, receipt?.thread?.value?.thread?.latestRunId],
    [terminalRun === nr.childRunId, terminalRun], ...receiptRunIds,
    [receipt?.recommendationJSON === fleet.recommendationJSON,
      receipt?.recommendationJSON === undefined ? undefined : sha256(String(receipt.recommendationJSON))]],
  { key: attempt?.key, taskId: attempt?.origin?.taskId, childRunId: nr.childRunId });
  return terms;
}

// FLV-1.2: check the first send against the frozen admission; emits no plan.
function verifyFailover(args, role, resolution, emit) {
  const frozen = readFileSync(args['--failover-receipt']);
  let admission;
  try { admission = JSON.parse(frozen.toString('utf8')); } catch (error) {
    throw new Error(`${error.message}; pass the frozen --failover-receipt admission report`);
  }
  const pool = admission?.pool;
  if (!record(pool) || !['repo', 'local-artifact'].includes(pool.scopeKind)) {
    throw new Error('failover receipt holds no pool admission; pass the frozen --failover-receipt admission report');
  }
  const sub = readJSON(args['--submission']);
  const reads = readJSON(args['--verify']);
  const capabilitiesText = readFileSync(args['--capabilities'], 'utf8');
  const given = fleetFlags.filter((flag) => args[flag]);
  let fleet;
  if (pool.scopeKind === 'repo') {
    if (given.length || reads?.fleetReceipt !== undefined || reads?.fleetAttempt !== undefined) hold('repo-mode-no-fleet-inputs');
  } else {
    if (given.length !== fleetFlags.length) hold('artifact-failover-inputs-required');
    if (!/^\d+$/.test(args['--now'])) throw new Error('evaluation-time');
    const verifyNow = Number(args['--now']);
    const recommendationJSON = readFileSync(args['--recommendation'], 'utf8');
    const recommendation = JSON.parse(recommendationJSON);
    if (!time(recommendation?.evaluatedAt) || recommendation.evaluatedAt > verifyNow) hold('recommendation-evaluation-time');
    // Replay placement at the recommendation's own evaluation time, never at --now.
    const input = readJSON(args['--fleet-input']);
    fleet = bindFleet(input, recommendation, args['--config-digest'], recommendation.evaluatedAt, capabilitiesText,
      resolution, false, role.id, 'task');
    Object.assign(fleet, { recommendation, recommendationJSON, now: verifyNow,
      failover: { serverVersion: input.nativeDestination?.environment?.value?.serverVersion,
        poolServerVersion: pool.serverVersion, evaluatedAt: recommendation.evaluatedAt } });
  }
  const base = verify(reads, 'claudeAgent', resolution.model, [resolution.effortOption], fleet);
  const terms = submissionTerms({ args, role, resolution, pool, sub, reads, frozen, capabilitiesText, fleet });
  const mismatches = [...base.mismatches, ...failedTerms(terms)];
  emit({ mismatches, terms, ...(base.receiptTerms ? { receiptTerms: base.receiptTerms } : {}),
    ...(base.providerEvidence ? { providerEvidence: base.providerEvidence } : {}) });
  return mismatches.length ? 2 : 0;
}

function plan(argv, io) {
  if (argv.includes('--help')) {
    io.stdout(help);
    return 0;
  }
  const args = argumentsFrom(argv);
  const inputs = Object.fromEntries(Object.entries(args).filter(([flag]) => flag !== '--out').map(([flag, value]) => [flag.slice(2), value]));
  const emit = (result) => {
    const full = { inputs, ...result };
    const inline = result.mismatches
      ? `${[JSON.stringify({ inputs }), result.terms ? JSON.stringify({ terms: result.terms }) : null,
        result.providerEvidence, result.mismatches.join('\n') || 'MATCH'].filter(Boolean).join('\n')}\n`
      : `${JSON.stringify(full)}\n`;
    if (!args['--out']) {
      if (new TextEncoder().encode(inline).length > 4096) {
        if (!result.mismatches) throw new Error('large output; pass --out <report.json> to save full JSON');
        io.stderr('Large verification output; pass --out <path>.json for a saved JSON copy\n');
      }
      io.stdout(inline);
      return;
    }
    try { writeFileSync(args['--out'], `${JSON.stringify(full, null, 2)}\n`); }
    catch (error) {
      const message = `${error.message}; pass --out <writable report.json path>`;
      if (!result.mismatches?.length) throw new Error(message);
      io.stderr(`dispatch-plan hold: ${message}\n`);
      io.stdout(inline);
      return;
    }
    io.stdout(`${JSON.stringify({ inputs, reportPath: args['--out'],
      omittedPayloadFields: Object.keys(result).length, omittedMismatches: result.mismatches?.length ?? 0 })}\n`);
  };
  const readRecommendation = args['--recommendation'] ? recommendationSnapshot(args['--recommendation']) : null;
  const tier = tierGap(args, readRecommendation);
  if (tier) hold(tier);
  const failover = Boolean(args['--pool'] || args['--failover-receipt']);
  if (failover && args['--kind'] !== 'task') hold('failover-task-only');
  if (args['--failover-receipt']) {
    if (!args['--submission']) hold('failover-submission-required');
    if (!args['--dispatch-key'] && !args['--expected-admission-digest']) hold('admission-key-required');
  }
  const snapshot = readJSON(args['--roles']);
  if (snapshot?.version !== 1 || !Array.isArray(snapshot.roles)) {
    throw new Error('roles snapshot must have version 1 and a roles array; pass --roles <valid roles.json>');
  }
  const roles = snapshot.roles.filter((role) => role?.id === args['--role']);
  if (roles.length !== 1) hold(`role ${args['--role']} unavailable or ambiguous`);
  const role = roles[0];
  if (!nonempty(role.provider)) hold(`provider unavailable for role ${role.id}`);
  if (role.modeId !== 'full-access' && !(role.provider === 'claude' && role.modeId === 'bypassPermissions')) {
    hold(`mode ${role.modeId ?? 'missing'} unavailable for role ${role.id}`);
  }
  if (!nonempty(role.thinkingOptionId)) hold(`effort unavailable for role ${role.id}`);
  if (!nonempty(role.model) && !nonempty(role.modelClass) && role.model !== null) {
    hold(`model unavailable for role ${role.id}`);
  }
  const bindingGap = roleBindingGap(role);
  if (bindingGap) hold(`role-binding: ${role.id} ${bindingGap}`);
  if (failover) {
    // FLV-3: the successor resolves on claudeAgent at the seat's own model and effort, never a class.
    const successor = resolveRole(args, 'claude', ['--model', String(role.model)], role.thinkingOptionId, io);
    if (!successor.resolution) return successor.exitCode;
    return args['--pool'] ? admitFailover(args, role, successor.resolution, emit)
      : verifyFailover(args, role, successor.resolution, emit);
  }
  const launchVerify = args['--caller'] === 'coordinator' && isStreamDriver(args['--role']) && args['--verify'];
  if (launchVerify && !args['--launch-context']) hold('launch-context-required');
  const lc = launchVerify ? launchContext(args['--launch-context'], Boolean(args['--recommendation'])) : null;
  const modelArgs = typeof role.model === 'string' ? ['--model', role.model]
    : role.modelClass ? ['--class', role.modelClass] : ['--model', String(role.model)];
  const resolved = resolveRole(args, role.provider, modelArgs, role.thinkingOptionId, io);
  if (!resolved.resolution) return resolved.exitCode;
  const { resolution } = resolved;
  const { model, effortOption, providerInstanceId } = resolution;
  // TIR-1: repo-only; fleet tasks bind destination facts through fleet-dispatch.js instead.
  if (args['--kind'] === 'task' && role.provider === 'antigravity' && !args['--recommendation']) {
    const catalogGap = antigravityCatalogGap(readJSON(args['--capabilities']), model);
    if (catalogGap) hold(`antigravity-catalog: ${catalogGap}`);
  }
  let fleet;
  if (args['--recommendation']) {
    if (!/^\d+$/.test(args['--now'])) throw new Error('evaluation-time');
    const { text: recommendationJSON, value: recommendation } = readRecommendation();
    const binder = recommendation?.kind === 'intake-plan' ? bindIntakePlan : bindFleet;
    fleet = binder(readJSON(args['--fleet-input']), recommendation,
      args['--config-digest'], Number(args['--now']), readFileSync(args['--capabilities'], 'utf8'),
      resolution, ...(binder === bindIntakePlan ? [args['--kind']] : [role.id === 'axstack-author', role.id, args['--kind']]));
    fleet.recommendation = recommendation;
    fleet.recommendationJSON = recommendationJSON;
    fleet.now = Number(args['--now']);
    const { originEnvironmentId, selected } = recommendation;
    // Coordinator triage tasks stay local; a stream-placement Stream Driver launch passed tierGap.
    if (args['--caller'] === 'coordinator' && args['--kind'] === 'task'
      && (!args['--caller-project-id'] || selected?.environmentId !== originEnvironmentId
      || selected?.projectId !== args['--caller-project-id'])) hold('tier-coordinator-local-only');
  }
  const options = fleet?.options ?? (effortOption ? [effortOption] : []);
  if (args['--verify']) {
    const reads = readJSON(args['--verify']);
    const verification = lc ? verifyLaunch(reads, lc, providerInstanceId, model, options, fleet)
      : verify(reads, providerInstanceId, model, options, fleet);
    emit(verification);
    return verification.mismatches.length ? 2 : 0;
  }
  const selection = { [args['--kind'] === 'launch' ? 'instanceId' : 'providerInstanceId']: providerInstanceId,
    model, options, ...(args['--kind'] === 'task' ? fleet?.destination : {}) };
  emit({ [args['--kind'] === 'launch' ? 'modelSelection' : 'target']: selection, runtimeMode: 'full-access',
    ...(fleet?.launch ?? {}),
    ...(fleet?.planTerms ? { terms: fleet.planTerms } : {}),
    ...(fleet?.artifactScope ? { artifactScope: fleet.artifactScope, isolation: fleet.isolation } : {}),
    ...(fleet ? { fleetBinding: fleet.fleetBinding, ...(args['--kind'] === 'launch' ? fleet.destination : {}) } : {}),
    ...(args['--kind'] === 'task' && role.id === 'axstack-author' ? { isolation: 'worktree' } : {}) });
  return 0;
}

export function main(argv, io = { stdout: (text) => process.stdout.write(text), stderr: (text) => process.stderr.write(text) }) {
  try { return plan(argv, io); }
  catch (error) {
    io.stderr(`dispatch-plan ${error.exitCode === 2 ? 'hold' : 'error'}: ${error.message}\n`);
    return error.exitCode ?? 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
