// FLV-1.1/2 local-artifact admission: origin-host successor recommendation, digest-bound source
// recommendation and reserved-root isolation.
import { expect, test } from 'bun:test';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import * as dispatchPlan from '../../../skills/axstack/scripts/dispatch-plan.js';
import { artifactFailover, HOUR, MODEL, OPT_SUCC, report, SIGNATURES, sha, states, TERM_CODES } from './failover-fixture.js';
import { held } from './io-fixture.js';

const evaluate = (facts, options) => dispatchPlan.evaluateFailover(facts, options);
const state = (facts, code) => states(evaluate(facts, { quotaSignatures: SIGNATURES }).terms)[code];

test('an injected quota signature admits a local-artifact successor with full pool metadata', () => {
  const f = artifactFailover();
  const facts = f.facts();
  const result = evaluate(facts, { quotaSignatures: SIGNATURES });
  expect(result.terms.map((t) => [t.code, t.state])).toEqual(TERM_CODES.map((code) => [code, 'pass']));
  expect(result.target).toEqual({ providerInstanceId: 'claudeAgent', model: MODEL, options: OPT_SUCC,
    environmentId: f.scope.environmentId, projectId: f.scope.projectId });
  expect(result.pool).toMatchObject({ requested: 'antigravity', effective: 'claudeAgent', reason: 'quota',
    dispatchKey: f.dk, scopeKind: 'local-artifact', environmentId: f.scope.environmentId, serverVersion: '0.1.5',
    projectId: f.scope.projectId, sourceAttemptId: 'a1', sourceTaskId: 'task-a1', sourceChildThreadId: 'child-a1',
    nativeFailureMs: f.nfm, firstSendDeadlineMs: f.nfm + HOUR, successorKey: f.sk, expectedTitle: f.e.expectedTitle,
    nextEvidenceRoot: f.next.evidenceRoot, sourceWorkflow: 'research',
    successorRecommendationDigest: facts.artifact.recommendationDigest });
});

test('the CLI binds the successor recommendation and holds exhaustion-class unknown in production', () => {
  const f = artifactFailover();
  const out = `${f.dir}/admission.json`;
  const result = f.admit(['--out', out]);
  expect(result.status, result.error).toBe(2);
  const saved = report(out);
  expect(saved.target).toBeUndefined();
  expect(saved.terms.filter((t) => t.state !== 'pass').map((t) => [t.code, t.state])).toEqual([['exhaustion-class', 'unknown']]);
});

test('a matching optional --environment equals the native destination environment read', () => {
  const f = artifactFailover();
  const out = `${f.dir}/admission.json`;
  expect(f.admit(['--environment', f.save('env', f.environment), '--out', out]).status).toBe(2);
  expect(states(report(out).terms)['exhaustion-run']).toBe('pass');
  held(f.admit(['--environment', f.save('env-other', { ...f.environment, serverVersion: '0.1.13' })]), 'environment-mismatch');
});

test.each([
  ['the source recommendation', { source: false }],
  ['the fleet inputs', { fleet: false }],
])('stripping %s holds', (_, strip) => {
  held(artifactFailover().admit([], strip), 'artifact-failover-inputs-required');
});

test('a source recommendation that does not match the recorded digest holds', () => {
  const f = artifactFailover();
  f.ar.sourceRecommendationDigest = sha('other');
  held(f.admit(), 'source-recommendation-digest');
});

test('a repo attempt record rejects local-artifact fleet inputs', () => {
  const f = artifactFailover();
  f.ar.scopeKind = 'repo';
  held(f.admit(), 'repo-mode-no-fleet-inputs');
});

test('a local-artifact successor never routes to a remote host', () => {
  const f = artifactFailover();
  f.input.exclusions.hosts = { 'personal-a': 'origin busy' };
  const result = f.admit();
  expect(result.status).toBe(2);
  expect(result.output).not.toContain('"target"');
});

