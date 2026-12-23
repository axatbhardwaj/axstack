import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { PROOF_KINDS } from '../../skills/axstack/scripts/pr-scope-audit.js';

const root = `${import.meta.dir}/../..`;
const read = path => readFileSync(`${root}/skills/${path}`, 'utf8');

test('the PR check explains every evidence field that the instructions name', () => {
  const { exitCode, stdout } = Bun.spawnSync([process.execPath, '--no-env-file', `${root}/bin/axstack.js`, 'pr', 'facts', '--help']);
  expect(exitCode).toBe(0);
  const named = read('axstack-implement/references/pr.md').split('\n## ').find(part => part.startsWith('Proof\n'))
    .match(/`(?:proof[A-Z]\w+|receipts)`/g).map(field => field.slice(1, -1));
  expect([...new Set(named)].sort()).toEqual(['proofBlockHtml', 'proofExceptions', 'proofRecord', 'receipts']);
  for (const field of named) expect(stdout.toString()).toMatch(new RegExp(`\\b${field}\\b`));
});

test('the plan lists exactly the kinds of proof that a ticket can name', () => {
  const rows = [...read('axstack-plan/SKILL.md').matchAll(/^\| `([a-z0-9-]+)` \|/gm)].map(([, kind]) => kind);
  expect(rows.sort()).toEqual([...PROOF_KINDS].sort());
});
