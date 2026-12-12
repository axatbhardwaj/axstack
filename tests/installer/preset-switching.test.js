import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { hashContent, writeManifest } from '../../src/manifest.js';
import { makeTempRoot, runCli as runBunCli, writeFixtureBundle } from './helpers.js';

const CLI = join(import.meta.dir, '../../bin/axstack.js');
const runCli = (args, options) => runBunCli(CLI, args, options);
const p = (id, provider, model, effort = 'high') => ({
  id, name: id, provider, model,
  modeId: provider === 'claude' ? 'bypassPermissions' : 'full-access',
  thinkingOptionId: effort,
});
const V2_ROLES = [
  p('axstack-author', 'codex', 'gpt-6.3-astra', 'high'),
  p('axstack-reviewer', 'claude', 'claude-opus-5-5', 'high'),
  p('axstack-scout', 'claude', 'claude-haiku-5-5', 'medium'),
];

function fixture() {
  const root = makeTempRoot('axstack-preset-upgrade-');
  return {
    bundle: writeFixtureBundle(root, { presets: { mixed: V2_ROLES } }),
    skillsDir: join(root, 'skills'),
  };
}

function install(f, options) {
  return runCli([
    'install', '--preset', 'mixed', '--bundle', f.bundle, '--skills-dir', f.skillsDir,
  ], options);
}

const rolePath = (f) => join(f.skillsDir, 'axstack', 'roles.json');
const snapshot = (f) => JSON.parse(readFileSync(rolePath(f), 'utf8'));

test('pristine owned legacy single-provider snapshot upgrades to v2 mixed and repeat is idempotent', async () => {
  const f = fixture();
  mkdirSync(join(f.skillsDir, 'axstack'), { recursive: true });
  const legacyBytes = Buffer.from(JSON.stringify({
    version: 1,
    preset: 'claude-only',
    roles: [p('axstack-reviewer-secondary', 'claude', 'claude-sonnet-5-5', 'medium')],
  }, null, 2) + '\n');
  writeFileSync(rolePath(f), legacyBytes);
  await writeManifest(f.skillsDir, {
    version: 1,
    files: { 'axstack/roles.json': hashContent(legacyBytes) },
    profiles: { path: null, preset: null, entries: {} },
    claudeSettings: { path: null },
    instructions: { path: null, hash: null },
  });

  const switched = install(f);
  expect(snapshot(f).preset).toBe('mixed');
  expect(snapshot(f).roles.map((r) => r.id)).toEqual(['axstack-author', 'axstack-reviewer', 'axstack-scout']);
  expect(switched.out).toMatch(/preset mixed: ready/i);

  const before = readFileSync(rolePath(f), 'utf8');
  const repeated = install(f);
  expect(repeated.out).toMatch(/no changes/i);
  expect(readFileSync(rolePath(f), 'utf8')).toBe(before);
});

test('a user-edited role snapshot survives reinstall, fails readiness, and survives uninstall', () => {
  const f = fixture();
  install(f);
  const edited = snapshot(f);
  edited.roles.find((role) => role.id === 'axstack-reviewer').model = 'claude-sonnet-5-5';
  writeFileSync(rolePath(f), JSON.stringify(edited, null, 2) + '\n');

  const reinstalled = install(f, { expectFail: true });
  expect(snapshot(f).roles.find((role) => role.id === 'axstack-reviewer').model).toBe('claude-sonnet-5-5');
  expect(reinstalled.out).toMatch(/preset mixed: NOT ready/i);

  runCli(['uninstall', '--skills-dir', f.skillsDir]);
  expect(existsSync(rolePath(f))).toBe(true);
  expect(snapshot(f).roles.find((role) => role.id === 'axstack-reviewer').model).toBe('claude-sonnet-5-5');
});

test('an edited role snapshot missing selected bundle roles is preserved and reports every gap', () => {
  const f = fixture();
  install(f);
  const installed = snapshot(f);
  installed.roles = [installed.roles.find((role) => role.id === 'axstack-scout')];
  const editedBytes = JSON.stringify(installed, null, 2) + '\n';
  writeFileSync(rolePath(f), editedBytes);

  const repeated = install(f, { expectFail: true });

  expect(readFileSync(rolePath(f), 'utf8')).toBe(editedBytes);
  expect(repeated.out).toMatch(/preset mixed: NOT ready/i);
  for (const missingId of ['axstack-author', 'axstack-reviewer']) {
    expect(repeated.out).toContain(missingId);
  }
});
