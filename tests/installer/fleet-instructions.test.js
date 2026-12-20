import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { locateInstructionBlock } from '../../src/instructions.js';
import { makeTempRoot, runCli } from './helpers.js';

test('real install owns runnable pinned routing and uninstall preserves account policy', () => {
  const root = makeTempRoot('axstack-fleet-install-');
  const home = join(root, 'home');
  const skills = join(home, '.agents/skills');
  const instructions = join(home, 'AGENTS.md');
  const repo = join(import.meta.dir, '../..');
  const cli = join(repo, 'bin/axstack.js');
  const original = 'Unrelated account profile bytes.\n';
  const configText = '{}\n';
  const config = join(home, '.config/haoshoku/fleet-routing.json');
  mkdirSync(join(home, '.config/haoshoku'), { recursive: true });
  writeFileSync(config, configText);
  writeFileSync(instructions, original);
  const args = ['--skills-dir', skills, '--instructions', instructions, '--no-claude-settings', '--yes'];
  const options = { env: { HOME: home } };
  runCli(cli, ['install', '--preset', 'mixed', '--bundle', repo, ...args], options);
  const installed = readFileSync(instructions, 'utf8');
  const block = locateInstructionBlock(installed).block;
  expect(Buffer.byteLength(block)).toBeLessThanOrEqual(2805);
  expect(block).toContain('`axstack load --json`');
  expect(block).toContain('project availability');
  expect(block).toContain(
    "keep writers on their driver's host, because remote writers lack transfer proof.",
  );
  expect(block).not.toContain('pending rollout');
  for (const reference of ['t3-runtime.md', 'routing.md', 'worker-placement.md']) {
    expect(block).toContain(`references/${reference}`);
    expect(readFileSync(join(skills, 'axstack/references', reference), 'utf8'))
      .toBe(readFileSync(join(repo, 'skills/axstack/references', reference), 'utf8'));
  }
  expect(block).not.toMatch(/fleet-route|fleet-dispatch|AXSTACK-ACCEPT|dispatch-plan/);
  expect(block).toContain('axstack dispatch');
  const route = join(skills, 'axstack/scripts/dispatch.js');
  const result = runCli(route, ['--help'], options);
  expect(result.out).toContain('axstack-council');
  expect(result.out).not.toContain('axstack-diligence');
  const checked = Bun.spawnSync([process.execPath, cli, 'check', '--bundle', repo,
    '--skills-dir', skills, '--instructions', instructions], { env: { ...Bun.env, HOME: home,
      CODEX_HOME: join(home, '.codex'), CLAUDE_CONFIG_DIR: join(home, '.claude') } });
  // Real offline prerequisite gaps remain visible, independently of ownership.
  expect([0, 1]).toContain(checked.exitCode);
  expect(checked.stdout.toString()).toContain('instruction owned:');
  expect(checked.stdout.toString()).not.toContain('instruction conflict:');
  runCli(cli, ['uninstall', ...args], options);
  expect(readFileSync(instructions, 'utf8')).toBe(original);
  expect(readFileSync(config, 'utf8')).toBe(configText);
}, 60000);
