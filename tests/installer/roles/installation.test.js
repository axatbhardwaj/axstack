import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../../src/posixpath.js';
import { makeTempRoot, runCli, writeFixtureBundle } from '../helpers.js';
import { V2_ROLE_IDS, assessInstalledRoleSnapshot } from '../../../src/roles.js';
import { hashContent, writeManifest } from '../../../src/manifest.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);
const cli = `${root}/bin/axstack.js`;
const role = (id, model = 'gpt-6.3-astra', overrides = {}) => ({
  id,
  name: id,
  provider: 'codex',
  model,
  thinkingOptionId: 'high',
  ...overrides,
});

test('installed mixed preset exposes exactly the 7 quota roles plus axstack-council', () => {
  const home = makeTempRoot('axstack-v2-mixed-install-');
  const skillsDir = join(home, 'installed');
  runCli(cli, [
    'install', '--bundle', root, '--preset', 'mixed', '--skills-dir', skillsDir,
    '--no-claude-settings', '--yes',
  ], { env: { HOME: home } });

  const bytes = readFileSync(join(skillsDir, 'axstack', 'roles.json'));
  const snapshot = JSON.parse(bytes.toString());
  expect(snapshot.version).toBe(1);
  expect(snapshot.preset).toBe('mixed');
  expect(snapshot.roles.map((r) => r.id)).toEqual(V2_ROLE_IDS);

  const byId = Object.fromEntries(snapshot.roles.map((r) => [r.id, r]));
  expect(byId['axstack-owner']).toMatchObject({ provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: 'high' });
  expect(byId['axstack-driver']).toMatchObject({ provider: 'codex', modelClass: 'astra', model: 'gpt-6.3-astra', modeId: 'full-access', thinkingOptionId: 'high' });
  expect(byId['axstack-author']).toMatchObject({ provider: 'codex', modelClass: 'sol', model: 'gpt-6.2-sol', modeId: 'full-access', thinkingOptionId: 'high' });
  expect(byId['axstack-reviewer']).toMatchObject({ provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-5', modeId: 'bypassPermissions', thinkingOptionId: 'high' });
  expect(byId['axstack-scout']).toMatchObject({ provider: 'codex', modelClass: 'luna', model: 'gpt-6-luna', modeId: 'full-access', thinkingOptionId: 'medium' });
  expect(byId['axstack-verifier']).toMatchObject({ provider: 'codex', modelClass: 'astra', model: 'gpt-6.3-astra', modeId: 'full-access', thinkingOptionId: 'medium' });
  expect(byId['axstack-sweeper']).toMatchObject({ provider: 'antigravity', model: 'gemini-4-neon', modeId: 'full-access', thinkingOptionId: 'medium' });
  expect(byId['axstack-council']).toMatchObject({ provider: 'claude', modelClass: 'fable', model: 'claude-fable-5-2', modeId: 'bypassPermissions', thinkingOptionId: 'high' });
  expect(byId['axstack-council'].council.judges.map((s) => s.lab)).toEqual(['claude', 'google', 'openai']);
  expect(byId['axstack-council'].council.modes).toEqual(['judged']);

  const bundled = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  expect(assessInstalledRoleSnapshot(bytes, 'mixed', bundled)).toEqual({ ready: true, gaps: [] });
});

test('pristine legacy v1 role snapshot upgrades cleanly to v2 mixed and reports role diff', async () => {
  const rootDir = makeTempRoot('axstack-v1-to-v2-upgrade-');
  const skillsDir = join(rootDir, 'installed');
  mkdirSync(join(skillsDir, 'axstack'), { recursive: true });
  const v1Roles = [
    { id: 'axstack-owner', name: 'Owner', provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'high' },
    { id: 'axstack-author', name: 'Author', provider: 'claude', modelClass: 'opus', model: 'claude-opus-5-5', thinkingOptionId: 'medium' },
    { id: 'axstack-reviewer-primary', name: 'Primary', provider: 'codex', modelClass: 'sol', thinkingOptionId: 'high' },
    { id: 'axstack-reviewer-secondary', name: 'Secondary', provider: 'claude', modelClass: 'opus', thinkingOptionId: 'medium' },
    { id: 'axstack-diligence', name: 'Diligence', provider: 'claude', modelClass: 'sonnet', thinkingOptionId: 'high' },
    { id: 'axstack-advisor-codex', name: 'Codex adviser', provider: 'codex', modelClass: 'astra', thinkingOptionId: 'high' },
    { id: 'axstack-escalation-fable', name: 'Fable', provider: 'claude', modelClass: 'fable', thinkingOptionId: 'high' },
  ];
  const v1Bytes = Buffer.from(JSON.stringify({ version: 1, preset: 'mixed', roles: v1Roles }, null, 2) + '\n');
  writeFileSync(join(skillsDir, 'axstack', 'roles.json'), v1Bytes);
  await writeManifest(skillsDir, {
    version: 1,
    files: { 'axstack/roles.json': hashContent(v1Bytes) },
    profiles: { path: null, preset: null, entries: {} },
    claudeSettings: { path: null },
    instructions: { path: null, hash: null },
  });

  const profiles = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  const bundle = writeFixtureBundle(rootDir, { profiles });
  const args = ['install', '--bundle', bundle, '--preset', 'mixed', '--skills-dir', skillsDir, '--no-claude-settings', '--yes'];
  const upgraded = runCli(cli, args, { env: { HOME: rootDir } });
  expect(upgraded.out).toContain('updated: axstack/roles.json');
  expect(upgraded.out).toContain('added role IDs: axstack-driver, axstack-reviewer, axstack-scout, axstack-verifier, axstack-sweeper, axstack-council');
  expect(upgraded.out).toContain('removed role IDs: axstack-reviewer-primary, axstack-reviewer-secondary, axstack-diligence, axstack-advisor-codex, axstack-escalation-fable');
  expect(upgraded.out).toContain('changed role models: axstack-owner (provider, modelClass, model), axstack-author (provider, modelClass, model)');
  expect(upgraded.out).toContain('preset mixed: ready');

  const installed = JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'));
  expect(installed.roles.map((r) => r.id)).toEqual(V2_ROLE_IDS);

  const again = runCli(cli, args, { env: { HOME: rootDir } });
  expect(again.out).toMatch(/no changes/i);
  expect(again.out).not.toContain('added role IDs:');
  expect(again.out).not.toContain('removed role IDs:');
});

test('user-edited v1 roles.json survives v2 upgrade and fails readiness with exact migration gaps', async () => {
  const rootDir = makeTempRoot('axstack-v1-edited-upgrade-');
  const skillsDir = join(rootDir, 'installed');
  mkdirSync(join(skillsDir, 'axstack'), { recursive: true });
  const originalV1 = Buffer.from(JSON.stringify({ version: 1, preset: 'mixed', roles: [{ id: 'axstack-diligence', name: 'D', provider: 'claude', model: 'claude-sonnet-5-5' }] }, null, 2) + '\n');
  const userEditedV1 = Buffer.from(JSON.stringify({ version: 1, preset: 'mixed', roles: [{ id: 'axstack-diligence', name: 'User custom', provider: 'claude', model: 'claude-sonnet-5-5' }] }, null, 2) + '\n');
  writeFileSync(join(skillsDir, 'axstack', 'roles.json'), userEditedV1);
  await writeManifest(skillsDir, {
    version: 1,
    files: { 'axstack/roles.json': hashContent(originalV1) },
    profiles: { path: null, preset: null, entries: {} },
    claudeSettings: { path: null },
    instructions: { path: null, hash: null },
  });

  const profiles = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  const bundle = writeFixtureBundle(rootDir, { profiles });
  const args = ['install', '--bundle', bundle, '--preset', 'mixed', '--skills-dir', skillsDir, '--no-claude-settings', '--yes'];
  const preserved = runCli(cli, args, { env: { HOME: rootDir }, expectFail: true });
  expect(preserved.out).toContain('preserved user edits');
  expect(preserved.out).toContain('preset mixed: NOT ready');
  expect(preserved.out).toContain('missing selected bundle role: axstack-driver');
  expect(preserved.out).toContain('unexpected installed role: axstack-diligence');
  expect(readFileSync(join(skillsDir, 'axstack', 'roles.json'))).toEqual(userEditedV1);
});

test('upgrade reports existing v2 role IDs when modelClass or model changes', () => {
  const rootDir = makeTempRoot('axstack-model-field-upgrade-');
  const skillsDir = join(rootDir, 'installed');
  // Sol stays on the author, because readiness scopes Sol to that role.
  const old = [
    role('axstack-driver', 'gpt-6.3-astra'),
    role('axstack-author', 'gpt-6.2-sol'),
    role('axstack-reviewer', 'claude-opus-5-5', { provider: 'claude', modelClass: 'opus' }),
  ];
  const current = [
    { ...old[0], modelClass: 'astra' },
    { ...old[1], model: 'gpt-6.3-astra', modelClass: 'astra' },
    { ...old[2] },
  ];
  const oldBundle = writeFixtureBundle(rootDir, { name: 'old', presets: { mixed: old } });
  const newBundle = writeFixtureBundle(rootDir, { name: 'new', presets: { mixed: current } });
  const args = (bundle) => ['install', '--bundle', bundle, '--preset', 'mixed', '--skills-dir', skillsDir, '--no-claude-settings', '--yes'];
  runCli(cli, args(oldBundle), { env: { HOME: rootDir } });
  const result = runCli(cli, args(newBundle), { env: { HOME: rootDir } });
  expect(result.out).toContain('changed role models: axstack-driver (modelClass), axstack-author (modelClass, model)');
  expect(result.out).not.toContain('axstack-reviewer (');
  expect(runCli(cli, args(newBundle), { env: { HOME: rootDir } }).out).not.toContain('changed role models:');
});

test('a null row in prior installed roles does not hide removed role IDs', () => {
  const rootDir = makeTempRoot('axstack-null-role-diff-');
  const skillsDir = join(rootDir, 'installed');
  const old = [role('axstack-driver'), role('axstack-author')];
  const current = [role('axstack-driver'), role('axstack-reviewer', 'claude-opus-5-5', { provider: 'claude', modelClass: 'opus' })];
  const oldBundle = writeFixtureBundle(rootDir, { name: 'old', presets: { mixed: old } });
  const newBundle = writeFixtureBundle(rootDir, { name: 'new', presets: { mixed: current } });
  const args = (bundle, force = false) => ['install', '--bundle', bundle, '--preset', 'mixed', '--skills-dir', skillsDir, '--no-claude-settings', '--yes', ...(force ? ['--force'] : [])];
  runCli(cli, args(oldBundle), { env: { HOME: rootDir } });
  const rolesPath = join(skillsDir, 'axstack', 'roles.json');
  writeFileSync(rolesPath, JSON.stringify({ version: 1, preset: 'mixed', roles: [null, old[1]] }) + '\n');

  const result = runCli(cli, args(newBundle, true), { env: { HOME: rootDir } });
  expect(result.out).toContain('added role IDs: axstack-driver, axstack-reviewer');
  expect(result.out).toContain('removed role IDs: axstack-author');
  expect(JSON.parse(readFileSync(rolesPath, 'utf8')).roles).toEqual(current);
});

test('axstack check catches unmigrated v1 roles.json in an installed skills directory', async () => {
  const rootDir = makeTempRoot('axstack-check-v1-roles-');
  const skillsDir = join(rootDir, 'installed');
  mkdirSync(join(skillsDir, 'axstack'), { recursive: true });
  writeFileSync(join(skillsDir, 'axstack', 'roles.json'), JSON.stringify({
    version: 1,
    preset: 'codex-only',
    roles: [{ id: 'axstack-diligence', name: 'D', provider: 'codex', model: 'gpt-6.2-sol' }],
  }) + '\n');

  const checked = runCli(cli, ['check', '--skills-dir', skillsDir], {
    env: { HOME: rootDir, PATH: join(rootDir, 'empty-bin') },
    expectFail: true,
  });
  expect(checked.out).toMatch(/installed roles|preset mixed|codex-only/i);
  expect(existsSync(join(skillsDir, 'axstack', 'roles.json'))).toBe(true);
});