test('a coordinator never fails over a local-artifact seat', () => {
  held(artifactFailover().admit(['--caller', 'coordinator']), 'tier-coordinator-no-failover');
});

test.each([
  ['an extra fastMode on the successor', (facts) => { facts.artifact.recommendation.request.options.fastMode = false; }],
  ['an extra ultracode on the successor', (facts) => { facts.artifact.recommendation.request.options.ultracode = false; }],
  ['an Antigravity-effort successor', (facts) => { facts.artifact.recommendation.request.options = { thought_level: 'high' }; }],
  ['an extra option on the source', (facts) => { facts.artifact.sourceRecommendation.request.options.fastMode = false; }],
  ['a source at another thought level', (facts) => { facts.artifact.sourceRecommendation.request.options = { thought_level: 'low' }; }],
])('parity-effort fails on %s', (_, change) => {
  const facts = artifactFailover().facts();
  change(facts);
  expect(state(facts, 'parity-effort')).toBe('fail');
});

test('an extra successor option holds the CLI with no target', () => {
  const f = artifactFailover();
  f.input.request.options.ultracode = false;
  f.input.destinations.forEach((d) => { d.execution.options = f.input.request.options; });
  const result = f.admit();
  expect(result.status).toBe(2);
  expect(result.output).not.toContain('"target"');
});

const scopeOf = (facts, which) => facts.artifact[which].request.scope;
test.each([
  ['stale source reserved roots', (f) => { f.ar.sourceReservedRoots = []; }],
  ['a different source workflow', (f) => { f.ar.sourceWorkflow = 'explain'; }],
  ['a failed attempt root outside the source artifact root', (f) => { f.e.failedAttempt.attemptRoot = `${f.ws}/research/a9`; }],
  ['a failed evidence root that is not owned', (f) => { f.e.failedAttempt.evidenceRoot = `${f.ws}/evidence/a9`; }],
  ['a next attempt root inside the failed attempt root', (f) => { f.e.nextAttemptRoot = `${f.source.artifactRoot}/a2`; }],
  ['a next evidence root equal to the failed evidence root', (f) => { f.e.nextEvidenceRoot = f.source.evidenceRoot; }],
  ['a dot-dot next attempt root', (f) => { f.e.nextAttemptRoot = `${f.ws}/research/x/../a2`; }],
  ['an occupied next attempt root', (f) => { mkdirSync(f.next.artifactRoot, { recursive: true }); writeFileSync(`${f.next.artifactRoot}/a`, 'a'); }],
])('artifact-isolation (local-artifact) fails on %s', (_, change) => {
  const f = artifactFailover();
  change(f);
  expect(state(f.facts(), 'artifact-isolation')).toBe('fail');
});

test.each([
  ['a dropped reserved root', (facts) => { const s = scopeOf(facts, 'recommendation'); s.reservedRoots = s.reservedRoots.filter((r) => !r.endsWith('/shared')); }],
  ['an unreserved source artifact root', (facts) => { const s = scopeOf(facts, 'recommendation'); s.reservedRoots = s.reservedRoots.filter((r) => !r.endsWith('/research/a1')); }],
  ['a successor artifact root other than the next attempt root', (facts) => { scopeOf(facts, 'recommendation').artifactRoot += '-x'; }],
  ['a successor evidence root other than the next evidence root', (facts) => { scopeOf(facts, 'recommendation').evidenceRoot += '-x'; }],
  ['a successor for another task', (facts) => { facts.artifact.recommendation.request.task = 'other'; }],
  ['a source recommendation for an engineering scope', (facts) => { delete facts.artifact.sourceRecommendation.request.scope; }],
])('artifact-isolation (local-artifact) fails on %s', (_, change) => {
  const facts = artifactFailover().facts();
  change(facts);
  expect(state(facts, 'artifact-isolation')).toBe('fail');
});

