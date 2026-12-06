// FLV-1.1/2/3/4 repo admission and TIR-2 coordinator guard over the live io 0.1.13 captures.
import { expect, test } from 'bun:test';
import { mkdirSync, rmdirSync, symlinkSync, writeFileSync } from 'node:fs';
import * as dispatchPlan from '../../../skills/axstack/scripts/dispatch-plan.js';
import { invoke } from './fixtures.js';
import { HOUR, IO_ENVIRONMENT_SHA256, IO_READBACK_SHA256, ioEnvironmentText, ioReadbackText, MODEL, OPT_SUCC,
  report, repoFailover, SIGNATURES, sha, states, TERM_CODES } from './failover-fixture.js';
import { held, IO_CATALOG_SHA256 } from './io-fixture.js';

const evaluate = (facts, options) => dispatchPlan.evaluateFailover(facts, options);
const state = (facts, code, signatures = SIGNATURES) => states(evaluate(facts, { quotaSignatures: signatures }).terms)[code];

test('the io environment and claudeAgent readback fixtures are the verbatim live 0.1.13 captures', () => {
  expect(sha(ioEnvironmentText)).toBe(IO_ENVIRONMENT_SHA256);
  expect(sha(ioReadbackText)).toBe(IO_READBACK_SHA256);
  expect(JSON.parse(ioEnvironmentText).serverVersion).toBe('0.1.13');
});

test('production quota signatures are empty and the CLI holds exhaustion-class unknown with no target', () => {
  expect(dispatchPlan.QUOTA_SIGNATURES).toEqual([]);
  const f = repoFailover();
  const out = `${f.dir}/admission.json`;
  const result = f.admit(['--out', out]);
  expect(result.status, result.error).toBe(2);
  const saved = report(out);
  expect(saved.target).toBeUndefined();
  expect(saved.pool).toBeUndefined();
  expect(saved.terms.map((t) => t.code)).toEqual(TERM_CODES);
  expect(saved.terms.filter((t) => t.state !== 'pass').map((t) => [t.code, t.state])).toEqual([['exhaustion-class', 'unknown']]);
});

test('the evaluator defaults to the production signatures and an empty list stays unknown', () => {
  const f = repoFailover();
  expect(states(evaluate(f.facts()).terms)['exhaustion-class']).toBe('unknown');
  const result = evaluate(f.facts(), { quotaSignatures: [] });
  expect(states(result.terms)['exhaustion-class']).toBe('unknown');
  expect(result.target).toBeUndefined();
  expect(result.pool).toBeUndefined();
});

test('an injected quota signature passes 10/10 on the live io catalog and emits the claudeAgent target', () => {
  const f = repoFailover();
  const result = evaluate(f.facts(), { quotaSignatures: SIGNATURES });
  expect(result.terms.map((t) => [t.code, t.state])).toEqual(TERM_CODES.map((code) => [code, 'pass']));
  expect(result.target).toEqual({ providerInstanceId: 'claudeAgent', model: MODEL, options: OPT_SUCC });
  expect(result.pool).toEqual({ requested: 'antigravity', effective: 'claudeAgent', reason: 'quota',
    dispatchKey: f.dk, scopeKind: 'repo', environmentId: f.environment.environmentId, serverVersion: '0.1.13',
    capabilitiesDigest: IO_CATALOG_SHA256, projectId: f.projectId, sourceAttemptId: 'a1', sourceTaskId: 'task-a1',
    sourceChildThreadId: 'child-a1', nativeFailureMs: f.nfm, firstSendDeadlineMs: f.nfm + HOUR,
    successorKey: f.sk, expectedTitle: f.e.expectedTitle, nextEvidenceRoot: `${f.orer}/failover-${sha(f.sk)}`,
    evidence: result.terms });
});

test.each([
  ['quota signature on error text', [{ field: 'error', equals: 'Quota exceeded for this model' }], {}, 'pass'],
  ['unmatched error', SIGNATURES, { code: 'INTERNAL', error: 'boom' }, 'unknown'],
  ['missing error and code', SIGNATURES, { code: undefined, error: undefined }, 'unknown'],
  ['auth', SIGNATURES, { error: 'authentication token expired' }, 'fail'],
  ['timeout', SIGNATURES, { error: 'request timed out' }, 'fail'],
  ['refusal', SIGNATURES, { error: 'the model refused the request' }, 'fail'],
  ['permission', SIGNATURES, { code: 'PERMISSION_DENIED', error: undefined }, 'fail'],
  ['malformed signature field', [{ field: 'message', equals: 'RESOURCE_EXHAUSTED' }], {}, 'unknown'],
])('exhaustion-class: %s', (_, signatures, change, expected) => {
  const f = repoFailover();
  Object.assign(f.e.failedAttempt.taskStatus, change);
  expect(state(f.facts(), 'exhaustion-class', signatures)).toBe(expected);
});

test.each([[-1, 'fail'], [0, 'pass'], [HOUR, 'pass'], [HOUR + 1, 'fail']])('primary clock --at = NFM + (%d) is %s', (delta, expected) => {
  const f = repoFailover();
  expect(state({ ...f.facts(), at: f.nfm + delta }, 'exhaustion-fresh')).toBe(expected);
});

test('the CLI admits the primary clock boundary and rejects an expired failover', () => {
  const f = repoFailover();
  const fresh = `${f.dir}/fresh.json`;
  const late = `${f.dir}/late.json`;
  expect(f.admit(['--out', fresh], f.nfm + HOUR).status).toBe(2);
  expect(states(report(fresh).terms)['exhaustion-fresh']).toBe('pass');
  expect(f.admit(['--out', late], f.nfm + HOUR + 1).status).toBe(2);
  expect(states(report(late).terms)['exhaustion-fresh']).toBe('fail');
});

test.each([
  ['missing native failure time', (e) => { delete e.failedAttempt.taskStatus.completedAt; delete e.failedAttempt.threadRead.recentRuns[0].completedAt; }, 'unknown'],
  ['conflicting native failure times', (e) => { e.failedAttempt.threadRead.recentRuns[0].completedAt = '2026-11-30T08:00:01.000Z'; }, 'fail'],
  ['run-only failure time', (e) => { delete e.failedAttempt.taskStatus.completedAt; }, 'pass'],
  ['failedAt alias', (e) => { const ts = e.failedAttempt.taskStatus; ts.failedAt = ts.completedAt; delete ts.completedAt; }, 'pass'],
])('exhaustion-fresh: %s', (_, change, expected) => {
  const f = repoFailover();
  change(f.e);
  expect(state(f.facts(), 'exhaustion-fresh')).toBe(expected);
});

