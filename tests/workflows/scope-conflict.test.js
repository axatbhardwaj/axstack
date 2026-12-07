import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { normRepositoryId, overlap, scopeConflict } from '../../skills/axstack/scripts/scope-conflict.js';

const source = `${import.meta.dir}/../../skills/axstack/scripts/scope-conflict.js`;
const side = (over = {}) => ({ checkouts: [], prs: [], branches: [], issues: [], repoWide: false, paths: [], sharedPaths: [],
  watching: false, ...over });
const reason = (s, t) => scopeConflict(side(s), side(t))?.reason ?? null;
// Every verdict must be the same in both operand orders.
const both = (s, t) => {
  const forward = reason(s, t);
  expect(reason(t, s), `reverse of ${JSON.stringify([s, t])}`).toBe(forward);
  return forward;
};

test('module is pure: no imports, requires or process access', () => {
  const text = readFileSync(source, 'utf8');
  expect(text).not.toMatch(/^\s*import\s/m);
  expect(text).not.toMatch(/\brequire\(|\bprocess\.|\bBun\./);
});

test('overlap respects path segment boundaries', () => {
  expect(overlap('src', 'src')).toBe(true);
  expect(overlap('src', 'src/a')).toBe(true);
  expect(overlap('src/a/x', 'src')).toBe(true);
  expect(overlap('src/a', 'src/ab')).toBe(false);
  expect(overlap('Cargo.lock', 'Cargo.lock.bak')).toBe(false);
});

test('normRepositoryId lowercases, strips .git and defaults owner/repo to github.com', () => {
  expect(normRepositoryId('Acme/Widget.git')).toBe('github.com/acme/widget');
  expect(normRepositoryId('GitLab.com/Acme/Widget')).toBe('gitlab.com/acme/widget');
});

test('precedence: checkout, pr, branch, issue, repo-wide, path, shared-path', () => {
  const all = { checkouts: ['/w'], prs: [{ pr: 1, headBranch: 'b' }], branches: ['b'], issues: ['7'], repoWide: true, paths: [], sharedPaths: [] };
  expect(both(all, all)).toBe('checkout');
  expect(both({ ...all, checkouts: ['/v'] }, all)).toBe('pr');
  expect(both({ ...all, checkouts: ['/v'], prs: [] }, all)).toBe('branch');
  expect(both({ ...all, checkouts: ['/v'], prs: [], branches: [] }, all)).toBe('issue');
  expect(both({ repoWide: true }, { paths: ['src'] })).toBe('repo-wide');
  expect(both({ paths: ['src'], sharedPaths: ['README'] }, { paths: ['src/a'], sharedPaths: ['docs/d'] })).toBe('path');
  expect(both({ paths: ['src/a'], sharedPaths: ['docs/d'] }, { paths: ['docs'] })).toBe('shared-path');
  expect(both({ paths: ['src/a'] }, { paths: ['src/b'] })).toBe(null);
});

test('checkouts compare only within one environment or when both omit it', () => {
  expect(both({ checkouts: ['/w'] }, { checkouts: ['/w'] })).toBe('checkout');
  expect(both({ environmentId: 'e1', checkouts: ['/w'] }, { environmentId: 'e1', checkouts: ['/x', '/w'] })).toBe('checkout');
  expect(both({ environmentId: 'e1', checkouts: ['/w'] }, { environmentId: 'e2', checkouts: ['/w'] })).toBe(null);
  expect(both({ environmentId: 'e1', checkouts: ['/w'] }, { checkouts: ['/w'] })).toBe(null);
  // Other selectors still compare across environments.
  expect(both({ environmentId: 'e1', checkouts: ['/w'], paths: ['src'] }, { environmentId: 'e2', checkouts: ['/w'], paths: ['src/a'] })).toBe('path');
});

test('repo-wide conflicts with any exclusive or shared path scope, symmetrically', () => {
  expect(both({ repoWide: true }, { repoWide: true })).toBe('repo-wide');
  expect(both({ repoWide: true }, { sharedPaths: ['Cargo.lock'] })).toBe('repo-wide');
  expect(both({ repoWide: true }, { issues: ['1'] })).toBe(null);
});

test('shared paths are exempt only when both sides list the exact same file', () => {
  expect(both({ paths: ['src/a'], sharedPaths: ['Cargo.lock'] }, { paths: ['src/b'], sharedPaths: ['Cargo.lock'] })).toBe(null);
  // One-sided: a shared file the other side claims exclusively, in both operand orders.
  expect(reason({ sharedPaths: ['Cargo.lock'] }, { paths: ['Cargo.lock'] })).toBe('shared-path');
  expect(reason({ paths: ['Cargo.lock'] }, { sharedPaths: ['Cargo.lock'] })).toBe('shared-path');
  expect(both({ sharedPaths: ['crates/core/src/error.rs'] }, { paths: ['crates/core'] })).toBe('shared-path');
  // Distinct shared entries that overlap still conflict.
  expect(both({ sharedPaths: ['fixtures'] }, { sharedPaths: ['fixtures/manifest.json'] })).toBe('shared-path');
  expect(both({ sharedPaths: ['a/b'] }, { sharedPaths: ['a/bc'] })).toBe(null);
});

test('a watching side keeps checkout, pr, branch and issue but contributes no path scope', () => {
  const watching = { watching: true, repoWide: true, paths: ['src'], sharedPaths: ['README'], branches: ['feat/w'], checkouts: ['/w'] };
  expect(both(watching, { paths: ['src/a'] })).toBe(null);
  expect(both(watching, { repoWide: true })).toBe(null);
  expect(both(watching, { paths: ['README'] })).toBe(null);
  expect(both(watching, { branches: ['feat/w'] })).toBe('branch');
  expect(both(watching, { checkouts: ['/w'] })).toBe('checkout');
  expect(both({ ...watching, watching: false }, { paths: ['src/a'] })).toBe('repo-wide');
});

test('verdicts are symmetric across a mixed fixture set', () => {
  const sides = [{ paths: ['src'] }, { paths: ['src/a'], sharedPaths: ['README'] }, { sharedPaths: ['README'] },
    { sharedPaths: ['docs/d'] }, { paths: ['docs'] }, { repoWide: true }, { watching: true, paths: ['src'] },
    { issues: ['1'], sharedPaths: ['README'] }, { environmentId: 'e1', checkouts: ['/w'] }, { checkouts: ['/w'] }];
  for (const s of sides) for (const t of sides) both(s, t);
});
