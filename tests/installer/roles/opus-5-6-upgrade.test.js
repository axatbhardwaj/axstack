import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../../src/posixpath.js';
import { hashContent, writeManifest } from '../../../src/manifest.js';
import { assessRoleReadiness } from '../../../src/roles.js';
import { makeTempRoot, runCli, writeFixtureBundle } from '../helpers.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);
const cli = `${root}/bin/axstack.js`;
// The exact roles.json axstack 9.1.4 wrote for the mixed preset, with its Opus 5.5 and Sonnet 5.5 pins.
const legacyBytes = readFileSync(join(root, 'tests/installer/fixtures/roles-v9.1.4.json'));
const legacy = JSON.parse(legacyBytes.toString());
const STALE = /claude-(opus|sonnet)-5-5/g;
const bumped = (value) => JSON.parse(JSON.stringify(value).replace(STALE, 'claude-$1-5-6')
  .replace(/(Opus|Sonnet) 5\.5/g, '$1 5.6')
  .replace(', or 4 (5 security) with verified --after-council recovery.', ' until verified --after-council recovery, then no round limit.')
  .replace('each excluded below -20 headroom, with Opus first within 3 pts and 10-pt incumbent hysteresis.',
    'each excluded below 0.60x quotaPressure, with Opus first inside the 0.06 scaled band and a 0.20 scaled incumbent lead.')
  .replaceAll('within 3 pts', 'inside the 0.06 scaled band'));

async function seed(prefix, installedBytes) {
  const rootDir = makeTempRoot(prefix);
  const skillsDir = join(rootDir, 'installed');
  mkdirSync(join(skillsDir, 'axstack'), { recursive: true });
  mkdirSync(join(skillsDir, 'my-skill'), { recursive: true });
  writeFileSync(join(skillsDir, 'my-skill', 'SKILL.md'), 'user skill\n');
  writeFileSync(join(skillsDir, 'axstack', 'roles.json'), installedBytes);
  // The manifest records the bytes 9.1.4 wrote, so that only an unedited registry counts as pristine.
  await writeManifest(skillsDir, {
    version: 1,
    files: { 'axstack/roles.json': hashContent(legacyBytes) },
    profiles: { path: null, preset: null, entries: {} },
    claudeSettings: { path: null },
    instructions: { path: null, hash: null },
  });
  const profiles = JSON.parse(readFileSync(`${root}/profiles/presets/mixed.json`, 'utf8')).roles;
  const bundle = writeFixtureBundle(rootDir, { profiles });
  const args = ['install', '--bundle', bundle, '--preset', 'mixed', '--skills-dir', skillsDir, '--no-claude-settings', '--yes'];
  return { rootDir, skillsDir, args, profiles };
}

test('fixture is the 9.1.4 mixed registry with stale Opus and Sonnet 5.5 pins', () => {
  expect(legacy).toMatchObject({ version: 1, preset: 'mixed' });
  expect(legacyBytes.toString()).toContain('claude-opus-5-5');
  expect(legacyBytes.toString()).toContain('claude-sonnet-5-5');
});

test('install upgrades a pristine 9.1.4 registry to Claude 5.6 and keeps the role mapping', async () => {
  const { rootDir, skillsDir, args, profiles } = await seed('axstack-claude56-upgrade-', legacyBytes);
  const upgraded = runCli(cli, args, { env: { HOME: rootDir } });
  expect(upgraded.out).toContain('updated: axstack/roles.json');
  expect(upgraded.out).toContain('changed role models: axstack-reviewer (model)');
  expect(upgraded.out).not.toContain('added role IDs:');
  expect(upgraded.out).not.toContain('removed role IDs:');
  expect(upgraded.out).toContain('preset mixed: ready');
  const installed = JSON.parse(readFileSync(join(skillsDir, 'axstack', 'roles.json'), 'utf8'));
  // Only the Opus and Sonnet versions, round limit note and quotaPressure pacing notes move, so that providers, classes, efforts, notes order and seats stay put.
  expect(installed).toEqual(bumped(legacy));
  expect(installed.roles).toEqual(profiles);
  expect(JSON.stringify(installed)).not.toMatch(/claude-(opus|sonnet)-5-5|(Opus|Sonnet) 5\.5/);
  expect(readFileSync(join(skillsDir, 'my-skill', 'SKILL.md'), 'utf8')).toBe('user skill\n');
  expect(runCli(cli, args, { env: { HOME: rootDir } }).out).toMatch(/no changes/i);
});

test('a user-edited 9.1.4 registry is preserved and reported not ready for its stale pins', async () => {
  const edited = structuredClone(legacy);
  edited.roles.find((r) => r.id === 'axstack-reviewer').name = 'My reviewer';
  const editedBytes = Buffer.from(JSON.stringify(edited, null, 2) + '\n');
  const { rootDir, skillsDir, args } = await seed('axstack-claude56-edited-', editedBytes);
  const preserved = runCli(cli, args, { env: { HOME: rootDir }, expectFail: true });
  expect(preserved.out).toContain('preserved user edits');
  expect(preserved.out).toContain('preset mixed: NOT ready');
  expect(preserved.out).toContain('axstack-reviewer requires a supported binding');
  expect(preserved.out).toContain('claude claude-opus-5-6 high');
  expect(preserved.out).toContain('axstack-council council phases must match the judged phase table');
  expect(readFileSync(join(skillsDir, 'axstack', 'roles.json'))).toEqual(editedBytes);

  const checked = runCli(cli, ['check', '--skills-dir', skillsDir], {
    env: { HOME: rootDir, PATH: join(rootDir, 'empty-bin') }, expectFail: true,
  });
  expect(checked.out).toContain('installed roles: axstack-reviewer requires a supported binding');
});

test('readiness holds every stale Opus 5.5 pin and accepts the Opus 5.6 registry', () => {
  const stale = assessRoleReadiness(legacy.roles, 'mixed');
  expect(stale.ready).toBe(false);
  expect(stale.gaps).toEqual([
    'invalid bundle roles: axstack-council council phases must match the judged phase table',
    expect.stringContaining('axstack-reviewer requires a supported binding'),
  ]);
  const opusDriver = { id: 'axstack-driver', name: 'Driver', provider: 'claude', modelClass: 'opus',
    model: 'claude-opus-5-5', modeId: 'bypassPermissions', thinkingOptionId: 'medium' };
  expect(assessRoleReadiness([opusDriver], 'mixed').ready).toBe(false);
  expect(assessRoleReadiness([{ ...opusDriver, model: 'claude-opus-5-6' }], 'mixed')).toEqual({ ready: true, gaps: [] });
  expect(assessRoleReadiness(bumped(legacy).roles, 'mixed')).toEqual({ ready: true, gaps: [] });
});

// A registry that moved only Opus still pins research to Sonnet 5.5, so that readiness holds it.
test('readiness holds a leftover Sonnet 5.5 research pin', () => {
  const opusOnly = JSON.parse(JSON.stringify(legacy.roles).replace(/claude-opus-5-5/g, 'claude-opus-5-6'));
  expect(JSON.stringify(opusOnly)).toContain('claude-sonnet-5-5');
  expect(assessRoleReadiness(opusOnly, 'mixed')).toEqual({ ready: false,
    gaps: ['invalid bundle roles: axstack-council council phases must match the judged phase table'] });
});
