import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { V2_ROLE_IDS } from '../../src/roles.js';
import { makeTempRoot, runCli as runBunCli, writeFixtureBundle } from './helpers.js';

const CLI = join(import.meta.dir, '..', '..', 'bin', 'axstack.js');
const runCli = (args, options) => runBunCli(CLI, args, options);

describe('explicit v2 mixed preset selection', () => {
  for (const preset of [null, 'automatic']) {
    test(`${preset ?? 'omitted'} preset fails before any mutation`, () => {
      const root = makeTempRoot('axstack-preset-required-');
      const bundle = writeFixtureBundle(root);
      const skillsDir = join(root, 'installed');
      const presetArgs = preset === null ? [] : ['--preset', preset];

      const result = runCli(
        ['install', '--bundle', bundle, '--skills-dir', skillsDir, ...presetArgs],
        { expectFail: true },
      );

      expect(result.out).toContain('--preset');
      expect(result.out).toContain('mixed');
      expect(existsSync(skillsDir)).toBe(false);
    });
  }

  for (const retired of ['codex-only', 'claude-only', 'codex', 'claude']) {
    test(`retired single-provider preset ${retired} is rejected before mutation`, () => {
      const root = makeTempRoot(`axstack-preset-retired-${retired}-`);
      const bundle = writeFixtureBundle(root);
      const skillsDir = join(root, 'installed');

      const result = runCli(
        ['install', '--preset', retired, '--bundle', bundle, '--skills-dir', skillsDir],
        { expectFail: true },
      );

      expect(result.out).toMatch(/retired|mixed/i);
      expect(existsSync(skillsDir)).toBe(false);
    });
  }

  test('preset remains required for a skills-only install', () => {
    const root = makeTempRoot('axstack-preset-skills-only-');
    const bundle = writeFixtureBundle(root);
    const skillsDir = join(root, 'installed');

    const result = runCli(
      ['install', '--bundle', bundle, '--skills-dir', skillsDir],
      { expectFail: true },
    );

    expect(result.out).toContain('--preset');
    expect(existsSync(skillsDir)).toBe(false);
  });

  test('installed role snapshot records mixed and all 7 quota roles plus axstack-council', () => {
    const home = makeTempRoot('axstack-manifest-preset-');
    const skillsDir = join(home, 'installed');

    runCli([
      'install', '--preset', 'mixed', '--bundle', join(import.meta.dir, '..', '..'),
      '--skills-dir', skillsDir, '--no-claude-settings', '--yes',
    ], { env: { HOME: home } });

    const snapshot = JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'));
    expect(snapshot.preset).toBe('mixed');
    expect(snapshot.roles.map((r) => r.id)).toEqual(V2_ROLE_IDS);
  });
});
