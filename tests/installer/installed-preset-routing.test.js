import { expect, test } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { V2_ROLE_IDS } from '../../src/roles.js';
import { makeTempRoot, runCli, writeFixtureBundle } from './helpers.js';

const CLI = join(import.meta.dir, '..', '..', 'bin', 'axstack.js');

function liveCapabilities({
  codexModels = ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'],
  codexEfforts = ['medium', 'high'],
  claudeModels = ['claude-opus-5-6', 'claude-fable-5-2', 'claude-haiku-5-5'],
  googleModels = ['gemini-4-neon', 'gemini-helium'],
} = {}) {
  return {
    providers: [
      {
        providerInstanceId: 'codex',
        driverKind: 'codex',
        canRunCrossProviderChildTask: true,
        canRunChildTask: true,
        models: codexModels.map((id) => ({ id, options: [{ id: 'reasoningEffort', values: codexEfforts }] })),
      },
      {
        providerInstanceId: 'claudeAgent',
        driverKind: 'claudeAgent',
        canRunCrossProviderChildTask: true,
        canRunChildTask: true,
        models: claudeModels.map((id) => ({ id, options: [{ id: 'effort', values: ['medium', 'high'] }] })),
      },
      {
        providerInstanceId: 'antigravity',
        driverKind: 'antigravity',
        canRunCrossProviderChildTask: true,
        canRunChildTask: true,
        models: googleModels.map((id) => ({ id, options: [{ id: 'thought_level', values: ['medium', 'high'] }] })),
      },
    ],
  };
}

test('installed mixed v2 roles align with installed dispatch.js authority and hold when verifier Astra is unavailable', () => {
  const root = makeTempRoot('axstack-v2-dispatch-routing-');
  const home = join(root, 'home');
  mkdirSync(home);
  const skillsDir = join(home, '.agents/skills');
  const bundle = join(import.meta.dir, '../..');
  const options = { env: { HOME: home } };
  runCli(CLI, ['install', '--preset', 'mixed', '--bundle', bundle,
    '--skills-dir', skillsDir, '--instructions', join(home, 'AGENTS.md'),
    '--no-claude-settings', '--yes'], options);

  const rolesPath = join(skillsDir, 'axstack/roles.json');
  const { roles } = JSON.parse(readFileSync(rolesPath, 'utf8'));
  expect(roles.map((r) => r.id)).toEqual(V2_ROLE_IDS);

  const settingsFile = join(root, 'settings.json');
  writeFileSync(settingsFile, JSON.stringify({
    providerInstances: {
      codex: { driver: 'codex', enabled: true },
      claudeAgent: { driver: 'claudeAgent', enabled: true },
      antigravity: { driver: 'antigravity', enabled: true },
    },
  }));
  const usageFile = join(root, 'usage.json');
  writeFileSync(usageFile, '[]');
  const capsFile = join(root, 'capabilities.json');
  writeFileSync(capsFile, JSON.stringify(liveCapabilities()));

  const dispatchScript = join(skillsDir, 'axstack/scripts/dispatch.js');
  const baseArgs = ['--settings', settingsFile, '--usage-file', usageFile, '--capabilities', capsFile, '--json'];

  const installed = Object.fromEntries(roles.map((r) => [r.id, r]));
  const astraMedium = { providerInstanceId: 'codex', model: 'gpt-6.3-astra', options: { reasoningEffort: 'medium' } };
  for (const mode of ['browser', 'device']) {
    const role = 'axstack-verifier';
    const picked = JSON.parse(runCli(dispatchScript, ['--role', role, '--mode', mode, ...baseArgs], options).out);
    expect(picked).toMatchObject({ action: 'pick', role, target: astraMedium });
    expect([installed[role].model, installed[role].thinkingOptionId]).toEqual(['gpt-6.3-astra', 'medium']);
  }
  // The installed scout role is the scouting panel's OpenAI seat.
  const scout = JSON.parse(runCli(dispatchScript, ['--role', 'axstack-scout', '--tokens', '1000', ...baseArgs], options).out);
  expect(scout).toMatchObject({ action: 'pick', role: 'axstack-scout', phase: 'scout' });
  expect(scout.proposals.find((s) => s.lab === 'google').target).toEqual({
    providerInstanceId: 'antigravity', model: 'gemini-helium', options: { thought_level: 'medium' },
  });
  const openaiSeat = scout.proposals.find((s) => s.lab === 'openai').target;
  expect([openaiSeat.model, openaiSeat.options.reasoningEffort])
    .toEqual([installed['axstack-scout'].model, installed['axstack-scout'].thinkingOptionId]);
  const video = JSON.parse(runCli(dispatchScript, ['--role', 'axstack-verifier', '--mode', 'video', ...baseArgs], options).out);
  expect(video.target).toEqual({ ...astraMedium, options: { reasoningEffort: 'high' } });

  const author = JSON.parse(runCli(dispatchScript, ['--role', 'axstack-author', ...baseArgs], options).out);
  expect(author).toMatchObject({
    action: 'pick',
    role: 'axstack-author',
    isolation: 'worktree',
    // With no measured pool the author's Sol near-tie preference stands.
    target: { providerInstanceId: 'codex', model: 'gpt-6.2-sol', options: { reasoningEffort: 'high' } },
  });

  const reviewer = JSON.parse(runCli(dispatchScript, ['--role', 'axstack-reviewer', '--author-lab', 'openai', ...baseArgs], options).out);
  expect(reviewer.action).toBe('pick');
  expect(reviewer.lab).not.toBe('openai');
  expect(reviewer.target.model).not.toBe('gpt-6.2-sol');

  const council = JSON.parse(runCli(dispatchScript, ['--council', ...baseArgs], options).out);
  expect(council.action).toBe('pick');
  expect(council.mode).toBe('judged');
  const { phases, judges } = installed['axstack-council'].council;
  expect(Object.fromEntries(council.proposals.map((s) => [s.lab, s.target.model]))).toEqual(phases.spec.models);
  expect(council.judges.map((s) => s.target.model).sort()).toEqual(judges.map((s) => s.model).sort());

  // Verifier must hold rather than substitute when Astra or medium effort is absent.
  for (const caps of [
    liveCapabilities({ codexModels: ['gpt-6.2-sol'] }),
    liveCapabilities({ codexEfforts: ['high'] }),
  ]) {
    writeFileSync(capsFile, JSON.stringify(caps));
    const held = Bun.spawnSync([process.execPath, dispatchScript, '--role', 'axstack-verifier', '--mode', 'browser', ...baseArgs], {
      env: { ...process.env, HOME: home }, stdout: 'pipe', stderr: 'pipe',
    });
    expect(held.exitCode).toBe(2);
    expect(JSON.parse(held.stdout.toString()).action).toBe('held');
  }
});

