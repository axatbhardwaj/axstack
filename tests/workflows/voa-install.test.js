import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { installBundle, uninstallBundle, validateBundle } from '../../src/installer.js';
import { hashContent, readManifest, writeManifest } from '../../src/manifest.js';
import { makeTempRoot, writeFixtureBundle } from '../installer/helpers.js';

const RETIRED_FILES = {
  'voa-send/SKILL.md': '# VOA Send\n',
  'voa-send/examples/standup.html': '<p>Example</p>\n',
  'voa-send/scripts/lint-draft.js': 'export const lint = true;\n',
};

function writeFiles(dir, files) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(`${dir}/${rel.slice(0, rel.lastIndexOf('/'))}`, { recursive: true });
    writeFileSync(`${dir}/${rel}`, body);
  }
}

function voaBundle(root) {
  const bundle = writeFixtureBundle(root);
  writeFiles(`${bundle}/skills`, {
    'voa/SKILL.md': '# VOA\n',
    'voa/scripts/observe.js': 'export const readOnly = true;\n',
  });
  return bundle;
}

// Equivalent to an install by the last release that shipped voa-send.
async function ownVoaSend(skillsDir) {
  await writeManifest(skillsDir, {
    version: 1,
    files: Object.fromEntries(Object.entries(RETIRED_FILES).map(([rel, body]) => [rel, hashContent(Buffer.from(body))])),
    profiles: { path: null, preset: null, entries: {} },
    claudeSettings: { path: null },
    instructions: { path: null, hash: null },
  });
}

const install = (bundleDir, skillsDir) => installBundle({ bundleDir, skillsDir, preset: 'mixed', yes: true });

test('VOA is discovered, installed, byte-checked and uninstalled as an owned skill', async () => {
  const root = makeTempRoot('voa-install-');
  const bundle = voaBundle(root);
  writeFiles(`${bundle}/skills`, { 'unrelated/SKILL.md': '# Leave alone\n' });
  const files = (await validateBundle(bundle, 'mixed')).files.map((file) => file.rel);
  expect(files).toContain('voa/SKILL.md');
  expect(files).toContain('voa/scripts/observe.js');
  expect(files).not.toContain('unrelated/SKILL.md');
  const skillsDir = `${root}/installed`;
  await install(bundle, skillsDir);
  expect(readFileSync(`${skillsDir}/voa/scripts/observe.js`, 'utf8')).toBe('export const readOnly = true;\n');
  await uninstallBundle({ skillsDir, yes: true });
  expect(existsSync(`${skillsDir}/voa/SKILL.md`)).toBe(false);
});

// The stale case proves a leftover bundle directory cannot keep the owned copy alive.
for (const staleBundle of [false, true]) {
  test(`upgrade removes owned voa-send files and reports the retirement (stale bundle directory: ${staleBundle})`, async () => {
    const root = makeTempRoot('voa-retire-');
    const bundle = voaBundle(root);
    if (staleBundle) writeFiles(`${bundle}/skills`, RETIRED_FILES);
    const skillsDir = `${root}/installed`;
    writeFiles(skillsDir, RETIRED_FILES);
    await ownVoaSend(skillsDir);

    const summary = await install(bundle, skillsDir);

    expect(summary.retiredSkills).toEqual(['voa-send']);
    expect([...summary.removed].sort()).toEqual(Object.keys(RETIRED_FILES).sort());
    expect(existsSync(`${skillsDir}/voa-send`)).toBe(false);
    expect(existsSync(`${skillsDir}/voa/SKILL.md`)).toBe(true);
    const owned = Object.keys((await readManifest(skillsDir)).files);
    expect(owned.filter((rel) => rel.startsWith('voa-send/'))).toEqual([]);
  });
}

test('a stale voa-send bundle directory is skipped as retired, never installed', async () => {
  const root = makeTempRoot('voa-skip-');
  const bundle = voaBundle(root);
  writeFiles(`${bundle}/skills`, RETIRED_FILES);
  const validated = await validateBundle(bundle, 'mixed');
  expect(validated.retiredSkillsSkipped).toEqual(['voa-send']);
  expect(validated.files.filter((file) => file.rel.startsWith('voa-send/'))).toEqual([]);
  const skillsDir = `${root}/installed`;
  await install(bundle, skillsDir);
  expect(existsSync(`${skillsDir}/voa-send`)).toBe(false);
});

test('retirement preserves user-edited and foreign voa-send files', async () => {
  const root = makeTempRoot('voa-preserve-');
  const bundle = voaBundle(root);
  const skillsDir = `${root}/installed`;
  writeFiles(skillsDir, { ...RETIRED_FILES, 'voa-send/SKILL.md': '# My edit\n', 'voa-send/notes.md': '# Mine\n' });
  await ownVoaSend(skillsDir);
  const summary = await install(bundle, skillsDir);
  expect(summary.stale).toEqual(['voa-send/SKILL.md']);
  expect(readFileSync(`${skillsDir}/voa-send/SKILL.md`, 'utf8')).toBe('# My edit\n');
  expect(readFileSync(`${skillsDir}/voa-send/notes.md`, 'utf8')).toBe('# Mine\n');
  expect(existsSync(`${skillsDir}/voa-send/scripts/lint-draft.js`)).toBe(false);

  const foreign = `${root}/foreign`;
  writeFiles(foreign, RETIRED_FILES);
  const untouched = await install(bundle, foreign);
  expect(untouched.retiredSkills).toBeUndefined();
  for (const [rel, body] of Object.entries(RETIRED_FILES)) expect(readFileSync(`${foreign}/${rel}`, 'utf8')).toBe(body);
});

test('retirement refuses to follow an installed voa-send symlink', async () => {
  const root = makeTempRoot('voa-symlink-');
  const bundle = voaBundle(root);
  const skillsDir = `${root}/installed`;
  writeFiles(`${root}/outside`, RETIRED_FILES);
  mkdirSync(skillsDir);
  symlinkSync(`${root}/outside/voa-send`, `${skillsDir}/voa-send`);
  await ownVoaSend(skillsDir);
  await expect(install(bundle, skillsDir)).rejects.toThrow(/symlink/);
  for (const [rel, body] of Object.entries(RETIRED_FILES)) expect(readFileSync(`${root}/outside/${rel}`, 'utf8')).toBe(body);
});

test('bundle discovery retains the symlink guard for both skills and the missing entry guard for VOA', async () => {
  for (const [skill, kind] of [['voa', 'symlink'], ['voa', 'missing'], ['voa-send', 'symlink']]) {
    const root = makeTempRoot('voa-unsafe-');
    const bundle = writeFixtureBundle(root);
    if (kind === 'symlink') symlinkSync(root, `${bundle}/skills/${skill}`);
    else mkdirSync(`${bundle}/skills/${skill}`);
    await expect(validateBundle(bundle, 'mixed')).rejects.toThrow(kind === 'symlink' ? /symlink/ : /missing SKILL/);
  }
});
