import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { catalogs, settings } from './quota-fixtures.js';
const script = `${import.meta.dir}/../../skills/axstack/scripts/sync-default.js`;

// Live io shape over a loopback hub: two weekly-only Claude seats (100%, 42%) and two Codex seats (20%, 16%).
function hub(sentinel) {
  return Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    if (req.headers.get('authorization') !== `Bearer ${sentinel}`) return new Response('', { status: 401 });
    if (new URL(req.url).pathname.endsWith('auth-files')) return Response.json({ files: [
      { id: 'c1', auth_index: 'c1', provider: 'claude', email: 'seat1@example.test' },
      { id: 'c2', auth_index: 'c2', provider: 'claude', email: 'seat2@example.test' },
      { id: 'x1', auth_index: 'x1', provider: 'codex' }, { id: 'x2', auth_index: 'x2', provider: 'codex' },
    ] });
    const { auth_index: id } = await req.json();
    const reset = new Date(Date.now() + 84 * 3600000).toISOString();
    const used = { c1: 100, c2: 42, x1: 20, x2: 16 }[id];
    const usage = id.startsWith('c') ? { five_hour: null, seven_day: { utilization: used, resets_at: reset },
      limits: [{ kind: 'weekly_all', group: 'weekly', is_active: true, percent: used, resets_at: reset, scope: null }] }
      : { rate_limit: { primary_window: { used_percent: used, limit_window_seconds: 604800,
        reset_at: Math.floor(Date.parse(reset) / 1000) } } };
    return Response.json({ status_code: 200, body: JSON.stringify(usage) });
  } });
}

test('timer path: masked hub key, live seats, unknown Neon yields to Astra, legacy default migrated, missing key degrades', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/default-live-input-`);
  const sentinel = 'cli-secret-sentinel';
  const server = hub(sentinel);
  try {
    fs.mkdirSync(`${dir}/userdata/secrets`, { recursive: true, mode: 0o700 });
    fs.chmodSync(`${dir}/userdata`, 0o700);
    fs.mkdirSync(`${dir}/caches`);
    const secret = `${dir}/userdata/secrets/usage-limit-source-${Buffer.from('hub').toString('base64url')}.bin`;
    fs.writeFileSync(secret, sentinel, { mode: 0o600 });
    for (const c of catalogs()) fs.writeFileSync(`${dir}/caches/${c.instanceId}.json`, JSON.stringify(c));
    const s = settings();
    s.usageLimitSources = { hub: { enabled: true, kind: 'cliproxy', managementKey: '••••••', url: `http://127.0.0.1:${server.port}` } };
    const path = `${dir}/userdata/settings.json`;
    fs.writeFileSync(path, JSON.stringify(s), { mode: 0o600 });
    const invoke = async (...flags) => {
      const p = Bun.spawn([process.execPath, script, '--settings', path, ...flags], { stdout: 'pipe', stderr: 'pipe',
        env: { PATH: process.env.PATH, HOME: dir } });
      const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
      for (const leak of [sentinel, '@example.test']) expect(out + err).not.toContain(leak);
      return { code, ...JSON.parse(out) };
    };
    // Google has no hub telemetry: its unknown incumbent still yields to Astra 32 points ahead.
    const moved = await invoke('--apply');
    expect(moved).toMatchObject({ code: 0, action: 'updated', source: 'hub' });
    expect(moved.selection.model).toBe('gpt-6.3-astra');
    expect(moved.pools.claude).toMatchObject({ knownAccounts: 2, viableAccounts: 1 });
    expect(moved.pools.openai.remaining).toBeCloseTo(82);
    expect(moved.pools.google.state).toBe('unknown');
    expect(await invoke('--apply')).toMatchObject({ code: 0, action: 'unchanged', source: 'cache' });
    const cache = fs.readFileSync(`${dir}/.cache/axstack/quota.json`, 'utf8');
    expect(cache).not.toContain(sentinel);
    expect(cache).not.toContain('@example.test');

    s.defaultModelSelection = { instanceId: 'claudeAgent', model: 'claude-opus-5-5', options: [{ id: 'effort', value: 'medium' }] };
    fs.writeFileSync(path, JSON.stringify(s), { mode: 0o600 });
    const migrated = await invoke('--apply', '--no-cache');
    expect(migrated).toMatchObject({ code: 0, action: 'updated' });
    const after = JSON.parse(fs.readFileSync(path, 'utf8'));
    expect(after.defaultModelSelection.model).toBe('gpt-6.3-astra');
    expect(after.usageLimitSources).toEqual(s.usageLimitSources);

    fs.unlinkSync(secret);
    const degraded = await invoke('--no-cache');
    expect(degraded).toMatchObject({ code: 0, hubError: 'hub management key missing or unsafe' });
    expect(degraded.pools.claude).toMatchObject({ degraded: true, knownAccounts: 2 });
    const before = fs.readFileSync(path, 'utf8');
    const blind = await invoke('--apply', '--cache-file', `${dir}/empty.json`);
    expect(blind).toMatchObject({ code: 2, action: 'held', reason: expect.stringMatching(/all pools unknown/) });
    expect(fs.readFileSync(path, 'utf8')).toBe(before);
  } finally { server.stop(true); fs.rmSync(dir, { recursive: true, force: true }); }
});
