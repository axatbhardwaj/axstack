import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { validateBundle } from '../../src/installer.js';
import { makeTempRoot, runCli as runBunCli, writeFixtureBundle } from './helpers.js';

const CLI = join(import.meta.dir, '..', '..', 'bin', 'axstack.js');
const runCli = (args, options) => runBunCli(CLI, args, options);
const profile = (id, provider = 'codex', extra = {}) => ({
  id,
  name: id,
  provider,
  model: provider === 'claude' ? 'claude-opus-5-6' : 'gpt-6.3-astra',
  thinkingOptionId: 'high',
  ...extra,
});

describe('v2 preset bundle validation', () => {
  test('rejects class/provider, pin/class, Sonnet, banned effort, and legacy role IDs before mutation', () => {
    for (const [row, pattern] of [
      [{ ...profile('axstack-driver'), modelClass: 'opus' }, /model class.*provider/i],
      [{ ...profile('axstack-driver'), model: 'gpt-6.3-astra', modelClass: 'sol' }, /model pin.*class/i],
      [profile('axstack-author', 'claude', { model: 'claude-sonnet-5-6' }), /sonnet/i],
      [profile('axstack-author', 'codex', { thinkingOptionId: 'xhigh' }), /effort|ceiling/i],
      [profile('axstack-diligence', 'claude'), /legacy|v2 role/i],
    ]) {
      const root = makeTempRoot('axstack-invalid-v2-role-');
      const bundle = writeFixtureBundle(root, { presets: { mixed: [row] } });
      const skillsDir = join(root, 'installed');
      const result = runCli([
        'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
        '--no-claude-settings', '--yes',
      ], { env: { HOME: root }, expectFail: true });
      expect(result.out).toMatch(pattern);
      expect(existsSync(skillsDir)).toBe(false);
    }
  });

  test('holds a preset that is not ready before any installation write', () => {
    const shipped = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'profiles', 'presets', 'mixed.json'), 'utf8')).roles;
    const swap = (id, change) => shipped.map((r) => (r.id === id ? { ...r, ...change } : r));
    for (const [name, roles] of [
      ['haiku-reviewer', swap('axstack-reviewer', { model: 'claude-haiku-5-5', modelClass: 'haiku', thinkingOptionId: 'medium' })],
      ['opus-medium-reviewer', swap('axstack-reviewer', { thinkingOptionId: 'medium' })],
      ['sol-medium-author', swap('axstack-author', { thinkingOptionId: 'medium' })],
      ['sol-via-claude', swap('axstack-author', { provider: 'claude', modelClass: undefined })],
      ['sol-driver', swap('axstack-driver', { model: 'gpt-6.2-sol', modelClass: 'sol' })],
    ]) {
      const root = makeTempRoot(`axstack-unready-${name}-`);
      const bundle = writeFixtureBundle(root, { presets: { mixed: JSON.parse(JSON.stringify(roles)) } });
      const skillsDir = join(root, 'installed');
      const result = runCli([
        'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
        '--no-claude-settings', '--yes',
      ], { env: { HOME: root }, expectFail: true });
      expect(result.out, name).toMatch(/preset mixed: NOT ready|model family does not match provider/);
      expect(existsSync(skillsDir), name).toBe(false);
    }
    // The shipped preset still installs.
    const root = makeTempRoot('axstack-ready-mixed-');
    const skillsDir = join(root, 'installed');
    const ok = runCli([
      'install', '--preset', 'mixed', '--bundle', writeFixtureBundle(root, { profiles: shipped }), '--skills-dir', skillsDir,
      '--no-claude-settings', '--yes',
    ], { env: { HOME: root } });
    expect(ok.out).toContain('preset mixed: ready');
  });

  // Exact bindings hold before any write, so that a proxy or unknown pin never installs.
  test('holds unsupported role and council judge bindings before any write', () => {
    const shipped = JSON.parse(readFileSync(join(import.meta.dir, '..', '..', 'profiles', 'presets', 'mixed.json'), 'utf8')).roles;
    const pin = (id, provider, model, effort) => shipped.map((r) => {
      if (r.id !== id) return r;
      const { modelClass: _, thinkingOptionId: __, ...rest } = r;
      return { ...rest, provider, model, ...(effort === undefined ? {} : { thinkingOptionId: effort }) };
    });
    const seat = (lab, change) => shipped.map((r) => (r.id === 'axstack-council'
      ? { ...r, council: { ...r.council, judges: r.council.judges.map((s) => (s.lab === lab ? { ...s, ...change } : s)) } }
      : r));
    const opusAuthor = (roles) => roles.map((r) => (r.id === 'axstack-author'
      ? { ...r, provider: 'claude', model: 'claude-opus-5-6', modelClass: 'opus', modeId: 'bypassPermissions' } : r));
    for (const [name, roles] of [
      ['unknown-owner', pin('axstack-owner', 'codex', 'unknown', 'high')],
      ['unknown-driver', pin('axstack-driver', 'codex', 'original', 'high')],
      ['luna-author', pin('axstack-author', 'codex', 'gpt-6-luna', 'high')],
      ['proxy-reviewer', pin('axstack-reviewer', 'claude', 'claude-proxy', 'high')],
      ['luna-reviewer', opusAuthor(pin('axstack-reviewer', 'codex', 'gpt-6-luna', 'high'))],
      ['malformed-sol-sweeper', pin('axstack-sweeper', 'codex', 'gpt-6.2-sol-bad', 'medium')],
      ['effortless-haiku-sweeper', pin('axstack-sweeper', 'claude', 'claude-haiku-5-5', undefined)],
      ['missing-council', shipped.map((r) => {
        const copy = { ...r };
        delete copy.council;
        return copy;
      })],
      ['sol-council-seat', seat('openai', { model: 'gpt-6.2-sol', modelClass: 'sol' })],
      ['hydrogen-council-seat', seat('google', { model: 'gemini-4-hydrogen' })],
      ['astra-scout', pin('axstack-scout', 'codex', 'gpt-6.3-astra', 'medium')],
      ['proxy-council-fallback', seat('claude', { fallbackModel: 'claude-proxy' })],
    ]) {
      const root = makeTempRoot(`axstack-binding-${name}-`);
      const bundle = writeFixtureBundle(root, { presets: { mixed: roles } });
      const skillsDir = join(root, 'installed');
      const result = runCli([
        'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
        '--no-claude-settings', '--yes',
      ], { env: { HOME: root }, expectFail: true });
      expect(result.out, name).toMatch(/requires a supported binding|council seat|council must be an object/);
      expect(existsSync(skillsDir), name).toBe(false);
    }
    // A valid mixed variant with an Opus reviewer pinned without a class still installs.
    const root = makeTempRoot('axstack-binding-valid-');
    const skillsDir = join(root, 'installed');
    const ok = runCli([
      'install', '--preset', 'mixed', '--bundle',
      writeFixtureBundle(root, { presets: { mixed: pin('axstack-reviewer', 'claude', 'claude-opus-5-6', 'high') } }),
      '--skills-dir', skillsDir, '--no-claude-settings', '--yes',
    ], { env: { HOME: root } });
    expect(ok.out).toContain('preset mixed: ready');
  });

  for (const field of ['lab', 'thinkingOptionId']) {
    test(`rejects an array-valued Council ${field} before installation`, () => {
      const { roles } = JSON.parse(readFileSync(join(import.meta.dir, '../../profiles/presets/mixed.json'), 'utf8'));
      const { judges } = roles.find((r) => r.id === 'axstack-council').council;
      const openai = judges.find((s) => s.lab === 'openai');
      if (field === 'lab') judges[judges.findIndex((s) => s.lab === 'google')] = { ...openai, lab: ['openai'] };
      else openai.thinkingOptionId = ['high'];
      const root = makeTempRoot('axstack-seat-type-');
      const bundle = writeFixtureBundle(root, { presets: { mixed: roles } });
      const skillsDir = join(root, 'installed');
      const result = runCli([
        'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
        '--no-claude-settings', '--yes',
      ], { env: { HOME: root }, expectFail: true });
      expect(result.out).toMatch(/council seat/i);
      expect(existsSync(skillsDir)).toBe(false);
    });
  }

  test('ships the v2 quota and dispatch scripts and generated roles.json', async () => {
    const validated = await validateBundle(join(import.meta.dir, '..', '..'), 'mixed');
    const rels = validated.files.map(({ rel }) => rel);
    expect(rels).toContain('axstack/scripts/quota-pick.js');
    expect(rels).toContain('axstack/scripts/dispatch.js');
    expect(rels).toContain('axstack/roles.json');
    expect(validated.readiness).toEqual({ ready: true, gaps: [] });
  });

  test('rejects retired single-provider preset files in bundle profiles/presets', async () => {
    for (const retired of ['codex-only', 'claude-only']) {
      const root = makeTempRoot(`axstack-retired-preset-file-${retired}-`);
      const mixed = [profile('axstack-driver')];
      const bundle = writeFixtureBundle(root, { presets: { mixed, [retired]: mixed } });
      await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(/unsupported in v2|only mixed\.json/i);
    }
  });

  test('admits plain Antigravity Neon and rejects Antigravity Claude or failover', async () => {
    const root = makeTempRoot('axstack-antigravity-v2-bundle-');
    const shared = profile('axstack-driver');
    const owner = {
      id: 'axstack-owner',
      name: 'Owner',
      provider: 'antigravity',
      model: 'gemini-4-neon',
      modeId: 'full-access',
      thinkingOptionId: 'high',
    };
    const bundle = writeFixtureBundle(root, { presets: { mixed: [shared, owner] } });
    const validated = await validateBundle(bundle, 'mixed');
    expect(validated.bundleRoles).toEqual([shared, owner]);
    expect(validated.readiness).toEqual({ ready: true, gaps: [] });

    const mixedPath = join(bundle, 'profiles', 'presets', 'mixed.json');
    for (const [bad, pattern] of [
      [{ ...owner, modeId: 'default' }, /full-access/],
      [{ ...owner, model: 'claude-opus-5-6' }, /gemini-4-neon/],
      [{ ...owner, failover: 'claude' }, /failover/],
    ]) {
      writeFileSync(mixedPath, JSON.stringify({ version: 1, roles: [shared, bad] }));
      await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(pattern);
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

  test('missing mixed.json fails before mutation when presets dir exists', () => {
    const root = makeTempRoot('axstack-missing-mixed-preset-');
    const bundle = writeFixtureBundle(root, { presets: {} });
    const skillsDir = join(root, 'installed');

    const result = runCli(
      ['install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir],
      { expectFail: true },
    );

    expect(result.out).toMatch(/mixed.*not found|not found.*mixed/i);
    expect(existsSync(skillsDir)).toBe(false);
  });

  test('a fixture bundle may omit profiles/presets', async () => {
    const root = makeTempRoot('axstack-no-presets-');
    const bundle = writeFixtureBundle(root, { presets: null });
    const validated = await validateBundle(bundle, 'mixed');
    expect(validated.bundleRoles).toBeNull();
    expect(validated.presets).toEqual({});
  });

  test('install materializes the mixed preset roles snapshot', () => {
    const root = makeTempRoot('axstack-select-preset-');
    const mixed = [profile('axstack-driver', 'codex')];
    const bundle = writeFixtureBundle(root, { presets: { mixed } });
    const skillsDir = join(root, 'skills');

    runCli(['install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir]);

    const installed = JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'));
    expect(installed).toEqual({ version: 1, preset: 'mixed', roles: mixed });
  });

  test('custom bundles may omit or include a subset of principle skills while symlinked principles fail closed', async () => {
    const subsetRoot = makeTempRoot('axstack-principle-subset-');
    const subsetBundle = writeFixtureBundle(subsetRoot, { presets: null });
    for (const name of ['principle-observe-and-adjust', 'principle-attack-the-premise']) {
      mkdirSync(join(subsetBundle, 'skills', name), { recursive: true });
      writeFileSync(join(subsetBundle, 'skills', name, 'SKILL.md'), `# ${name}\n`);
    }
    const validated = await validateBundle(subsetBundle, 'mixed');
    const rels = validated.files.map(({ rel }) => rel);
    expect(rels).toContain('principle-observe-and-adjust/SKILL.md');
    expect(rels).toContain('principle-attack-the-premise/SKILL.md');

    const linkRoot = makeTempRoot('axstack-principle-symlink-');
    const linkBundle = writeFixtureBundle(linkRoot, { presets: null });
    const outside = join(linkRoot, 'outside-principle');
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, 'SKILL.md'), '# Outside\n');
    symlinkSync(outside, join(linkBundle, 'skills', 'principle-observe-and-adjust'));
    await expect(validateBundle(linkBundle, 'mixed')).rejects.toThrow(/symlink|real directory/i);
  });
});
