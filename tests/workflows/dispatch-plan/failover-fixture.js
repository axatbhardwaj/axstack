// Pool failover fixtures (FLV-1..4). Repo seats bind the verbatim live io 0.1.13 captures:
// catalog cf7acb45..., t3_environment_read 419cde86... and claudeAgent readback f80995f5....
// Local-artifact seats reuse the article fixture on the origin host (T3 0.1.5).
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { bindFleet } from '../../../skills/axstack/scripts/fleet-dispatch.js';
import { recommend } from '../../../skills/axstack/scripts/fleet-route.js';
import { resolveModel } from '../../../skills/axstack/scripts/resolve-models.js';
import { configuredArtifact } from '../fleet-artifact-fixture.js';
import { NOW } from '../fleet-route-fixture.js';
import { invoke } from './fixtures.js';
import { IO_CATALOG_SHA256, ioCatalogText, ioSetup } from './io-fixture.js';

export const sha = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
export const HOUR = 3600000;
export const IO_ENVIRONMENT_SHA256 = '419cde866982a5f3d6e309b430f2e24dfec57961e6b3ebc1625303174e1172e1';
export const IO_READBACK_SHA256 = 'f80995f5279d9b471a20adc85749e1011e4dedd9fffafc29ba79f4ad65f26846';
export const ioEnvironmentText = readFileSync(`${import.meta.dir}/io-environment-0113.json`, 'utf8');
export const ioReadbackText = readFileSync(`${import.meta.dir}/io-readback-0113-claude.json`, 'utf8');
// Test-only quota signature; production ships none (FLV-4) and has no flag to add one.
export const SIGNATURES = [{ field: 'code', equals: 'RESOURCE_EXHAUSTED' }];
export const MODEL = 'claude-sonnet-5-5';
export const OPT_SUCC = [{ id: 'effort', value: 'high' }];
export const TERM_CODES = ['role-failover', 'exhaustion-run', 'exhaustion-binding', 'exhaustion-class',
  'exhaustion-attempt', 'exhaustion-fresh', 'single-hop', 'parity-model', 'parity-effort', 'artifact-isolation'];
const AG_ROW = { provider: 'antigravity', model: MODEL, failover: 'claude', modeId: 'full-access', thinkingOptionId: 'high' };

export const states = (terms) => Object.fromEntries(terms.map((t) => [t.code, t.state]));
export const report = (path) => JSON.parse(readFileSync(path, 'utf8'));

// The primary attempt's record and exhaustion evidence, shared by both scope kinds.
function primary({ id, dk, scopeKind, environment, projectId, nfm, ownedEvidenceRoot, nextEvidenceRoot, stamp }) {
  const sk = `${dk}:a2`;
  const ar = { stage: 'submitted', dispatchKey: dk, roleId: id, scopeKind, environmentId: environment.environmentId,
    serverVersion: environment.serverVersion, projectId, primaryClientRequestId: `${dk}:a1`,
    expectedTitle: `Research: ${dk}:a1`, ownedEvidenceRoot,
    submittedTaskId: 'task-a1', submittedChildThreadId: 'child-a1', submittedChildRunId: 'run-a1' };
  const taskStatus = { taskId: 'task-a1', childThreadId: 'child-a1', childRunId: 'run-a1', status: 'failed',
    hasPendingChildRuns: false, providerInstanceId: 'antigravity', model: MODEL,
    options: [{ id: 'thought_level', value: 'high' }], code: 'RESOURCE_EXHAUSTED',
    error: 'Quota exceeded for this model', completedAt: stamp(nfm) };
  const e = { dispatchKey: dk, runId: dk.split(':')[0], roleId: id,
    failedAttempt: { attemptId: 'a1', taskStatus,
      threadRead: { thread: { threadId: 'child-a1', projectId, providerInstanceId: 'antigravity', model: MODEL,
        runtimeMode: 'full-access', activeRunId: null },
      recentRuns: [{ runId: 'run-a1', ordinal: 1, status: 'failed', completedAt: stamp(nfm) }] },
      threadConfig: { environmentId: environment.environmentId,
        result: { threadId: 'child-a1', modelSelection: { instanceId: 'antigravity', model: MODEL } } },
      evidenceRoot: ownedEvidenceRoot },
    successorKey: sk, expectedTitle: `Research: ${sk}`, nextEvidenceRoot,
    attempts: [{ attemptId: 'a1', taskId: 'task-a1', providerInstanceId: 'antigravity', model: MODEL,
      status: 'failed', evidenceRoot: ownedEvidenceRoot }],
    lineageComplete: true };
  return { sk, ar, e };
}