test.each([
  ['an intent-stage record', (f) => { f.ar.stage = 'intent'; }, 'fail'],
  ['an exhaustion for another dispatch key', (f) => { f.e.dispatchKey = 'run-1:axstack-research-code:task-8'; }, 'fail'],
  ['an exhaustion for another role', (f) => { f.e.roleId = 'axstack-research-web'; }, 'fail'],
  ['an exhaustion for another run', (f) => { f.e.runId = 'run-9'; }, 'fail'],
  ['another submitted task', (f) => { f.ar.submittedTaskId = 'task-x'; }, 'fail'],
  ['another submitted child thread', (f) => { f.ar.submittedChildThreadId = 'child-x'; }, 'fail'],
  ['another submitted child run', (f) => { f.ar.submittedChildRunId = 'run-x'; }, 'fail'],
  ['a failed thread in another project', (f) => { f.e.failedAttempt.threadRead.thread.projectId = 'other'; }, 'fail'],
  ['a missing failed thread project', (f) => { delete f.e.failedAttempt.threadRead.thread.projectId; }, 'unknown'],
  ['a wrong host', (f) => { f.ar.environmentId = 'env-other'; }, 'fail'],
  ['a wrong server version', (f) => { f.ar.serverVersion = '0.1.5'; }, 'fail'],
  ['a successor title equal to the primary title', (f) => { f.e.expectedTitle = f.ar.expectedTitle; }, 'fail'],
  ['a missing successor title', (f) => { delete f.e.expectedTitle; }, 'unknown'],
])('exhaustion-run holds on %s', (_, change, expected) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'exhaustion-run')).toBe(expected);
});

test('an intent-stage attempt record holds the CLI with no target', () => {
  const f = repoFailover();
  f.ar.stage = 'intent';
  const out = `${f.dir}/intent.json`;
  expect(f.admit(['--out', out]).status).toBe(2);
  expect(states(report(out).terms)['exhaustion-run']).toBe('fail');
  expect(report(out).target).toBeUndefined();
});

test.each([
  ['task status on another model', (fa) => { fa.taskStatus.model = 'claude-opus-5-5'; }, 'fail'],
  ['task status on claudeAgent', (fa) => { fa.taskStatus.providerInstanceId = 'claudeAgent'; }, 'fail'],
  ['thread read on another model', (fa) => { fa.threadRead.thread.model = 'gemini-4-neon'; }, 'fail'],
  ['thread read for another child', (fa) => { fa.threadRead.thread.threadId = 'child-x'; }, 'fail'],
  ['thread config on another instance', (fa) => { fa.threadConfig.result.modelSelection.instanceId = 'claudeAgent'; }, 'fail'],
  ['another thought level', (fa) => { fa.taskStatus.options = [{ id: 'thought_level', value: 'medium' }]; }, 'fail'],
  ['no returned thought level', (fa) => { delete fa.taskStatus.options; }, 'unknown'],
  ['no thread read', (fa) => { delete fa.threadRead; }, 'unknown'],
])('exhaustion-binding holds on %s', (_, change, expected) => {
  const f = repoFailover();
  change(f.e.failedAttempt);
  expect(state(f.facts(), 'exhaustion-binding')).toBe(expected);
});

test.each([
  ['a completed task', (fa) => { fa.taskStatus.status = 'completed'; }, 'fail'],
  ['pending child runs', (fa) => { fa.taskStatus.hasPendingChildRuns = true; }, 'fail'],
  ['an active run', (fa) => { fa.threadRead.thread.activeRunId = 'run-x'; }, 'fail'],
  ['a running recent run', (fa) => { fa.threadRead.recentRuns.push({ runId: 'run-b', status: 'running' }); }, 'fail'],
  ['unreturned pending child runs', (fa) => { delete fa.taskStatus.hasPendingChildRuns; }, 'unknown'],
  ['an error terminal status', (fa) => { fa.taskStatus.status = 'error'; }, 'pass'],
])('exhaustion-attempt holds on %s', (_, change, expected) => {
  const f = repoFailover();
  change(f.e.failedAttempt);
  expect(state(f.facts(), 'exhaustion-attempt')).toBe(expected);
});

test.each([
  ['a prior claudeAgent attempt', (e) => { e.attempts.unshift({ attemptId: 'a0', taskId: 'task-a0', providerInstanceId: 'claudeAgent', model: MODEL, status: 'failed' }); e.successorKey = e.successorKey.replace(/a2$/, 'a3'); }, 'fail'],
  ['an active attempt', (e) => { e.attempts.push({ attemptId: 'a2', taskId: 'task-a2', providerInstanceId: 'antigravity', model: MODEL, status: 'running' }); e.successorKey = e.successorKey.replace(/a2$/, 'a3'); }, 'fail'],
  ['an incomplete lineage', (e) => { e.lineageComplete = false; }, 'unknown'],
  ['an empty lineage', (e) => { e.attempts = []; }, 'unknown'],
  ['a lineage without the failed attempt', (e) => { e.attempts[0].attemptId = 'a9'; }, 'fail'],
  ['a skipped successor ordinal', (e) => { e.successorKey = e.successorKey.replace(/a2$/, 'a3'); }, 'fail'],
])('single-hop holds on %s', (_, change, expected) => {
  const f = repoFailover();
  change(f.e);
  expect(state(f.facts(), 'single-hop')).toBe(expected);
});

const claudeAgent = (facts) => facts.catalog.providers.find((p) => p.providerInstanceId === 'claudeAgent');
test.each([
  ['an unobserved 0.2.0 host with omitted runtimeModes', (facts) => { facts.environment = { ...facts.environment, serverVersion: '0.2.0' }; facts.attemptRecord.serverVersion = '0.2.0'; }, 'unknown'],
  ['explicit runtimeModes without full-access', (facts) => { claudeAgent(facts).runtimeModes = ['approval-required']; }, 'fail'],
  ['a claudeAgent that cannot run child tasks', (facts) => { claudeAgent(facts).canRunChildTask = false; }, 'fail'],
  ['claudeAgent constraints', (facts) => { claudeAgent(facts).constraints = ['disabled']; }, 'fail'],
  ['a non-full-access catalog', (facts) => { facts.catalog.runtimeMode = 'approval-required'; }, 'fail'],
  ['an unresolved successor', (facts) => { facts.resolution = null; }, 'fail'],
  ['a different resolved model', (facts) => { facts.resolution = { ...facts.resolution, model: 'claude-opus-5-5' }; }, 'fail'],
])('parity-model holds on %s', (_, change, expected) => {
  const facts = repoFailover().facts();
  change(facts);
  expect(state(facts, 'parity-model')).toBe(expected);
});

test('parity-model passes omitted native runtimeModes on observed T3 0.1.14', () => {
  const facts = repoFailover().facts();
  facts.environment = { ...facts.environment, serverVersion: '0.1.14' };
  facts.attemptRecord.serverVersion = '0.1.14';
  expect(claudeAgent(facts).runtimeModes).toBeUndefined();
  expect(state(facts, 'parity-model')).toBe('pass');
});

test.each([
  ['a different successor effort', (facts) => { facts.resolution = { ...facts.resolution, effortOption: { id: 'effort', value: 'medium' } }; }],
  ['an extra fastMode on the primary', (facts) => { facts.exhaustion.failedAttempt.taskStatus.options.push({ id: 'fastMode', value: false }); }],
  ['a duplicated primary option', (facts) => { facts.exhaustion.failedAttempt.taskStatus.options.push({ id: 'thought_level', value: 'high' }); }],
])('parity-effort fails on %s', (_, change) => {
  const facts = repoFailover().facts();
  change(facts);
  expect(state(facts, 'parity-effort')).toBe('fail');
});

