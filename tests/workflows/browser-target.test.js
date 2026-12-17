import { expect, test } from 'bun:test';
import { readFileSync, readdirSync } from 'node:fs';
import { ruleText } from './prose-contract.js';

// Declared instruction checks only; these do not prove live agent compliance.
const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

const browserStep = () => {
  const text = read('skills/axstack-implement/references/verification.md');
  const section = text.split(/^## Browser and device$/m)[1].split(/^## /m)[0];
  return ruleText(section.split(/^2\. /m)[0].split(/^1\. /m)[1]);
};

test('browser verification defaults to the Ardia CLI on io', () => {
  const step = browserStep();
  expect(step).toMatch(/Ardia CLI/);
  expect(step).toMatch(/`io`/);
  expect(step).toMatch(/close each agent-owned tab/);
});

test('T3 preview is not the default browser route', () => {
  const step = browserStep();
  for (const sentence of step.split(/(?<=[.!?])\s+/).filter((s) => /preview_/.test(s))) {
    expect(sentence).toMatch(/explicitly requested/i);
  }
  expect(step).not.toMatch(/use T3 `preview_status`/);
});

test('Playwright stays for anonymous checks and unavailability is a gap', () => {
  const step = browserStep();
  const said = (...words) => step.split(/(?<=[.!?])\s+/)
    .some((sentence) => words.every((word) => sentence.includes(word)));
  expect(said('Playwright', 'anonymous')).toBe(true);
  expect(said('gap', 'unavailable')).toBe(true);
  expect(said('gap', 'container')).toBe(true);
});

test('verifier role descriptions name Ardia and drop preview_*', () => {
  const presets = readdirSync(`${root}/profiles/presets`).filter((name) => name.endsWith('.json'));
  const notes = presets.flatMap((name) => {
    const roles = JSON.parse(read(`profiles/presets/${name}`)).roles ?? {};
    const role = Array.isArray(roles) ? roles.find((r) => r.id === 'axstack-verifier') : roles['axstack-verifier'];
    return role?.notes ? [role.notes] : [];
  });
  expect(notes.length).toBeGreaterThan(0);
  const docs = ['docs/concepts.md', 'docs/workflows.md']
    .map((path) => read(path).split('\n').find((line) => line.startsWith('| `axstack-verifier`')));
  for (const text of [...notes, ...docs]) {
    expect(text).toMatch(/Ardia CLI on `?io`?/);
    expect(text).not.toMatch(/preview_/);
  }
});
