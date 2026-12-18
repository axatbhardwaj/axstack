import { expect, test } from 'bun:test';
import { triageFacts } from '../../skills/axstack/workflows/pr-triage.mjs';
import { bindPinned } from '../../skills/axstack/scripts/quota-pick.js';

test('classification pins admit only medium Helium or Neon', () => {
  const pin = (key, effort) => bindPinned({ scope: 'classification', key, effort }).action;
  for (const key of ['helium', 'neon']) {
    expect(pin(key, 'medium')).toBe('pick');
    expect(pin(key, 'high')).toBe('held');
  }
  for (const key of ['hydrogen', 'astra', 'opus']) expect(pin(key, 'medium')).toBe('held');
});

test('missing identity, unexpected repositories and incomplete PRs cannot look quiet or normal', () => {
  const repo = 'one/project';
  const row = { repo, coverage: { status: 'pass' }, prs: [] };
  for (const report of [{ repositories: [row] }, { login: 'axat', repositories: [row, { ...row, repo: 'other/project' }] },
    { login: 'axat', repositories: [{ ...row, prs: [{ number: 1 }] }] }]) {
    expect(triageFacts([repo], report).decision).toBe('partial');
  }
});
