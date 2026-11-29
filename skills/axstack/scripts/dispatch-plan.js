import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { inspectFleetReceipt } from './fleet-receipt.js';
import { bindFleet } from './fleet-dispatch.js';
import { canonical } from './fleet-config.js';
import { bindIntakePlan, planIntake } from './fleet-route-plan.js';
import { snapshotAdmission } from './mixed-staffing.js';
import { selectDriver } from './driver-select.js';
import { grokRetiredIn, isArtifact, isRetired, legacyFromRun, legacyNativeFields, validLegacy } from './fleet-scope.js';

const fleetFlags = ['--recommendation', '--fleet-input', '--now', '--config-digest'];
const driverFlags = ['--driver-facts', '--decision'];
const legacyFlags = ['--legacy-run', '--legacy-plan', '--legacy-dispatch'];
const flags = ['--role', '--roles', '--capabilities', '--kind', '--verify', '--out', ...fleetFlags, ...driverFlags,
  ...legacyFlags];
// Only the driver role takes a mixed driver decision; purpose-bound roles keep their own binding.
const DRIVER_ROLE = 'axstack-owner';
// T3 0.1.13 OrchestrationV2RunStatus (thread rows and the raw t3_thread_launch status); any other
// or missing value is unknown. A raw launch reply may report an earlier stage than its later row.
const RUN_FAILED = new Set(['interrupted', 'failed', 'cancelled', 'rolled_back']);
const ROW_STARTED = new Set(['starting', 'running', 'waiting', 'completed']);
const RAW_ACCEPTED = new Set(['preparing', 'queued', ...ROW_STARTED]);
const RUN_STATUSES = new Set([...RAW_ACCEPTED, ...RUN_FAILED]);
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const help = `Usage: bun dispatch-plan.js --role <id> --roles <roles.json>
  --capabilities <saved.json> --kind task|launch
  [--verify <native-reads.json>] [--out <report.json>]
Example: bun dispatch-plan.js --role axstack-author --roles roles.json --capabilities capabilities.json --kind task

--role          Role ID from the supplied snapshot
--roles         Installed-style roles.json (version 1, roles array)
--capabilities  Saved orchestrator_capabilities JSON; reuse the run's saved snapshot
--kind          task emits target and, for axstack-author, isolation:"worktree"; launch emits modelSelection
--verify        Compare saved native thread/task reads; print evidence then MATCH or each mismatch
--out           Save the payload as full JSON here; stdout is an input/path/omitted-count summary
--recommendation Saved fleet-route recommendation; requires all following fleet flags
                 Also accepts a fleet-route plan result for a driver intake launch, or a
                 selected-local stay plan (replayed on the origin catalog). A mixed plan requires
                 --roles to be exactly its fleet-input roleSnapshot bytes
--fleet-input   Saved complete selector input, including exact reviewed config bytes
--now           Injected nonnegative epoch-ms evaluation time matching the recommendation
--config-digest Run-pinned config SHA-256; must match facts and recommendation
--driver-facts  Saved driver-select facts for a local authorized new-thread start (launch only)
--decision      Saved driver-select decision for those facts; replayed with --capabilities and --now
--legacy-run    Original run root for a retired seat; requires the two flags below. Reads its
                progress.md (installed version, Pending) and the two saved files, all in that root
--legacy-plan   The original run's saved dispatch-plan report: role, kind, --roles/--capabilities
                pointers and any No-project artifactScope (which supplies the workflow)
--legacy-dispatch   The original requested native arguments, named once on the Pending line; with the
                    report they must equal the emitted native fields; the plan reuses their
                    clientRequestId and title
--help          Show all flags and exit codes

Read-only inputs: reads supplied JSON, spawns adjacent resolve-models.js, writes stdout/stderr.
Writes only the caller's --out path when supplied; no retained state.
Results name input paths. Plan output over 4096 bytes requires --out.
Large verification retains its exit code, prints mismatches and advises --out on stderr.
An unwritable --out still prints verification mismatches and retains exit 2.
An omitted provider label is unknown; exact instance/model/options/mode checks still apply.
Verification input: {"thread": <t3_thread_read.thread>, "task": <task_status (optional)>,
  "configure": <unmodified t3_thread_configure({threadId}) result (optional)>}.
configure supplies modelSelection options a thread read omits; its threadId must match.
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
Coordinator routes remain unsupported here. A plan grants no launch authority.
A plan-carried or replayed driver decision binding replaces the role model: modelSelection
and --verify use that exact binding; only a bind decision emits a launch payload.
The driver field is evidence only, never a native argument.
Driver intake launches emit environmentId/projectId, delegatedFrom (including title),
clientRequestId, title and an acceptance-only message from the checked intake plan.
Driver --verify additionally uses native thread.title/projectId and recentRuns from
t3_thread_read (T3 0.1.13 rows: runId, ordinal, status, providerInstanceId, model, executedModel,
requestedAt, startedAt, completedAt). The first run is the unique ordinal-1 row with a unique runId,
a started status (starting/running/waiting/completed) with startedAt, and its instance and model on
the binding; no later row may leave the binding. A saved raw launch result also joins threadId,
runId, an accepted status (preparing/queued or a started one), projectId and modelSelection
(options when present); without one (fleet lost reply) the unique row identifies the run.
rolled_back/failed/cancelled/interrupted fail; missing or unrecognized values hold. A null
executedModel reports execution unknown without holding. Under run instance pins a launch needs
the remote's own snapshot (the planner's snapshotAdmission rule).
Only axstack-owner takes a driver decision (local or plan-carried); other roles hold.
Local driver --verify also needs request (the submitted t3_thread_launch request, full-access),
launch (its raw result {projectId,threadId,runId,status,modelSelection}, not failed) and
recentRuns: request environment = the observed facts environment, launch threadId/runId = the
verified thread and its first run, project and title joined from the request.
Thread and configure reads prove settings, not provider execution.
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
  if (legacyFlags.some((flag) => options[flag])) {
    for (const flag of legacyFlags) if (!options[flag]) throw new Error(`expected ${flag} for a legacy resume`);
    if (driverFlags.some((flag) => options[flag])) throw new Error('driver decisions never resume a retired seat');
  }
  if (driverFlags.some((flag) => options[flag])) {
    for (const flag of [...driverFlags, '--now']) if (!options[flag]) throw new Error(`expected ${flag} for driver binding`);
    if (fleetFlags.some((flag) => flag !== '--now' && options[flag])) throw new Error('pass either fleet or driver flags, not both');
    if (options['--kind'] !== 'launch') throw new Error('driver decisions bind --kind launch only');
  } else if (fleetFlags.some((flag) => options[flag])) {
    for (const flag of fleetFlags) if (!options[flag]) throw new Error(`expected ${flag} for fleet binding`);
  }
  if (!['task', 'launch'].includes(options['--kind'])) throw new Error('expected --kind task|launch; pass --kind task or --kind launch');
  return options;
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

function verify(configuration, provider, model, options, fleet, local) {
  const mismatches = [];
  const terms = [];
  const { thread, task, configure } = configuration ?? {};
  const compare = (field, expected, observed, equal = expected === observed) => {
    if (fleet?.launch) terms.push({ code: field, state: equal ? 'pass' : observed == null || expected == null ? 'unknown' : 'fail',
      evidence: { expected, observed: observed ?? null } });
    if (!equal) mismatches.push(`${field}: ${observed == null || expected == null ? 'unknown' : 'fail'}; `
      + `expected ${JSON.stringify(expected)}; observed ${JSON.stringify(observed) ?? 'missing'}`);
  };
  compare('threadId', 'non-empty native thread ID', thread?.threadId, nonempty(thread?.threadId));
  // An unmodified read-only t3_thread_configure({threadId}) result supplies effective settings
  // that t3_thread_read omits; it counts only for the same native thread.
  let configured;
  if (configure !== undefined) {
    compare('configure.threadId', thread?.threadId, configure?.threadId,
      nonempty(thread?.threadId) && configure?.threadId === thread.threadId);
    const m = configure?.modelSelection;
    configured = { providerInstanceId: m?.instanceId, model: m?.model, options: m?.options, runtimeMode: configure?.runtimeMode };
  }
  const sources = [thread, task, configured].filter((source) => source && typeof source === 'object');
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
  // The launch's actual first native run: ordinal 1, started, not failed, on the binding. Later runs
  // may follow on the same binding. A missing executedModel leaves execution unknown, never a mismatch.
  let executionEvidence;
  const known = (status) => (RUN_STATUSES.has(status) ? status : undefined);
  const firstRun = (code, runs, runId) => {
    const list = Array.isArray(runs) ? runs : [];
    const firsts = list.filter((r) => r?.ordinal === 1);
    const byId = (id) => list.filter((r) => nonempty(id) && r?.runId === id);
    const run = runId === undefined ? (firsts.length === 1 ? firsts[0] : undefined)
      : (byId(runId).length === 1 ? byId(runId)[0] : undefined);
    compare(code, 'exactly one ordinal-1 row with a unique nonempty runId', run && { runId: run.runId, ordinal: run.ordinal },
      run !== undefined && run.ordinal === 1 && firsts.length === 1 && byId(run.runId).length === 1);
    compare(`${code}-status`, 'started (starting/running/waiting/completed with startedAt)', known(run?.status),
      ROW_STARTED.has(run?.status) && nonempty(run?.startedAt));
    compare(`${code}-instance`, provider, run?.providerInstanceId);
    compare(`${code}-model`, model, run?.model);
    if (run?.executedModel != null) compare(`${code}-executed-model`, model, run.executedModel);
    else if (run) executionEvidence = `execution: unknown; ${run.runId} reports no executedModel`;
    // Rows always carry instance and model; a later row missing or changing them contradicts the launch.
    const off = list.filter((r) => r !== run && Number(r?.ordinal) > 1 && (r?.providerInstanceId !== provider
      || r?.model !== model || (r?.executedModel != null && r.executedModel !== model)));
    compare(`${code}-later`, 'later runs on the same binding', off.length ? off : null, off.length === 0);
  };
  // The raw t3_thread_launch result {threadId, link?, projectId, modelSelection, runId, status}.
  const rawLaunch = (launched, expectedProject) => {
    const selected = launched?.modelSelection;
    compare('launch-thread', launched?.threadId, thread?.threadId, nonempty(launched?.threadId) && launched.threadId === thread?.threadId);
    compare('launch-status', 'accepted run status', known(launched?.status), RAW_ACCEPTED.has(launched?.status));
    compare('launch-result-project', expectedProject, launched?.projectId,
      nonempty(expectedProject) && launched?.projectId === expectedProject);
    compare('launch-result-selection', { instanceId: provider, model, options }, selected ?? undefined,
      selected?.instanceId === provider && selected?.model === model
      && (selected.options == null || normalizedOptions(selected.options) === normalizedOptions(options)));
  };
  // A local new driver is the thread this launch created: the submitted request, the raw
  // t3_thread_launch result {projectId,threadId,runId,status,modelSelection} and its own reads.
  if (local) {
    const { request, launch } = configuration ?? {};
    const runs = Array.isArray(configuration?.recentRuns) ? configuration.recentRuns : [];
    const same = (selection) => selection?.instanceId === provider && selection?.model === model
      && normalizedOptions(selection?.options) === normalizedOptions(options);
    compare('launch-request', 'submitted t3_thread_launch request', request ?? undefined,
      nonempty(request?.clientRequestId) && nonempty(request?.title) && nonempty(request?.projectId));
    compare('launch-request-selection', { instanceId: provider, model, options }, request?.modelSelection, same(request?.modelSelection));
    compare('launch-environment', local.environmentId, request?.environmentId);
    rawLaunch(launch, request?.projectId);
    firstRun('launch-run', runs, launch?.runId ?? null);
    compare('launch-request-mode', 'full-access', request?.runtimeMode);
    compare('launch-project', request?.projectId, thread?.projectId, nonempty(request?.projectId) && request.projectId === thread?.projectId);
    compare('launch-title', request?.title, thread?.title);
  }
  if (fleet) {
    for (const [field, expected] of Object.entries(fleet.destination)) compare(field, expected, configuration?.[field]);
    for (const [field, expected] of Object.entries(fleet.fleetBinding)) compare(field, expected, configuration?.fleetBinding?.[field]);
    if (fleet.launch) {
      compare('launch-title', fleet.launch.title, thread?.title);
      compare('launch-project', fleet.destination.projectId, thread?.projectId);
      // The acceptance handshake runs first; a raw launch result, when saved, names that run.
      const launched = configuration?.launch;
      // Without a saved reply (lost-reply reconciliation) the unique ordinal-1 row identifies the run;
      // a present reply, even partial, must join completely.
      if (launched !== undefined) rawLaunch(launched, fleet.destination.projectId);
      firstRun('run-started', configuration?.recentRuns, launched === undefined ? undefined : (launched?.runId ?? null));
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
      recommendationJSON: fleet.recommendationJSON, now: fleet.now,
    });
    for (const term of receiptTerms) if (term.state !== 'pass') mismatches.push(`${term.code}: ${term.state}; evidence ${JSON.stringify(term.evidence)}`);
  }
  return { mismatches, ...(executionEvidence ? { executionEvidence } : {}), ...(fleet?.launch ? { terms } : {}), ...(receiptTerms ? { receiptTerms } : {}), ...(!labels.length ? {
    providerEvidence: `provider: unknown; expected ${JSON.stringify(provider)}; observed missing; `
      + 'provider binding checked via instanceId and saved capabilities',
  } : {}) };
}

// A retired seat dispatches only for its original run: every fact comes from that run's saved
// progress.md, dispatch-plan report and requested native arguments, never from the caller.
function legacyGrant(args, roleId, emitted, binding) {
  if (!isRetired(roleId)) hold(`legacy-run: ${roleId} is not a retired seat`);
  if (!args['--legacy-run']) {
    hold(`retired role ${roleId}: only its original run pinned before v${grokRetiredIn} resumes it; pass --legacy-run`);
  }
  const real = (path) => { try { return realpathSync(path); } catch { return null; } };
  const read = (path) => { try { return readFileSync(path, 'utf8'); } catch { return undefined; } };
  const json = (path) => { try { return JSON.parse(read(path) ?? 'null'); } catch { return null; } };
  const [runRoot, rolesPath, capabilitiesPath, planPath, dispatchPath] = [args['--legacy-run'], args['--roles'],
    args['--capabilities'], args['--legacy-plan'], args['--legacy-dispatch']].map(real);
  const report = json(planPath);
  // v0.89.0 recorded a workflow only in a No-project artifactScope; a repository dispatch has none.
  if (report?.artifactScope == null) {
    hold(`legacy-run: no recorded original workflow for ${roleId}; v0.89.0 repository dispatches need manual reconciliation`);
  }
  const native = Object.fromEntries(legacyNativeFields.map((field) => [field, emitted[field]]));
  const grant = runRoot ? legacyFromRun({ runRoot, progressText: read(`${runRoot}/progress.md`), roleId,
    kind: args['--kind'], rolesPath, rolesText: read(rolesPath), capabilitiesPath, planPath, report,
    reportRoles: real(report?.inputs?.roles), reportCapabilities: real(report?.inputs?.capabilities),
    dispatchPath, requested: json(dispatchPath), emitted: native, binding }) : null;
  if (!grant || !validLegacy(grant.record, roleId, binding)) {
    hold(`legacy-run: the original run's saved evidence does not authorize ${roleId}`);
  }
  // A No-project request resumes only its saved scope; a repository request has none.
  const request = args['--fleet-input'] ? readJSON(args['--fleet-input'])?.request : null;
  const bare = (scope) => { const { legacy: _l, reservedRoots: _r, ...rest } = scope ?? {}; return rest; };
  if (isArtifact(request) !== (grant.scope !== null)
    || (grant.scope && (canonical(bare(request.scope)) !== canonical(bare(grant.scope))
      || canonical(request.scope.legacy) !== canonical(grant.record)))) {
    hold('legacy-run: the request scope differs from the original run');
  }
  return { record: grant.record, clientRequestId: grant.record.clientRequestId, title: grant.title };
}

