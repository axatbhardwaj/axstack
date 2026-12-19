import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { isVendored, VENDORED_PATHS } from './vendored-paths.js';

const root = `${import.meta.dir}/../..`;
const directory = 'skills/axstack-plan/references/grill-me';
const upstream = '349eb107553f051004ac8fb48323ba4e0e804193';
const sources = {
  'GRILL-ME.md': ['grill-me/SKILL.md', '3947ff9c4ad980d14fc07fccbf659d47c114e81d'],
  'GRILL-ME.yaml': ['grill-me/agents/openai.yaml', '4d6fb0c746c5d21364dce5d0cf8c51eab9712e7b'],
  'GRILLING.md': ['grilling/SKILL.md', 'bfbc297f16d840487f8682b91d40cd8004b1f8ce'],
  'GRILLING.yaml': ['grilling/agents/openai.yaml', 'ddbdb96139c0c1dfe6bca698f39d0465674b8a39'],
  LICENSE: ['LICENSE', 'f1dd2c09108dde1a5f56097cee8461b3ea834499'],
};

test('only the five grill-me payloads are excluded in all path lists', () => {
  expect(VENDORED_PATHS.filter((path) => path.startsWith(`${directory}/`)))
    .toEqual(Object.keys(sources).map((name) => `${directory}/${name}`));
  const bun = Bun.TOML.parse(readFileSync(`${root}/bunfig.toml`, 'utf8'));
  const biome = JSON.parse(readFileSync(`${root}/biome.json`, 'utf8'));
  expect(bun.test.pathIgnorePatterns).toEqual(VENDORED_PATHS);
  expect(biome.linter.includes).toEqual(['**/*.js', ...VENDORED_PATHS.map((path) => `!${path}`)]);
  expect(isVendored(`${directory}/PROVENANCE.md`)).toBe(false);
});

test('grill-me ships a flat reference directory with no discoverable skill or agent manifest', () => {
  expect(readdirSync(`${root}/${directory}`).sort()).toEqual([...Object.keys(sources), 'PROVENANCE.md'].sort());
});

test('grill-me provenance binds the five verbatim files to the pinned MIT source', () => {
  const provenance = readFileSync(`${root}/${directory}/PROVENANCE.md`, 'utf8');
  expect(provenance).toContain(`https://github.com/mattpocock/skills/tree/${upstream}`);
  expect(provenance).toContain('MIT © 2026 Matt Pocock');
  expect(provenance).toContain('skills/productivity/');
  const lines = provenance.split('\n');
  for (const [name, [source, blob]] of Object.entries(sources)) {
    const bytes = readFileSync(`${root}/${directory}/${name}`);
    expect(new Bun.CryptoHasher('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), name)
      .toBe(blob);
    expect(lines).toContain(`${source} ${name} ${blob}`);
  }
});