// Successor child reads in the live 0.1.13 claudeAgent readback shape (no thread options).
function successorReads(environmentId, projectId, title, requestedAt) {
  const live = JSON.parse(ioReadbackText);
  return { environmentId,
    thread: { ...live.thread, threadId: 'child-a2', projectId, title, providerInstanceId: 'claudeAgent', model: MODEL,
      latestRunId: 'run-a2', parentThreadId: 'driver' },
    recentRuns: [{ ...live.recentRuns[0], runId: 'run-a2', model: MODEL, executedModel: MODEL, requestedAt }],
    task: { taskId: 'task-a2', childThreadId: 'child-a2', childRunId: 'run-a2', providerInstanceId: 'claudeAgent',
      model: MODEL, options: structuredClone(OPT_SUCC) } };
}

function frozenAdmission(f, result) {
  const text = `${JSON.stringify({ inputs: { role: result.pool.dispatchKey.split(':')[1] }, target: result.target,
    runtimeMode: 'full-access', pool: result.pool }, null, 2)}\n`;
  const path = `${f.dir}/admission.json`;
  writeFileSync(path, text);
  return { text, path, digest: sha(text) };
}

export function repoFailover(id = 'axstack-research-code') {
  const f = ioSetup();
  f.replace(id, { ...AG_ROW });
  const environment = JSON.parse(ioEnvironmentText);
  const environmentPath = `${f.dir}/io-environment.json`;
  writeFileSync(environmentPath, ioEnvironmentText);
  const orer = `${realpathSync(f.dir)}/runs/run-1/evidence`;
  const dk = `run-1:${id}:task-7`;
  const nfm = Date.parse('2026-11-30T08:00:00.000Z');
  const projectId = 'd20fe271-eb7d-4441-828e-abe9b5a4d1b6';
  const { sk, ar, e } = primary({ id, dk, scopeKind: 'repo', environment, projectId, nfm,
    ownedEvidenceRoot: `${orer}/a1`, nextEvidenceRoot: `${orer}/failover-${sha(`${dk}:a2`)}`,
    stamp: (ms) => new Date(ms).toISOString() });
  ar.ownedRunEvidenceRoot = orer;
  mkdirSync(`${orer}/a1`, { recursive: true });
  const fx = { ...f, id, dk, sk, nfm, at: nfm + 60000, orer, ar, e, environment, environmentPath, projectId };
  fx.poolArgs = (at = fx.at) => ['--pool', 'failover', '--attempt-record', f.save('attempt', ar),
    '--exhaustion', f.save('exhaustion', e), '--at', String(at), '--dispatch-key', dk];
  fx.admit = (extra = [], at = fx.at) => f.run(id, 'task', [...fx.poolArgs(at), '--environment', environmentPath, ...extra]);
  fx.facts = () => {
    const catalog = JSON.parse(ioCatalogText);
    return { role: f.role(id), dispatchKey: dk, at: fx.at, attemptRecord: ar, exhaustion: e, environment, catalog,
      capabilitiesDigest: IO_CATALOG_SHA256,
      resolution: resolveModel(catalog, { provider: 'claude', model: MODEL, effort: 'high', excluded: [] }) };
  };
  fx.successor = (evaluate) => {
    const result = evaluate(fx.facts(), { quotaSignatures: SIGNATURES });
    const admission = frozenAdmission(f, result);
    const submission = { clientRequestId: sk, expectedAdmissionDigest: admission.digest,
      environmentId: environment.environmentId, projectId,
      nativeResponse: { taskId: 'task-a2', childThreadId: 'child-a2', childRunId: 'run-a2' } };
    const reads = successorReads(environment.environmentId, projectId, e.expectedTitle,
      new Date(nfm + 120000).toISOString());
    const verify = (extra = [], key = ['--dispatch-key', dk]) => f.run(id, 'task', ['--verify', f.save('reads', reads),
      '--failover-receipt', admission.path, '--submission', f.save('submission', submission), ...key, ...extra]);
    return { result, admission, submission, reads, verify };
  };
  return fx;
}