// Replay a selected-local stay plan and its local driver decision; the stay itself grants no launch,
// so only the replayed bind decision on the origin's own saved catalog proceeds.
function bindLocalStay(input, saved, args) {
  if (args['--kind'] !== 'launch') hold('driver-launch-only');
  if (args['--config-digest'] !== input.configDigest) hold('config-digest-mismatch');
  const now = Number(args['--now']);
  const current = /** @type {{ localDriver?: { facts: object, decision: object }, reason: string }} */ (planIntake(input, now));
  if (canonical(saved) !== canonical(current)) hold('intake-plan-mismatch');
  if (!current.localDriver) hold(current.reason);
  const catalogText = readFileSync(args['--capabilities'], 'utf8');
  if (catalogText !== input.nativeDestinations?.[input.origin.environmentId]?.capabilities?.valueText) {
    hold('capabilities-mismatch: --capabilities is not the origin catalog');
  }
  const decision = selectDriver(current.localDriver.facts, catalogText, now);
  if (canonical(decision) !== canonical(current.localDriver.decision)) hold('driver-decision-mismatch');
  if (decision.disposition !== 'bind') hold(`driver-decision-${decision.disposition}: ${decision.reason}`);
  return { decision, facts: current.localDriver.facts };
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
        result.providerEvidence, result.executionEvidence, result.mismatches.join('\n') || 'MATCH'].filter(Boolean).join('\n')}\n`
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
  if (args['--now'] && !/^\d+$/.test(args['--now'])) throw new Error('evaluation-time');
  const recommendationJSON = args['--recommendation'] ? readFileSync(args['--recommendation'], 'utf8') : null;
  const recommendation = recommendationJSON === null ? null : JSON.parse(recommendationJSON);
  // A driver decision supplies the model; its replay below must still match.
  let decision = null;
  let localFacts = null;
  if (args['--driver-facts']) {
    localFacts = readJSON(args['--driver-facts']);
    decision = selectDriver(localFacts, readFileSync(args['--capabilities'], 'utf8'), Number(args['--now']));
    if (canonical(decision) !== canonical(readJSON(args['--decision']))) hold('driver-decision-mismatch');
    if (decision.disposition !== 'bind') hold(`driver-decision-${decision.disposition}: ${decision.reason}`);
  }
  // An effectively mixed plan (it carries a driver decision) staffed the bound environment from the
  // run-pinned role snapshot; --roles must be exactly those bytes. The replay below rejects tampered plans.
  let stay = false;
  if (recommendation?.kind === 'intake-plan') {
    const intakeInput = readJSON(args['--fleet-input']);
    const bound = recommendation.disposition === 'stay' ? intakeInput?.origin?.environmentId : recommendation.selected?.environmentId;
    // The effective host snapshot: the destination's own roleSnapshots entry, else the run snapshot.
    const evidence = recommendation.terms?.find((t) => t?.code === 'local-staffing' && t.environmentId === bound)?.evidence;
    const pinned = evidence?.destinationRoleSnapshotDigest ?? evidence?.roleSnapshotDigest;
    if (recommendation.selected?.driver || recommendation.localDriver || pinned !== undefined) {
      const rolesBytes = readFileSync(args['--roles']);
      const digest = new Bun.CryptoHasher('sha256').update(rolesBytes).digest('hex');
      if (digest !== pinned) hold('role-snapshot-mismatch: --roles is not the effective host roleSnapshot');
      // The planner's eligibility rule, reused: run instance pins need the remote's own snapshot.
      const admission = recommendation.disposition === 'launch'
        ? snapshotAdmission(snapshot.roles, evidence?.destinationRoleSnapshotDigest != null) : { admitted: true };
      if (!admission.admitted) hold(`destination role snapshot required: ${admission.reason}`);
    }
    // A selected-local stay launches its replayed plan-carried local driver on the origin catalog.
    if (recommendation.disposition === 'stay') {
      ({ decision, facts: localFacts } = bindLocalStay(intakeInput, recommendation, args));
      stay = true;
    }
  }
  if ((decision || (recommendation?.kind === 'intake-plan' && recommendation.selected?.driver)) && role.id !== DRIVER_ROLE) {
    hold(`driver role: only ${DRIVER_ROLE} takes a mixed driver decision, not ${role.id}`);
  }
  let resolution = { model: undefined, effortOption: undefined, providerInstanceId: undefined };
  if (!decision && !(recommendation?.kind === 'intake-plan' && recommendation.selected?.driver)) {
    const modelArgs = typeof role.model === 'string' ? ['--model', role.model]
      : role.modelClass ? ['--class', role.modelClass] : ['--model', String(role.model)];
    // A mixed run-pinned role's explicit providerInstanceId binds that exact instance; other presets
    // keep their canonical instance binding.
    const pinsInstance = snapshot.preset === 'mixed' && Object.hasOwn(role, 'providerInstanceId');
    if (pinsInstance && !nonempty(role.providerInstanceId)) hold(`instance pin invalid for role ${role.id}`);
    const instanceArgs = pinsInstance ? ['--instance', role.providerInstanceId] : [];
    const resolved = Bun.spawnSync([process.execPath, `${import.meta.dir}/resolve-models.js`,
      '--provider', role.provider, '--capabilities', args['--capabilities'],
      '--effort', role.thinkingOptionId, ...modelArgs, ...instanceArgs], { stdout: 'pipe', stderr: 'pipe' });
    if (resolved.stderr.length) io.stderr(resolved.stderr.toString());
    if (resolved.exitCode !== 0) return resolved.exitCode === 1 ? 2 : 1;
    resolution = JSON.parse(resolved.stdout.toString());
  }
  let fleet;
  if (recommendation && !stay) {
    const binder = recommendation?.kind === 'intake-plan' ? bindIntakePlan : bindFleet;
    fleet = binder(readJSON(args['--fleet-input']), recommendation,
      args['--config-digest'], Number(args['--now']), readFileSync(args['--capabilities'], 'utf8'),
      resolution, ...(binder === bindIntakePlan ? [args['--kind']] : [role.id === 'axstack-author', role.id, args['--kind']]));
    fleet.recommendation = recommendation;
    fleet.recommendationJSON = recommendationJSON;
    fleet.now = Number(args['--now']);
  }
  const binding = fleet?.binding ?? decision?.binding ?? null;
  const { model, effortOption, providerInstanceId } = binding ?? resolution;
  const options = fleet?.options ?? (binding ? Object.entries(binding.options).sort(([a], [b]) => a.localeCompare(b))
    .map(([id, value]) => ({ id, value })) : effortOption ? [effortOption] : []);
  const selection = { [args['--kind'] === 'launch' ? 'instanceId' : 'providerInstanceId']: providerInstanceId,
    model, options, ...(args['--kind'] === 'task' ? fleet?.destination : {}) };
  const payload = { [args['--kind'] === 'launch' ? 'modelSelection' : 'target']: selection, runtimeMode: 'full-access',
    ...(fleet?.launch ?? {}),
    ...(fleet?.planTerms ? { terms: fleet.planTerms } : {}),
    ...(decision ? { driver: { driver: decision.driver, reason: decision.reason, activation: decision.activation,
      recommended: decision.recommended } } : {}),
    ...(fleet?.artifactScope ? { artifactScope: fleet.artifactScope, isolation: fleet.isolation } : {}),
    ...(fleet ? { fleetBinding: fleet.fleetBinding, ...(args['--kind'] === 'launch' ? fleet.destination : {}) } : {}),
    ...(args['--kind'] === 'task' && role.id === 'axstack-author' ? { isolation: 'worktree' } : {}) };
  const legacy = isRetired(role.id) || args['--legacy-run'] ? legacyGrant(args, role.id, payload, { providerInstanceId,
    model, options: Object.fromEntries(options.map(({ id, value }) => [id, value])) }) : null;
  if (args['--verify']) {
    const verification = verify(readJSON(args['--verify']), providerInstanceId, model, options, fleet,
      decision ? { environmentId: localFacts?.environmentId } : undefined);
    emit(verification);
    return verification.mismatches.length ? 2 : 0;
  }
  emit({ ...payload,
    ...(legacy ? { clientRequestId: legacy.clientRequestId, title: legacy.title,
      legacyRun: { ...legacy.record, kind: args['--kind'] } } : {}) });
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
