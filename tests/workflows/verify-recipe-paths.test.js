import { expect, test } from 'bun:test';
import { existsSync, readFileSync, readdirSync } from 'node:fs';

// The verify-axstack recipes run named test files; a deleted or renamed test
// must not stay in a recipe, because `bun run test` would then check nothing there.
const root = `${import.meta.dir}/../..`;
const recipes = readdirSync(`${root}/.agents/skills/verify-axstack`, { recursive: true })
  .filter((path) => path.endsWith('.md')).map((path) => `.agents/skills/verify-axstack/${path}`);
const named = (text) => [...text.matchAll(/\btests\/[\w./-]+\.test\.js\b/g)].map(([path]) => path);
const missing = (entries) => entries.filter(([, path]) => !existsSync(`${root}/${path}`));

test('every test file a verify-axstack recipe names exists', () => {
  const entries = recipes.flatMap((recipe) => named(readFileSync(`${root}/${recipe}`, 'utf8')).map((path) => [recipe, path]));
  expect(entries.length).toBeGreaterThan(10);
  expect(missing(entries).map(([recipe, path]) => `${recipe}: ${path}`)).toEqual([]);
  expect(missing([...entries, ['injected', 'tests/workflows/retired-example.test.js']]).length).toBe(1);
});
