import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { entrypointEvidence } from '../../skills/axstack/scripts/entrypoint-evidence.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';

const repo = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/entrypoint-evidence-`);
const specs = ['api.spec.yaml', 'openapi.spec.json'];
const sources = ['a.spec.ts', 'b.test.js', 'x_test.go', 'test_y.py'];
let head;

function git(...args) {
  const run = Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${repo}/gitconfig` },
    stdin: 'ignore',
  });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().trim();
}

beforeAll(() => {
  git('init', '-q');
  for (const path of [...specs, ...sources]) writeFileSync(`${repo}/${path}`, '{}\n');
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.test', 'commit', '-qm', 'fixture');
  head = git('rev-parse', 'HEAD');
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

test('API specifications require changed-path evidence', () => {
  expect(entrypointEvidence(repo, head, specs, [])).toMatchObject({
    status: 'unknown', evidence: { uncovered: specs },
  });
});

test('test source names and test directories are exempt', () => {
  const paths = [...sources, 'test/data', 'src/tests/data', 'src/__tests__/api.spec.yaml'];
  expect(entrypointEvidence(repo, head, paths, []).status).toBe('pass');
});
