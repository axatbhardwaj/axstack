// Sanitized fixtures for `axstack dispatch --race` CLI tests. Each run uses an owned temp dir and no live usage.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';
import { account, agy, catalogs, hub, iso, NOW, scoped, settings, weekly } from './quota-fixtures.js';

const SCRIPT = join(import.meta.dir, '../../skills/axstack/scripts/dispatch.js');

/** Run the dispatch CLI with HOME in a temp dir, so that no live settings, cache or usage is read. */
export function runDispatch(args, home = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 'axstack-race-home-'))) {
  const r = Bun.spawnSync([process.execPath, SCRIPT, ...args], { stdout: 'pipe', stderr: 'pipe',
    env: { ...Bun.env, HOME: home }, timeout: 15000 });
  const stdout = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(stdout); } catch { /* help or error output */ }
  return { exitCode: r.exitCode, stdout, stderr: r.stderr.toString(), json };
}

export const usage = ({ claudeUsed = 30 } = {}) => [
  hub([account('c1', 'claudeAgent', [weekly(claudeUsed), scoped('Fable', 20)], { email: 'seat1@example.test' }),
    account('x1', 'codex', [weekly(20, 84, 'primary')], { workspaceId: 'ws-1' })]),
  agy({ neonWeekly: 0.7 }),
];

/** T3 capabilities in the orchestrator_capabilities shape, with per-lab model and effort overrides. */
export function capabilities({ ready = {}, models = {}, efforts = {} } = {}) {
  const row = (id, option, ids) => ({ providerInstanceId: id, driverKind: id, canRunChildTask: ready[id] ?? true,
    canRunCrossProviderChildTask: true,
    models: (models[id] ?? ids).map((m) => ({ id: m, options: [{ id: option, values: efforts[id] ?? ['medium', 'high'] }] })) });
  return { providers: [
    row('codex', 'reasoningEffort', ['gpt-6.3-astra', 'gpt-6.2-sol']),
    row('claudeAgent', 'effort', ['claude-opus-5-6', 'claude-fable-5-2']),
    row('antigravity', 'thought_level', ['gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium']),
  ] };
}

/** Write settings, usage, catalogs and capabilities; return the live-input flags for one race run. */
export function fixture({ caps = capabilities(), use = usage(), customSettings = settings(), omit = [] } = {}) {
  const dir = makeTempDir(join(Bun.env.TMPDIR ?? '/tmp', 'axstack-race-'));
  const file = (name, value) => { const p = join(dir, name); writeFileSync(p, JSON.stringify(value)); return p; };
  const catalogDir = join(dir, 'caches');
  mkdirSync(catalogDir);
  for (const c of catalogs(omit)) writeFileSync(join(catalogDir, `${c.instanceId}.json`), JSON.stringify(c));
  return { dir, file, args: ['--settings', file('settings.json', customSettings), '--usage-file', file('usage.json', use),
    '--catalog-dir', catalogDir, '--capabilities', file('caps.json', caps), '--now', iso(NOW), '--json'] };
}

export const SECRETS = ['example.test', 'ws-1', 'fixture-secret', 'quotaPressure', 'headroom', 'seat', 'private'];