test('role-failover requires an allowlisted Antigravity Claude seat with failover claude', () => {
  const f = repoFailover();
  const { failover: _, ...plain } = f.facts().role;
  expect(state({ ...f.facts(), role: plain }, 'role-failover')).toBe('fail');
  expect(state({ ...f.facts(), role: { ...f.facts().role, id: 'axstack-research-code-neon' } }, 'role-failover')).toBe('fail');
});

test('a shipped pre-flip Claude research row never fails over', () => {
  const f = repoFailover();
  f.replace(f.id, { provider: 'claude', modelClass: 'sonnet', modeId: 'bypassPermissions', thinkingOptionId: 'high' });
  const result = f.admit();
  expect(result.status).toBe(2);
  expect(result.output).not.toContain('"target"');
});

test.each([
  ['a non-SHA-256 next root', (f) => { f.e.nextEvidenceRoot = `${f.orer}/failover-${f.sk.replaceAll(':', '-')}`; }, 'fail'],
  ['a next root outside the run evidence root', (f) => { f.e.nextEvidenceRoot = `${f.dir}/elsewhere/failover-${sha(f.sk)}`; }, 'fail'],
  ['a failed root outside the run evidence root', (f) => { f.ar.ownedEvidenceRoot = f.e.failedAttempt.evidenceRoot = `${f.dir}/a1`; }, 'fail'],
  ['a failed root that is not the owned root', (f) => { f.e.failedAttempt.evidenceRoot = `${f.orer}/a9`; }, 'fail'],
  ['a dot-dot failed root', (f) => { f.ar.ownedEvidenceRoot = f.e.failedAttempt.evidenceRoot = `${f.orer}/x/../a1`; }, 'fail'],
  ['a relative next root', (f) => { f.e.nextEvidenceRoot = `failover-${sha(f.sk)}`; }, 'fail'],
  ['a missing next root', (f) => { delete f.e.nextEvidenceRoot; }, 'unknown'],
  ['a missing run evidence root', (f) => { delete f.ar.ownedRunEvidenceRoot; }, 'unknown'],
  ['a prior attempt inside the next root', (f) => { f.e.attempts[0].evidenceRoot = `${f.e.nextEvidenceRoot}/a1`; }, 'fail'],
  ['an occupied next root', (f) => { mkdirSync(f.e.nextEvidenceRoot, { recursive: true }); writeFileSync(`${f.e.nextEvidenceRoot}/x`, 'x'); }, 'fail'],
  ['an empty next root', (f) => { mkdirSync(f.e.nextEvidenceRoot, { recursive: true }); }, 'pass'],
])('artifact-isolation (repo) holds on %s', (_, change, expected) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'artifact-isolation')).toBe(expected);
});

test('punctuation-distinct successor keys hand off two distinct SHA-256 evidence directories', () => {
  const roots = ['run-1:axstack-research-code:task/7', 'run-1:axstack-research-code:task_7'].map((dk) => {
    const f = repoFailover();
    const sk = `${dk}:a2`;
    Object.assign(f.ar, { dispatchKey: dk, primaryClientRequestId: `${dk}:a1` });
    Object.assign(f.e, { dispatchKey: dk, successorKey: sk, expectedTitle: `Research: ${sk}`,
      nextEvidenceRoot: `${f.orer}/failover-${sha(sk)}` });
    const result = evaluate({ ...f.facts(), dispatchKey: dk }, { quotaSignatures: SIGNATURES });
    expect(result.terms.filter((t) => t.state !== 'pass')).toEqual([]);
    expect(result.pool.nextEvidenceRoot).toBe(f.e.nextEvidenceRoot);
    return result.pool.nextEvidenceRoot.slice(f.orer.length + 1);
  });
  expect(roots[0]).not.toBe(roots[1]);
  for (const root of roots) expect(root).toMatch(/^failover-[a-f0-9]{64}$/);
});

test.each([
  ['--pool'], ['--attempt-record'], ['--exhaustion'], ['--at'], ['--dispatch-key'],
])('admission without %s is a usage error', (flag) => {
  const f = repoFailover();
  const args = f.poolArgs();
  const index = args.indexOf(flag);
  args.splice(index, 2);
  const result = f.run(f.id, 'task', [...args, '--environment', f.environmentPath]);
  expect(result.status, result.error).toBe(1);
  expect(result.output).toBe('');
});

test.each([
  ['an unknown pool mode', ['--pool', 'spillover']],
  ['a negative --at', ['--at', '-1']],
  ['a fractional --at', ['--at', '1.5']],
  ['a non-numeric --at', ['--at', 'now']],
])('admission with %s is a usage error', (_, change) => {
  const f = repoFailover();
  const args = f.poolArgs();
  args[args.indexOf(change[0]) + 1] = change[1];
  const result = f.run(f.id, 'task', [...args, '--environment', f.environmentPath]);
  expect(result.status, result.error).toBe(1);
});

test.each([
  ['--failover-receipt', ['--failover-receipt', 'admission.json']],
  ['--verify', ['--verify', 'reads.json']],
  ['--submission', ['--submission', 'submission.json']],
])('admission excludes split verification flag %s', (_, extra) => {
  const result = repoFailover().admit(extra);
  expect(result.status, result.error).toBe(1);
});

test('a dispatch key without pool admission or a failover receipt is a usage error', () => {
  const f = repoFailover();
  expect(f.run(f.id, 'task', ['--dispatch-key', f.dk]).status).toBe(1);
  expect(f.run(f.id, 'task', ['--environment', f.environmentPath]).status).toBe(1);
});

test('admission is task-only', () => {
  const f = repoFailover();
  held(f.run(f.id, 'launch', [...f.poolArgs(), '--environment', f.environmentPath]), 'failover-task-only');
});

test('repo admission requires the host environment read', () => {
  const f = repoFailover();
  held(f.run(f.id, 'task', f.poolArgs()), 'environment-required');
});

test.each([
  ['a placement recommendation', ['--recommendation', 'r.json', '--fleet-input', 'i.json', '--now', '1', '--config-digest', 'a'.repeat(64)]],
  ['a lone recommendation', ['--recommendation', 'r.json']],
  ['a source recommendation', ['--source-recommendation', 's.json']],
  ['a config digest', ['--config-digest', 'a'.repeat(64)]],
])('repo admission rejects %s', (_, extra) => {
  held(repoFailover().admit(extra), 'repo-mode-no-fleet-inputs');
});

test('a successor model missing from the base catalog holds without a target', () => {
  const f = repoFailover();
  f.catalog((data) => {
    const provider = data.providers.find((p) => p.providerInstanceId === 'claudeAgent');
    provider.models = provider.models.filter((m) => m.id !== MODEL);
  });
  const result = f.admit();
  expect(result.status).toBe(2);
  expect(result.output).toBe('');
  expect(result.error).toContain(`missing requested model ${MODEL}`);
});

test.each(['axstack-research-requirements', 'axstack-research-code', 'axstack-research-web'])(
  'a coordinator may fail over repo Research seat %s', (id) => {
    const f = repoFailover(id);
    const out = `${f.dir}/coordinator.json`;
    const result = f.admit(['--caller', 'coordinator', '--out', out]);
    expect(result.status, result.error).toBe(2);
    expect(states(report(out).terms)['exhaustion-class']).toBe('unknown');
    const success = evaluate(f.facts(), { quotaSignatures: SIGNATURES });
    expect(success.terms.every((t) => t.state === 'pass')).toBe(true);
  });