test.each([['explain', 'publish'], ['research', 'improve']])('a successor moving from %s to %s fails isolation', (from, to) => {
  const f = artifactFailover({ workflow: from });
  const facts = f.facts();
  expect(state(facts, 'artifact-isolation')).toBe('pass');
  scopeOf(facts, 'recommendation').workflow = to;
  expect(state(facts, 'artifact-isolation')).toBe('fail');
});

test('an explain seat keeps its workflow across the failover hop', () => {
  const f = artifactFailover({ workflow: 'explain' });
  const result = evaluate(f.facts(), { quotaSignatures: SIGNATURES });
  expect(result.terms.filter((t) => t.state !== 'pass')).toEqual([]);
  expect(result.pool.sourceWorkflow).toBe('explain');
});

test.each([
  ['a recommendation on another T3 version', (facts) => { facts.artifact.recommendation.selected.versions.t3 = '0.1.13'; }, 'fail'],
  ['a recommendation without a T3 version', (facts) => { delete facts.artifact.recommendation.selected.versions.t3; }, 'unknown'],
])('exhaustion-run (local-artifact) holds on %s', (_, change, expected) => {
  const facts = artifactFailover().facts();
  change(facts);
  expect(state(facts, 'exhaustion-run')).toBe(expected);
});

// Round-1 repairs (M2, M3): the source binds Antigravity, and successor roots are never dangling links.
test.each([
  ['a claudeAgent primary recommendation', (facts) => { facts.artifact.sourceRecommendation.request.providerInstanceId = 'claudeAgent'; }],
  ['a primary recommendation on another model', (facts) => { facts.artifact.sourceRecommendation.request.model = 'claude-opus-5-5'; }],
])('exhaustion-binding fails on %s before provider-free request identity', (_, change) => {
  const facts = artifactFailover().facts();
  change(facts);
  const result = evaluate(facts, { quotaSignatures: SIGNATURES });
  expect(states(result.terms)['exhaustion-binding']).toBe('fail');
  expect(result.target).toBeUndefined();
});

test.each([
  ['a dangling next attempt root', (f) => { mkdirSync(`${f.ws}/research`, { recursive: true }); symlinkSync(`${f.ws}/missing`, f.next.artifactRoot); }],
  ['a dangling next evidence root', (f) => { mkdirSync(`${f.ws}/evidence`, { recursive: true }); symlinkSync(`${f.ws}/missing`, f.next.evidenceRoot); }],
  ['an unresolved symlink ancestor of the next attempt root', (f) => { mkdirSync(f.ws, { recursive: true }); symlinkSync(`${f.ws}/missing`, `${f.ws}/research`); }],
])('artifact-isolation (local-artifact) fails on %s', (_, change) => {
  const f = artifactFailover();
  change(f);
  const result = evaluate(f.facts(), { quotaSignatures: SIGNATURES });
  expect(states(result.terms)['artifact-isolation']).toBe('fail');
  expect(result.target).toBeUndefined();
});

// Round-2 repair (M3): source roots resolve on disk before disjointness from successor roots.
test.each([
  ['artifact root', (f) => [f.next.artifactRoot, f.source.artifactRoot]],
  ['evidence root', (f) => [f.next.evidenceRoot, f.source.evidenceRoot]],
])('a source %s linked to the empty successor root fails disjointness', (_, roots) => {
  const f = artifactFailover();
  const [successor, source] = roots(f);
  mkdirSync(successor, { recursive: true });
  mkdirSync(source.slice(0, source.lastIndexOf('/')), { recursive: true });
  symlinkSync(successor, source);
  const result = evaluate(f.facts(), { quotaSignatures: SIGNATURES });
  expect(states(result.terms)['artifact-isolation']).toBe('fail');
  expect(result.target).toBeUndefined();
});

test('real, separate source and successor directories keep disjointness', () => {
  const f = artifactFailover();
  for (const root of [f.source.artifactRoot, f.source.evidenceRoot, f.next.artifactRoot]) mkdirSync(root, { recursive: true });
  expect(evaluate(f.facts(), { quotaSignatures: SIGNATURES }).terms.every((t) => t.state === 'pass')).toBe(true);
});
