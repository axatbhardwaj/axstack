import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { validateBundle } from '../../src/installer.js';
import { makeTempRoot, runCli as runBunCli, writeFixtureBundle } from './helpers.js';

const CLI = join(import.meta.dir, '..', '..', 'bin', 'axstack.js');
const runCli = (args, options) => runBunCli(CLI, args, options);
const profile = (id, provider = 'codex') => ({
  id,
  name: id,
  provider,
  model: `${provider}-model`,
});

describe('preset bundle validation', () => {
  test('rejects class/provider and pin/class mismatches before writing installer targets', () => {
    for (const row of [
      { ...profile('axstack-driver'), modelClass: 'opus' },
      { ...profile('axstack-driver'), model: 'gpt-6-luna', modelClass: 'sol' },
    ]) {
      const root = makeTempRoot('axstack-invalid-model-class-');
      const bundle = writeFixtureBundle(root, { presets: { mixed: [row] } });
      const skillsDir = join(root, 'installed');
      const result = runCli([
        'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
        '--no-claude-settings', '--yes',
      ], { env: { HOME: root }, expectFail: true });
      expect(result.out).toMatch(/model (class.*provider|pin.*class)/i);
      expect(existsSync(skillsDir)).toBe(false);
    }
  });

  test('ships the role roster referenced by shared routing', async () => {
    const validated = await validateBundle(join(import.meta.dir, '..', '..'), 'mixed');
    expect(validated.files.map(({ rel }) => rel)).toContain('axstack/references/role-roster.md');
  });

  test('loads every valid preset and selects the requested profile payload', async () => {
    const root = makeTempRoot('axstack-preset-bundle-');
    const mixed = [profile('axstack-driver')];
    const codex = [profile('axstack-driver'), profile('axstack-author')];
    const bundle = writeFixtureBundle(root, {
      presets: { mixed, 'codex-only': codex },
    });

    // Different ID sets are rejected before selection can hide the mismatch.
    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/identical.*id/i);

    writeFileSync(
      join(bundle, 'profiles', 'presets', 'codex-only.json'),
      JSON.stringify({ version: 1, roles: mixed }),
    );
    const validated = await validateBundle(bundle, 'codex-only');
    expect(validated.selectedPreset).toBe('codex-only');
    expect(validated.bundleRoles).toEqual(mixed);
    expect(Object.keys(validated.presets).sort()).toEqual(['codex-only', 'mixed']);
  });

  test('accepts only the mixed Scout Sol counterpart to the Luna seat', async () => {
    const root = makeTempRoot('axstack-scout-preset-bundle-');
    const luna = profile('axstack-explore-codebase-luna');
    const sol = { ...profile('axstack-explore-codebase-terra'), model: 'gpt-6.2-sol', thinkingOptionId: 'high' };
    const bundle = writeFixtureBundle(root, { presets: { mixed: [sol], 'codex-only': [luna] } });
    const validated = await validateBundle(bundle, 'mixed');
    expect(validated.bundleRoles).toEqual([sol]);

    const mixedPath = join(bundle, 'profiles', 'presets', 'mixed.json');
    writeFileSync(mixedPath, JSON.stringify({ version: 1, roles: [sol, luna] }));
    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/identical.*id/i);

    const codexPath = join(bundle, 'profiles', 'presets', 'codex-only.json');
    writeFileSync(mixedPath, JSON.stringify({ version: 1, roles: [luna] }));
    writeFileSync(codexPath, JSON.stringify({ version: 1, roles: [sol] }));
    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/identical.*id/i);
  });

  test('admits mixed-only Neon and Opus seats only in the mixed preset', async () => {
    const root = makeTempRoot('axstack-mixed-only-preset-bundle-');
    const shared = profile('axstack-driver');
    const neon = { id: 'axstack-research-web-neon', name: 'Neon web', provider: 'antigravity',
      model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: 'medium' };
    const planner = { ...profile('axstack-planner-opus', 'claude'), model: 'claude-opus-5-5' };
    const bundle = writeFixtureBundle(root, {
      presets: { mixed: [shared, neon, planner], 'codex-only': [shared], 'claude-only': [shared] },
    });
    const validated = await validateBundle(bundle, 'mixed');
    expect(validated.bundleRoles).toEqual([shared, neon, planner]);
    expect(validated.readiness).toEqual({ ready: true, gaps: [] });

    const mixedPath = join(bundle, 'profiles', 'presets', 'mixed.json');
    writeFileSync(mixedPath, JSON.stringify({ version: 1, roles: [shared, { ...neon, modeId: 'default' }, planner] }));
    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/full-access/);
    writeFileSync(mixedPath, JSON.stringify({ version: 1, roles: [shared, neon, planner] }));

    writeFileSync(join(bundle, 'profiles', 'presets', 'claude-only.json'),
      JSON.stringify({ version: 1, roles: [shared, planner] }));
    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/identical.*id/i);
  });

  test('admits Antigravity Claude only on allowlisted seats with Claude failover', async () => {
    const root = makeTempRoot('axstack-antigravity-claude-bundle-');
    const shared = profile('axstack-driver');
    const web = { id: 'axstack-research-web', name: 'Web', provider: 'antigravity', model: 'claude-sonnet-5-5',
      failover: 'claude', modeId: 'full-access', thinkingOptionId: 'high' };
    const bundle = writeFixtureBundle(root, {
      presets: { mixed: [shared, web], 'codex-only': [shared, profile('axstack-research-web')],
        'claude-only': [shared, profile('axstack-research-web', 'claude')] },
    });
    const validated = await validateBundle(bundle, 'mixed');
    expect(validated.bundleRoles).toEqual([shared, web]);
    expect(validated.readiness).toEqual({ ready: true, gaps: [] });

    const mixedPath = join(bundle, 'profiles', 'presets', 'mixed.json');
    const { failover: _, ...noFailover } = web;
    for (const row of [noFailover, { ...web, failover: 'codex' }]) {
      writeFileSync(mixedPath, JSON.stringify({ version: 1, roles: [shared, row] }));
      await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/failover/);
    }
  });

  test('rejects malformed, misnamed, empty, and non-file preset payloads', async () => {
    const cases = [
      ['malformed JSON', (path) => writeFileSync(path, '{ nope'), /valid JSON/i],
      [
        'unexpected legacy key',
        (path) => writeFileSync(path, JSON.stringify({ version: 1, preset: 'mixed', roles: [profile('axstack-driver')] })),
        /exactly.*version.*roles/i,
      ],
      [
        'empty profiles',
        (path) => writeFileSync(path, JSON.stringify({ version: 1, roles: [] })),
        /non-empty|bundle roles/i,
      ],
      [
        'unsupported version',
        (path) => writeFileSync(path, JSON.stringify({ version: 2, roles: [profile('axstack-driver')] })),
        /version.*1/i,
      ],
      [
        'duplicate role IDs',
        (path) => writeFileSync(path, JSON.stringify({ version: 1, roles: [profile('axstack-driver'), profile('axstack-driver')] })),
        /duplicate.*axstack-driver/i,
      ],
      [
        'directory named json',
        (path) => { rmSync(path); mkdirSync(path); },
        /real file/i,
      ],
      [
        'symlink named json',
        (path, root) => { rmSync(path); const target = join(root, 'target.json'); writeFileSync(target, '{}'); symlinkSync(target, path); },
        /real file|symlink/i,
      ],
    ];

    for (const [label, mutate, message] of cases) {
      const root = makeTempRoot('axstack-invalid-preset-');
      const bundle = writeFixtureBundle(root);
      const path = join(bundle, 'profiles', 'presets', 'mixed.json');
      mutate(path, root);
      await expect(validateBundle(bundle), label).rejects.toThrow(message);
    }
  });

  test('rejects a symlinked profiles parent before reading presets', async () => {
    const root = makeTempRoot('axstack-symlinked-profiles-');
    const bundle = writeFixtureBundle(root, { presets: null });
    const outside = join(root, 'outside-profiles');
    mkdirSync(join(outside, 'presets'), { recursive: true });
    writeFileSync(
      join(outside, 'presets', 'mixed.json'),
      JSON.stringify({ version: 1, roles: [profile('axstack-driver')] }),
    );
    symlinkSync(outside, join(bundle, 'profiles'));

    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/profiles.*real directory|symlink/i);
  });

  test('selected preset must exist when the bundle ships presets, before mutation', () => {
    const root = makeTempRoot('axstack-missing-selected-preset-');
    const bundle = writeFixtureBundle(root);
    const skillsDir = join(root, 'installed');

    const result = runCli(
      ['install', '--preset', 'codex-only', '--bundle', bundle, '--skills-dir', skillsDir],
      { expectFail: true },
    );

    expect(result.out).toMatch(/codex-only.*not found|not found.*codex-only/i);
    expect(existsSync(skillsDir)).toBe(false);
  });

  test('a fixture bundle may omit profiles/presets', async () => {
    const root = makeTempRoot('axstack-no-presets-');
    const bundle = writeFixtureBundle(root, { presets: null });
    const validated = await validateBundle(bundle, 'mixed');
    expect(validated.bundleRoles).toBeNull();
    expect(validated.presets).toEqual({});
  });

  test('install materializes only the selected preset', () => {
    const root = makeTempRoot('axstack-select-preset-');
    const mixed = [profile('axstack-driver', 'codex')];
    const claude = [profile('axstack-driver', 'claude')];
    const bundle = writeFixtureBundle(root, {
      presets: { mixed, 'claude-only': claude },
    });
    const skillsDir = join(root, 'skills');

    runCli([
      'install', '--preset', 'claude', '--bundle', bundle,
      '--skills-dir', skillsDir,
    ]);

    const installed = JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'));
    expect(installed).toEqual({ version: 1, preset: 'claude-only', roles: claude });
  });
});
