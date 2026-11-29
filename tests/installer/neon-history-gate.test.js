// The upgrade/rollback acceptance needs v0.89.0 from Git history. PR CI (ci.yml) must fail loudly
// without it; the shallow tag publish job (publish.yml, also CI=true) must still pass by skipping.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { BUN_BIN, makeTempRoot } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');
const workflow = (name) => Bun.YAML.parse(readFileSync(join(ROOT, `.github/workflows/${name}.yml`), 'utf8'));

// An empty repository stands in for a checkout that lacks the prior release object.
function acceptanceWithoutHistory(env) {
  const gitDir = join(makeTempRoot('axstack-no-history-'), 'empty.git');
  Bun.spawnSync(['git', 'init', '--quiet', '--bare', gitDir]);
  const childEnv = { ...Bun.env, GIT_DIR: gitDir, CI: 'true', ...env };
  if (!('AXSTACK_REQUIRE_PRIOR_RELEASE' in env)) delete childEnv.AXSTACK_REQUIRE_PRIOR_RELEASE;
  const r = Bun.spawnSync([BUN_BIN, 'test', 'tests/installer/neon-upgrade-rollback.test.js'],
    { cwd: ROOT, env: childEnv, stdout: 'pipe', stderr: 'pipe' });
  return { status: r.exitCode, out: r.stdout.toString() + r.stderr.toString() };
}

test('the tag-like publish run skips the acceptance without prior history', () => {
  const r = acceptanceWithoutHistory({ GITHUB_WORKFLOW: 'publish' });
  expect(r.status, r.out).toBe(0);
  expect(r.out).toContain('neon-upgrade-rollback: skipped');
  // Every gated case skips; none runs or fails, whatever the number of cases.
  expect(r.out).toMatch(/\b0 pass\b/);
  expect(r.out).toMatch(/\b0 fail\b/);
  expect(r.out).toMatch(/\b[1-9]\d* skip\b/);
});

test('the ci.yml test step fails the acceptance without prior history', () => {
  const r = acceptanceWithoutHistory({ GITHUB_WORKFLOW: 'ci', AXSTACK_REQUIRE_PRIOR_RELEASE: '1' });
  expect(r.status).not.toBe(0);
  expect(r.out).toContain('set fetch-depth: 0 on actions/checkout');
});

test('only ci.yml requires prior history, and it checks out full history', () => {
  const steps = workflow('ci').jobs.test.steps;
  expect(steps.find((s) => s.uses?.startsWith('actions/checkout'))?.with?.['fetch-depth']).toBe(0);
  expect(steps.find((s) => s.run === 'bun test')?.env?.AXSTACK_REQUIRE_PRIOR_RELEASE).toBe('1');
  expect(JSON.stringify(workflow('publish'))).not.toContain('AXSTACK_REQUIRE_PRIOR_RELEASE');
});
