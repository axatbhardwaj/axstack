import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { account, agy, catalogs, failed, hub, iso, liveIo, NOW, settings, weekly } from './quota-fixtures.js';

const root = `${import.meta.dir}/../..`;
const script = `${root}/skills/axstack/scripts/quota.js`;

// Every spawn gets a temp HOME, so that no default path can reach live configuration.
async function withHome(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-cli-`);
  const cli = async (...args) => {
    const p = Bun.spawn([process.execPath, script, ...args], { cwd: dir, stdout: 'pipe', stderr: 'pipe',
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR } });
    const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
    return { code, out, err, json: () => JSON.parse(out) };
  };
  const put = (name, value) => { fs.writeFileSync(`${dir}/${name}`, JSON.stringify(value)); return `${dir}/${name}`; };
  try { return await run({ dir, cli, put }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const at = (ms) => ['--now', iso(ms)];

test('--help lists subcommands, flags, exit codes and side effects', () => withHome(async ({ cli }) => {
  const { code, out } = await cli('--help');
  expect(code).toBe(0);
  for (const word of ['status', 'pick', '--council', 'default', 'hold', 'clear-hold', '--role', '--author-lab', '--exclude',
    '--tokens', '--kind', '--mode', '--current', '--catalog-dir', '--cache-file', '--no-cache', '--apply', '--until',
    'Exit', '2', 'defaultModelSelection', 'Writes']) expect(out).toContain(word);
}));

test('status: live io seats, Antigravity 3p buckets ignored (Google unknown), native Neon bucket paced', () => withHome(async ({ cli, put }) => {
  const threeP = put('u1.json', [hub(liveIo()), agy()]);
  const s = (await cli('status', '--usage-file', threeP, ...at(NOW), '--json')).json();
  expect(s.pools.claude).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 1 });
  expect(s.pools.openai).toMatchObject({ state: 'ok', knownAccounts: 2 });
  expect(s.pools.google).toMatchObject({ state: 'unknown', headroom: 0, remaining: null });
  const native = put('u2.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]);
  const g = (await cli('status', '--usage-file', native, ...at(NOW), '--json')).json().pools.google;
  expect(g).toMatchObject({ state: 'ok', knownAccounts: 1 });
  expect(g.headroom).toBeCloseTo(30);
  const text = await cli('status', '--usage-file', native, ...at(NOW));
  expect(text.code).toBe(0);
  expect(text.out).toMatch(/google\s+ok/);
  expect(text.out).not.toContain('@example.test');
}));

test('pick: reviewer multi-lab exclusion, exit 2 with none left, and council', () => withHome(async ({ cli, put }) => {
  const usage = put('u.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]);
  const s = put('settings.json', settings());
  const base = ['--usage-file', usage, '--settings', s, ...at(NOW), '--json'];
  const r = await cli('pick', '--role', 'axstack-reviewer', '--author-lab', 'claude', '--author-lab', 'openai', ...base);
  expect(r.code).toBe(0);
  expect(r.json().target).toEqual({ providerInstanceId: 'antigravity', model: 'gemini-4-neon',
    options: [{ id: 'thought_level', value: 'high' }] });
  const none = await cli('pick', '--role', 'axstack-reviewer', '--author-lab', 'claude', '--author-lab', 'openai',
    '--exclude', 'google', ...base);
  expect(none.code).toBe(2);
  expect(none.json().action).toBe('held');
  const council = (await cli('pick', '--council', ...base)).json();
  expect(council.targets.map((t) => t.model)).toEqual(['claude-fable-5-2', 'gemini-4-neon', 'gpt-6.3-astra']);
  const scout = (await cli('pick', '--role', 'axstack-scout', '--tokens', '120000', ...base)).json();
  expect(scout.target.model).toBe('claude-opus-5-5');
  expect((await cli('pick', '--role', 'axstack-bogus', ...base)).code).toBe(1);
}));

test('pick verifier holds on exhausted OpenAI and on a catalog without Sol', () => withHome(async ({ dir, cli, put }) => {
  const spent = [account('x1', 'codex', [weekly(100)]), account('x2', 'codex', [weekly(99.5)])];
  const usage = put('u.json', [hub([...liveIo().slice(0, 2), ...spent])]);
  const r = await cli('pick', '--role', 'axstack-verifier', '--usage-file', usage, ...at(NOW), '--json');
  expect(r.code).toBe(2);
  fs.mkdirSync(`${dir}/caches`);
  for (const c of catalogs(['gpt-6.2-sol'])) put(`caches/${c.instanceId}.json`, c);
  const ok = put('ok.json', [hub(liveIo())]);
  const missing = await cli('pick', '--role', 'axstack-verifier', '--usage-file', ok, '--catalog-dir', `${dir}/caches`,
    '--settings', put('settings.json', settings()), ...at(NOW), '--json');
  expect(missing.code).toBe(2);
  expect(JSON.stringify(missing.json().excluded)).toContain('catalog');
}));

test('hold and clear-hold write only the cache file and exhaust the lab meanwhile', () => withHome(async ({ dir, cli, put }) => {
  const cache = `${dir}/c/quota.json`;
  const usage = put('u.json', [hub(liveIo())]);
  expect((await cli('hold', '--lab', 'openai', '--until', iso(Date.now() + 3600000), '--cache-file', cache)).code).toBe(0);
  expect(fs.statSync(cache).mode & 0o777).toBe(0o600);
  const held = (await cli('status', '--usage-file', usage, '--cache-file', cache, '--json')).json();
  expect(held.pools.openai.state).toBe('exhausted');
  expect((await cli('clear-hold', '--lab', 'openai', '--cache-file', cache)).code).toBe(0);
  expect((await cli('status', '--usage-file', usage, '--cache-file', cache, '--json')).json().pools.openai.state).not.toBe('exhausted');
  expect((await cli('hold', '--lab', 'mistral', '--until', iso(Date.now() + 1), '--cache-file', cache)).code).toBe(1);
  expect(fs.readdirSync(dir).sort()).toEqual(['c', 'u.json']);
}));

test('Anthropic 429 flap is served from cache, then stale with a five-point penalty', () => withHome(async ({ dir, cli, put }) => {
  const cache = ['--cache-file', `${dir}/quota.json`];
  const status = async (accounts, ms) => (await cli('status', '--usage-file', put('u.json', [hub(accounts, ms)]),
    ...cache, ...at(ms), '--json')).json().pools.claude;
  await status(liveIo(), NOW);
  const shifted = (ms) => liveIo().map((a) => ({ ...a, usageLimits: { ...a.usageLimits, checkedAt: iso(ms) } }));
  const flap = (ms) => [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }), ...shifted(ms).slice(1)];
  const soon = await status(flap(NOW + 60000), NOW + 60000);
  expect(soon).toMatchObject({ knownAccounts: 2, viableAccounts: 1, stale: false });
  const later = await status(flap(NOW + 7200000), NOW + 7200000);
  expect(later).toMatchObject({ knownAccounts: 2, stale: false });
  const bothFail = [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }),
    failed('c2', 'claudeAgent', { email: 'seat2@example.test' })];
  const stale = await status(bothFail, NOW + 7200000);
  expect(stale).toMatchObject({ knownAccounts: 2, stale: true });
  const fresh = await status(liveIo(), NOW);
  expect(stale.headroom).toBeLessThan(fresh.headroom);
  expect(await status(bothFail, NOW + 7 * 3600000)).toMatchObject({ state: 'unknown' });
}));

function hubServer(state) {
  return Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    state.calls++;
    if (req.headers.get('authorization') !== 'Bearer hub-key-sentinel') return new Response('', { status: 401 });
    if (new URL(req.url).pathname.endsWith('auth-files')) return Response.json({ files: [
      { id: 'c1', auth_index: 'c1', provider: 'claude', email: 'seat1@example.test' },
      { id: 'x1', auth_index: 'x1', provider: 'codex' }] });
    const body = await req.json();
    const reset = new Date(Date.now() + 84 * 3600000).toISOString();
    const usage = body.auth_index === 'c1' ? { five_hour: null, seven_day: { utilization: 42, resets_at: reset } }
      : { rate_limit: { primary_window: { used_percent: 20, limit_window_seconds: 604800,
        reset_at: Math.floor(Date.parse(reset) / 1000) } } };
    return Response.json({ status_code: 200, body: JSON.stringify(usage) });
  } });
}

test('live hub: 90s cache avoids refetch, --no-cache refetches, hub down degrades to cache', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  const s = settings();
  s.usageLimitSources = { hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` } };
  const path = put('userdata-settings.json', s);
  const args = ['status', '--settings', path, '--json'];
  try {
    const first = await cli(...args);
    expect(first.code).toBe(0);
    expect(first.json().pools.claude).toMatchObject({ state: 'ok', knownAccounts: 1 });
    const calls = state.calls;
    expect(calls).toBeGreaterThan(0);
    expect((await cli(...args)).json().pools.openai.knownAccounts).toBe(1);
    expect(state.calls).toBe(calls);
    await cli(...args, '--no-cache');
    expect(state.calls).toBeGreaterThan(calls);
    server.stop(true);
    const down = await cli(...args, '--no-cache');
    expect(down.code).toBe(0);
    expect(down.json().pools.claude).toMatchObject({ degraded: true, knownAccounts: 1 });
    const cacheText = fs.readFileSync(`${dir}/.cache/axstack/quota.json`, 'utf8');
    for (const text of [first.out, down.out, down.err, cacheText]) {
      expect(text).not.toContain('hub-key-sentinel');
      expect(text).not.toContain('@example.test');
    }
  } finally { server.stop(true); }
}));

test('default --apply writes nothing when every pool is unknown', () => withHome(async ({ dir, cli, put }) => {
  const s = settings();
  s.usageLimitSources = { hub: { enabled: true, kind: 'cliproxy', managementKey: 'k', url: 'http://127.0.0.1:9' } };
  const path = put('settings.json', s);
  const before = fs.readFileSync(path, 'utf8');
  const r = await cli('default', '--apply', '--settings', path, '--cache-file', `${dir}/q.json`, '--json');
  expect(r.code).toBe(2);
  expect(r.json()).toMatchObject({ action: 'held', reason: expect.stringMatching(/unknown/) });
  expect(fs.readFileSync(path, 'utf8')).toBe(before);
}));
