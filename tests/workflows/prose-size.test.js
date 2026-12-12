import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { isVendored } from './vendored-paths.js';

const root = `${import.meta.dir}/../..`;
const skills = `${root}/skills`;

test('packaged guidance stays within the aggregate and always-loaded budgets', () => {
  const markdown = readdirSync(skills, { recursive: true }).filter((path) => path.endsWith('.md') && !isVendored(`skills/${path}`));
  const bytes = (path) => readFileSync(`${skills}/${path}`).byteLength;
  const total = markdown.reduce((sum, path) => sum + bytes(path), 0);
  const alwaysLoaded = ['contracts.md', 'lifecycle.md', 'routing.md']
    .reduce((sum, path) => sum + bytes(`axstack/references/${path}`), 0);

  // Contract text is never trimmed to fit.
  const budget = JSON.parse(readFileSync(`${import.meta.dir}/prose-budget.json`, 'utf8'));
  expect(total).toBeLessThanOrEqual(budget.aggregateBytes);
  expect(alwaysLoaded).toBeLessThanOrEqual(budget.alwaysLoadedBytes);
});
