import { expect, test } from 'bun:test';
import { join } from '../../../src/posixpath.js';
import { makeTempRoot, runCli, writeFixtureBundle } from '../helpers.js';

const root = import.meta.dir.slice(0, -'/tests/installer/roles'.length);
const cli = `${root}/bin/axstack.js`;

function upgrade(prefix, oldRoles, newRoles) {
  const rootDir = makeTempRoot(prefix);
  const skillsDir = join(rootDir, 'installed');
  const args = (bundle) => ['install', '--bundle', bundle, '--preset', 'mixed', '--skills-dir', skillsDir,
    '--no-claude-settings', '--yes'];
  const oldBundle = writeFixtureBundle(rootDir, { name: 'old', presets: { mixed: oldRoles } });
  const newBundle = writeFixtureBundle(rootDir, { name: 'new', presets: { mixed: newRoles } });
  runCli(cli, args(oldBundle), { env: { HOME: rootDir } });
  return runCli(cli, args(newBundle), { env: { HOME: rootDir } }).out;
}

const web = { id: 'axstack-research-web', name: 'Web', provider: 'claude', model: 'claude-sonnet-5-5',
  modeId: 'bypassPermissions', thinkingOptionId: 'high' };

test('upgrade reports a provider-only role change', () => {
  const out = upgrade('axstack-upgrade-provider-', [{ ...web, provider: 'codex' }], [web]);
  expect(out).toContain('changed role models: axstack-research-web (provider)');
});

test('upgrade reports a move to Antigravity Claude with failover', () => {
  const moved = { id: web.id, name: web.name, provider: 'antigravity', model: web.model, failover: 'claude',
    modeId: 'full-access', thinkingOptionId: 'high' };
  expect(upgrade('axstack-upgrade-failover-', [web], [moved]))
    .toContain('changed role models: axstack-research-web (provider, failover)');
});

test('upgrade omits the role-model line when only effort or mode changes', () => {
  const out = upgrade('axstack-upgrade-effort-', [web], [{ ...web, thinkingOptionId: 'medium' }]);
  expect(out).toContain('axstack/roles.json');
  expect(out).not.toContain('changed role models:');
});