test.each([
  ['the explainer', 'axstack-explainer', 'task'],
  ['a Neon triage seat', 'axstack-research-code-neon', 'task'],
  ['an advisor', 'axstack-advisor-claude', 'task'],
  ['a launch', 'axstack-research-code', 'launch'],
])('a coordinator never fails over %s', (_, id, kind) => {
  const f = repoFailover();
  held(f.run(id, kind, [...f.poolArgs(), '--environment', f.environmentPath, '--caller', 'coordinator']),
    'tier-coordinator-no-failover');
});

test('--help documents every failover flag, input and exit code', () => {
  const { output, status } = invoke(['--help']);
  expect(status).toBe(0);
  for (const flag of ['--pool', '--attempt-record', '--exhaustion', '--at', '--dispatch-key', '--environment',
    '--source-recommendation', '--failover-receipt', '--submission', '--expected-admission-digest']) {
    expect(output).toMatch(new RegExp(`^${flag} `, 'm'));
  }
  for (const code of ['tier-coordinator-no-failover', 'environment-required', 'repo-mode-no-fleet-inputs',
    'failover-task-only', ...TERM_CODES]) expect(output).toContain(code);
  expect(output).toContain('Exit codes: 0 ok, 1 error, 2 hold');
});

// Round-1 repairs: a gate passes only on identified, unambiguous evidence (H1, M1, M2, M3, M4).
const noTarget = (facts) => expect(evaluate(facts, { quotaSignatures: SIGNATURES }).target).toBeUndefined();
const prior = (row) => (e) => { e.attempts.unshift(row); e.successorKey = e.successorKey.replace(/a2$/, 'a3'); };
test.each([
  ['a prior row without a provider', prior({ attemptId: 'a0', taskId: 'task-a0', model: MODEL, status: 'failed' }), 'unknown'],
  ['a prior row without an attempt ID', prior({ taskId: 'task-a0', providerInstanceId: 'antigravity', model: MODEL, status: 'failed' }), 'unknown'],
  ['a failed attempt and its row without attempt IDs', (e) => { delete e.failedAttempt.attemptId; delete e.attempts[0].attemptId; }, 'unknown'],
  ['an empty failed attempt ID', (e) => { e.failedAttempt.attemptId = ''; e.attempts[0].attemptId = ''; }, 'unknown'],
  ['duplicate lineage attempt IDs', (e) => { e.attempts.push({ ...e.attempts[0], taskId: 'task-a1b' }); e.successorKey = e.successorKey.replace(/a2$/, 'a3'); }, 'fail'],
  ['a prior row without a status', prior({ attemptId: 'a0', taskId: 'task-a0', providerInstanceId: 'antigravity', model: MODEL }), 'unknown'],
])('single-hop never passes on %s', (_, change, expected) => {
  const f = repoFailover();
  change(f.e);
  expect(state(f.facts(), 'single-hop')).toBe(expected);
  noTarget(f.facts());
});

const primaryRun = (f) => f.e.failedAttempt.threadRead.recentRuns;
test.each([
  ['a native completed row for the submitted failed run', (f) => { primaryRun(f)[0].status = 'completed'; }, 'exhaustion-attempt', 'fail'],
  ['an empty recentRuns with a known submitted run', (f) => { primaryRun(f).length = 0; }, 'exhaustion-attempt', 'unknown'],
  ['recentRuns without the submitted run', (f) => { primaryRun(f)[0].runId = 'run-other'; }, 'exhaustion-attempt', 'unknown'],
  ['duplicate contradictory submitted run rows', (f) => { primaryRun(f).push({ ...primaryRun(f)[0], status: 'completed' }); }, 'exhaustion-attempt', 'fail'],
  ['a submitted run row without a status', (f) => { delete primaryRun(f)[0].status; }, 'exhaustion-attempt', 'unknown'],
  ['no submitted run identity', (f) => { delete f.e.failedAttempt.taskStatus.childRunId; delete f.ar.submittedChildRunId; }, 'exhaustion-attempt', 'unknown'],
  ['an unproved run with a task-only failure time', (f) => { primaryRun(f).length = 0; }, 'exhaustion-fresh', 'unknown'],
  ['an absent primary title', (f) => { delete f.ar.expectedTitle; }, 'exhaustion-run', 'unknown'],
  ['an absent primary client request ID', (f) => { delete f.ar.primaryClientRequestId; }, 'exhaustion-run', 'unknown'],
  ['a primary client request ID equal to the successor key', (f) => { f.ar.primaryClientRequestId = f.sk; }, 'exhaustion-run', 'fail'],
  ['a primary client request ID for another dispatch', (f) => { f.ar.primaryClientRequestId = 'run-9:axstack-research-code:task-7:a1'; }, 'exhaustion-run', 'fail'],
  ['a task status for another client request', (f) => { f.e.failedAttempt.taskStatus.clientRequestId = 'other'; }, 'exhaustion-run', 'fail'],
  ['a local-artifact attempt record evaluated as repo', (f) => { f.ar.scopeKind = 'local-artifact'; }, 'exhaustion-run', 'fail'],
])('primary run proof holds on %s', (_, change, code, expected) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), code)).toBe(expected);
  noTarget(f.facts());
});

test('a task-only failure time still counts once the submitted run row is proved', () => {
  const f = repoFailover();
  delete primaryRun(f)[0].completedAt;
  expect(evaluate(f.facts(), { quotaSignatures: SIGNATURES }).terms.every((t) => t.state === 'pass')).toBe(true);
});

const primaryThread = (f) => f.e.failedAttempt.threadRead.thread;
test.each([
  ['thread-only options with an extra fastMode', (f) => { delete f.e.failedAttempt.taskStatus.options; primaryThread(f).options = [{ id: 'thought_level', value: 'high' }, { id: 'fastMode', value: false }]; }],
  ['duplicate conflicting thread thought_level entries', (f) => { primaryThread(f).options = [{ id: 'thought_level', value: 'high' }, { id: 'thought_level', value: 'low' }]; }],
  ['a thread option map with an extra ultracode', (f) => { primaryThread(f).options = { thought_level: 'high', ultracode: false }; }],
])('exhaustion-binding requires every populated option map to be exact: %s', (_, change) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'exhaustion-binding')).toBe('fail');
  expect(state(f.facts(), 'parity-effort')).toBe('fail');
  noTarget(f.facts());
});

test('a matching thread option map keeps the primary binding', () => {
  const f = repoFailover();
  primaryThread(f).options = [{ id: 'thought_level', value: 'high' }];
  expect(state(f.facts(), 'exhaustion-binding')).toBe('pass');
});

test('a dangling symlink at the repo next evidence root is never absent', () => {
  const f = repoFailover();
  symlinkSync(`${f.dir}/missing-target`, f.e.nextEvidenceRoot);
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
  noTarget(f.facts());
});

