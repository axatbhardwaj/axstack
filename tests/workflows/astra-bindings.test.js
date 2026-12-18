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
// Match only auditor declarations, because these files also describe other roles.
const auditSol = new Map([
  ['skills/axstack/scripts/scope-audit.js', "['codex', 'gpt-6.2-sol', 'reasoningEffort'],"],
  ['skills/axstack/scripts/ticket-check.js', 'claudeAgent claude-sonnet-5-5 effort, codex gpt-6.2-sol reasoningEffort.'],
  ['skills/axstack-plan/SKILL.md', '(effort) and codex/gpt-6.2-sol (reasoningEffort). Request one JSON vote per'],
]);
const auditGuides = new Set(['docs/guides.md', 'docs/upgrading-v4.md', 'docs/upgrading-v5.md']);
const auditVote = '"provider":"codex","model":"gpt-6.2-sol","options":{"reasoningEffort":"medium"},"run":"run-codex"';

function solOffender(line, path = '') {
  if (line.trim() === auditSol.get(path)) return false;
  if (auditGuides.has(path) && line.trimStart().startsWith('{"id":')
    && line.includes('"ticketDigest":') && line.includes('"specDigest":') && line.includes('"verdict":')) {
    line = line.replace(auditVote, '');
  }
  return SOL.test(line) && !/\bauthors?\b|\bresearch\b/i.test(line);
}
const solRoles = (roles) => roles.filter((r) => r.model === 'gpt-6.2-sol' || r.modelClass === 'sol').map((r) => r.id);

test('the Sol matcher flags non-author bindings and admits author bindings', () => {
  for (const line of ['reviewer binds gpt-6.2-sol', 'Driver: GPT-6.2 Sol high', 'sweeps use Sol medium', "['sol', 'high']"]) {
    expect(solOffender(line), line).toBe(true);
  }
  for (const line of ['Routine author: Sol 6.2 high', '`axstack-author` binds `gpt-6.2-sol`', 'Authors use Sol high', 'Astra medium',
    'Research proposals use Sol medium']) {
    expect(solOffender(line), line).toBe(false);
  }
});

test('Sol audit exceptions reject other roles and incorrect vote options', () => {
  for (const [path, seat] of auditSol) {
    expect(solOffender(seat, path)).toBe(false);
    expect(solOffender(seat, 'skills/axstack-review/SKILL.md')).toBe(true);
    expect(solOffender(`reviewer: ${seat}`, path)).toBe(true);
  }
  const vote = `{"id":"ticket","ticketDigest":"a","specDigest":"b",${auditVote},"verdict":"proceed"}`;
  expect(solOffender(vote, 'docs/guides.md')).toBe(false);
  expect(solOffender(`reviewer: ${vote}`, 'docs/guides.md')).toBe(true);
  expect(solOffender(vote.replace('medium', 'high'), 'docs/guides.md')).toBe(true);
  expect(solOffender(`${vote} reviewer: gpt-6.2-sol`, 'docs/guides.md')).toBe(true);
});

test('active Sol bindings stay within author, research and scope audit roles', () => {
  const offenders = activePaths().filter((path) => !SOL_CODE.has(path) && !path.startsWith(PRESETS) && !path.startsWith(BUNDLES))
    .flatMap((path) => read(path).split('\n')
      .map((line, i) => [path, i + 1, line])
      .filter(([, , line]) => solOffender(line, path))
      .map(([p, n, line]) => `${p}:${n}: ${line.trim().slice(0, 120)}`));
  expect(offenders).toEqual([]);
});

test('presets bind Sol high for the author and the research proposal only', () => {
  const mixed = JSON.parse(read(`${PRESETS}mixed.json`)).roles;
  const author = mixed.find((r) => r.id === 'axstack-author');
  expect([author.provider, author.modelClass, author.model, author.thinkingOptionId])
    .toEqual(['codex', 'sol', 'gpt-6.2-sol', 'high']);
  for (const name of readdirSync(`${root}/${PRESETS}`)) {
    const roles = JSON.parse(read(`${PRESETS}${name}`)).roles;
    const judges = roles.flatMap((r) => r.council?.judges ?? []);
    expect(solRoles(roles).filter((id) => id !== 'axstack-author'), name).toEqual([]);
    expect(solRoles(judges.map((seat) => ({ ...seat, id: `council:${seat.lab}` }))), name).toEqual([]);
    const solPhases = roles.flatMap((r) => Object.entries(r.council?.phases ?? {}))
      .filter(([, { models }]) => Object.values(models).includes('gpt-6.2-sol')).map(([phase]) => phase);
    expect(solPhases, name).toEqual(name === 'mixed.json' ? ['research'] : []);
  }
});

test('browser and device verifiers and the Teams executor use Astra medium while scout is a panel', () => {
  const runtime = read('skills/axstack/references/t3-runtime.md');
  expect(runtime).toMatch(/`axstack-scout` \|[^\n]*scouting panel[^\n]*--tokens/);
  expect(runtime).toMatch(/`axstack-verifier` \|[^\n]*Browser and device use Astra medium\. Video uses Astra high\./);
  const send = read('skills/voa-send/SKILL.md');
  expect(send).toMatch(/\*\*Executor:\*\* `gpt-6\.3-astra` \(`reasoningEffort: medium`\) on `iobook` only/);
  expect(send).toMatch(/VOA dispatches Astra medium on `iobook`/);
  for (const path of ['.agents/skills/verify-axstack/features/ui.md', '.agents/skills/verify-axstack/features/anatomy.md',
    'skills/axstack-implement/references/verification.md']) {
    expect(read(path).replace(/\s+/g, ' '), path).toContain('`axstack-verifier` (`gpt-6.3-astra` medium)');
  }
});
