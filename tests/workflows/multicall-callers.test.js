import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

// Shipped text must call `axstack quota|pr|dispatch|load`, because the hyphenated
// aliases can shadow the installed package with an older release on PATH.
// docs/installation.md is excluded, because it documents how to remove stale aliases.
const ROOT = join(import.meta.dir, '../..');
const ALIAS = /\b(?:axstack-quota|axstack-dispatch|axnet-load)\b|\baxstack-pr\b(?!-)/;

function markdown(dir) {
  return readdirSync(join(ROOT, dir), { recursive: true })
    .filter(name => typeof name === 'string' && name.endsWith('.md'))
    .map(name => join(dir, name));
}

const shipped = [
  ...markdown('skills'),
  ...readdirSync(join(ROOT, 'docs')).filter(name => name.endsWith('.md') && name !== 'installation.md').map(name => join('docs', name)),
  'README.md', 'src/instructions.js', 'profiles/presets/mixed.json',
];

test('no shipped skill, instruction, preset or doc tells agents to run a hyphenated multicall alias', () => {
  const offenders = shipped.flatMap(file => readFileSync(join(ROOT, file), 'utf8').split('\n')
    .map((line, index) => ({ file, line: index + 1, text: line }))
    .filter(({ text }) => ALIAS.test(text)));
  expect(offenders.map(({ file, line }) => `${file}:${line}`)).toEqual([]);
});
