import { afterEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { RETIRED_SKILL_NAMES, V2_SKILL_NAMES } from '../../src/installer.js';
import { hashContent, writeManifest } from '../../src/manifest.js';
import { makeTempRoot, runCli as runBunCli, writeFixtureBundle } from './helpers.js';

const ROOT = join(import.meta.dir, '../..');
const CLI = join(ROOT, 'bin/axstack.js');
const FIRST_LINE = 'Use Axstack for engineering work: invoke the matching `axstack-*` skill directly.';
const V2_NAMED_SKILLS = V2_SKILL_NAMES.filter((name) => name !== 'axstack');
const roots = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixtureRoot(prefix) {
  const root = makeTempRoot(prefix);
  roots.push(root);
  return root;
}

function writeSharedRootBundle(root, { allPhases = false, includeRetired = false } = {}) {
  const skillNames = allPhases ? V2_NAMED_SKILLS : ['axstack-plan'];
  const bundle = writeFixtureBundle(root, { skillName: skillNames[0] });
  for (const skillName of skillNames.slice(1)) {
    const skillDir = join(bundle, 'skills', skillName);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(join(skillDir, 'SKILL.md'), `# ${skillName}\n`);
  }
  if (includeRetired) {
    for (const retired of RETIRED_SKILL_NAMES) {
      const skillDir = join(bundle, 'skills', retired);
      mkdirSync(skillDir, { recursive: true });
      writeFileSync(join(skillDir, 'SKILL.md'), `# ${retired}\n`);
    }
  }
  const references = join(bundle, 'skills', 'axstack', 'references');
  mkdirSync(references, { recursive: true });
  writeFileSync(join(references, 'contracts.md'), '# Contracts\n');
  return bundle;
}

function discoverPrincipleSkills(skillsRoot = join(ROOT, 'skills')) {
  const names = readdirSync(skillsRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name.startsWith('principle-'))
    .map((entry) => entry.name)
    .sort();
  expect(names.length).toBeGreaterThan(0);
  return names;
}

test('v2 skill inventory exports the exact 11 retired skills and active v2 skills including plan, council, and 16 principles', () => {
  const principles = discoverPrincipleSkills();
  expect(RETIRED_SKILL_NAMES).toEqual([
    'axstack-align',
    'axstack-audit',
    'axstack-brainstorm',
    'axstack-correct',
    'axstack-improve',
    'axstack-scout',
    'axstack-spec',
    'axstack-tickets',
    'axstack-verify',
    'axstack-watch',
    'voa-send',
  ]);
  expect(V2_SKILL_NAMES).toContain('axstack-plan');
  expect(V2_SKILL_NAMES).toContain('axstack-council');
  expect(V2_SKILL_NAMES.filter((name) => name.startsWith('principle-')).sort()).toEqual(principles);
  for (const retired of RETIRED_SKILL_NAMES) {
    expect(V2_SKILL_NAMES).not.toContain(retired);
  }
});

test('shared axstack root without SKILL.md installs', () => {
  const root = fixtureRoot('axstack-shared-root-');
  const bundle = writeSharedRootBundle(root);
  const skillsDir = join(root, 'installed');

  const result = runBunCli(CLI, [
    'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
  ]);

  expect(result.ok).toBe(true);
  expect(existsSync(join(skillsDir, 'axstack', 'references', 'contracts.md'))).toBe(true);
});

test('axstack-* or principle-* directory without SKILL.md keeps the existing validation error', () => {
  for (const missingDir of ['axstack-x', 'principle-observe-and-adjust']) {
    const root = fixtureRoot('axstack-missing-skill-');
    const bundle = writeSharedRootBundle(root);
    mkdirSync(join(bundle, 'skills', missingDir));

    const result = runBunCli(CLI, [
      'install', '--preset', 'mixed', '--bundle', bundle,
      '--skills-dir', join(root, 'installed'),
    ], { expectFail: true });

    expect(result.out).toContain(`skill ${missingDir} is missing SKILL.md`);
  }
});

test('v2 bundle installs axstack-plan and axstack-council and never installs the 11 retired skills', () => {
  const root = fixtureRoot('axstack-shared-home-');
  const bundle = writeSharedRootBundle(root, { allPhases: true, includeRetired: true });

  runBunCli(CLI, [
    'install', '--preset', 'mixed', '--bundle', bundle,
    '--harness', 'claude', '--no-claude-settings', '--yes',
  ], { env: { HOME: root } });

  const skillsDir = join(root, '.claude', 'skills');
  expect(readdirSync(skillsDir).filter((name) => !name.startsWith('.')).sort()).toEqual(
    [...V2_SKILL_NAMES].sort(),
  );
  for (const skillName of V2_NAMED_SKILLS) {
    expect(existsSync(join(skillsDir, skillName, 'SKILL.md'))).toBe(true);
  }
  for (const retired of RETIRED_SKILL_NAMES) {
    expect(existsSync(join(skillsDir, retired))).toBe(false);
  }
  expect(existsSync(join(skillsDir, 'axstack', 'references'))).toBe(true);
  expect(existsSync(join(skillsDir, 'axstack', 'roles.json'))).toBe(true);
  expect(existsSync(join(skillsDir, 'axstack', 'SKILL.md'))).toBe(false);
  expect(readFileSync(join(root, '.claude', 'CLAUDE.md'), 'utf8').split('\n')[1]).toBe(FIRST_LINE);
});

test('upgrade retires pristine owned v1 retired skills while preserving user-edited retired skills', async () => {
  const root = fixtureRoot('axstack-retire-upgrade-');
  const bundle = writeSharedRootBundle(root, { allPhases: true });
  const skillsDir = join(root, 'installed');

  const manifestFiles = {};
  for (const retired of RETIRED_SKILL_NAMES) {
    const rel = `${retired}/SKILL.md`;
    const body = Buffer.from(`# Legacy ${retired}\n`);
    mkdirSync(join(skillsDir, retired), { recursive: true });
    writeFileSync(join(skillsDir, rel), body);
    manifestFiles[rel] = hashContent(body);
  }
  // User customized axstack-watch/SKILL.md: must survive upgrade as stale.
  const editedRel = 'axstack-watch/SKILL.md';
  writeFileSync(join(skillsDir, editedRel), '# User custom watch skill\n');

  await writeManifest(skillsDir, {
    version: 1,
    files: manifestFiles,
    profiles: { path: null, preset: null, entries: {} },
    claudeSettings: { path: null },
    instructions: { path: null, hash: null },
  });

  const upgraded = runBunCli(CLI, [
    'install', '--preset', 'mixed', '--bundle', bundle, '--skills-dir', skillsDir,
    '--no-claude-settings', '--yes',
  ], { env: { HOME: root } });

  expect(upgraded.ok).toBe(true);
  expect(upgraded.out).toContain('retired skills:');
  for (const retired of RETIRED_SKILL_NAMES) {
    if (retired === 'axstack-watch') {
      expect(readFileSync(join(skillsDir, editedRel), 'utf8')).toBe('# User custom watch skill\n');
    } else {
      expect(existsSync(join(skillsDir, retired))).toBe(false);
    }
  }
  expect(upgraded.out).toContain('stale owned files left on disk: axstack-watch/SKILL.md');
  expect(existsSync(join(skillsDir, 'axstack-plan', 'SKILL.md'))).toBe(true);
  expect(existsSync(join(skillsDir, 'axstack-council', 'SKILL.md'))).toBe(true);
});
