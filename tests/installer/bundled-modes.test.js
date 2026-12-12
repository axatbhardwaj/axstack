import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempRoot, runCli, writeFixtureBundle } from './helpers.js';

const CLI = join(import.meta.dir, '../../bin/axstack.js');

test('fixture mixed preset installs a selected v2 role snapshot', () => {
  const root = makeTempRoot();
  const role = {
    id: 'axstack-driver',
    name: 'Driver',
    provider: 'codex',
    model: 'gpt-6.3-astra',
    modelClass: 'astra',
    modeId: 'full-access',
    thinkingOptionId: 'high',
  };
  const bundle = writeFixtureBundle(root, { presets: { mixed: [role] } });
  const skillsDir = join(root, 'skills');
  runCli(CLI, ['install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir]);
  expect(JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'))).toEqual({
    version: 1,
    preset: 'mixed',
    roles: [role],
  });
});

for (const retired of ['codex-only', 'claude-only', 'codex', 'claude']) {
  test(`retired preset ${retired} fails before target mutation`, () => {
    const root = makeTempRoot();
    const bundle = writeFixtureBundle(root);
    const skillsDir = join(root, 'skills');
    const result = runCli(
      CLI,
      ['install', '--preset', retired, '--bundle', bundle, '--skills-dir', skillsDir],
      { expectFail: true },
    );
    expect(result.out).toMatch(/retired|mixed/i);
    expect(existsSync(skillsDir)).toBe(false);
  });
}