test('an unresolved symlink ancestor of the repo next evidence root is never absent', () => {
  const f = repoFailover();
  const run = `${f.orer.slice(0, f.orer.lastIndexOf('/runs/'))}/runs/run-2`;
  symlinkSync(`${f.dir}/missing-run`, run);
  const orer = `${run}/evidence`;
  Object.assign(f.ar, { ownedRunEvidenceRoot: orer, ownedEvidenceRoot: `${orer}/a1` });
  f.e.failedAttempt.evidenceRoot = f.e.attempts[0].evidenceRoot = `${orer}/a1`;
  f.e.nextEvidenceRoot = `${orer}/failover-${sha(f.sk)}`;
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
  noTarget(f.facts());
});

test.each(['axstack-stream-driver', 'axstack-stream-driver-medium'])(
  'a coordinator failover admission for Stream Driver %s holds tier-coordinator-no-failover', (id) => {
    const f = repoFailover();
    for (const kind of ['task', 'launch']) {
      held(f.run(id, kind, [...f.poolArgs(), '--environment', f.environmentPath, '--caller', 'coordinator']),
        'tier-coordinator-no-failover');
    }
  });

// Round-2 repairs: every populated primary run fact binds Antigravity (H1), the native terminal result
// names the submitted run (M1), and disjointness resolves both sides (M3).
const allPass = (facts) => {
  const result = evaluate(facts, { quotaSignatures: SIGNATURES });
  expect(result.terms.filter((t) => t.state !== 'pass')).toEqual([]);
  expect(result.target).toBeDefined();
};
test.each([
  ['providerInstanceId claudeAgent', { providerInstanceId: 'claudeAgent' }],
  ['provider label claude', { provider: 'claude' }],
  ['another model', { model: 'claude-opus-5-5' }],
  ['another executedModel', { executedModel: 'claude-opus-5-5' }],
])('a matched primary run row with %s fails exhaustion-binding', (_, change) => {
  const f = repoFailover();
  Object.assign(primaryRun(f)[0], change);
  expect(state(f.facts(), 'exhaustion-binding')).toBe('fail');
  noTarget(f.facts());
});

test('a matched primary run row populating the Antigravity binding keeps all ten terms', () => {
  const f = repoFailover();
  Object.assign(primaryRun(f)[0], { providerInstanceId: 'antigravity', provider: 'antigravity', model: MODEL,
    executedModel: MODEL });
  allPass(f.facts());
});

test('any primary recentRuns row on claudeAgent fails single-hop', () => {
  const f = repoFailover();
  primaryRun(f).push({ runId: 'run-a0', ordinal: 0, status: 'failed', providerInstanceId: 'claudeAgent' });
  expect(state(f.facts(), 'single-hop')).toBe('fail');
  noTarget(f.facts());
});

const primaryTask = (f) => f.e.failedAttempt.taskStatus;
test.each([
  ['a completed latest terminal status for the submitted run', (f) => { Object.assign(primaryTask(f), { latestTerminalRunId: 'run-a1', latestTerminalStatus: 'completed' }); }],
  ['a completed latest terminal status without a run ID', (f) => { primaryTask(f).latestTerminalStatus = 'completed'; }],
  ['a later completed run on the primary thread', (f) => {
    Object.assign(primaryTask(f), { latestTerminalRunId: 'run-other', latestTerminalStatus: 'completed' });
    primaryThread(f).latestRunId = 'run-other';
    primaryRun(f).unshift({ ...primaryRun(f)[0], runId: 'run-other', ordinal: 2, status: 'completed' });
  }],
  ['a latest terminal run other than the submitted run', (f) => { Object.assign(primaryTask(f), { latestTerminalRunId: 'run-other', latestTerminalStatus: 'failed' }); }],
  ['a primary thread whose latest run is another run', (f) => { primaryThread(f).latestRunId = 'run-other'; }],
])('exhaustion-attempt fails on %s', (_, change) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'exhaustion-attempt')).toBe('fail');
  noTarget(f.facts());
});

test('task-level error and time are never attributed to an older run', () => {
  const f = repoFailover();
  Object.assign(primaryTask(f), { latestTerminalRunId: 'run-other', latestTerminalStatus: 'failed' });
  expect(state(f.facts(), 'exhaustion-class')).toBe('unknown');
  delete primaryRun(f)[0].completedAt;
  expect(state(f.facts(), 'exhaustion-fresh')).toBe('unknown');
});

test('a failed latest terminal result for the submitted run keeps the task-only failure time', () => {
  const f = repoFailover();
  Object.assign(primaryTask(f), { latestTerminalRunId: 'run-a1', latestTerminalStatus: 'failed' });
  primaryThread(f).latestRunId = 'run-a1';
  delete primaryRun(f)[0].completedAt;
  allPass(f.facts());
});

test.each([
  ['a conflicting thread-config option map', [{ id: 'thought_level', value: 'low' }], 'fail'],
  ['a thread-config option map with an extra fastMode', [{ id: 'thought_level', value: 'high' }, { id: 'fastMode', value: false }], 'fail'],
  ['a matching thread-config option map', [{ id: 'thought_level', value: 'high' }], 'pass'],
])('exhaustion-binding on %s', (_, options, expected) => {
  const f = repoFailover();
  f.e.failedAttempt.threadConfig.result.modelSelection.options = options;
  expect(state(f.facts(), 'exhaustion-binding')).toBe(expected);
});

test('a prior repo evidence entry linked to the empty successor root fails disjointness', () => {
  const f = repoFailover();
  rmdirSync(f.e.failedAttempt.evidenceRoot);
  mkdirSync(f.e.nextEvidenceRoot);
  symlinkSync(f.e.nextEvidenceRoot, f.e.failedAttempt.evidenceRoot);
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
  noTarget(f.facts());
});

test('a prior lineage root linked into the successor root fails disjointness', () => {
  const f = repoFailover();
  const sk = f.sk.replace(/a2$/, 'a3');
  Object.assign(f.e, { successorKey: sk, expectedTitle: `Research: ${sk}`, nextEvidenceRoot: `${f.orer}/failover-${sha(sk)}` });
  f.e.attempts.unshift({ attemptId: 'a0', taskId: 'task-a0', providerInstanceId: 'antigravity', model: MODEL,
    status: 'failed', evidenceRoot: `${f.orer}/a0` });
  allPass(f.facts());
  mkdirSync(f.e.nextEvidenceRoot);
  symlinkSync(f.e.nextEvidenceRoot, `${f.orer}/a0`);
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
});

test('a prior root under a linked ancestor that resolves inside the successor root fails disjointness', () => {
  const f = repoFailover();
  mkdirSync(f.e.nextEvidenceRoot);
  symlinkSync(f.e.nextEvidenceRoot, `${f.orer}/alias`);
  const root = `${f.orer}/alias/a1`;
  f.ar.ownedEvidenceRoot = f.e.failedAttempt.evidenceRoot = f.e.attempts[0].evidenceRoot = root;
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
});

test('an absent prior root keeps canonical disjointness', () => {
  const f = repoFailover();
  rmdirSync(f.e.failedAttempt.evidenceRoot);
  allPass(f.facts());
});

