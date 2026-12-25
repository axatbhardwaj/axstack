import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { gather } from '../../skills/axstack/scripts/quota-sources.js';
import { agy, hub, iso, liveIo, NOW } from './quota-fixtures.js';

const native = (fraction = 0.05) => {
  const snapshot = agy({ neonWeekly: 0.75 });
  snapshot.groups[0].buckets[1].remaining_fraction = fraction;
  return snapshot;
};

async function fixture(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/agy-`);
  try {
    const hash = new Bun.CryptoHasher('sha256').update('personal').digest('hex');
    const home = `${dir}/providers/antigravity/${hash}/usage-home`;
    fs.mkdirSync(home, { recursive: true });
    const binaryPath = `${dir}/mock agy`;
    const settings = { providerInstances: { off: { enabled: false, driver: 'antigravity' },
      personal: { enabled: true, driver: 'antigravity', config: { binaryPath } } } };
    const settingsPath = `${dir}/settings.json`;
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    const cachePath = `${dir}/quota.json`;
    const script = (body) => fs.writeFileSync(binaryPath, `#!/bin/sh
echo ran >> '${dir}/calls'
[ "$#" = 2 ] && [ "$1" = usage ] && [ "$2" = --json ] && [ "$HOME" = '${home}' ] || exit 3
echo 'private@example.test' >&2
${body}\n`, { mode: 0o700 });
    script(`echo '${JSON.stringify({ command: { data: { groups: native().groups } } })}'`);
    const read = (opts = {}) => gather({ settings, settingsPath, cachePath, now: NOW, ...opts });
    const calls = () => fs.existsSync(`${dir}/calls`) ? fs.readFileSync(`${dir}/calls`, 'utf8').trim().split('\n').length : 0;
    await run({ read, calls, dir, home, script, cachePath, binaryPath, settings, settingsPath });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('official agy argv and hashed HOME yield only native weekly and 5h windows even without a hub', () =>
  fixture(async ({ read, calls, cachePath }) => {
    const first = await read();
    expect(first.pools.google).toMatchObject({ state: 'throttled', knownAccounts: 1, sessionRemaining: 5 });
    const text = fs.readFileSync(cachePath, 'utf8');
    expect(JSON.stringify(first) + text).not.toContain('@example.test');
    const entries = Object.values(JSON.parse(text).accounts);
    expect(entries).toHaveLength(1);
    expect(entries[0].usageLimits.windows).toMatchObject([
      { kind: 'weekly', usedPercent: 25, windowDurationMins: 10080, resetsAt: iso(NOW + 84 * 3600000) },
      { kind: 'session', usedPercent: 95, windowDurationMins: 300, resetsAt: iso(NOW + 2 * 3600000) },
    ]);
    expect((await read({ now: NOW + 90000 })).pools.google.state).toBe('throttled');
    expect(calls()).toBe(1);
    await read({ noCache: true });
    expect(calls()).toBe(2);
  }));

test('snapshot files use the same session limit and never start agy', () =>
  fixture(async ({ read, calls, dir, settingsPath }) => {
    const usage = [hub(liveIo()), native(0.01)];
    fs.writeFileSync(`${dir}/usage.json`, JSON.stringify(usage));
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'status',
      '--settings', settingsPath, '--usage-file', `${dir}/usage.json`, '--now', iso(NOW), '--json'], { env: { HOME: dir } });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString()).pools.google.state).toBe('exhausted');
    expect((await read({ usage: [agy()] })).pools.google.state).toBe('unknown');
    expect(calls()).toBe(0);
  }));

test('top-level Neon weekly alone is valid, errors use last good data for at most six hours', () =>
  fixture(async ({ read, script, calls }) => {
    const weekly = { ...native().groups[0].buckets[0], id: 'NEON-week' };
    script(`echo '${JSON.stringify({ groups: [{ buckets: [weekly] }] })}'`);
    expect((await read()).pools.google).toMatchObject({ state: 'ok', headroom: 25, sessionRemaining: null });
    script('exit 2');
    const stale = await read({ now: NOW + 90001 });
    expect(stale.agyError).toBe('antigravity usage unavailable');
    expect(stale.pools.google).toMatchObject({ stale: true, knownAccounts: 1 });
    script('echo malformed');
    expect((await read({ now: NOW + 21600000 })).pools.google.stale).toBe(true);
    expect((await read({ now: NOW + 21600001 })).pools.google).toMatchObject({ state: 'unknown', headroom: 0 });
    expect(calls()).toBeGreaterThanOrEqual(3);
  }));

test('malformed fractions, 3p alone and older agy never leak diagnostics or replace telemetry', () =>
  fixture(async ({ script, read, calls, dir, settingsPath }) => {
    for (const body of ['exit 1', 'echo malformed', ...[agy(), native(-1), native(1.1), native('0.2')]
      .map((s) => `echo '${JSON.stringify(s)}'`)]) {
      script(body);
      const result = await read();
      expect(result.agyError).toBe('antigravity usage unavailable');
      expect(result.pools.google.state).toBe('unknown');
    }
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'status',
      '--settings', settingsPath, '--json'], { env: { HOME: dir } });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.toString() + r.stderr.toString()).not.toContain('@example.test');
    expect(calls()).toBe(7);
  }));

test('missing or linked usage home and unsafe executables never start the CLI', () =>
  fixture(async ({ read, calls, home, dir, binaryPath, settings }) => {
    const refused = async () => expect((await read()).agyError).toBe('antigravity usage unavailable');
    const instance = settings.providerInstances.personal;
    instance.config = {};
    await refused();
    instance.config.binaryPath = 'agy';
    await refused();
    instance.config.binaryPath = binaryPath;
    fs.chmodSync(binaryPath, 0o600);
    await refused();
    fs.chmodSync(binaryPath, 0o700);
    for (const path of [home, `${dir}/providers`]) {
      fs.renameSync(path, `${path}.real`);
      await refused();
      fs.symlinkSync(`${path}.real`, path);
      await refused();
      fs.unlinkSync(path);
      fs.renameSync(`${path}.real`, path);
    }
    expect(calls()).toBe(0);
    expect((await read()).pools.google.knownAccounts).toBe(1);
  }));

test('a signed-out usage home falls back to the recent reading T3 publishes', () =>
  fixture(async ({ dir, script, settings, cachePath }) => {
    script("echo 'Error: Please sign in' >&2; exit 1");
    const base = `${dir}/t3`;
    fs.mkdirSync(`${base}/caches`, { recursive: true });
    fs.mkdirSync(`${base}/userdata`);
    fs.cpSync(`${dir}/providers`, `${base}/userdata/providers`, { recursive: true });
    const publish = (age, id = 'gemini-weekly') => fs.writeFileSync(`${base}/caches/personal.json`, JSON.stringify({ usageLimits: {
      checkedAt: iso(NOW - age), windows: [{ id, kind: 'weekly', usedPercent: 25, resetsAt: iso(NOW + 84 * 3600000), windowDurationMins: 10080 },
        { id: '3p-weekly', kind: 'weekly', usedPercent: 100, windowDurationMins: 10080 }] } }));
    const read = () => gather({ settings, settingsPath: `${base}/userdata/settings.json`, cachePath, now: NOW });
    publish(60_000);
    const fresh = await read();
    expect(fresh.agyError).toBeUndefined();
    expect(fresh).toMatchObject({ sources: { agy: 'live' }, pools: { google: { state: 'ok', stale: false, remaining: 75 } } });
    fs.rmSync(cachePath);
    publish(240_000);
    expect((await read()).pools.google).toMatchObject({ state: 'ok', stale: true, knownAccounts: 1 });
    for (const [age, id] of [[391_000], [-1000], [60_000, '3p-5h']]) {
      publish(age, id);
      const refused = await read();
      expect(refused.agyError).toBe('antigravity usage unavailable');
      expect(refused.pools.google.state).toBe('unknown');
    }
  }));

test('a stalled CLI is terminated after ten seconds and degrades safely', () =>
  fixture(async ({ script, read }) => {
    script('exec /bin/sleep 20');
    const start = performance.now();
    expect((await read()).agyError).toBe('antigravity usage unavailable');
    expect(performance.now() - start).toBeGreaterThanOrEqual(9500);
    expect(performance.now() - start).toBeLessThan(16000);
  }), 25000);

test('a fresh hub inventory does not suppress agy, renew failed Google data or duplicate restored accounts', () =>
  fixture(async ({ read, script, cachePath }) => {
    await read({ usage: [hub(liveIo())] });
    const combined = await read();
    expect(combined.pools.google.state).toBe('throttled');
    expect(combined.pools.claude.knownAccounts).toBe(2);
    script('exit 1');
    await read({ usage: [hub(liveIo())], now: NOW + 95000 });
    const fallback = await read({ now: NOW + 95001 });
    expect(fallback.pools.google).toMatchObject({ stale: true, knownAccounts: 1 });
    expect(Object.keys(JSON.parse(fs.readFileSync(cachePath, 'utf8')).accounts)).toHaveLength(5);
  }));

test('a symlink above the settings file cannot redirect the CLI to a different usage home', () =>
  fixture(async ({ dir, calls }) => {
    fs.symlinkSync(dir, `${dir}/alias`);
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'status',
      '--settings', `${dir}/alias/settings.json`, '--json'], { env: { HOME: dir } });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString()).pools.google.state).toBe('unknown');
    expect(calls()).toBe(0);
    const dispatch = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack.js`,
      'dispatch', '--role', 'axstack-author', '--settings', `${dir}/alias/settings.json`, '--json'], { env: { HOME: dir } });
    expect([0, 2]).toContain(dispatch.exitCode);
    expect(calls()).toBe(0);
  }));

