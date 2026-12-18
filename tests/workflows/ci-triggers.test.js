// Contract for when the ci workflow runs.
//
// Each PR head runs the matrix once through `pull_request`, and a newer head
// cancels the older run, because CI queue time is agent wait time. Pushes to
// main always run to completion. The job name and matrix stay fixed, so check
// names and the Dependabot merge rule keep matching.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

const PATH_ = join(import.meta.dir, '../..', '.github/workflows/ci.yml');
// YAML 1.1 reads a bare `on` key as the boolean true; 1.2 keeps the string.
const parsed = () => {
  const doc = Bun.YAML.parse(readFileSync(PATH_, 'utf8'));
  return { ...doc, on: doc.on ?? doc[true] };
};

test('ci runs on pushes to main only and on every pull request', () => {
  const { on } = parsed();
  expect(Object.keys(on)).toEqual(['push', 'pull_request']);
  expect(on.push).toEqual({ branches: ['main'] });
  expect(on.pull_request).toBeNull();
});

// Resolves the one `prefix-${{ a.b || c.d }}` shape the group uses, so a test
// can show which runs share a group. Any other shape throws.
const resolveGroup = (expression, context) => {
  const match = /^([\w-]*)\$\{\{ ([\w.]+(?: \|\| [\w.]+)*) \}\}$/.exec(expression);
  if (!match) throw new Error(`unsupported group expression: ${expression}`);
  const lookup = (path) => path.split('.').reduce((value, key) => value?.[key], context);
  return match[1] + String(match[2].split(' || ').map(lookup).find(Boolean) ?? '');
};
const pullRequest = (number, runId) =>
  ({ github: { event_name: 'pull_request', event: { pull_request: { number } }, ref: `refs/pull/${number}/merge`, run_id: runId } });
const mainPush = (runId) => ({ github: { event_name: 'push', event: {}, ref: 'refs/heads/main', run_id: runId } });

test('ci cancels a superseded pull request run but never a main push', () => {
  expect(parsed().concurrency).toEqual({
    group: `ci-\${{ github.event.pull_request.number || github.run_id }}`,
    'cancel-in-progress': `\${{ github.event_name == 'pull_request' }}`,
  });
});

// GitHub keeps one pending run per group and cancels the older pending one
// even without cancel-in-progress, so a shared main group would drop pushes.
test('ci groups pull request heads together and gives every main push its own group', () => {
  const { group } = parsed().concurrency;
  expect(resolveGroup(group, pullRequest(7, 101))).toBe(resolveGroup(group, pullRequest(7, 102)));
  expect(resolveGroup(group, pullRequest(7, 101))).not.toBe(resolveGroup(group, pullRequest(8, 101)));
  const pushes = [mainPush(201), mainPush(202), mainPush(203)].map((context) => resolveGroup(group, context));
  expect(new Set(pushes).size).toBe(pushes.length);
  expect(pushes).not.toContain(resolveGroup(group, pullRequest(7, 101)));
});

test('ci keeps the single test job and its two-Bun matrix', () => {
  const { jobs } = parsed();
  expect(Object.keys(jobs)).toEqual(['test']);
  expect(jobs.test.name).toBeUndefined();
  expect(jobs.test.strategy.matrix).toEqual({ os: ['ubuntu-latest'], bun: ['1.3.14', '1.4.2'] });
});