// Round-4 repairs: one binding rule over every primary source (R3-M1), identified IDs and visible run
// order for attribution (R3-M2), and physical containment on resolved paths (R3-M3).
const termOf = (facts, code) => evaluate(facts, { quotaSignatures: SIGNATURES }).terms.find((t) => t.code === code);
const config = (f) => f.e.failedAttempt.threadConfig;
const OTHER = 'claude-opus-5-5';
test.each([
  ['taskStatus.executedModel on another model', (f) => { primaryTask(f).executedModel = OTHER; }],
  ['an empty taskStatus.executedModel', (f) => { primaryTask(f).executedModel = ''; }],
  ['a non-string taskStatus.executedModel', (f) => { primaryTask(f).executedModel = 5; }],
  ['thread.executedModel on another model', (f) => { primaryThread(f).executedModel = OTHER; }],
  ['taskStatus provider label claude', (f) => { primaryTask(f).provider = 'claude'; }],
  ['thread provider label claude', (f) => { primaryThread(f).provider = 'claude'; }],
  ['threadConfig result providerInstanceId claudeAgent', (f) => { config(f).result.providerInstanceId = 'claudeAgent'; }],
  ['threadConfig result model on another model', (f) => { config(f).result.model = OTHER; }],
  ['modelSelection provider label claude', (f) => { config(f).result.modelSelection.provider = 'claude'; }],
  ['modelSelection executedModel on another model', (f) => { config(f).result.modelSelection.executedModel = OTHER; }],
])('exhaustion-binding fails on %s', (_, change) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'exhaustion-binding')).toBe('fail');
  noTarget(f.facts());
});

test('a task execution conflict names its source and field in the binding evidence', () => {
  const f = repoFailover();
  primaryTask(f).executedModel = OTHER;
  const evidence = JSON.stringify(termOf(f.facts(), 'exhaustion-binding').evidence);
  expect(evidence).toContain('taskStatus.executedModel');
  expect(evidence).toContain(OTHER);
});

test.each([
  ['a matching taskStatus.executedModel', (f) => { primaryTask(f).executedModel = MODEL; }],
  ['a null taskStatus.executedModel', (f) => { primaryTask(f).executedModel = null; }],
  ['every source populating the Antigravity binding', (f) => {
    for (const source of [primaryTask(f), primaryThread(f), primaryRun(f)[0], f.e.attempts[0]]) {
      Object.assign(source, { providerInstanceId: 'antigravity', provider: 'antigravity', model: MODEL, executedModel: MODEL });
    }
    Object.assign(config(f).result.modelSelection, { provider: 'antigravity', executedModel: MODEL });
  }],
  ['matching run-row error and code', (f) => { Object.assign(primaryRun(f)[0], { error: primaryTask(f).error, code: primaryTask(f).code }); }],
])('all ten terms pass with %s', (_, change) => {
  const f = repoFailover();
  change(f);
  allPass(f.facts());
});

test.each([['null', null], ['a null result', { result: null }], ['a string', 'configured']])(
  'a threadConfig of %s holds exhaustion-binding unknown without throwing', (_, value) => {
    const f = repoFailover();
    f.e.failedAttempt.threadConfig = value;
    expect(state(f.facts(), 'exhaustion-binding')).toBe('unknown');
    noTarget(f.facts());
  });

test.each([
  ['a lineage hop executedModel on another model', (f) => { f.e.attempts[0].executedModel = OTHER; }],
  ['a lineage hop provider label claude', (f) => { f.e.attempts[0].provider = 'claude'; }],
])('single-hop fails on %s', (_, change) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'single-hop')).toBe('fail');
  noTarget(f.facts());
});

test.each([
  ['a run-row auth error beside a task quota code', (f) => { primaryRun(f)[0].error = 'authentication token expired'; }],
  ['a run-row code that contradicts the task code', (f) => { primaryRun(f)[0].code = 'INTERNAL'; }],
  ['a run-row error that contradicts the task error', (f) => { primaryRun(f)[0].error = 'another failure'; }],
])('exhaustion-class fails on %s', (_, change) => {
  const f = repoFailover();
  change(f);
  expect(state(f.facts(), 'exhaustion-class')).toBe('fail');
  noTarget(f.facts());
});

test.each([
  ['null task IDs', null, 'unknown'],
  ['empty task IDs', '', 'fail'],
  ['numeric task IDs', 7, 'fail'],
])('exhaustion-run never proves identity from %s', (_, value, expected) => {
  const f = repoFailover();
  f.ar.submittedTaskId = primaryTask(f).taskId = f.e.attempts[0].taskId = value;
  expect(state(f.facts(), 'exhaustion-run')).toBe(expected);
  noTarget(f.facts());
});

test.each([['null', null, 'unknown'], ['empty', '', 'fail']])('%s child thread IDs never prove identity', (_, value, expected) => {
  const f = repoFailover();
  f.ar.submittedChildThreadId = primaryTask(f).childThreadId = primaryThread(f).threadId = config(f).result.threadId = value;
  expect(state(f.facts(), 'exhaustion-run')).toBe(expected);
  noTarget(f.facts());
});

// Visible run order: rows are added in both array positions; pointers stay omitted unless stated.
const sibling = (f, row, first) => { const runs = primaryRun(f); if (first) runs.unshift(row); else runs.push(row); };
const orderCases = [
  ['a later completed ordinal-2 run', { runId: 'run-b', ordinal: 2, status: 'completed' }, 'fail'],
  ['a later failed ordinal-2 run', { runId: 'run-b', ordinal: 2, status: 'failed' }, 'fail'],
  ['a later cancelled ordinal-2 run', { runId: 'run-b', ordinal: 2, status: 'cancelled' }, 'fail'],
  ['a later interrupted ordinal-2 run', { runId: 'run-b', ordinal: 2, status: 'interrupted' }, 'fail'],
  ['a different run on the same ordinal', { runId: 'run-b', ordinal: 1, status: 'completed' }, 'fail'],
  ['a run without an ordinal', { runId: 'run-b', status: 'completed' }, 'unknown'],
  ['a run with a string ordinal', { runId: 'run-b', ordinal: '2', status: 'completed' }, 'unknown'],
  ['a run without a run ID', { ordinal: 0, status: 'completed' }, 'unknown'],
  ['an earlier ordinal that completed after the failure', { runId: 'run-b', ordinal: 0, status: 'completed', completedAt: '2026-11-30T08:00:05.000Z' }, 'fail'],
  ['an earlier ordinal requested after the failure', { runId: 'run-b', ordinal: 0, status: 'completed', requestedAt: '2026-11-30T08:00:05.000Z' }, 'fail'],
  ['an earlier ordinal started after the failure', { runId: 'run-b', ordinal: 0, status: 'completed', startedAt: '2026-11-30T08:00:05.000Z' }, 'fail'],
  ['an earlier ordinal with disagreeing terminal clocks', { runId: 'run-b', ordinal: 0, status: 'completed', completedAt: 1, endedAt: 2 }, 'fail'],
];
test.each(orderCases.flatMap(([name, row, expected]) => ['first', 'last'].map((at) => [name, at, expected, row])))(
  'exhaustion-attempt with %s placed %s in the array is %s', (_, at, expected, row) => {
    const f = repoFailover();
    sibling(f, { ...row }, at === 'first');
    expect(state(f.facts(), 'exhaustion-attempt')).toBe(expected);
    noTarget(f.facts());
  });

