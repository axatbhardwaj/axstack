import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { checkRule, reasonOf, requires, sentences } from './prose-contract.js';

// Declared instruction checks only; these do not prove live agent compliance.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

const browserStep = () => {
  const text = read('skills/axstack-implement/references/verification.md');
  const section = text.split(/^## Browser and device$/m)[1].split(/^## /m)[0];
  return section.split(/^2\. /m)[0].split(/^1\. /m)[1];
};

test('browser checks default to the Ardia CLI on io and close owned tabs', () => {
  const concepts = [/Ardia\b/i, /CLI\b/i, /`?io`?(?!\w)/, /close\b/i, /tabs?\b/i];
  checkRule(browserStep(), (text) => requires(text, ...concepts),
    'For browser checks use the Ardia CLI on io and close every tab you open',
    [[/\buse\b/i, 'never use'], [/\bclose\b/i, 'skip closing']], concepts);
});

test('Playwright is limited to anonymous checks', () => {
  const concepts = [/Playwright\b/i, /only\b/i, /(?:anonymous|signed-out)\b/i];
  checkRule(browserStep(), (text) => requires(text, ...concepts),
    'Keep Playwright only for signed-out checks',
    [[/\bonly\b/i, 'not only']], concepts);
});

test('an unreachable io or container tab is a reported gap', () => {
  const concepts = [/unavailable\b/i, /`?io`?(?!\w)/, /container\b/i, /gap\b/i];
  checkRule(browserStep(), (text) => requires(text, ...concepts),
    'Treat an unavailable io host or container tab as a gap',
    [[/\bgap\b/i, 'not a gap']], concepts);
});

test('each browser rule states why it applies', () => {
  const ruled = sentences(browserStep()).filter((s) => /Ardia|Playwright|\bgap\b/.test(s));
  expect(ruled.length).toBe(3);
  for (const sentence of ruled) expect(reasonOf(sentence).length, sentence).toBeGreaterThan(0);
});

test('T3 preview is not part of browser verification', () => {
  expect(browserStep()).not.toMatch(/\bpreview_\w*|\bT3 preview\b/i);
});

test('verifier role descriptions and host notes name Ardia on io', () => {
  const presets = readdirSync(`${root}/profiles/presets`).filter((name) => name.endsWith('.json'));
  const notes = presets.flatMap((name) => {
    const roles = JSON.parse(read(`profiles/presets/${name}`)).roles ?? {};
    const role = Array.isArray(roles) ? roles.find((r) => r.id === 'axstack-verifier') : roles['axstack-verifier'];
    return role?.notes ? [role.notes] : [];
  });
  expect(notes.length).toBe(presets.length);
  const docs = ['docs/concepts.md', 'docs/workflows.md']
    .map((path) => read(path).split('\n').find((line) => line.startsWith('| `axstack-verifier`')));
  const host = read('docs/host-operations.md').split('\n').find((line) => /Account for host capabilities/.test(line));
  for (const text of [...notes, ...docs, host]) {
    expect(text).toMatch(/Ardia CLI on `?io`?/);
    expect(text).not.toMatch(/preview_|Playwright\/device testing/);
  }
});
