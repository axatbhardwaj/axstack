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

const driver = {
  id: 'axstack-driver',
  name: 'Driver',
  provider: 'codex',
  model: 'gpt-6.3-astra',
  modeId: 'full-access',
  thinkingOptionId: 'high',
};

test('upgrade reports a provider-only role change', () => {
  // Only a model outside every known family can change provider alone, so that the move stays valid.
  const opaque = { ...driver, model: 'fixture-model' };
  const out = upgrade('axstack-upgrade-provider-', [{ ...opaque, provider: 'claude' }], [opaque]);
  expect(out).toContain('changed role models: axstack-driver (provider)');
});

test('upgrade reports a move to Antigravity Neon', () => {
  const moved = {
    id: driver.id,
    name: driver.name,
    provider: 'antigravity',
    model: 'gemini-4-neon',
    modeId: 'full-access',
    thinkingOptionId: 'high',
  };
  expect(upgrade('axstack-upgrade-neon-', [driver], [moved]))
    .toContain('changed role models: axstack-driver (provider, model)');
});

test('upgrade omits the role-model line when only effort or mode changes', () => {
  // A complex Astra author may run medium, so that an effort-only change stays ready.
  const author = { ...driver, id: 'axstack-author', modelClass: 'astra' };
  const out = upgrade('axstack-upgrade-effort-', [author], [{ ...author, thinkingOptionId: 'medium' }]);
  expect(out).toContain('axstack/roles.json');
  expect(out).not.toContain('changed role models:');
});