test('a later sibling found only by clock fails when neither row has an ordinal', () => {
  const f = repoFailover();
  delete primaryRun(f)[0].ordinal;
  sibling(f, { runId: 'run-b', status: 'completed', completedAt: '2026-11-30T08:00:05.000Z' }, true);
  expect(state(f.facts(), 'exhaustion-attempt')).toBe('fail');
});

test('a failed row without an ordinal beside an ordered sibling stays unknown', () => {
  const f = repoFailover();
  delete primaryRun(f)[0].ordinal;
  sibling(f, { runId: 'run-b', ordinal: 5, status: 'completed' }, false);
  expect(state(f.facts(), 'exhaustion-attempt')).toBe('unknown');
});

test('a later sibling fails even while the task pointer names the submitted run', () => {
  const f = repoFailover();
  primaryTask(f).latestTerminalRunId = 'run-a1';
  sibling(f, { runId: 'run-b', ordinal: 2, status: 'completed' }, false);
  expect(state(f.facts(), 'exhaustion-attempt')).toBe('fail');
});

test.each(['first', 'last'])('a genuinely earlier terminal sibling placed %s keeps all ten terms', (at) => {
  const f = repoFailover();
  primaryRun(f)[0].ordinal = 2;
  sibling(f, { runId: 'run-a0', ordinal: 1, status: 'completed', completedAt: '2026-11-30T07:00:00.000Z' }, at === 'first');
  allPass(f.facts());
});

test.each([
  ['runCount 2 beside a sole ordinal-1 row', 2, false, 'unknown'],
  ['runCount 2 with both native latest pointers naming the submitted run', 2, true, 'pass'],
  ['runCount 1 beside a sole ordinal-1 row', 1, false, 'pass'],
  ['a non-integer runCount', 'two', false, 'fail'],
])('exhaustion-attempt with %s', (_, runCount, pointers, expected) => {
  const f = repoFailover();
  primaryThread(f).runCount = runCount;
  if (pointers) {
    Object.assign(primaryTask(f), { latestTerminalRunId: 'run-a1', latestTerminalStatus: 'failed' });
    primaryThread(f).latestRunId = 'run-a1';
  }
  expect(state(f.facts(), 'exhaustion-attempt')).toBe(expected);
});

test('a sole row without an ordinal and runCount 1 keeps all ten terms', () => {
  const f = repoFailover();
  delete primaryRun(f)[0].ordinal;
  primaryThread(f).runCount = 1;
  allPass(f.facts());
});

test('positive pointers prove the latest run beside an unordered earlier sibling', () => {
  const f = repoFailover();
  Object.assign(primaryTask(f), { latestTerminalRunId: 'run-a1', latestTerminalStatus: 'failed' });
  primaryThread(f).latestRunId = 'run-a1';
  sibling(f, { runId: 'run-a0', status: 'completed', completedAt: '2026-11-30T07:00:00.000Z' }, false);
  allPass(f.facts());
});

test.each([
  ['a later sibling', (f) => sibling(f, { runId: 'run-b', ordinal: 2, status: 'completed' }, false), 'fail'],
  ['another thread latest run', (f) => { primaryThread(f).latestRunId = 'run-b'; }, 'fail'],
  ['a completed latest terminal status', (f) => { primaryTask(f).latestTerminalStatus = 'completed'; }, 'fail'],
  ['an unordered sibling', (f) => sibling(f, { runId: 'run-b', status: 'completed' }, false), 'unknown'],
])('with %s neither class nor task-only freshness passes', (_, change, attempt) => {
  const f = repoFailover();
  change(f);
  delete primaryRun(f)[0].completedAt;
  const facts = f.facts();
  expect(state(facts, 'exhaustion-attempt')).toBe(attempt);
  expect(state(facts, 'exhaustion-class')).toBe('unknown');
  expect(state(facts, 'exhaustion-fresh')).toBe('unknown');
});

// Physical containment on resolved paths: "/" contains every path.
test('a failed evidence root linked to / fails isolation', () => {
  const f = repoFailover();
  rmdirSync(f.e.failedAttempt.evidenceRoot);
  symlinkSync('/', f.e.failedAttempt.evidenceRoot);
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
  noTarget(f.facts());
});

test('a lineage-only evidence root linked to / fails isolation', () => {
  const f = repoFailover();
  const sk = f.sk.replace(/a2$/, 'a3');
  Object.assign(f.e, { successorKey: sk, expectedTitle: `Research: ${sk}`, nextEvidenceRoot: `${f.orer}/failover-${sha(sk)}` });
  f.e.attempts.unshift({ attemptId: 'a0', taskId: 'task-a0', providerInstanceId: 'antigravity', model: MODEL,
    status: 'failed', evidenceRoot: `${f.dir}/lineage-a0` });
  allPass(f.facts());
  symlinkSync('/', `${f.dir}/lineage-a0`);
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
});

test.each([
  ['an owned evidence root linked outside the run evidence root', (f) => { mkdirSync(`${f.dir}/elsewhere`); symlinkSync(`${f.dir}/elsewhere`, f.e.failedAttempt.evidenceRoot); }, 'fail'],
  ['an owned evidence root linked to a disjoint directory inside the run evidence root', (f) => { mkdirSync(`${f.orer}/real-a1`); symlinkSync(`${f.orer}/real-a1`, f.e.failedAttempt.evidenceRoot); }, 'pass'],
])('physical ownership: %s', (_, change, expected) => {
  const f = repoFailover();
  rmdirSync(f.e.failedAttempt.evidenceRoot);
  change(f);
  expect(state(f.facts(), 'artifact-isolation')).toBe(expected);
});

// The run evidence root resolves to /srv so each case isolates the prior/successor overlap itself.
test.each([
  ['the successor root resolving to /', { next: '/' }, 'fail'],
  ['the failed root resolving to /', { failed: '/' }, 'fail'],
  ['both roots resolving to /', { failed: '/', next: '/' }, 'fail'],
  ['a whitespace-bearing prior real path containing the successor', { failed: '/srv/my runs', next: '/srv/my runs/next' }, 'fail'],
  ['equal real paths', { failed: '/srv/a1', next: '/srv/a1' }, 'fail'],
  ['an unresolvable (dangling) prior root', { failed: null }, 'fail'],
  ['segment-boundary siblings', { failed: '/srv/a1', next: '/srv/a10' }, 'pass'],
])('injected resolution: %s', (_, paths, expected) => {
  const f = repoFailover();
  const real = { [f.orer]: '/srv', [f.e.failedAttempt.evidenceRoot]: '/srv/a1', [f.e.nextEvidenceRoot]: '/srv/next' };
  if (Object.hasOwn(paths, 'failed')) real[f.e.failedAttempt.evidenceRoot] = paths.failed;
  if (Object.hasOwn(paths, 'next')) real[f.e.nextEvidenceRoot] = paths.next;
  const resolve = (p) => (Object.hasOwn(real, p) ? real[p] : p);
  expect(states(evaluate(f.facts(), { quotaSignatures: SIGNATURES, resolve }).terms)['artifact-isolation']).toBe(expected);
});

