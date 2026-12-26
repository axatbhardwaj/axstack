import { expect, test } from 'bun:test';
import { classificationTarget } from '../../skills/axstack/scripts/classification.js';
import { triageFacts } from '../../skills/axstack/workflows/pr-triage.mjs';
import { bindPinned } from '../../skills/axstack/scripts/quota-pick.js';
import { catalogs, settings } from './quota-fixtures.js';

test('classification pins admit only medium Helium or Neon', () => {
  const pin = (key, effort) => bindPinned({ scope: 'classification', key, effort }).action;
  for (const key of ['helium', 'neon']) {
    expect(pin(key, 'medium')).toBe('pick');
    expect(pin(key, 'high')).toBe('held');
  }
  for (const key of ['hydrogen', 'astra', 'opus']) expect(pin(key, 'medium')).toBe('held');
});

test('classificationTarget never bypasses stale Google pools via obsolete recentReport option', () => {
  const base = { settings: settings(), catalogs: catalogs() };
  const fresh = { google: { lab: 'google', state: 'ok', quotaPressure: 2.0, remaining: 70, stale: false, partial: false, degraded: false } };
  const stale = { google: { ...fresh.google, stale: true } };
  expect(classificationTarget({ ...base, pools: fresh })).toEqual({
    providerInstanceId: 'antigravity', model: 'gemini-helium', options: { thought_level: 'medium' },
  });
  expect(classificationTarget({ ...base, pools: stale })).toBeNull();
  // Passing obsolete { recentReport: true } must still reject stale pools.
  expect(classificationTarget({ ...base, pools: stale }, { recentReport: true })).toBeNull();
});

test('missing identity, unexpected repositories and incomplete PRs cannot look quiet or normal', () => {
  const repo = 'one/project';
  const row = { repo, coverage: { status: 'pass' }, prs: [] };
  for (const report of [{ repositories: [row] }, { login: 'axat', repositories: [row, { ...row, repo: 'other/project' }] },
    { login: 'axat', repositories: [{ ...row, prs: [{ number: 1 }] }] }]) {
    expect(triageFacts([repo], report).decision).toBe('partial');
  }
});
