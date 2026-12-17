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
// The picker binds Sol for authors only, and assertAllowed enforces that scope in code.
const SOL_CODE = new Set(['skills/axstack/scripts/quota-rebalance.js', 'skills/axstack/scripts/quota-pick.js']);
const PRESETS = 'profiles/presets/';
// Native bundles are byte-verified builds of the picker, so that they inherit its code-level Sol scope.
const BUNDLES = 'skills/axstack/workflows/bundles/';
const SOL = /gpt-6\.2-sol|GPT-6\.2 Sol|\bSol (?:6\.2 )?(?:high|medium|delivery)\b|'sol', '(?:high|medium)'/;
// A Sol binding outside the author role is an offender, so that S1 keeps Sol a routine writer only.
const solOffender = (line) => SOL.test(line) && !/\bauthors?\b/i.test(line);
const solRoles = (roles) => roles.filter((r) => r.model === 'gpt-6.2-sol' || r.modelClass === 'sol').map((r) => r.id);

test('the Sol matcher flags non-author bindings and admits author bindings', () => {
  for (const line of ['reviewer binds gpt-6.2-sol', 'Driver: GPT-6.2 Sol high', 'sweeps use Sol medium', "['sol', 'high']"]) {
    expect(solOffender(line), line).toBe(true);
  }
  for (const line of ['Routine author: Sol 6.2 high', '`axstack-author` binds `gpt-6.2-sol`', 'Authors use Sol high', 'Astra medium']) {
    expect(solOffender(line), line).toBe(false);
  }
});

test('active skills, docs and workflows bind Sol only for the author', () => {
  const offenders = activePaths().filter((path) => !SOL_CODE.has(path) && !path.startsWith(PRESETS) && !path.startsWith(BUNDLES))
    .flatMap((path) => read(path).split('\n')
      .map((line, i) => [path, i + 1, line])
      .filter(([, , line]) => solOffender(line))
      .map(([p, n, line]) => `${p}:${n}: ${line.trim().slice(0, 120)}`));
  expect(offenders).toEqual([]);
});

test('presets bind Sol high for the author and nowhere else', () => {
  const mixed = JSON.parse(read(`${PRESETS}mixed.json`)).roles;
  const author = mixed.find((r) => r.id === 'axstack-author');
  expect([author.provider, author.modelClass, author.model, author.thinkingOptionId])
    .toEqual(['codex', 'sol', 'gpt-6.2-sol', 'high']);
  for (const name of readdirSync(`${root}/${PRESETS}`)) {
    const roles = JSON.parse(read(`${PRESETS}${name}`)).roles;
    const seats = roles.flatMap((r) => r.council?.seats ?? []);
    expect(solRoles(roles).filter((id) => id !== 'axstack-author'), name).toEqual([]);
    expect(solRoles(seats.map((seat) => ({ ...seat, id: `council:${seat.lab}` }))), name).toEqual([]);
  }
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