// A local-artifact research seat whose successor reserves the primary's roots.
export function artifactFailover({ workflow = 'research', id = 'axstack-research-code' } = {}) {
  const f = configuredArtifact([id, 'claudeAgent', MODEL, 'effort', 'high'], workflow);
  const index = f.roles.roles.findIndex((r) => r.id === id);
  f.roles.roles[index] = { id, ...AG_ROW };
  const ws = `${realpathSync(f.dir)}/scratch`;
  const source = { artifactRoot: `${ws}/research/a1`, evidenceRoot: `${ws}/evidence/a1`, reservedRoots: [`${ws}/shared`] };
  const next = { artifactRoot: `${ws}/research/a2`, evidenceRoot: `${ws}/evidence/a2` };
  Object.assign(f.scope, { workspaceRoot: ws, ...next,
    reservedRoots: [source.artifactRoot, source.evidenceRoot, ...source.reservedRoots].sort() });
  for (const d of f.input.destinations) d.project.workspaceRoot = ws;
  f.input.nativeDestination.project.value.workspaceRoot = ws;
  f.input.nativeDestination.projectList[0].value.projects[0].workspaceRoot = ws;
  f.refreshCatalog();
  const sourceInput = structuredClone(f.input);
  Object.assign(sourceInput.request, { providerInstanceId: 'antigravity', options: { thought_level: 'high' },
    scope: { ...structuredClone(f.scope), ...structuredClone(source) } });
  sourceInput.destinations.forEach((d) => { Object.assign(d.execution, { providerInstanceId: 'antigravity',
    options: { thought_level: 'high' } }); });
  const sourceText = JSON.stringify(recommend(sourceInput, NOW));
  const environment = f.input.nativeDestination.environment.value;
  const dk = `run-2:${id}:article`;
  const nfm = NOW - 60000;
  const { sk, ar, e } = primary({ id, dk, scopeKind: 'local-artifact', environment, projectId: f.scope.projectId, nfm,
    ownedEvidenceRoot: source.evidenceRoot, nextEvidenceRoot: next.evidenceRoot, stamp: (ms) => ms });
  Object.assign(ar, { ownedArtifactRoot: source.artifactRoot, sourceWorkflow: workflow,
    sourceRecommendationDigest: sha(sourceText), sourceReservedRoots: [...source.reservedRoots] });
  Object.assign(e.failedAttempt, { attemptRoot: source.artifactRoot });
  e.nextAttemptRoot = next.artifactRoot;
  const fx = { ...f, id, dk, sk, nfm, at: NOW, ws, source, next, ar, e, environment, sourceText };
  fx.recommendationText = () => JSON.stringify(recommend(f.input, NOW));
  fx.fleetArgs = (now = NOW) => ['--fleet-input', f.save('input', f.input),
    '--recommendation', f.save('recommendation', JSON.parse(fx.recommendationText())),
    '--now', String(now), '--config-digest', f.input.configDigest];
  fx.base = (extra) => invoke(['--role', id, '--roles', f.save('roles', f.roles), '--kind', 'task',
    '--capabilities', f.save('caps', f.capabilities), ...extra]);
  fx.admit = (extra = [], { source: withSource = true, fleet = true } = {}) => fx.base(['--pool', 'failover',
    '--attempt-record', f.save('attempt', ar), '--exhaustion', f.save('exhaustion', e), '--at', String(fx.at),
    '--dispatch-key', dk, ...(withSource ? ['--source-recommendation', f.save('source', JSON.parse(sourceText))] : []),
    ...(fleet ? fx.fleetArgs() : []), ...extra]);
  fx.facts = () => {
    const catalog = structuredClone(f.capabilities);
    const recommendationText = fx.recommendationText();
    return { role: f.roles.roles[index], dispatchKey: dk, at: fx.at, attemptRecord: ar, exhaustion: e, environment,
      catalog, capabilitiesDigest: sha(JSON.stringify(f.capabilities)),
      resolution: resolveModel(catalog, { provider: 'claude', model: MODEL, effort: 'high', excluded: [] }),
      artifact: { sourceRecommendation: JSON.parse(sourceText), recommendation: JSON.parse(recommendationText),
        recommendationDigest: sha(recommendationText) } };
  };
  fx.successor = (evaluate, { title = e.expectedTitle, verifyNow = NOW + 10 * HOUR } = {}) => {
    const facts = fx.facts();
    const result = evaluate(facts, { quotaSignatures: SIGNATURES });
    const admission = frozenAdmission(f, result);
    const recommendationText = fx.recommendationText();
    const binding = bindFleet(f.input, JSON.parse(recommendationText), f.input.configDigest, NOW,
      JSON.stringify(f.capabilities), facts.resolution, false, id, 'task');
    const submission = { clientRequestId: sk, expectedAdmissionDigest: admission.digest,
      environmentId: environment.environmentId, projectId: f.scope.projectId,
      nativeResponse: { taskId: 'task-a2', childThreadId: 'child-a2', childRunId: 'run-a2' } };
    const reads = successorReads(environment.environmentId, f.scope.projectId, title, nfm + 120000);
    Object.assign(reads, { projectId: f.scope.projectId, fleetBinding: binding.fleetBinding,
      artifactScope: structuredClone(f.scope), isolation: 'shared' });
    const receipt = artifactReceipt(fx, title, recommendationText, reads);
    const verify = ({ promote = true, extra = [], now = verifyNow, fleet = true } = {}) => {
      const saved = promote ? { ...reads, ...receipt } : reads;
      return fx.base(['--verify', f.save('reads', saved), '--failover-receipt', admission.path,
        '--submission', f.save('submission', submission), '--dispatch-key', dk,
        ...(fleet ? ['--fleet-input', f.save('input', f.input), '--recommendation', `${f.dir}/successor.json`,
          '--now', String(now), '--config-digest', f.input.configDigest] : []), ...extra]);
    };
    writeFileSync(`${f.dir}/successor.json`, recommendationText);
    return { result, admission, submission, reads, receipt, verify, recommendationText };
  };
  return fx;
}