test('an unobservable resolution holds isolation unknown', () => {
  const f = repoFailover();
  const result = evaluate(f.facts(), { quotaSignatures: SIGNATURES, resolve: () => undefined });
  expect(states(result.terms)['artifact-isolation']).toBe('unknown');
});

// Round-5 repairs (R3-M2, R4-M2): native liveness and thread status, identity-gated attribution, an
// independent run count, and strict non-empty host and server-version joins. Each case asserts the
// exact term states plus absent target and pool under the fixture signature.
const verdict = (facts, expected, admitted = false) => {
  const result = evaluate(facts, { quotaSignatures: SIGNATURES });
  expect(states(result.terms)).toMatchObject(expected);
  expect(Boolean(result.target)).toBe(admitted);
  expect(Boolean(result.pool)).toBe(admitted);
};
const ATTEMPT_HOLD = { 'exhaustion-attempt': 'fail', 'exhaustion-class': 'unknown', 'exhaustion-fresh': 'unknown' };
// Agreeing latest pointers and a task-only failure time: only the change under test can block.
const pointedTaskClock = (f) => {
  primaryThread(f).latestRunId = primaryTask(f).latestTerminalRunId = 'run-a1';
  delete primaryRun(f)[0].completedAt;
};
test.each(['running', 'completed', 'working', 'starting', 'preparing', 'queued', 'waiting', null, 7])(
  'a populated thread status %p contradicts the submitted failure', (status) => {
    const f = repoFailover();
    pointedTaskClock(f);
    primaryThread(f).status = status;
    verdict(f.facts(), ATTEMPT_HOLD);
  });

test.each(['idle', 'failed', 'error', undefined])('a thread status %p keeps all ten terms', (status) => {
  const f = repoFailover();
  pointedTaskClock(f);
  if (status !== undefined) primaryThread(f).status = status;
  verdict(f.facts(), {}, true);
});

test.each([
  ['task workState waiting_for_children', (f) => { primaryTask(f).workState = 'waiting_for_children'; }],
  ['task workState working', (f) => { primaryTask(f).workState = 'working'; }],
  ['task workState running', (f) => { primaryTask(f).workState = 'running'; }],
  ['a pending question', (f) => { primaryTask(f).hasPendingQuestion = true; }],
  ['a pending approval', (f) => { primaryTask(f).pendingApproval = { id: 'approval' }; }],
  ['pending background tasks', (f) => { primaryThread(f).pendingBackgroundTasks = [{ id: 'bg' }]; }],
  ['a pending background task count', (f) => { primaryThread(f).pendingBackgroundTasks = 1; }],
  ['a thread blocked on a thread wait', (f) => { primaryThread(f).blockedOnThreadWait = true; }],
  ['pending requests', (f) => { primaryThread(f).pendingRequestCount = 2; }],
])('native liveness: %s contradicts the submitted failure', (_, change) => {
  const f = repoFailover();
  pointedTaskClock(f);
  change(f);
  verdict(f.facts(), ATTEMPT_HOLD);
});

test('settled native liveness fields keep all ten terms', () => {
  const f = repoFailover();
  pointedTaskClock(f);
  Object.assign(primaryTask(f), { workState: 'result_available', hasPendingQuestion: false, pendingApproval: null });
  Object.assign(primaryThread(f), { pendingBackgroundTasks: [], blockedOnThreadWait: false, pendingRequestCount: 0 });
  verdict(f.facts(), {}, true);
});

test.each([
  ['a native task ID other than the submission', (f) => { primaryTask(f).taskId = 'different-task'; }],
  ['a native run ID other than the submission', (f) => { primaryTask(f).childRunId = primaryRun(f)[0].runId = 'different-run'; }],
  ['a native child thread ID other than the submission', (f) => { primaryTask(f).childThreadId = 'child-x'; }],
])('%s never certifies attempt, class or task-only freshness', (_, change) => {
  const f = repoFailover();
  delete primaryRun(f)[0].completedAt;
  change(f);
  verdict(f.facts(), { 'exhaustion-run': 'fail', ...ATTEMPT_HOLD });
});

test('a mismatched native run ID never lends its row clock to freshness', () => {
  const f = repoFailover();
  primaryTask(f).childRunId = primaryRun(f)[0].runId = 'different-run';
  verdict(f.facts(), { 'exhaustion-fresh': 'unknown' });
});

test('a run count below the distinct visible rows fails even when the failure has the higher ordinal', () => {
  const f = repoFailover();
  delete primaryRun(f)[0].completedAt;
  primaryThread(f).runCount = 1;
  primaryRun(f).push({ runId: 'run-before', ordinal: 0, status: 'completed' });
  verdict(f.facts(), ATTEMPT_HOLD);
});

test.each([
  ['a run count covering both zero-based rows', (f) => { primaryThread(f).runCount = 2; primaryRun(f).push({ runId: 'run-before', ordinal: 0, status: 'completed' }); }],
  ['a coherent partial read with agreeing native pointers', (f) => { primaryThread(f).runCount = 5; pointedTaskClock(f); }],
])('%s keeps all ten terms', (_, change) => {
  const f = repoFailover();
  change(f);
  verdict(f.facts(), {}, true);
});

test.each([null, '', 7])('repo environment IDs paired as %p fail exhaustion-run', (value) => {
  const f = repoFailover();
  const facts = f.facts();
  facts.environment = { ...facts.environment, environmentId: value };
  facts.attemptRecord.environmentId = value;
  delete facts.exhaustion.failedAttempt.threadConfig;
  verdict(facts, { 'exhaustion-run': 'fail' });
});

test.each([null, '', 7])('repo server versions paired as %p fail exhaustion-run', (value) => {
  const f = repoFailover();
  const facts = f.facts();
  facts.environment = { ...facts.environment, serverVersion: value };
  facts.attemptRecord.serverVersion = value;
  facts.catalog.providers.find((p) => p.providerInstanceId === 'claudeAgent').runtimeModes = ['full-access'];
  verdict(facts, { 'exhaustion-run': 'fail' });
});

test.each(['environmentId', 'serverVersion'])('an unreturned repo %s stays unknown', (field) => {
  const f = repoFailover();
  const facts = f.facts();
  facts.environment = { ...facts.environment };
  delete facts.environment[field];
  verdict(facts, { 'exhaustion-run': 'unknown' });
});

test('the production CLI reports an active primary thread on the attempt term', () => {
  const f = repoFailover();
  pointedTaskClock(f);
  primaryThread(f).status = 'running';
  const out = `${f.dir}/active-thread.json`;
  expect(f.admit(['--out', out]).status).toBe(2);
  const saved = report(out);
  expect(states(saved.terms)).toMatchObject(ATTEMPT_HOLD);
  expect(saved.target).toBeUndefined();
});

test('the production CLI fails an empty repo environment ID on exhaustion-run', () => {
  const f = repoFailover();
  f.ar.environmentId = '';
  delete f.e.failedAttempt.threadConfig;
  const out = `${f.dir}/empty-environment.json`;
  const result = f.run(f.id, 'task', [...f.poolArgs(), '--environment',
    f.save('empty-environment', { ...f.environment, environmentId: '' }), '--out', out]);
  expect(result.status).toBe(2);
  expect(states(report(out).terms)['exhaustion-run']).toBe('fail');
  expect(report(out).target).toBeUndefined();
});
