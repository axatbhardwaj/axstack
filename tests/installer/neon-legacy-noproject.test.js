// Pending No-project Grok dispatches from a pre-upgrade run (r4 §3, review r2 F1). The original
// plan report is produced by the actual v0.89.0 dispatch-plan, in both layouts v0.89.0 allowed:
// the run record nested in the workspace, and the run record in private host state beside it
// ("for non-Git work, use private host state"). Attempt roots stay in the workspace either way.
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';
import { priorAvailable, priorRelease } from './release-pair.js';
import { configuredArtifact } from '../workflows/fleet-artifact-fixture.js';
import { NOW } from '../workflows/fleet-route-fixture.js';

const gated = test.skipIf(!priorAvailable());
const TIMEOUT_MS = 60_000;
const RUN_ID = '20261120-grok-pending';
const REPO = join(import.meta.dir, '../..');
const oldRoles = [
  { id: 'axstack-research-x', name: 'Axstack research X', provider: 'grok', model: null, modeId: 'full-access', thinkingOptionId: 'high' },
  { id: 'axstack-arena-candidate-grok', name: 'Axstack arena candidate Grok', provider: 'grok', model: null,
    modeId: 'full-access', thinkingOptionId: 'high' },
];
const digest = (text) => new Bun.CryptoHasher('sha256').update(text).digest('hex');
const run = (script, args) => {
  const r = Bun.spawnSync([BUN_BIN, '--no-env-file', script, ...args], { cwd: '/', stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

// One original v0.89.0 No-project dispatch, then its resume through the current helper.
async function original(role, workflow, layout, prior) {
  const f = configuredArtifact([role, 'grok', 'grok-4.7', 'reasoningEffort', 'high'], workflow);
  f.roles.roles = structuredClone(oldRoles);
  const root = realpathSync(makeTempRoot('axstack-legacy-noproject-'));
  const workspaceRoot = join(root, 'workspace');
  mkdirSync(workspaceRoot);
  const runRoot = layout === 'nested' ? join(workspaceRoot, RUN_ID) : join(root, 'state/axstack/runs', RUN_ID);
  const attempt = layout === 'nested' ? runRoot : join(workspaceRoot, RUN_ID);
  mkdirSync(join(runRoot, 'evidence/a1'), { recursive: true });
  f.scope.workspaceRoot = workspaceRoot;
  for (const d of f.input.destinations) d.project.workspaceRoot = workspaceRoot;
  f.input.nativeDestination.project.value.workspaceRoot = workspaceRoot;
  f.input.nativeDestination.projectList[0].value.projects[0].workspaceRoot = workspaceRoot;
  Object.assign(f.scope, { artifactRoot: join(attempt, 'artifacts/a1'), evidenceRoot: join(attempt, 'evidence/a1') });
  const roles = join(runRoot, 'roles.json');
  const caps = join(runRoot, 'capabilities.json');
  writeFileSync(roles, JSON.stringify(f.roles));
  writeFileSync(caps, JSON.stringify(f.capabilities));
  const save = (name, value) => { const path = join(runRoot, name); writeFileSync(path, JSON.stringify(value)); return path; };
  // The v0.89.0 driver: its own recommendation and dispatch-plan --out report.
  const { recommend } = await import(join(prior.dir, 'skills/axstack/scripts/fleet-route.js'));
  const fleet = (input, recommendation) => ['--fleet-input', save('input.json', input),
    '--recommendation', save('recommendation.json', recommendation), '--now', String(NOW), '--config-digest', input.configDigest];
  const report = join(runRoot, 'evidence/a1/plan.json');
  const made = run(join(prior.dir, 'skills/axstack/scripts/dispatch-plan.js'), ['--role', role, '--roles', roles,
    '--capabilities', caps, '--kind', 'task', ...fleet(f.input, recommend(f.input, NOW)), '--out', report]);
  expect(made.status, made.err).toBe(0);
  const saved = JSON.parse(readFileSync(report, 'utf8'));
  const clientRequestId = `${RUN_ID}:${role}:a1`;
  const requested = save('evidence/a1/requested.json', { title: `Researcher: ${clientRequestId}`, clientRequestId,
    target: saved.target, runtimeMode: saved.runtimeMode, isolation: saved.isolation });
  writeFileSync(join(runRoot, 'progress.md'), `# Run ${RUN_ID}\nRuntime: io + T3 0.1.5 + Axstack 0.89.0/t\nPending: launch ${clientRequestId}\n`);
  // Resume: the current request carries scope.legacy; the current helper joins the saved evidence.
  f.scope.legacy = { runId: RUN_ID, runRoot, axstackVersion: '0.89.0', workflow, roleId: role,
    rolesSnapshotDigest: digest(readFileSync(roles, 'utf8')), clientRequestId,
    binding: { providerInstanceId: 'grok', model: 'grok-4.7', options: { reasoningEffort: 'high' } } };
  const { recommend: current } = await import(join(REPO, 'skills/axstack/scripts/fleet-route.js'));
  let recommendation;
  try { recommendation = current(f.input, NOW); } catch (error) { return { status: 'recommend', error: error.message }; }
  const resumed = run(join(REPO, 'skills/axstack/scripts/dispatch-plan.js'), ['--role', role, '--roles', roles,
    '--capabilities', caps, '--kind', 'task', ...fleet(f.input, recommendation),
    '--legacy-run', runRoot, '--legacy-plan', report, '--legacy-dispatch', requested]);
  return { ...resumed, saved, clientRequestId, f, runRoot };
}

for (const layout of ['nested', 'private host state']) {
  for (const [role, workflow] of [['axstack-research-x', 'research'], ['axstack-arena-candidate-grok', 'brainstorm']]) {
    gated(`a pending v0.89 ${workflow} ${role} resumes with its run record in ${layout}`, async () => {
      const r = await original(role, workflow, layout, priorRelease());
      expect(r.status, r.error ?? r.err).toBe(0);
      const plan = JSON.parse(r.out);
      expect(plan.target).toEqual(r.saved.target);
      expect(plan.clientRequestId).toBe(r.clientRequestId);
      expect(plan.artifactScope.evidenceRoot).toBe(r.saved.artifactScope.evidenceRoot);
    }, TIMEOUT_MS);
  }
}

gated('a run record inside an attempt root cannot claim the run', async () => {
  const prior = priorRelease();
  const r = await original('axstack-research-x', 'research', 'private host state', prior);
  expect(r.status, r.error ?? r.err).toBe(0);
  // Same request, but the claimed record sits inside the attempt's own writable evidence root.
  r.f.scope.legacy.runRoot = join(r.f.scope.evidenceRoot, RUN_ID);
  const { recommend } = await import(join(REPO, 'skills/axstack/scripts/fleet-route.js'));
  expect(() => recommend(r.f.input, NOW)).toThrow('request-schema');
}, TIMEOUT_MS);