test('read-only probes honor concurrently written holds without updating cache bytes', () =>
  fixture(async ({ read, script, cachePath }) => {
    const holds = { openai: iso(NOW + 60000) };
    const concurrent = JSON.stringify({ version: 1, accounts: {}, holds });
    script(`printf '%s' '${concurrent}' > '${cachePath}'
echo '${JSON.stringify(native())}'`);
    const result = await read({ readOnly: true });
    expect(result.holds).toEqual(holds);
    expect(result.pools.openai).toMatchObject({ state: 'exhausted', hold: holds.openai });
    expect(result.pools.google.knownAccounts).toBe(1);
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(concurrent);
  }));

test('default JSON carries probe failures and cache warnings without upstream diagnostics', () =>
  fixture(async ({ settingsPath, dir, script }) => {
    script('exit 1');
    fs.symlinkSync(dir, `${dir}/link`);
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'default',
      '--settings', settingsPath, '--cache-file', `${dir}/link/missing.json`, '--json'], { env: { HOME: dir } });
    expect(r.exitCode).toBe(2);
    expect(JSON.parse(r.stdout.toString())).toMatchObject({ agyError: 'antigravity usage unavailable',
      warnings: [expect.stringContaining('symlink refused')] });
    expect(r.stdout.toString() + r.stderr.toString()).not.toContain('@example.test');
  }));

test('mixed telemetry identifies which probe used the cache in either direction', () =>
  fixture(async ({ read, settings, calls }) => {
    await read({ usage: [hub(liveIo())] });
    const combined = await read({ now: NOW + 1000 });
    expect(combined).toMatchObject({ source: 'mixed', sources: { hub: 'cache', agy: 'live' } });
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ files: [] }) });
    try {
      settings.usageLimitSources = { h: { enabled: true, kind: 'cliproxy', managementKey: 'fixture',
        url: `http://127.0.0.1:${server.port}` } };
      expect(await read({ now: NOW + 90001 })).toMatchObject({ source: 'mixed', sources: { hub: 'live', agy: 'cache' } });
      expect(calls()).toBe(1);
    } finally { server.stop(true); }
  }));

test('dispatch help discloses the live Google usage command', () => {
  const help = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack.js`, 'dispatch', '--help']);
  expect(help.stdout.toString()).toContain('agy usage --json');
});
