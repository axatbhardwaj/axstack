import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { renderInstructionBlock } from '../../src/instructions.js';
import { hashContent, readManifest, writeManifest } from '../../src/manifest.js';
import { dirname, join, resolve } from '../../src/posixpath.js';
import { makeTempRoot, runCli, writeFixtureBundle } from './helpers.js';

// Upgrade from the v0.101.0 owned block (bytes rendered from that tag's
// src/instructions.js) through the real CLI in disposable homes. Installer
// code outside the block text is unchanged since v0.101.0, so the old state is
// a current install whose owned block and manifest hash are the old bytes.
const CLI = resolve(import.meta.dir, '../../bin/axstack.js');
const PRESETS = resolve(import.meta.dir, '../../profiles/presets');
const OLD = readFileSync(join(import.meta.dir, 'fixtures', 'instruction-block-v0.101.0.txt'), 'utf8');
const BEFORE = 'SENTINEL-BEFORE bytes the user owns\n';
const AFTER = '\n\nSENTINEL-AFTER bytes the user owns\n';
const homes = [
  ['claude', '.claude/skills', '.claude/CLAUDE.md'],
  ['codex', '.agents/skills', 'codex-home/AGENTS.md'],
  ['opencode', '.config/opencode/skills', '.config/opencode/AGENTS.md'],
  ['antigravity', '.gemini/config/skills', '.gemini/GEMINI.md'],
];
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

async function installedAtV0101(preset, harness, skillsRel, fileRel) {
  const root = makeTempRoot('ax-instruction-upgrade-');
  roots.push(root);
  const roles = JSON.parse(readFileSync(join(PRESETS, `${preset}.json`), 'utf8')).roles;
  const bundle = writeFixtureBundle(root, { presets: { [preset]: roles } });
  const env = { HOME: root, CODEX_HOME: join(root, 'codex-home') };
  const args = ['install', '--preset', preset, '--bundle', bundle, '--harness', harness, '--no-claude-settings', '--yes'];
  const file = join(root, fileRel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, BEFORE);
  runCli(CLI, args, { env });
  writeFileSync(file, `${readFileSync(file, 'utf8').replace(renderInstructionBlock(), OLD)}${AFTER}`);
  const skills = join(root, skillsRel);
  const manifest = await readManifest(skills);
  await writeManifest(skills, { ...manifest, instructions: { ...manifest.instructions, hash: hashContent(OLD) } });
  return { args, env, file, skills };
}

describe('instruction block upgrade from v0.101.0', () => {
  test('the candidate block differs from the v0.101.0 block', () => {
    expect(renderInstructionBlock()).not.toBe(OLD);
  });

  for (const preset of ['mixed']) {
    for (const [harness, skillsRel, fileRel] of homes) {
      test(`${preset} ${harness}: replaces the owned block in place and keeps sentinel bytes`, async () => {
        const { args, env, file, skills } = await installedAtV0101(preset, harness, skillsRel, fileRel);
        const before = readFileSync(file, 'utf8');
        const result = runCli(CLI, args, { env });
        expect(result.out).toContain(`instruction updated: ${file}`);
        expect(readFileSync(file, 'utf8')).toBe(before.replace(OLD, renderInstructionBlock()));
        const installed = readFileSync(file, 'utf8');
        expect(installed).toMatch(/automatic.*Council/i);
        expect(installed).toContain('--after-council');
        expect(installed).toMatch(/below staging/i);
        expect(installed).toMatch(/explicit repository/i);
        expect(installed).toMatch(/live effects/i);
        expect(installed).toStartWith(BEFORE);
        expect(readFileSync(file, 'utf8')).toEndWith(AFTER);
        expect((await readManifest(skills)).instructions.hash).toBe(hashContent(renderInstructionBlock()));
      });

      test(`${preset} ${harness}: a hand-edited v0.101.0 block is a preserved conflict`, async () => {
        const { args, env, file } = await installedAtV0101(preset, harness, skillsRel, fileRel);
        const edited = readFileSync(file, 'utf8').replace('engineering work', 'all work');
        writeFileSync(file, edited);
        const result = runCli(CLI, args, { env, expectFail: true });
        expect(result.out).toContain(`instruction conflict: ${file} preserved`);
        expect(readFileSync(file, 'utf8')).toBe(edited);
      });
    }
  }
});
