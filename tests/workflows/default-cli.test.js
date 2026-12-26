import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { agy, catalogs, hub, liveIo, NOW, settings } from './quota-fixtures.js';
const script = `${import.meta.dir}/../../skills/axstack/scripts/sync-default.js`;

function withDir(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/default-cli-`);
  try { return run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('--help keeps the timer-compatible flags and discloses writes', () => {
  const r = Bun.spawnSync([process.execPath, script, '--help'], { stdout: 'pipe' });
  expect(r.exitCode).toBe(0);
  for (const flag of ['--settings', '--dry-run', '--apply', '--usage-file', '--catalog-dir', '--cache-file', '--now',
    'defaultModelSelection']) expect(r.stdout.toString()).toContain(flag);
  // Opus is a normal owner candidate with the same 0.60x floor, so that help never promises overflow-only Opus.
  expect(r.stdout.toString()).toContain('gemini-4-neon high, gpt-6.3-astra high and claude-opus-5-6 medium at or above 0.60x quotaPressure');
  expect(r.stdout.toString()).not.toContain('only when both are blocked');
  // The mixed owner prefers Opus inside the band, so that help names the actual near-tie winner.
  expect(r.stdout.toString()).toContain('Opus first inside 0.06x band');
  expect(r.stdout.toString()).not.toContain('Astra first');
  expect(r.stdout.toString()).toContain('--no-cache         Skip the 90s fresh-cache read and never write quota.json');
  expect(r.stdout.toString()).toContain(
    'When every pool is unknown the saved default in --settings is kept; probe provenance may still update the quota cache unless --no-cache is given.',
  );
  expect(r.stdout.toString()).not.toContain('When every pool is unknown nothing is written.');
  expect(Bun.spawnSync([process.execPath, script, '--role', 'axstack-owner'], { stderr: 'pipe' }).exitCode).toBe(1);
});

test('real CLI: relative settings, dry-run writes nothing, apply preserves overrides and repeats unchanged', () => withDir((dir) => {
  const s = settings();
  fs.mkdirSync(`${dir}/userdata`); fs.mkdirSync(`${dir}/caches`);
  for (const c of catalogs()) fs.writeFileSync(`${dir}/caches/${c.instanceId}.json`, JSON.stringify(c));
  // Neon 60% used at mid-week sits 10 behind pace while Codex is 32 ahead: the owner moves to Astra.
  fs.writeFileSync(`${dir}/usage.json`, JSON.stringify([hub(liveIo()), agy({ neonWeekly: 0.4 })]));
  const before = JSON.stringify(s);
  fs.writeFileSync(`${dir}/userdata/settings.json`, before, { mode: 0o600 });
  const invoke = (...extra) => Bun.spawnSync([process.execPath, script, '--settings', 'settings.json', '--usage-file',
    '../usage.json', '--cache-file', `${dir}/quota.json`, '--now', new Date(NOW).toISOString(), ...extra],
  { cwd: `${dir}/userdata`, stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH, HOME: dir } });
  const dry = invoke();
  expect(dry.exitCode).toBe(0);
  expect(JSON.parse(dry.stdout.toString())).toMatchObject({ action: 'update', mode: 'dry-run' });
  expect(fs.readFileSync(`${dir}/userdata/settings.json`, 'utf8')).toBe(before);
  const apply = invoke('--apply');
  expect(apply.exitCode).toBe(0);
  expect(JSON.parse(apply.stdout.toString()).action).toBe('updated');
  const after = JSON.parse(fs.readFileSync(`${dir}/userdata/settings.json`, 'utf8'));
  expect(after.defaultModelSelection).toEqual({ instanceId: 'codex', model: 'gpt-6.3-astra',
    options: [{ id: 'reasoningEffort', value: 'high' }] });
  expect(after.projectSettingsOverrides).toEqual(s.projectSettingsOverrides);
  expect(after.unrelated).toEqual(s.unrelated);
  expect(apply.stdout.toString()).not.toContain('fixture-secret');
  expect(apply.stdout.toString()).not.toContain('@example.test');
  expect(JSON.parse(invoke('--apply').stdout.toString()).action).toBe('unchanged');
  expect(fs.readdirSync(`${dir}/userdata`)).toEqual(['settings.json']);
}));

test('real CLI: apply migrates an eligible Opus high incumbent to medium in saved T3 settings', () => withDir((dir) => {
  const selection = (value) => ({ instanceId: 'claudeAgent', model: 'claude-opus-5-6', options: [{ id: 'effort', value }] });
  const initial = { ...settings(), defaultModelSelection: selection('high') };
  const path = `${dir}/settings.json`;
  const usage = `${dir}/usage.json`;
  const catalogDir = `${dir}/caches`;
  fs.mkdirSync(catalogDir);
  for (const c of catalogs()) fs.writeFileSync(`${catalogDir}/${c.instanceId}.json`, JSON.stringify(c));
  fs.writeFileSync(path, JSON.stringify(initial), { mode: 0o600 });
  // Astra leads by under 10 points, so the owner keeps Opus and only migrates its effort.
  const accounts = liveIo().filter((a) => a.id !== 'x2');
  accounts.find((a) => a.id === 'x1').usageLimits.windows[0].usedPercent = 34;
  fs.writeFileSync(usage, JSON.stringify([hub(accounts), agy()]));
  const invoke = (...flags) => Bun.spawnSync([process.execPath, script, '--settings', path, '--usage-file', usage,
    '--catalog-dir', catalogDir, '--now', new Date(NOW).toISOString(), ...flags], { stdout: 'pipe', stderr: 'pipe' });
  const dry = invoke();
  expect(dry.exitCode).toBe(0);
  expect(JSON.parse(dry.stdout.toString())).toMatchObject({ action: 'update', selection: selection('medium') });
  expect(JSON.parse(fs.readFileSync(path, 'utf8'))).toEqual(initial);
  const applied = invoke('--apply');
  expect(applied.exitCode).toBe(0);
  expect(JSON.parse(applied.stdout.toString()).action).toBe('updated');
  expect(JSON.parse(fs.readFileSync(path, 'utf8'))).toEqual({ ...initial, defaultModelSelection: selection('medium') });
  expect(JSON.parse(invoke('--apply').stdout.toString()).action).toBe('unchanged');
}));

test('apply with every pool unknown exits 2 and leaves settings byte-identical', () => withDir((dir) => {
  const s = settings();
  s.usageLimitSources = { hub: { enabled: true, kind: 'cliproxy', managementKey: 'k', url: 'http://127.0.0.1:9' } };
  const path = `${dir}/settings.json`;
  fs.writeFileSync(path, JSON.stringify(s), { mode: 0o600 });
  const r = Bun.spawnSync([process.execPath, script, '--settings', path, '--cache-file', `${dir}/q.json`, '--apply'],
    { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH, HOME: dir } });
  expect(r.exitCode).toBe(2);
  expect(JSON.parse(r.stdout.toString())).toMatchObject({ action: 'held', reason: expect.stringMatching(/all pools unknown/) });
  expect(fs.readFileSync(path, 'utf8')).toBe(JSON.stringify(s));
}));

// An Opus 5.5 default from the old registry moves to Opus 5.6, so that New-chat never keeps a retired pin.
test('real CLI: apply replaces a stale Opus 5.5 default with Opus 5.6 and changes nothing else', () => withDir((dir) => {
  const selection = (model) => ({ instanceId: 'claudeAgent', model, options: [{ id: 'effort', value: 'medium' }] });
  const initial = { ...settings(), defaultModelSelection: selection('claude-opus-5-5') };
  const path = `${dir}/settings.json`;
  const usage = `${dir}/usage.json`;
  const catalogDir = `${dir}/caches`;
  fs.mkdirSync(catalogDir);
  // The host still lists Opus 5.5 beside Opus 5.6, so that only the policy pin decides the write.
  for (const c of catalogs()) {
    if (c.instanceId === 'claudeAgent') {
      const descriptor = c.models[0].capabilities;
      for (const slug of ['claude-opus-5-5', 'claude-opus-5-6']) {
        if (!c.models.some((m) => m.slug === slug)) c.models.push({ slug, capabilities: descriptor });
      }
    }
    fs.writeFileSync(`${catalogDir}/${c.instanceId}.json`, JSON.stringify(c));
  }
  fs.writeFileSync(path, JSON.stringify(initial), { mode: 0o600 });
  // Claude leads outright, so that the write follows the policy pin rather than incumbency.
  const accounts = liveIo().filter((a) => a.id !== 'x2');
  accounts.find((a) => a.id === 'x1').usageLimits.windows[0].usedPercent = 70;
  fs.writeFileSync(usage, JSON.stringify([hub(accounts), agy()]));
  const invoke = (...flags) => Bun.spawnSync([process.execPath, script, '--settings', path, '--usage-file', usage,
    '--catalog-dir', catalogDir, '--now', new Date(NOW).toISOString(), ...flags], { stdout: 'pipe', stderr: 'pipe' });
  const applied = invoke('--apply');
  expect(applied.exitCode).toBe(0);
  expect(JSON.parse(applied.stdout.toString())).toMatchObject({ action: 'updated', selection: selection('claude-opus-5-6') });
  expect(JSON.parse(fs.readFileSync(path, 'utf8'))).toEqual({ ...initial, defaultModelSelection: selection('claude-opus-5-6') });
  expect(JSON.parse(invoke('--apply').stdout.toString()).action).toBe('unchanged');
}));
