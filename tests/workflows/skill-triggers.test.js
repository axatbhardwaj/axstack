import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { makeTempRoot, runCli } from '../installer/helpers.js';

const repo = `${import.meta.dir}/../..`;
const scratch = makeTempRoot('axstack-skill-triggers-');
const installed = `${scratch}/skills`;
const local = 'verify-axstack';

function catalog(root) {
  const entries = readdirSync(root)
    .map((name) => `${root}/${name}/SKILL.md`)
    .filter((path) => existsSync(path));
  return new Map(entries.map((path) => {
    const header = readFileSync(path, 'utf8').split(/^---\s*$/m)[1];
    const { name, description } = Bun.YAML.parse(header);
    return [name, description];
  }));
}

beforeAll(() => {
  runCli(`${repo}/bin/axstack.js`, [
    'install', '--preset', 'mixed', '--bundle', repo, '--skills-dir', installed,
    '--no-claude-settings',
  ]);
});

afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test('install exposes every packaged trigger and the verifier stays repo-local', () => {
  const shipped = catalog(installed);
  expect(shipped.size).toBe(14);
  expect(shipped).toEqual(catalog(`${repo}/skills`));
  expect(shipped.has(local)).toBe(false);
  const verifier = catalog(`${repo}/.agents/skills`);
  expect(verifier.has(local)).toBe(true);
  expect(catalog(`${repo}/.claude/skills`)).toEqual(verifier);
});

test('installed metadata exposes Scout and brainstorm while preserving Research', () => {
  const shipped = catalog(installed);
  expect(shipped.get('axstack-research')).toBe('When you want to research or find something unknown.');
  expect(shipped.has('axstack-scout')).toBe(false);
  // These are user-facing discovery cues. Model selection is tested separately.
  const descriptions = [...shipped.values()].join('\n');
  expect(descriptions).toMatch(/\bscout\b/i);
  expect(descriptions).toMatch(/\bbrainstorm\w*\b/i);
});

function routingRows() {
  return readFileSync(`${installed}/axstack/references/routing.md`, 'utf8')
    .split('\n')
    .filter((line) => line.startsWith('|'));
}

test('codebase scouting has a route to the installed Scout role', () => {
  const { roles } = JSON.parse(readFileSync(`${installed}/axstack/roles.json`, 'utf8'));
  expect(roles.some(({ id }) => id === 'axstack-scout')).toBe(true);
  expect(routingRows().find((row) => row.includes('`axstack-scout`'))).toBeDefined();
});

test('the installed brainstorming route orders Research before Council', () => {
  const brainstorm = routingRows().find((row) => /\bbrainstorm\w*\b/i.test(row)) ?? '';
  expect(brainstorm).toMatch(/axstack-research\/SKILL\.md.*axstack-council\/SKILL\.md/);
});
