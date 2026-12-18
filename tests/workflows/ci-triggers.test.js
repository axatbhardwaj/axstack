// Contract for when the ci workflow runs.
//
// Each PR head runs the matrix once through `pull_request` and each main push
// runs once, because CI queue time is agent wait time. The workflow has no
// concurrency so that no run can cancel another run, because the Dependabot
// rule rejects any cancelled check at a head. Matrix fail-fast can still cancel
// a sibling job but only at a head that already has a failure. The name, job,
// matrix and permissions stay fixed, so that check names and gates keep matching.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

const PATH_ = join(import.meta.dir, '../..', '.github/workflows/ci.yml');
// YAML 1.1 reads a bare `on` key as the boolean true; 1.2 keeps the string.
const parsed = () => {
  const doc = Bun.YAML.parse(readFileSync(PATH_, 'utf8'));
  return { ...doc, on: doc.on ?? doc[true] };
};
const keysAtAnyDepth = (value) => value && typeof value === 'object'
  ? Object.entries(value).flatMap(([key, child]) => [...(Array.isArray(value) ? [] : [key]), ...keysAtAnyDepth(child)])
  : [];

test('ci runs on pushes to main only and on every pull request', () => {
  const { on } = parsed();
  expect(Object.keys(on)).toEqual(['push', 'pull_request']);
  expect(on.push).toEqual({ branches: ['main'] });
  expect(on.pull_request).toBeNull();
});

test('ci has no concurrency so no run can cancel another run', () => {
  const keys = keysAtAnyDepth(parsed());
  expect(keys).not.toContain('concurrency');
  expect(keys).not.toContain('cancel-in-progress');
});

test('ci keeps its name, sole test job, two-Bun matrix and read-only permissions', () => {
  const { name, jobs, permissions } = parsed();
  expect(name).toBe('ci');
  expect(Object.keys(jobs)).toEqual(['test']);
  expect(jobs.test.name).toBeUndefined();
  expect(jobs.test.strategy.matrix).toEqual({ os: ['ubuntu-latest'], bun: ['1.3.14', '1.4.2'] });
  expect(permissions).toEqual({ contents: 'read' });
});
