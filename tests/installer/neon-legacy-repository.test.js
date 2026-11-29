// Route for a pending repository Grok dispatch from a pre-upgrade run (r4 §3, review F1).
// v0.89.0 recorded no workflow for a repository dispatch, so this release holds it. The same run
// finishes it with the preserved v0.89.0 release's own dispatch-plan, from the run's pinned
// snapshot and saved catalog, and the plan must reproduce the run's saved plan report.
// No typed workflow label is trusted. No-project resumes use --legacy-run (fleet-scope-legacy).
import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN } from './helpers.js';
import { CURRENT, capabilities, host, priorAvailable, priorRelease } from './release-pair.js';

const gated = test.skipIf(!priorAvailable());
const TIMEOUT_MS = 60_000;
const RUN_ID = '20261120-grok-pending';

const helper = (script, args) => {
  const r = Bun.spawnSync([BUN_BIN, '--no-env-file', script, ...args], { cwd: '/', stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, out: r.stdout.toString(), err: r.stderr.toString() };
};

for (const role of ['axstack-research-x', 'axstack-arena-candidate-grok']) {
  gated(`a pending repository ${role} finishes on preserved v0.89.0 tooling; this release holds it`, () => {
    const h = host();
    const prior = priorRelease();
    h.install(prior, 'mixed');
    // The original run, started on v0.89.0: pinned snapshot, saved catalog, plan report, request.
    const runRoot = join(h.root, 'runs', RUN_ID);
    mkdirSync(join(runRoot, 'evidence/a1'), { recursive: true });
    const roles = join(runRoot, 'roles.json');
    const caps = join(runRoot, 'capabilities.json');
    writeFileSync(roles, h.roles());
    writeFileSync(caps, JSON.stringify(capabilities()));
    const priorScript = join(prior.dir, 'skills/axstack/scripts/dispatch-plan.js');
    const original = helper(priorScript, ['--role', role, '--roles', roles, '--capabilities', caps, '--kind', 'task']);
    expect(original.status, original.err).toBe(0);
    const report = join(runRoot, 'evidence/a1/plan.json');
    writeFileSync(report, original.out);
    const saved = JSON.parse(original.out);
    const requested = join(runRoot, 'evidence/a1/requested.json');
    const clientRequestId = `${RUN_ID}:${role}:a1`;
    writeFileSync(requested, JSON.stringify({ title: `Researcher: ${clientRequestId}`, clientRequestId,
      target: saved.target, runtimeMode: saved.runtimeMode }));
    writeFileSync(join(runRoot, 'progress.md'), `# Run ${RUN_ID}\nRuntime: io + T3 0.1.13 + Axstack 0.89.0/t + ${caps}\n`
      + `Pending: launch ${clientRequestId}\n`);
    const runBytes = [roles, caps, report, requested].map((path) => readFileSync(path, 'utf8'));

    h.install(CURRENT, 'mixed');
    const current = h.helper('dispatch-plan.js', ['--role', role, '--roles', roles, '--capabilities', caps, '--kind', 'task',
      '--legacy-run', runRoot, '--legacy-plan', report, '--legacy-dispatch', requested]);
    expect(current.status).toBe(2);
    expect(current.out).toBe('');
    expect(current.err).toMatch(/no recorded original workflow/);

    // Same run, preserved v0.89.0 helper: the exact original pin, reproducing the saved plan.
    const resumed = helper(priorScript, ['--role', role, '--roles', roles, '--capabilities', caps, '--kind', 'task']);
    expect(resumed.status, resumed.err).toBe(0);
    const plan = JSON.parse(resumed.out);
    expect({ target: plan.target, runtimeMode: plan.runtimeMode }).toEqual({ target: saved.target, runtimeMode: saved.runtimeMode });
    expect(plan.target).toMatchObject({ providerInstanceId: 'grok' });
    expect([roles, caps, report, requested].map((path) => readFileSync(path, 'utf8'))).toEqual(runBytes);
  }, TIMEOUT_MS);
}
