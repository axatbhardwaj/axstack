import { expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { publicDocPaths } from './public-docs.js';

const root = `${import.meta.dir}/../..`;
const read = (path) => readFileSync(`${root}/${path}`, 'utf8');

// Active surfaces only; docs/specs and docs/plans are history.
function activePaths() {
  const walk = (dir) => readdirSync(`${root}/${dir}`, { withFileTypes: true }).flatMap((entry) => {
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === 'vendor' ? [] : walk(path);
    return /\.(?:md|js|mjs|json|txt)$/.test(entry.name) ? [path] : [];
  });
  return [...walk('skills'), ...walk('.agents/skills'), ...walk('profiles'), ...walk('src'), ...publicDocPaths(root)];
}

// The rebalance skip keeps legacy Sol threads pinned, so that a running Sol thread is never moved.
const LEGACY_SOL_GUARDS = new Set(['skills/axstack/scripts/quota-rebalance.js']);

test('active skills, docs, presets and workflows bind no Sol target', () => {
  const offenders = activePaths().filter((path) => !LEGACY_SOL_GUARDS.has(path))
    .flatMap((path) => read(path).split('\n')
      .map((line, i) => [path, i + 1, line])
      .filter(([, , line]) => /gpt-6\.2-sol|GPT-6\.2 Sol|\bSol (?:high|medium|delivery)\b|'sol', '(?:high|medium)'/.test(line))
      .map(([p, n, line]) => `${p}:${n}: ${line.trim().slice(0, 120)}`));
  expect(offenders).toEqual([]);
});

test('scout, browser and device verifiers and the Teams executor use Astra medium', () => {
  const runtime = read('skills/axstack/references/t3-runtime.md');
  expect(runtime).toMatch(/`axstack-scout` \|[^\n]*Astra medium for every context size/);
  expect(runtime).toMatch(/`axstack-verifier` \|[^\n]*Browser and device use Astra medium\. Video uses Astra high\./);
  const send = read('skills/voa-send/SKILL.md');
  expect(send).toMatch(/\*\*Executor:\*\* `gpt-6\.3-astra` \(`reasoningEffort: medium`\) on `iobook` only/);
  expect(send).toMatch(/VOA dispatches Astra medium on `iobook`/);
  for (const path of ['.agents/skills/verify-axstack/features/ui.md', '.agents/skills/verify-axstack/features/anatomy.md',
    'skills/axstack-implement/references/verification.md']) {
    expect(read(path).replace(/\s+/g, ' '), path).toContain('`axstack-verifier` (`gpt-6.3-astra` medium)');
  }
});