// Host-qualified fleetAttempt/fleetReceipt for the local successor child.
function artifactReceipt(fx, title, recommendationJSON, reads) {
  const { scope } = fx;
  const candidate = 'c'.repeat(64);
  const report = `${scope.evidenceRoot}/report.md`;
  const marker = `AXSTACK-DONE key=${fx.sk} head=${candidate} report=${report}`;
  const fleetAttempt = { key: fx.sk, title, clientRequestId: fx.sk, candidate, base: null,
    origin: { environmentId: scope.environmentId, threadId: 'driver', taskId: 'task-a2' } };
  const read = (tool, args, value) => ({ tool, args, value, environmentId: scope.environmentId,
    observedAt: NOW, evidence: 'saved://native' });
  const task = { ...reads.task, status: 'completed', latestTerminalStatus: 'completed', latestTerminalRunId: 'run-a2',
    latestTerminalSummary: marker, workState: 'result_available', hasPendingChildRuns: false,
    hasPendingQuestion: false, pendingApproval: null };
  const fleetReceipt = { schemaVersion: 1, attempt: fleetAttempt, recommendationJSON, configDigest: fx.input.configDigest,
    requested: { target: { environmentId: scope.environmentId, projectId: scope.projectId,
      providerInstanceId: 'claudeAgent', model: MODEL, options: structuredClone(OPT_SUCC) },
    runtimeMode: 'full-access', isolation: 'shared' }, submission: task,
    status: read('task_status', { taskId: 'task-a2' }, task),
    thread: read('t3_thread_read', { threadId: 'child-a2' }, { thread: { threadId: 'child-a2', title,
      projectId: scope.projectId, latestRunId: 'run-a2', activeRunId: null, status: 'completed',
      providerInstanceId: 'claudeAgent', model: MODEL, runtimeMode: 'full-access', pendingRequestCount: 0,
      worktreePath: null }, recentRuns: [{ runId: 'run-a2', ordinal: 1, status: 'completed',
      providerInstanceId: 'claudeAgent', model: MODEL, executedModel: MODEL }],
    items: [{ runId: 'run-a2', createdBy: 'agent', text: marker }] }),
    terminal: read('t3_thread_wait', { threadId: 'child-a2', runId: 'run-a2' },
      { threadId: 'child-a2', runId: 'run-a2', status: 'completed', timedOut: false }),
    questions: read('t3_pending_request', { action: 'list', threadId: 'child-a2' }, { requests: [] }),
    artifactScope: structuredClone(scope),
    artifact: { path: `${scope.artifactRoot}/article.html`, sha256: candidate,
      readback: { path: `${scope.artifactRoot}/article.html`, sha256: candidate, evidence: 'saved://artifact' } },
    evidence: { hostId: 'personal-a', environmentId: scope.environmentId, path: report } };
  return { fleetAttempt, fleetReceipt };
}