// Exercise the installed manifest boundary: legacy Paseo provenance cannot select a retired preset.
for (const legacy of [null, 'claude-only', 'codex-only']) {
  test(`installed mixed preset remains authoritative with legacy manifest preset ${legacy}`, () => {
    const home = makeTempRoot('axstack-installed-routing-');
    const bundle = writeFixtureBundle(home);
    const selected = JSON.parse(readFileSync(join(bundle, 'profiles/presets/mixed.json'), 'utf8'));
    const skillsDir = join(home, 'installed');
    const args = ['install', '--bundle', bundle, '--skills-dir', skillsDir, '--no-claude-settings', '--yes'];
    const options = { env: { HOME: home } };

    runCli(CLI, [...args, '--preset', 'mixed'], options);
    const manifestPath = join(skillsDir, '.axstack-manifest.json');
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
    expect(manifest.profiles.preset).toBeNull();
    if (legacy !== null) {
      manifest.profiles.preset = legacy;
      writeFileSync(manifestPath, JSON.stringify(manifest));
    }
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).profiles.preset).toBe(legacy);

    // Reinstall preserves inert legacy provenance and installs only the mixed v2 roles.
    runCli(CLI, [...args, '--preset', 'mixed'], options);
    expect(JSON.parse(readFileSync(manifestPath, 'utf8')).profiles).toEqual(manifest.profiles);
    const snapshot = JSON.parse(readFileSync(join(skillsDir, 'axstack/roles.json'), 'utf8'));
    expect(snapshot.preset).toBe('mixed');
    expect(snapshot.roles).toEqual(selected.roles);
  });
}
