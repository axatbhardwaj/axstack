import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { isVendored, VENDORED_PATHS } from './vendored-paths.js';

const root = `${import.meta.dir}/../..`;
const directory = 'skills/axstack-teach';
const upstream = '45a7e47ad18b692e0df94df5619bc38b482f3d51';
const blobs = {
  'SOCRATIC-TUTOR.md': '93bb7befeb73c41b4354175f9ef765547d4f3506',
  'LICENSE.md': 'cb7afe58fa6a98b61f7a572e3318b98c28f91955',
};

test('socratic-tutor reference preserves the reviewed upstream bytes and licence', () => {
  for (const [name, blob] of Object.entries(blobs)) {
    const path = `${root}/${directory}/${name}`;
    expect(existsSync(path), `packaged upstream ${name}`).toBe(true);
    const bytes = readFileSync(path);
    expect(new Bun.CryptoHasher('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex'), name)
      .toBe(blob);
  }
});

test('socratic-tutor provenance stays owned and upstream payload stays vendored', () => {
  const path = `${root}/${directory}/PROVENANCE.md`;
  expect(existsSync(path)).toBe(true);
  const provenance = readFileSync(path, 'utf8');
  for (const fact of ['janestreet/agent_skills', upstream, 'socratic-tutor/SKILL.md',
    blobs['SOCRATIC-TUTOR.md'], blobs['LICENSE.md'], 'renamed, bytes unchanged', 'MIT']) {
    expect(provenance).toContain(fact);
  }
  expect(isVendored(`${directory}/PROVENANCE.md`)).toBe(false);
  expect(isVendored(`${directory}/SKILL.md`)).toBe(false);
});

test('only the two socratic-tutor upstream files are excluded in all path lists', () => {
  expect(VENDORED_PATHS.filter((path) => path.startsWith(`${directory}/`)))
    .toEqual(Object.keys(blobs).map((name) => `${directory}/${name}`));
  const bun = Bun.TOML.parse(readFileSync(`${root}/bunfig.toml`, 'utf8'));
  const biome = JSON.parse(readFileSync(`${root}/biome.json`, 'utf8'));
  expect(bun.test.pathIgnorePatterns).toEqual(VENDORED_PATHS);
  expect(biome.linter.includes).toEqual(['**/*.js', ...VENDORED_PATHS.map((path) => `!${path}`)]);
});
