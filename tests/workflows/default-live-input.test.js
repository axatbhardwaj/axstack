import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { accountKey } from '../../skills/axstack/scripts/quota-cache.js';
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

    s.defaultModelSelection = { instanceId: 'claudeAgent', model: 'claude-opus-5-6', options: [{ id: 'effort', value: 'medium' }] };
    fs.writeFileSync(path, JSON.stringify(s), { mode: 0o600 });
    const migrated = await invoke('--apply', '--no-cache');
    expect(migrated).toMatchObject({ code: 0, action: 'updated' });
    const after = JSON.parse(fs.readFileSync(path, 'utf8'));
    expect(after.defaultModelSelection.model).toBe('gpt-6.3-astra');
    expect(after.usageLimitSources).toEqual(s.usageLimitSources);

    fs.unlinkSync(secret);
    const degraded = await invoke('--no-cache');
    expect(degraded).toMatchObject({ code: 2, action: 'held', hubError: 'hub management key missing or unsafe' });
    expect(degraded.pools.claude).toMatchObject({
      state: 'unknown', degraded: true, stale: true, knownAccounts: 0, degradedAccounts: 2, quotaPressure: null,
    });
    const before = fs.readFileSync(path, 'utf8');
    const blind = await invoke('--apply', '--cache-file', `${dir}/empty.json`);
    expect(blind).toMatchObject({ code: 2, action: 'held', reason: expect.stringMatching(/all pools unknown/) });
    expect(fs.readFileSync(path, 'utf8')).toBe(before);
  } finally { server.stop(true); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('delayed default --apply reconciles against newer exhausted Google cache on both write and --no-cache paths', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/default-reconcile-`);
  const sentinel = 'reconcile-secret';
  let release;
  let gate = new Promise((r) => { release = r; });
  let enteredResolve;
  let entered = new Promise((r) => { enteredResolve = r; });
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      if (req.headers.get('authorization') !== `Bearer ${sentinel}`) return new Response('', { status: 401 });
      if (new URL(req.url).pathname.endsWith('auth-files')) {
        enteredResolve();
        await gate;
        return Response.json({ files: [
          { id: 'c1', auth_index: 'c1', provider: 'claude', email: 'c1@example.test' },
          { id: 'x1', auth_index: 'x1', provider: 'codex' },
        ] });
      }
      const { auth_index: id } = await req.json();
      const reset = new Date(Date.now() + 84 * 3600_000).toISOString();
      const usage = id.startsWith('c')
        ? { five_hour: null, seven_day: { utilization: 100, resets_at: reset },
          limits: [{ kind: 'weekly_all', group: 'weekly', is_active: true, percent: 100, resets_at: reset, scope: null }] }
        : { rate_limit: { primary_window: { used_percent: 100, limit_window_seconds: 604800,
          reset_at: Math.floor(Date.parse(reset) / 1000) } } };
      return Response.json({ status_code: 200, body: JSON.stringify(usage) });
    },
  });
  try {
    fs.mkdirSync(`${dir}/userdata/secrets`, { recursive: true, mode: 0o700 });
    fs.chmodSync(`${dir}/userdata`, 0o700);
    fs.mkdirSync(`${dir}/caches`);
    fs.mkdirSync(`${dir}/.cache/axstack`, { recursive: true, mode: 0o700 });
    const secret = `${dir}/userdata/secrets/usage-limit-source-${Buffer.from('hub').toString('base64url')}.bin`;
    fs.writeFileSync(secret, sentinel, { mode: 0o600 });

    const nowMs = Date.now();
    const healthyChecked = new Date(nowMs - 1_000).toISOString();
    const resets = new Date(nowMs + 84 * 3600_000).toISOString();
    for (const c of catalogs()) {
      const payload = c.instanceId === 'antigravity'
        ? {
          ...c,
          usageLimits: {
            checkedAt: healthyChecked,
            windows: [
              { id: 'gemini-weekly', kind: 'weekly', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 },
              { id: 'gemini-5h', kind: 'session', usedPercent: 10, resetsAt: new Date(nowMs + 2 * 3600_000).toISOString(), windowDurationMins: 300 },
            ],
          },
        }
        : c;
      fs.writeFileSync(`${dir}/caches/${c.instanceId}.json`, JSON.stringify(payload));
    }

    const s = settings();
    s.defaultModelSelection = { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] };
    s.usageLimitSources = { hub: { enabled: true, kind: 'cliproxy', managementKey: '••••••', url: `http://127.0.0.1:${server.port}` } };
    const path = `${dir}/userdata/settings.json`;
    const settingsBefore = JSON.stringify(s);
    fs.writeFileSync(path, settingsBefore, { mode: 0o600 });

    const cacheFile = `${dir}/.cache/axstack/quota.json`;
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });
    const writeNewerExhaustedCache = () => {
      const t2 = new Date(Date.now() + 30_000).toISOString();
      const cacheBytes = `${JSON.stringify({
        version: 1,
        fetchedAt: null,
        holds: {},
        inventory: { antigravity: { at: t2, ok: true } },
        cohorts: { antigravity: { at: t2, members: [{ key: keyG, checkedAt: t2 }] } },
        accounts: {
          [keyG]: {
            driver: 'antigravity',
            checkedAt: t2,
            attempt: { at: t2, ok: true },
            usageLimits: {
              checkedAt: t2,
              windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
            },
          },
        },
      })}\n`;
      fs.writeFileSync(cacheFile, cacheBytes, { mode: 0o600 });
      return cacheBytes;
    };

    const spawnApply = (...extra) => {
      const p = Bun.spawn([process.execPath, script, '--settings', path, '--apply', ...extra], {
        stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH, HOME: dir },
      });
      return Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited])
        .then(([out, err, code]) => ({ code, err, ...JSON.parse(out) }));
    };

    // 1. Write path: T=1 probe reads healthy Neon before hub gate, T=2 writes exhausted Google while in flight.
    const runWrite = spawnApply();
    await entered;
    writeNewerExhaustedCache();
    release();
    const resWrite = await runWrite;
    expect(resWrite.code).toBe(2);
    expect(resWrite.action).toBe('held');
    expect(resWrite.pools.google.state).toBe('exhausted');
    expect(fs.readFileSync(path, 'utf8')).toBe(settingsBefore);

    // 2. --no-cache path: reconciles read-only against T=2 exhausted cache, leaving settings.json AND quota.json unchanged.
    gate = new Promise((r) => { release = r; });
    entered = new Promise((r) => { enteredResolve = r; });
    const cacheBytesBefore = writeNewerExhaustedCache();
    const runNoCache = spawnApply('--no-cache');
    await entered;
    release();
    const resNoCache = await runNoCache;
    expect(resNoCache.code).toBe(2);
    expect(resNoCache.action).toBe('held');
    expect(resNoCache.pools.google.state).toBe('exhausted');
    expect(fs.readFileSync(path, 'utf8')).toBe(settingsBefore);
    expect(fs.readFileSync(cacheFile, 'utf8')).toBe(cacheBytesBefore);
  } finally {
    release?.();
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
