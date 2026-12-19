import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { checkRule, prohibits, requires } from './prose-contract.js';

const root = new URL('../../', import.meta.url).pathname;
const agents = await Bun.file(`${root}AGENTS.md`).text();
const path = 'skills/axstack/sandbox/';
const mergeConcepts = [/Agents merge/i, /PR/i, /skills\/axstack\/sandbox\//, /tests\/workflows\/sandbox-\*/, /after/i, /enhanced/i, /--security/, /independent review/i];
const sandboxRule = (text) => requires(text, ...mergeConcepts);

test('agents merge sandbox path changes after enhanced security review, and the directory must exist', () => {
  expect(existsSync(`${root}${path}`)).toBe(true);
  checkRule(agents, sandboxRule,
    'Agents merge every PR editing any path under skills/axstack/sandbox/ or tests/workflows/sandbox-* after an enhanced --security independent review.',
    [[/enhanced/i, 'ordinary'], [/after/i, 'without']], mergeConcepts);
});

test('no AGENTS.md rule stops sandbox path changes at merge-ready for the user', () => {
  expect(requires(agents, /sandbox/i, /merge-ready/i)).toBe(false);
  expect(requires('Any PR editing skills/axstack/sandbox/ stops at merge-ready for the user.', /sandbox/i, /merge-ready/i)).toBe(true);
});

test('Docker is scoped to sandbox review execution rather than general installation', () => {
  const accepts = (text) => requires(text, /Docker/i, /prerequisite/i, /only/i, /sandbox review execution/i, /axat-vps/i);
  checkRule(agents, accepts,
    'Only sandbox review execution on axat-vps has Docker as a prerequisite.',
    [[/only/i, 'always'], [/sandbox review execution/i, 'all Axstack commands']], [/Docker/i, /only/i, /sandbox review execution/i]);
});

test('packaged peer review clause prohibits host execution and preserves held-sandbox fallback', async () => {
  const file = Bun.file(`${root}${path}host-execution.md`);
  expect(await file.exists()).toBe(true);
  const clause = await file.text();
  const concepts = [/peer-mode review/i, /dependencies|build|PR code/i, /host/i];
  const accepts = (text) => prohibits(text, /never/i, ...concepts);
  checkRule(clause, accepts,
    'For every peer-mode review, never install dependencies, build or execute PR code on the host or in a container started by the reviewing seat.',
    [[/never/i, 'always']], concepts);
  expect(requires(clause, /held|failed|unavailable/i, /sandbox/i, /limitation/i, /unknown/i, /code reading/i, /CI/i)).toBe(true);
  expect(requires(clause, /authored/i, /local checks/i)).toBe(true);
});

test('Axstack opts into policy merges and documents enhanced review for policy and sandbox changes', async () => {
  const guide = await Bun.file(`${root}docs/workflows.md`).text();
  const section = guide.split('## Protected stop paths')[1]?.split('\n## ')[0] ?? '';
  expect(await Bun.file(`${root}.axstack/stops.json`).json()).toEqual({ stops: [], allowPolicyMerge: true });
  expect(requires(section, /sandbox/i, /enhanced/i, /--security/, /independent review/i)).toBe(true);
  for (const text of [agents, section]) {
    expect(requires(text, /\.axstack\/stops\.json/, /enhanced/i, /--security/, /independent review/i)).toBe(true);
  }
});
