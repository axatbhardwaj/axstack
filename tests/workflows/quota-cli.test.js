import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { accountKey, readCache, remember, writeCache } from '../../skills/axstack/scripts/quota-cache.js';
import { gather } from '../../skills/axstack/scripts/quota-sources.js';
import { account, agy, catalogs, failed, hub, iso, liveIo, NOW, scoped, session, settings, weekly } from './quota-fixtures.js';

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
    '--tokens', '--mode', 'axstack-council', '--current', '--catalog-dir', '--cache-file', '--no-cache', '--apply', '--until',
    'Exit', '2', 'defaultModelSelection', 'Writes', 'modelSelection', '--purpose',
    'performance|investigation|peer|complex|maintenance', 'Astra medium', 'Haiku medium', '80000', 'writer model ID',
    'planning uses --council', '--phase', 'scout|research|alignment|spec|tickets|recovery', '--budget',
    'always judged', 'oldestCheckedAt']) expect(out).toContain(word);
  for (const gone of ['--kind', 'axstack-escalate', 'xhigh|', 'max|']) expect(out).not.toContain(gone);
}));

test('status: live io seats, Antigravity 3p buckets ignored (Google unknown), native Neon bucket paced', () => withHome(async ({ cli, put }) => {
  const threeP = put('u1.json', [hub(liveIo()), agy()]);
  const s = (await cli('status', '--usage-file', threeP, ...at(NOW), '--json')).json();
  expect(s.pools.claude).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 1 });
  expect(s.pools.openai).toMatchObject({ state: 'ok', knownAccounts: 2 });
  expect(s.pools.google).toMatchObject({ state: 'unknown', quotaPressure: null, remaining: null });
  expect(s.pools.google).not.toHaveProperty('headroom');
  const native = put('u2.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]);
  const g = (await cli('status', '--usage-file', native, ...at(NOW), '--json')).json().pools.google;
  expect(g).toMatchObject({ state: 'ok', knownAccounts: 1 });
  expect(g.quotaPressure).toBeCloseTo(1.6);
  const text = await cli('status', '--usage-file', native, ...at(NOW));
  expect(text.code).toBe(0);
  expect(text.out).toContain('google  ok         P 1.60x  R 80.0%  5h 80.0%  seats 1/1 viable');
  expect(text.out).not.toContain('@example.test');
  expect(text.out).toMatch(/claude\s.*seats 1\/2 viable/);
}));

test('pick: reviewer multi-lab exclusion, exit 2 with none left, and council', () => withHome(async ({ cli, put }) => {
  const usage = put('u.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]);
  const s = put('settings.json', settings());
  const base = ['--usage-file', usage, '--settings', s, ...at(NOW), '--json'];
  const r = await cli('pick', '--role', 'axstack-reviewer', '--author-lab', 'claude', '--author-lab', 'openai', ...base);
  expect(r.code).toBe(0);
  expect(r.json().target).toEqual({ providerInstanceId: 'antigravity', model: 'gemini-4-neon',
    options: { thought_level: 'high' } });
  const none = await cli('pick', '--role', 'axstack-reviewer', '--author-lab', 'claude', '--author-lab', 'openai',
    '--exclude', 'google', ...base);
  expect(none.code).toBe(2);
  expect(none.json().action).toBe('held');
  const council = (await cli('pick', '--council', ...base)).json();
  expect(council.phase).toBe('spec');
  expect(council.proposals.map((x) => x.target.model)).toEqual(['claude-fable-5-2', 'gpt-6.3-astra', 'gemini-4-neon']);
  expect(council.judges.map((x) => x.modelSelection.provider)).toEqual(['claudeAgent', 'codex', 'antigravity']);
  const named = (await cli('pick', '--role', 'axstack-council', ...base)).json();
  expect(named.proposals).toEqual(council.proposals);
  expect(named.role).toBe('axstack-council');
  const budget = await cli('pick', '--council', '--phase', 'research', '--budget', '--tokens', '100', ...base);
  expect(budget.code).toBe(0);
  expect(budget.json().proposals.map((x) => x.target.model)).toEqual(['claude-haiku-5-5', 'gpt-6.1-terra', 'gemini-helium']);
  expect((await cli('pick', '--council', '--phase', 'planning', ...base)).code).toBe(1);
  expect((await cli('pick', '--role', 'axstack-driver', '--phase', 'spec', ...base)).code).toBe(1);
  const driver = (await cli('pick', '--role', 'axstack-driver', ...base)).json();
  expect(driver.modelSelection).toEqual({ provider: 'codex', instanceId: 'codex', model: 'gpt-6.3-astra',
    options: { reasoningEffort: 'high' } });
  expect(driver.target).toEqual({ providerInstanceId: 'codex', model: 'gpt-6.3-astra',
    options: { reasoningEffort: 'high' } });
  expect((await cli('pick', '--role', 'axstack-escalate', ...base)).code).toBe(1);
  expect((await cli('pick', '--role', 'axstack-driver', '--kind', 'concrete', ...base)).code).toBe(1);
  const scout = (await cli('pick', '--role', 'axstack-scout', '--tokens', '80000', ...base)).json();
  expect(scout).toMatchObject({ phase: 'scout', action: 'pick' });
  expect(scout.proposals.map((x) => x.target.model)).toEqual(['claude-haiku-5-5', 'gpt-6-luna', 'gemini-helium']);
  const bigScout = await cli('pick', '--role', 'axstack-scout', '--tokens', '120000', ...base);
  expect([bigScout.code, bigScout.json().reason]).toEqual([2, 'Haiku proposal above 80k tokens']);
  expect((await cli('pick', '--role', 'axstack-bogus', ...base)).code).toBe(1);
}));

test('pick uses Opus medium for routine coordination and high for explicit security', () => withHome(async ({ cli, put }) => {
  const usage = put('usage.json', [hub([account('c', 'claudeAgent', [weekly(10)]), account('x', 'codex', [weekly(30)])]),
    agy({ neonWeekly: 0.6 })]);
  const base = ['--settings', put('settings.json', settings()), '--usage-file', usage, ...at(NOW), '--json'];
  for (const role of ['axstack-owner', 'axstack-driver']) {
    const args = ['pick', '--role', role, ...(role === 'axstack-driver' ? ['--lab', 'claude'] : []), ...base];
    const secure = await cli(...args, '--security');
    expect(secure.code, secure.err).toBe(0);
    expect(secure.json().target.options).toEqual({ effort: 'high' });
    const routine = await cli(...args);
    expect(routine.code, routine.err).toBe(0);
    expect(routine.json().target.options).toEqual({ effort: 'medium' });
  }
  expect((await cli('default', '--security', ...base)).code).toBe(1);
  expect((await cli('pick', '--role', 'axstack-sweeper', '--security', ...base)).code).toBe(1);
}));

test('pick --purpose is validated per role, echoed, and planning points to --council', () => withHome(async ({ cli, put }) => {
  const base = ['--usage-file', put('u.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]), '--settings', put('s.json', settings()),
    ...at(NOW), '--json'];
  const r = await cli('pick', '--role', 'axstack-author', '--purpose', 'performance', ...base);
  expect(r.code).toBe(0);
  expect(r.json().purpose).toBe('performance');
  for (const [args, message] of [
    [['--role', 'axstack-driver', '--purpose', 'planning'], 'purpose planning uses --council'],
    [['--role', 'axstack-author', '--purpose', 'speed'], 'invalid purpose speed'],
    [['--role', 'axstack-owner', '--purpose', 'performance'], 'purpose performance does not apply to axstack-owner'],
    [['--role', 'axstack-reviewer', '--author-lab', 'claude', '--purpose', 'investigation'], 'does not apply to axstack-reviewer'],
    [['--council', '--purpose', 'peer'], 'purpose peer does not apply to axstack-council'],
    [['--role', 'axstack-author', '--purpose', 'peer', '--purpose', 'peer'], 'duplicate --purpose'],
  ]) {
    const bad = await cli('pick', ...args, ...base);
    expect([bad.code, bad.out]).toEqual([1, '']);
    expect(bad.err).toContain(message);
  }
  for (const command of ['status', 'default']) {
    const bad = await cli(command, '--purpose', 'peer', ...base);
    expect([bad.code, bad.err.trim()]).toEqual([1, 'axstack-quota: --purpose requires pick']);
  }
}));

test('invalid pick roles and purposes fail before quota probes or cache writes', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const path = hubSettings(put, server.port);
    for (const args of [
      ['--role', 'axstack-unknown'],
      ['--role', 'axstack-author', '--purpose', 'planning'],
      ['--role', 'axstack-author', '--purpose', 'speed'],
      ['--role', 'axstack-owner', '--purpose', 'performance'],
      ['--role', 'axstack-author', '--purpose', 'complex', '--lab', 'google'],
      ['--role', 'axstack-sweeper', '--purpose', 'maintenance'],
      ['--role', 'axstack-reviewer', '--author-lab', 'codex'],
      ['--role', 'axstack-reviewer', '--author-lab', 'claude', '--exclude', 'antigravity'],
    ]) {
      const cache = `${dir}/q.json`;
      const r = await cli('pick', ...args, '--settings', path, '--cache-file', cache, '--json');
      expect([r.code, state.calls, fs.existsSync(cache)]).toEqual([1, 0, false]);
    }
  } finally { server.stop(true); }
}));

test('pick binds S1 complex authors, maintenance sweeps and writer model IDs', () => withHome(async ({ cli, put }) => {
  const base = ['--usage-file', put('u.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]), '--settings', put('s.json', settings()),
    ...at(NOW), '--json'];
  const target = async (...args) => (await cli('pick', ...args, ...base)).json().target;
  expect(await target('--role', 'axstack-author', '--purpose', 'complex')).toEqual({ providerInstanceId: 'codex',
    model: 'gpt-6.3-astra', options: { reasoningEffort: 'medium' } });
  expect(await target('--role', 'axstack-sweeper', '--purpose', 'maintenance', '--tokens', '80000')).toEqual({
    providerInstanceId: 'claudeAgent', model: 'claude-haiku-5-5', options: { effort: 'medium' } });
  const big = await cli('pick', '--role', 'axstack-sweeper', '--purpose', 'maintenance', '--tokens', '80001', ...base);
  expect([big.code, big.json().reason]).toEqual([2, 'maintenance sweep above 80k tokens']);
  const review = (await cli('pick', '--role', 'axstack-reviewer', '--author-lab', 'gpt-6.2-sol', ...base)).json();
  expect(review.lab).not.toBe('openai');
  expect(review.excluded).toContainEqual(expect.objectContaining({ lab: 'openai', reason: 'author or excluded lab' }));
}));

test('pick verifier holds on exhausted OpenAI and on a catalog without Astra', () => withHome(async ({ dir, cli, put }) => {
  const spent = [account('x1', 'codex', [weekly(100)]), account('x2', 'codex', [weekly(99.5)])];
  const usage = put('u.json', [hub([...liveIo().slice(0, 2), ...spent])]);
  const r = await cli('pick', '--role', 'axstack-verifier', '--usage-file', usage, ...at(NOW), '--json');
  expect(r.code).toBe(2);
  fs.mkdirSync(`${dir}/caches`);
  for (const c of catalogs(['gpt-6.3-astra'])) put(`caches/${c.instanceId}.json`, c);
  const ok = put('ok.json', [hub(liveIo())]);
  const missing = await cli('pick', '--role', 'axstack-verifier', '--usage-file', ok, '--catalog-dir', `${dir}/caches`,
    '--settings', put('settings.json', settings()), ...at(NOW), '--json');
  expect(missing.code).toBe(2);
  expect(missing.json().excluded).toContainEqual({ lab: 'openai', model: 'gpt-6.3-astra',
    reason: 'catalog lacks gpt-6.3-astra' });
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
  // Bun 1.4+ may initialize a runtime .bun directory inside an isolated HOME.
  expect(fs.readdirSync(dir).filter((name) => name !== '.bun').sort()).toEqual(['c', 'u.json']);
}));

test('Anthropic 429 flap excludes failed seat from healthy mean even <= 90s; all-failed drops to unknown or historicalBlock', () => withHome(async ({ dir, cli, put }) => {
  const cache = ['--cache-file', `${dir}/quota.json`];
  const status = async (accounts, ms) => (await cli('status', '--usage-file', put('u.json', [hub(accounts, ms)]),
    ...cache, ...at(ms), '--json')).json().pools.claude;
  await status(liveIo(), NOW);
  const shifted = (ms) => liveIo().map((a) => ({ ...a, usageLimits: { ...a.usageLimits, checkedAt: iso(ms) } }));
  const flap = (ms) => [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }), ...shifted(ms).slice(1)];
  // Failed c1 is excluded even when its cached reading is only 60s old.
  const soon = await status(flap(NOW + 60_000), NOW + 60_000);
  expect(soon).toMatchObject({ knownAccounts: 1, viableAccounts: 1, degradedAccounts: 1, partial: true, degraded: true, stale: false });
  const later = await status(flap(NOW + 7_200_000), NOW + 7_200_000);
  expect(later).toMatchObject({ knownAccounts: 1, degradedAccounts: 1, partial: true, degraded: true, stale: false });
  // When both fail, cached c2 (42% used) is non-blocking -> unknown + stale: true + quotaPressure: null.
  const bothFail = [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }),
    failed('c2', 'claudeAgent', { email: 'seat2@example.test' })];
  const stale = await status(bothFail, NOW + 7_200_000);
  expect(stale).toMatchObject({ state: 'unknown', knownAccounts: 0, degradedAccounts: 2, stale: true, degraded: true, quotaPressure: null });
  expect(await status(bothFail, NOW + 8 * 3600_000 + 1)).toMatchObject({ state: 'unknown', stale: false, degradedAccounts: 2 });
}));

function hubServer(state) {
  return Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    state.calls++;
    if (state.gate && !new URL(req.url).pathname.endsWith('auth-files')) { state.entered?.(); await state.gate; }
    if (req.headers.get('authorization') !== 'Bearer hub-key-sentinel') return new Response('', { status: 401 });
    if (new URL(req.url).pathname.endsWith('auth-files')) return Response.json({ files: [
      { id: 'c1', auth_index: 'c1', provider: 'claude', email: 'seat1@example.test' },
      ...(state.files ?? [{ id: 'x1', auth_index: 'x1', provider: 'codex' }])] });
    const body = await req.json();
    if (state.fail?.includes(body.auth_index)) return Response.json({ status_code: 503, body: '' });
    const reset = new Date(Date.now() + 84 * 3600000).toISOString();
    const usage = body.auth_index === 'c1' ? { five_hour: null, seven_day: { utilization: 42, resets_at: reset },
      limits: [{ kind: 'weekly_all', group: 'weekly', is_active: true, percent: 42, resets_at: reset, scope: null }] }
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
    // Hub outage marks inventory failed: non-blocking cached seats become unknown, stale, degraded.
    expect(down.json().pools.claude).toMatchObject({
      state: 'unknown', degraded: true, stale: true, knownAccounts: 0, degradedAccounts: 1, quotaPressure: null,
    });
    const cacheText = fs.readFileSync(`${dir}/.cache/axstack/quota.json`, 'utf8');
    for (const text of [first.out, down.out, down.err, cacheText]) {
      expect(text).not.toContain('hub-key-sentinel');
      expect(text).not.toContain('@example.test');
    }
  } finally { server.stop(true); }
}));

test('a failed live probe excludes even a 60s cached seat from healthy basis and nullifies oldestCheckedAt', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const args = ['status', '--settings', hubSettings(put, server.port), '--json'];
    expect((await cli(...args)).code).toBe(0);
    // Expire fetchedAt past 90s so the next live refresh runs, while keeping the cached Codex seat only 60s old.
    const file = `${dir}/.cache/axstack/quota.json`;
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    cache.fetchedAt = iso(Date.parse(cache.fetchedAt) - 95_000);
    const [key, entry] = Object.entries(cache.accounts).find(([, e]) => e.driver === 'codex');
    const old = iso(Date.parse(entry.checkedAt) - 60_000);
    cache.accounts[key] = { ...entry, checkedAt: old, usageLimits: { ...entry.usageLimits, checkedAt: old } };
    fs.writeFileSync(file, JSON.stringify(cache));
    state.fail = ['x1'];
    const r = await cli(...args);
    const status = r.json();
    expect(status.sources.hub).toBe('live');
    expect(status.pools.openai).toMatchObject({
      state: 'unknown', knownAccounts: 0, viableAccounts: 0, degradedAccounts: 1,
      stale: true, degraded: true, quotaPressure: null, oldestCheckedAt: null,
    });
    expect(status.pools.claude).toMatchObject({
      state: 'ok', knownAccounts: 1, degradedAccounts: 0, degraded: false, stale: false, oldestCheckedAt: status.now,
    });
    expect(status.pools.google.oldestCheckedAt).toBeNull();
    expect(r.out).not.toContain('@example.test');
    // Subsequent cached read within 90s preserves the failure provenance.
    const cachedRead = (await cli(...args)).json();
    expect(cachedRead.sources.hub).toBe('cache');
    expect(cachedRead.pools.openai).toMatchObject({
      state: 'unknown', knownAccounts: 0, degradedAccounts: 1, stale: true, degraded: true, oldestCheckedAt: null,
    });
  } finally { server.stop(true); }
}));

// Two failed probes keep last-good windows untouched only for consistent original clocks, always recording attempt.ok=false.
const shift = (accounts, ms) => accounts.map((a) => ({ ...a, usageLimits: { ...a.usageLimits, checkedAt: iso(ms) } }));
const probe = (ms) => shift([...liveIo().slice(0, 2), failed('x1', 'codex', { workspaceId: 'ws-1' }), liveIo()[3]], ms);
const X1 = accountKey(liveIo()[2]);
test.each([
  ['a consistent original clock', (e) => e, true],
  ['a missing inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: undefined } }), false],
  ['a missing outer clock', (e) => ({ ...e, checkedAt: undefined }), false],
  ['a malformed inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: 'yesterday' } }), false],
  ['a non-canonical outer clock', (e) => ({ ...e, checkedAt: '2026-12-12T12:00:00Z' }), false],
  ['a newer inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: iso(NOW + 30_000) } }), false],
])('repeated failed probes exclude failed seat and preserve %s without inventing time', (_, edit, kept) => withHome(async ({ dir, cli, put }) => {
  const file = `${dir}/quota.json`;
  const status = async (accounts, ms) => {
    const r = await cli('status', '--usage-file', put('u.json', [hub(accounts, ms)]), '--cache-file', file, ...at(ms), '--json');
    expect(r.code).toBe(0);
    return r.json();
  };
  await status(liveIo(), NOW);
  const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
  cache.accounts[X1] = edit(cache.accounts[X1]);
  fs.writeFileSync(file, JSON.stringify(cache));
  for (const ms of [NOW + 40_000, NOW + 80_000]) {
    const s = await status(probe(ms), ms);
    expect(s.pools.claude).toMatchObject({ degradedAccounts: 0, oldestCheckedAt: iso(ms) });
    // Failed x1 is always excluded from healthy basis; x2 supplies healthy-only clock and mean.
    expect(s.pools.openai).toMatchObject({
      degradedAccounts: 1, knownAccounts: 1, partial: true, degraded: true, stale: false, oldestCheckedAt: iso(ms),
    });
    const entry = JSON.parse(fs.readFileSync(file, 'utf8')).accounts[X1];
    expect(entry.attempt).toEqual({ at: iso(ms), ok: false });
    if (kept) expect(entry.checkedAt).toBe(iso(NOW));
    else expect(entry.usageLimits).toBeUndefined();
  }
  const late = await status(probe(NOW + 90_001), NOW + 90_001);
  expect(late.pools.claude).toMatchObject({ stale: false, oldestCheckedAt: iso(NOW + 90_001) });
  expect(late.pools.openai).toMatchObject({
    stale: false, partial: true, degraded: true, degradedAccounts: 1, knownAccounts: 1, oldestCheckedAt: iso(NOW + 90_001),
  });
}));

test.each([
  ['a missing inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: undefined } })],
  ['a newer inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: new Date().toISOString() } })],
])('a status served from the fresh cache never restores %s', (_, edit) => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const args = ['status', '--settings', hubSettings(put, server.port), '--json'];
    const first = (await cli(...args)).json();
    const file = `${dir}/.cache/axstack/quota.json`;
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    const [key, entry] = Object.entries(cache.accounts).find(([, e]) => e.driver === 'codex');
    cache.accounts[key] = edit({ ...entry, checkedAt: iso(Date.parse(entry.checkedAt) - 1) });
    fs.writeFileSync(file, JSON.stringify(cache));
    const s = (await cli(...args)).json();
    expect(s.sources.hub).toBe('cache');
    expect(s.pools.openai).toMatchObject({ knownAccounts: 0, state: 'unknown', oldestCheckedAt: null });
    expect(s.pools.claude).toMatchObject({ knownAccounts: 1, oldestCheckedAt: first.now });
  } finally { server.stop(true); }
}));

// Same-email Codex files share one identity. Pacing keeps the first row per identity and excludes failed probes.
const codex = (index, email) => ({ id: index, auth_index: index, provider: 'codex', email });
test.each([
  ['fresh first, failed duplicate', [codex('x1', 'd@x.test'), codex('x2', 'd@x.test')],
    { duplicates: 1, knownAccounts: 1, degradedAccounts: 0, partial: false, degraded: false, stale: false }, true],
  ['failed first, fresh duplicate', [codex('x2', 'd@x.test'), codex('x1', 'd@x.test')],
    { duplicates: 1, knownAccounts: 0, degradedAccounts: 1, partial: false, degraded: true, stale: true, state: 'unknown' }, false],
  ['distinct failed account', [codex('x1', 'a@x.test'), codex('x2', 'd@x.test')],
    { duplicates: 0, knownAccounts: 1, degradedAccounts: 1, partial: true, degraded: true, stale: false }, true],
])('status clock follows unified poolBasis for %s', (_, files, pool, hasClock) => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0, files };
  const server = hubServer(state);
  try {
    const args = ['status', '--settings', hubSettings(put, server.port), '--json'];
    expect((await cli(...args)).code).toBe(0);
    const file = `${dir}/.cache/axstack/quota.json`;
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = accountKey({ driver: 'codex', email: 'd@x.test' });
    const old = iso(Date.parse(cache.accounts[key].checkedAt) - 120_000);
    cache.accounts[key] = { ...cache.accounts[key], checkedAt: old, usageLimits: { ...cache.accounts[key].usageLimits, checkedAt: old } };
    fs.writeFileSync(file, JSON.stringify(cache));
    state.fail = ['x2'];
    const status = (await cli(...args, '--no-cache')).json();
    expect(status.pools.openai).toMatchObject({ ...pool, oldestCheckedAt: hasClock ? status.now : null });
    expect(status.pools.claude).toMatchObject({ knownAccounts: 1, degradedAccounts: 0, stale: false, oldestCheckedAt: status.now });
  } finally { server.stop(true); }
}));

const seat = (id, used, email, ms = NOW) => shift([account(id, 'codex', [weekly(used)], { email })], ms)[0];
test.each([
  ['an older usable duplicate', [seat('x1', 20, 'd@x.test'), seat('x1b', 30, 'd@x.test', NOW - 60_000)],
    { knownAccounts: 1, duplicates: 1 }, iso(NOW)],
  ['an unusable first row before a healthy duplicate', [failed('x1', 'codex', { email: 'd@x.test' }), seat('x1b', 20, 'd@x.test')],
    { knownAccounts: 0, duplicates: 1 }, null],
  ['an exhausted known contributor', [seat('x1', 20, 'a@x.test'), seat('x2', 100, 'b@x.test', NOW - 30_000)],
    { knownAccounts: 2, viableAccounts: 1 }, iso(NOW - 30_000)],
])('status clock counts the first reading per identity for %s', (_, accounts, pool, clock) => withHome(async ({ cli, put }) => {
  const s = (await cli('status', '--usage-file', put('u.json', [hub(accounts)]), ...at(NOW), '--json')).json();
  expect(s.pools.openai).toMatchObject({ ...pool, oldestCheckedAt: clock });
}));

test('a future reading is never cached as a later fill', () => withHome(async ({ dir, cli, put }) => {
  const file = `${dir}/quota.json`;
  const run = (accounts, ms) => cli('status', '--usage-file', put('u.json', [hub(accounts, ms)]), '--cache-file', file, ...at(ms), '--json');
  const ahead = [...liveIo().slice(0, 2), ...shift(liveIo().slice(2, 3), NOW + 60_000), liveIo()[3]];
  expect((await run(ahead, NOW)).code).toBe(0);
  // Future reading persists at most a windowless failure entry, never cached windows.
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).accounts[X1]?.usageLimits).toBeUndefined();
  const s = (await run(probe(NOW + 70_000), NOW + 70_000)).json();
  expect(s.pools.openai).toMatchObject({ degradedAccounts: 1, oldestCheckedAt: iso(NOW + 70_000) });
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

const hubSettings = (put, port) => {
  const s = settings();
  s.usageLimitSources = { hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${port}` } };
  return put('userdata-settings.json', s);
};

test('a hold written while a hub refresh is in flight survives the refresh', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  let release;
  state.gate = new Promise((r) => { release = r; });
  const entered = new Promise((r) => { state.entered = r; });
  const server = hubServer(state);
  try {
    const path = hubSettings(put, server.port);
    const refresh = cli('status', '--settings', path, '--json');
    await entered;
    const until = iso(Date.now() + 3600000);
    expect((await cli('hold', '--lab', 'openai', '--until', until)).code).toBe(0);
    release();
    expect((await refresh).code).toBe(0);
    const cache = JSON.parse(fs.readFileSync(`${dir}/.cache/axstack/quota.json`, 'utf8'));
    expect(cache.holds).toEqual({ openai: new Date(Date.parse(until)).toISOString() });
    expect(Object.keys(cache.accounts)).toHaveLength(2);
    expect(fs.readdirSync(`${dir}/.cache/axstack`)).toEqual(['quota.json']);
  } finally { release(); server.stop(true); }
}));

test('--usage-file must hold an array and never falls through to the live hub', () => withHome(async ({ cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const path = hubSettings(put, server.port);
    for (const [name, value] of [['null.json', null], ['object.json', {}], ['number.json', 5], ['text.json', 'x']]) {
      const r = await cli('status', '--usage-file', put(name, value), '--settings', path, '--json');
      expect(r.code).toBe(1);
      const d = await cli('default', '--usage-file', put(name, value), '--settings', path, '--json');
      expect(d.code).toBe(1);
    }
    expect(state.calls).toBe(0);
  } finally { server.stop(true); }
}));

test('--cache-file naming the settings or usage file is refused before any write', () => withHome(async ({ dir, cli, put }) => {
  const usage = put('u.json', [hub(liveIo())]);
  const s = put('settings.json', settings());
  fs.linkSync(s, `${dir}/hard.json`);
  fs.symlinkSync(s, `${dir}/soft.json`);
  const before = [fs.readFileSync(s, 'utf8'), fs.readFileSync(usage, 'utf8')];
  for (const cache of [s, usage, `${dir}/hard.json`, `${dir}/soft.json`, 'settings.json']) {
    for (const command of ['default', 'status', 'pick']) {
      const extra = command === 'pick' ? ['--role', 'axstack-driver'] : [];
      const r = await cli(command, ...extra, '--settings', s, '--usage-file', usage, '--cache-file', cache, ...at(NOW), '--json');
      expect(r.code).toBe(1);
    }
  }
  expect([fs.readFileSync(s, 'utf8'), fs.readFileSync(usage, 'utf8')]).toEqual(before);
}));

test('upstream errors and window labels never reach stdout or the cache', () => withHome(async ({ dir, cli, put }) => {
  const raw = account('r', 'codex', [{ ...weekly(10, 84, 'primary'), label: 'label-sentinel' },
    { ...weekly(5), id: 'seven_day_id-sentinel', label: 'label-sentinel' }]);
  const cache = `${dir}/q.json`;
  const ok = await cli('status', '--usage-file', put('u.json', [hub([raw])]), '--cache-file', cache, ...at(NOW), '--json');
  expect(ok.code).toBe(0);
  expect(fs.readFileSync(cache, 'utf8')).not.toContain('sentinel');
  for (const [snapshot, reason] of [[{ ...hub([]), error: 'raw-upstream-sentinel' }, 'hub unavailable'],
    [{ ...hub([]), error: 'hub usage unavailable' }, 'hub usage unavailable'],
    [{ id: 'hub', kind: 'cliproxy', accounts: 'sentinel' }, 'invalid usage snapshot']]) {
    const r = await cli('status', '--usage-file', put('e.json', [snapshot]), ...at(NOW), '--json');
    expect(r.json().hubError).toBe(reason);
    expect(r.out + r.err).not.toContain('sentinel');
  }
}));

test('a pick in flight during a hold honors the hold committed before its cache merge', () => withHome(async ({ cli, put }) => {
  const state = { calls: 0 };
  let release;
  state.gate = new Promise((r) => { release = r; });
  const entered = new Promise((r) => { state.entered = r; });
  const server = hubServer(state);
  try {
    const path = hubSettings(put, server.port);
    const inflight = cli('pick', '--role', 'axstack-driver', '--lab', 'openai', '--settings', path, '--no-cache', '--json');
    await entered;
    expect((await cli('hold', '--lab', 'openai', '--until', iso(Date.now() + 3600000))).code).toBe(0);
    release();
    const r = await inflight;
    expect(r.code).toBe(2);
    expect(r.json()).toMatchObject({ action: 'held', pools: { openai: { state: 'exhausted' } } });
  } finally { release(); server.stop(true); }
}));

test('hold and clear-hold refuse a cache file naming the settings or usage file before any write', () => withHome(async ({ dir, cli, put }) => {
  fs.mkdirSync(`${dir}/.t3/userdata`, { recursive: true });
  const home = `${dir}/.t3/userdata/settings.json`;
  fs.writeFileSync(home, JSON.stringify(settings()));
  const s = put('settings.json', settings());
  const usage = put('u.json', [hub(liveIo())]);
  const before = [home, s, usage].map((x) => fs.readFileSync(x, 'utf8'));
  const until = ['--until', iso(Date.now() + 3600000)];
  for (const [cache, extra] of [[home, []], [s, ['--settings', s]], [usage, ['--usage-file', usage]],
    [usage, ['--settings', s, '--usage-file', usage]]]) {
    expect((await cli('hold', '--lab', 'openai', ...until, '--cache-file', cache, ...extra)).code).toBe(1);
    expect((await cli('clear-hold', '--lab', 'openai', '--cache-file', cache, ...extra)).code).toBe(1);
  }
  expect([home, s, usage].map((x) => fs.readFileSync(x, 'utf8'))).toEqual(before);
  expect(fs.readdirSync(dir).filter((name) => name !== '.bun').sort()).toEqual(['.t3', 'settings.json', 'u.json']);
}));

test('an empty --usage-file or other value flag is an error and never reaches the live hub', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const path = hubSettings(put, server.port);
    for (const command of [['status'], ['default'], ['pick', '--role', 'axstack-driver']]) {
      const r = await cli(...command, '--usage-file', '', '--settings', path, '--cache-file', `${dir}/q.json`, '--json');
      expect(r.code).toBe(1);
    }
    expect((await cli('status', '--settings', '', '--json')).code).toBe(1);
    expect((await cli('hold', '--lab', 'openai', '--until', iso(Date.now() + 3600000), '--cache-file', '')).code).toBe(1);
    expect(state.calls).toBe(0);
    expect(fs.existsSync(`${dir}/q.json`)).toBe(false);
  } finally { server.stop(true); }
}));

test('incompatible panel flags fail before quota probes or cache writes', () => withHome(async ({ dir, cli, put }) => {
  const cache = `${dir}/cache.json`;
  const inputs = ['--settings', put('s.json', settings()), '--usage-file', put('u.json', [hub(liveIo()), agy()]),
    '--cache-file', cache, ...at(NOW), '--json'];
  for (const panel of [['--council'], ['--role', 'axstack-scout', '--tokens', '100']]) {
    for (const flags of [['--lab', 'claude'], ['--exclude', 'google'], ['--author-lab', 'openai'],
      ['--mode', 'video'], ['--current', 'claude-opus-5-6'], ['--apply'], ['--dry-run'], ['--until', iso(NOW)]]) {
      const result = await cli('pick', ...panel, ...flags, ...inputs);
      expect([result.code, result.out, fs.existsSync(cache)], flags.join(' ')).toEqual([1, '', false]);
      expect(result.err).toContain(flags[0]);
    }
    const beforeRead = await cli('pick', ...panel, '--exclude', 'google', '--settings', `${dir}/absent`);
    expect(beforeRead.err).toContain('--exclude does not apply');
  }
}));

test('panel selection is exclusive to pick', () => withHome(async ({ dir, cli }) => {
  for (const flags of [['--council'], ['--role', 'axstack-scout']]) {
    const bad = await cli('status', ...flags, '--usage-file', `${dir}/missing`);
    expect(bad.code).toBe(1);
    expect(bad.err).toContain('requires pick');
  }
}));

test('status --cache-file naming native Antigravity publication refuses and leaves bytes identical', () => withHome(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const s = settings();
  s.providerInstances.personal = { driver: 'antigravity', enabled: true };
  delete s.providerInstances.antigravity;
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/personal.json`;
  const agyBytes = JSON.stringify({
    instanceId: 'personal',
    driver: 'antigravity',
    checkedAt: iso(NOW),
    usageLimits: {
      checkedAt: iso(NOW),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(NOW + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  });
  fs.writeFileSync(settingsPath, JSON.stringify(s));
  fs.writeFileSync(agyPath, agyBytes);
  const usage = `${dir}/u.json`;
  fs.writeFileSync(usage, JSON.stringify([hub(liveIo())]));
  const r = await cli('status', '--settings', settingsPath, '--usage-file', usage, '--cache-file', agyPath, ...at(NOW), '--json');
  expect(r.code).toBe(1);
  expect(r.err).toMatch(/--cache-file/);
  expect(fs.readFileSync(agyPath, 'utf8')).toBe(agyBytes);
}));

test('--no-cache never writes quota.json so a failed probe leaves cached healthy hub telemetry untouched', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const path = hubSettings(put, server.port);
    const cacheFile = `${dir}/.cache/axstack/quota.json`;
    const seed = await cli('status', '--settings', path, '--json');
    expect(seed.code).toBe(0);
    expect(seed.json().pools.claude).toMatchObject({ state: 'ok', knownAccounts: 1 });
    const before = fs.readFileSync(cacheFile, 'utf8');

    state.fail = ['c1', 'x1'];
    const failedProbe = await cli('status', '--settings', path, '--no-cache', '--json');
    expect(failedProbe.code).toBe(0);
    expect(failedProbe.json().pools.claude).toMatchObject({ state: 'unknown', knownAccounts: 0, degradedAccounts: 1, degraded: true });
    expect(fs.readFileSync(cacheFile, 'utf8')).toBe(before);

    state.fail = [];
    const followUp = await cli('status', '--settings', path, '--json');
    expect(followUp.code).toBe(0);
    expect(followUp.json().sources.hub).toBe('cache');
    expect(followUp.json().pools.claude).toMatchObject({ state: 'ok', knownAccounts: 1, degradedAccounts: 0, degraded: false });
  } finally { server.stop(true); }
}));

test('--usage-file hub inventory failure preserves unexpired historical reserve block without flapping', () => withHome(async ({ dir, cli, put }) => {
  const cacheFile = `${dir}/quota.json`;
  const reserveSeat = [account('x1', 'codex', [weekly(95, 10, 'primary')], { workspaceId: 'ws-1' })];
  const seeded = await cli('status', '--usage-file', put('u1.json', [hub(reserveSeat, NOW)]),
    '--cache-file', cacheFile, ...at(NOW), '--json');
  expect(seeded.code).toBe(0);
  expect(seeded.json().pools.openai).toMatchObject({ state: 'reserve', knownAccounts: 1 });

  const failedSnap = await cli('status', '--usage-file', put('u2.json', [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }]),
    '--cache-file', cacheFile, ...at(NOW + 60_000), '--json');
  expect(failedSnap.code).toBe(0);
  expect(failedSnap.json().hubError).toBe('hub unavailable');
  expect(failedSnap.json().pools.openai).toMatchObject({
    state: 'reserve', stale: true, degraded: true, knownAccounts: 0, quotaPressure: null, historicalBlock: true,
  });
}));

test('cached inventory.antigravity failure never overrides a fresh --usage-file Google snapshot', () => withHome(async ({ dir, cli, put }) => {
  const cacheFile = `${dir}/quota.json`;
  fs.writeFileSync(cacheFile, JSON.stringify({
    version: 1,
    fetchedAt: iso(NOW - 30_000),
    accounts: {},
    inventory: { antigravity: { at: iso(NOW - 30_000), ok: false } },
    holds: {},
  }), { mode: 0o600 });
  const usage = put('u.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]);
  const r = await cli('status', '--usage-file', usage, '--cache-file', cacheFile, ...at(NOW), '--json');
  expect(r.code).toBe(0);
  expect(r.json().pools.google).toMatchObject({ state: 'ok', knownAccounts: 1, degraded: false });
  expect(r.json().pools.google.quotaPressure).toBeCloseTo(1.6);
  expect(JSON.parse(fs.readFileSync(cacheFile, 'utf8')).inventory.antigravity).toEqual({ at: iso(NOW), ok: true });
}));

test('status and hold refuse ~/.t3/caches/*.json even when default settings are missing or invalid', () => withHome(async ({ dir, cli, put }) => {
  fs.mkdirSync(`${dir}/.t3/caches`, { recursive: true });
  const personalPath = `${dir}/.t3/caches/personal.json`;
  const personalBytes = JSON.stringify({ instanceId: 'personal', driver: 'antigravity', usageLimits: { windows: [] } });
  fs.writeFileSync(personalPath, personalBytes);
  const hardlinkPath = `${dir}/hardlink-personal.json`;
  fs.linkSync(personalPath, hardlinkPath);
  const usage = put('u.json', [hub(liveIo())]);
  const until = iso(Date.now() + 3600_000);

  for (const label of ['missing settings', 'invalid settings']) {
    if (label === 'invalid settings') {
      fs.mkdirSync(`${dir}/.t3/userdata`, { recursive: true });
      fs.writeFileSync(`${dir}/.t3/userdata/settings.json`, '{not valid json');
    }
    for (const target of [personalPath, hardlinkPath]) {
      const s = await cli('status', '--usage-file', usage, '--cache-file', target, ...at(NOW), '--json');
      expect(s.code, `${label} status ${target}`).toBe(1);
      expect(s.err, `${label} status ${target}`).toMatch(/--cache-file/);
      const h = await cli('hold', '--lab', 'claude', '--until', until, '--cache-file', target);
      expect(h.code, `${label} hold ${target}`).toBe(1);
      expect(h.err, `${label} hold ${target}`).toMatch(/--cache-file/);
      expect(fs.readFileSync(personalPath, 'utf8'), `${label} bytes ${target}`).toBe(personalBytes);
    }
  }
}));

test('--no-cache rejects rebalance --record, hold and clear-hold without creating or modifying cache', () => withHome(async ({ dir, cli, put }) => {
  const threads = put('threads.json', [{
    threadId: 'owner-1', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'antigravity', model: 'gemini-4-neon', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  }]);
  const usage = put('u.json', [hub(liveIo()), agy({ neonWeekly: 0.5 })]);
  const until = iso(Date.now() + 3600_000);

  const missingCache = `${dir}/new-quota.json`;
  const existingCache = `${dir}/existing-quota.json`;
  const existingBytes = JSON.stringify({ version: 1, fetchedAt: iso(NOW), accounts: {}, inventory: {}, holds: { claude: until } });
  fs.writeFileSync(existingCache, existingBytes, { mode: 0o600 });

  for (const cache of [missingCache, existingCache]) {
    for (const args of [
      ['rebalance', '--threads', threads, '--usage-file', usage, '--cache-file', cache, '--record', '--no-cache', ...at(NOW), '--json'],
      ['hold', '--lab', 'claude', '--until', until, '--cache-file', cache, '--no-cache'],
      ['clear-hold', '--lab', 'claude', '--cache-file', cache, '--no-cache'],
    ]) {
      const r = await cli(...args);
      expect(r.code, `${args[0]} ${cache}`).toBe(1);
      expect(r.err, `${args[0]} ${cache}`).toMatch(/--no-cache/);
    }
  }
  expect(fs.existsSync(missingCache)).toBe(false);
  expect(fs.readFileSync(existingCache, 'utf8')).toBe(existingBytes);
}));

test('overwrite guard blocks symlinked userdata, malformed default settings and symlinked caches nested subdirs', () => withHome(async ({ dir, cli, put }) => {
  const usage = put('u.json', [hub(liveIo())]);
  const until = iso(Date.now() + 3600_000);

  // 1. Symlinked ~/.t3/userdata -> real-userdata with ~/.t3/caches/personal.json.
  fs.mkdirSync(`${dir}/real-userdata`, { recursive: true });
  fs.writeFileSync(`${dir}/real-userdata/settings.json`, JSON.stringify(settings()));
  fs.mkdirSync(`${dir}/.t3/caches`, { recursive: true });
  fs.symlinkSync(`${dir}/real-userdata`, `${dir}/.t3/userdata`);
  const personalPath = `${dir}/.t3/caches/personal.json`;
  const personalBytes = JSON.stringify({ instanceId: 'personal', driver: 'antigravity', usageLimits: { windows: [] } });
  fs.writeFileSync(personalPath, personalBytes);

  const symStatus = await cli('status', '--usage-file', usage, '--cache-file', personalPath, ...at(NOW), '--json');
  expect(symStatus.code).toBe(1);
  expect(symStatus.err).toMatch(/--cache-file/);
  const symHold = await cli('hold', '--lab', 'claude', '--until', until, '--cache-file', personalPath);
  expect(symHold.code).toBe(1);
  expect(symHold.err).toMatch(/--cache-file/);
  expect(fs.readFileSync(personalPath, 'utf8')).toBe(personalBytes);

  // 2. Malformed default ~/.t3/userdata/settings.json protected both with --settings omitted and explicit --settings elsewhere.
  fs.unlinkSync(`${dir}/.t3/userdata`);
  fs.mkdirSync(`${dir}/.t3/userdata`, { recursive: true });
  const defaultSettings = `${dir}/.t3/userdata/settings.json`;
  fs.writeFileSync(defaultSettings, '{bad');
  const otherSettings = put('other-settings.json', settings());

  const malOmitted = await cli('status', '--usage-file', usage, '--cache-file', defaultSettings, ...at(NOW), '--json');
  expect(malOmitted.code).toBe(1);
  expect(malOmitted.err).toMatch(/--cache-file/);
  expect(fs.readFileSync(defaultSettings, 'utf8')).toBe('{bad');

  const malExplicit = await cli('status', '--settings', otherSettings, '--usage-file', usage,
    '--cache-file', defaultSettings, ...at(NOW), '--json');
  expect(malExplicit.code).toBe(1);
  expect(malExplicit.err).toMatch(/--cache-file/);
  expect(fs.readFileSync(defaultSettings, 'utf8')).toBe('{bad');

  // 3. Symlinked ~/.t3/caches with missing nested subdir ~/.t3/caches/sub/q.json.
  fs.rmSync(`${dir}/.t3/caches`, { recursive: true, force: true });
  fs.mkdirSync(`${dir}/real-caches`, { recursive: true });
  fs.symlinkSync(`${dir}/real-caches`, `${dir}/.t3/caches`);
  const nestedTarget = `${dir}/.t3/caches/sub/q.json`;
  const realNestedTarget = `${dir}/real-caches/sub/q.json`;

  for (const target of [nestedTarget, realNestedTarget]) {
    const nestedStatus = await cli('status', '--usage-file', usage, '--cache-file', target, ...at(NOW), '--json');
    expect(nestedStatus.code).toBe(1);
    expect(nestedStatus.err).toMatch(/--cache-file/);
    const nestedHold = await cli('hold', '--lab', 'claude', '--until', until, '--cache-file', target);
    expect(nestedHold.code).toBe(1);
    expect(nestedHold.err).toMatch(/--cache-file/);
  }
  expect(fs.existsSync(`${dir}/real-caches/sub`)).toBe(false);
}));

test('clock rollback: default --apply never saves gemini-4-neon and status never emits oldestCheckedAt > now', () => withHome(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  for (const c of catalogs()) {
    if (c.instanceId !== 'antigravity') fs.writeFileSync(`${dir}/t3/caches/${c.instanceId}.json`, JSON.stringify(c));
  }
  const astraSelection = {
    instanceId: 'codex',
    model: 'gpt-6.3-astra',
    options: [{ id: 'reasoningEffort', value: 'high' }],
  };
  const makeSettings = () => ({
    ...settings(),
    defaultModelSelection: astraSelection,
    usageLimitSources: {},
  });
  const tFuture = Date.now() + 120_000;
  const resets = iso(tFuture + 84 * 3600_000);
  const agyCatalog = catalogs().find((c) => c.instanceId === 'antigravity');
  const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
    ...agyCatalog,
    checkedAt: iso(atMs),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));

  const seed = async (cacheFile) => {
    const s = makeSettings();
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    writeAgy(20, tFuture);
    const seeded = await gather({
      settings: s,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: cacheFile,
      now: tFuture,
    });
    expect(seeded.pools.google).toMatchObject({ state: 'ok', knownAccounts: 1 });
  };

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';

    // Case A: future T+120s antigravity.json left in place.
    const cacheA = `${dir}/quota-a-${label}.json`;
    await seed(cacheA);
    const defA = await cli('default', '--apply', '--settings', settingsPath, '--cache-file', cacheA, ...extraFlags, '--json');
    expect(defA.code, `Case A default (${label})`).toBe(2);
    expect(defA.json().action, `Case A action (${label})`).toBe('held');
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).defaultModelSelection.model, `Case A saved (${label})`).toBe('gpt-6.3-astra');
    const stA = (await cli('status', '--settings', settingsPath, '--cache-file', cacheA, ...extraFlags, '--json')).json();
    expect(stA.pools.google, `Case A status (${label})`).toMatchObject({
      state: 'unknown', degraded: true, oldestCheckedAt: null,
    });

    // Case B: valid current antigravity.json reporting 100% weekly used (exhausted).
    const cacheB = `${dir}/quota-b-${label}.json`;
    await seed(cacheB);
    writeAgy(100, Date.now());
    const defB = await cli('default', '--apply', '--settings', settingsPath, '--cache-file', cacheB, ...extraFlags, '--json');
    expect(defB.json().action, `Case B action (${label})`).not.toBe('updated');
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).defaultModelSelection.model, `Case B saved (${label})`).toBe('gpt-6.3-astra');
    const stB = (await cli('status', '--settings', settingsPath, '--cache-file', cacheB, ...extraFlags, '--json')).json();
    expect(stB.pools.google, `Case B status (${label})`).toMatchObject({
      state: 'exhausted', knownAccounts: 1, viableAccounts: 0,
    });
    expect(Date.parse(stB.pools.google.oldestCheckedAt)).toBeLessThanOrEqual(Date.parse(stB.now));
  }
}));

test('real base 10.2.1 legacy cache: intact exhausted seat holds verifier and pruned sibling drops to unknown in both write and --no-cache modes', () => withHome(async ({ dir, cli, put }) => {
  const t0 = NOW;
  const t100s = NOW + 100_000;
  const sPath = put('settings.json', settings());
  const keyA = accountKey({ driver: 'codex', workspaceId: 'ws-a' });
  const keyB = accountKey({ driver: 'codex', workspaceId: 'ws-b' });
  const legacyEntry = (used) => ({
    driver: 'codex',
    checkedAt: iso(t0),
    usageLimits: {
      checkedAt: iso(t0),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const failA = put('fail-a.json', [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)]);

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';

    // Defect 2A: 1 exhausted Codex seat -> verifier holds with exit 2.
    const cache2A = `${dir}/legacy-2a-${label}.json`;
    fs.writeFileSync(cache2A, JSON.stringify({
      version: 1,
      fetchedAt: iso(t0),
      holds: {},
      accounts: { [keyA]: legacyEntry(100) },
    }), { mode: 0o600 });
    const pick2A = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', failA,
      '--cache-file', cache2A, ...at(t100s), ...extraFlags, '--json');
    expect(pick2A.code, `2A exit (${label})`).toBe(2);
    expect(pick2A.json(), `2A held (${label})`).toMatchObject({
      action: 'held',
      pools: { openai: { state: 'exhausted', historicalBlock: true } },
    });

    // Defect 2B: 95% + 10% siblings, seat B pruned -> unknown (never reserve).
    const cache2B = `${dir}/legacy-2b-${label}.json`;
    fs.writeFileSync(cache2B, JSON.stringify({
      version: 1,
      fetchedAt: iso(t0),
      holds: {},
      accounts: { [keyA]: legacyEntry(95), [keyB]: legacyEntry(10) },
    }), { mode: 0o600 });
    const st2B = await cli('status', '--settings', sPath, '--usage-file', failA,
      '--cache-file', cache2B, ...at(t100s), ...extraFlags, '--json');
    expect(st2B.code, `2B exit (${label})`).toBe(0);
    expect(st2B.json().pools.openai, `2B unknown (${label})`).toMatchObject({
      state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
    });
    expect(st2B.json().pools.openai.historicalBlock, `2B no block (${label})`).toBeUndefined();
  }
}));

test('overlapping healthy runs (T vs T+1s) preserve local readings for pick and default --apply in both modes', () => withHome(async ({ dir, cli, put }) => {
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  for (const c of catalogs()) fs.writeFileSync(`${dir}/t3/caches/${c.instanceId}.json`, JSON.stringify(c));
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const astraSelection = { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] };
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const seatAt = (id, driver, used, atMs, extra = {}) => ({
    ...account(id, driver, [weekly(used, 84, driver === 'codex' ? 'primary' : 'seven_day')], extra),
    attempt: { at: iso(atMs), ok: true },
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, driver === 'codex' ? 'primary' : 'seven_day')],
      notApplicable: { session: driver === 'codex' ? 'verified Codex weekly-only response' : 'verified Claude weekly-only response' },
    },
  });
  const agyAt = (remainingFraction, atMs) => ({
    ...agy({ neonWeekly: remainingFraction, threeP: false }),
    checkedAt: iso(atMs),
  });
  const usageB = put('u-b.json', [
    hub([seatAt('c1', 'claudeAgent', 25, t1, { email: 'c1@example.test' }), seatAt('x1', 'codex', 75, t1, { workspaceId: 'ws-1' })], t1),
    agyAt(0.65, t1),
  ]);
  // Run A at T: Claude 1.60x (20% used), OpenAI 0.40x (80% used), Google 1.40x (30% used).
  const usageA = put('u-a.json', [
    hub([seatAt('c1', 'claudeAgent', 20, t0, { email: 'c1@example.test' }), seatAt('x1', 'codex', 80, t0, { workspaceId: 'ws-1' })], t0),
    agyAt(0.7, t0),
  ]);

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/overlap-${label}.json`;
    fs.writeFileSync(settingsPath, JSON.stringify({ ...settings(), defaultModelSelection: astraSelection }));

    // Seed cache at T+1s from Run B finishing first.
    const seed = await cli('status', '--settings', settingsPath, '--usage-file', usageB,
      '--cache-file', cacheFile, ...at(t1), '--json');
    expect(seed.code, `seed (${label})`).toBe(0);

    // Run A at T: pick chooses Claude (1.60x) rather than overdrawn OpenAI (0.40x).
    const picked = await cli('pick', '--role', 'axstack-driver', '--settings', settingsPath, '--usage-file', usageA,
      '--cache-file', cacheFile, '--catalog-dir', `${dir}/t3/caches`, ...at(t0), ...extraFlags, '--json');
    expect(picked.code, `pick code (${label})`).toBe(0);
    expect(picked.json().lab, `pick lab (${label})`).toBe('claude');

    // Run A at T: default --apply succeeds (exit 0) and updates to claude-opus-5-6 instead of holding with exit 2.
    const def = await cli('default', '--apply', '--settings', settingsPath, '--usage-file', usageA,
      '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
    expect(def.code, `default code (${label})`).toBe(0);
    expect(def.json().action, `default action (${label})`).toBe('updated');
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).defaultModelSelection.model, `saved (${label})`).toBe('claude-opus-5-6');
  }
}));

test('clock catch-up past equality (T+61s) never reopens exhausted native Google for default --apply in both modes', () => withHome(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  for (const c of catalogs()) fs.writeFileSync(`${dir}/t3/caches/${c.instanceId}.json`, JSON.stringify(c));
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const astraSelection = { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] };
  const agyCatalog = catalogs().find((c) => c.instanceId === 'antigravity');
  const baseNow = Date.now();
  const t0 = baseNow - 61_000;
  const tSeed = t0 + 60_000;
  const resets = iso(baseNow + 84 * 3600_000);
  const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
    ...agyCatalog,
    checkedAt: iso(atMs),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/catchup-${label}.json`;
    const s = { ...settings(), defaultModelSelection: astraSelection, usageLimitSources: {} };
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    // Seed healthy 20% Google cache at T+60s (= baseNow - 1s), then write 100% exhausted antigravity.json at T (= baseNow - 61s).
    writeAgy(20, tSeed);
    const seeded = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: cacheFile, now: tSeed });
    expect(seeded.pools.google).toMatchObject({ state: 'ok', knownAccounts: 1 });
    writeAgy(100, t0);

    // Query at catch-up (~T+61s): default --apply must keep gpt-6.3-astra and never save gemini-4-neon.
    const def = await cli('default', '--apply', '--settings', settingsPath, '--cache-file', cacheFile, ...extraFlags, '--json');
    expect(def.code, `default code (${label})`).toBe(0);
    expect(def.json().action, `default action (${label})`).toBe('unchanged');
    expect(def.json().selection.model, `default selection (${label})`).toBe('gpt-6.3-astra');
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).defaultModelSelection.model, `saved (${label})`).toBe('gpt-6.3-astra');

    const st = await cli('status', '--settings', settingsPath, '--cache-file', cacheFile, ...extraFlags, '--json');
    expect(st.code, `status code (${label})`).toBe(0);
    expect(st.json().pools.google, `status google (${label})`).toMatchObject({
      state: 'exhausted', knownAccounts: 1, viableAccounts: 0,
    });
  }
}));

test('future-only Google block during rebalance cooldown proposes zero switches while pick still blocks Google', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    for (const c of catalogs()) fs.writeFileSync(`${dir}/t3/caches/${c.instanceId}.json`, JSON.stringify(c));
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const agyCatalog = catalogs().find((c) => c.instanceId === 'antigravity');
    const s = {
      ...settings(),
      usageLimitSources: { hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` } },
    };
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const threadsPath = put('threads.json', [{
      threadId: 'owner-g', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
      providerInstanceId: 'antigravity', model: 'gemini-4-neon', settled: false, archived: false, snoozed: false,
      pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
      pendingBackgroundTasks: [], pendingRequestCount: 0,
    }]);

    for (const [expectedState, usedPercent] of [['reserve', 95], ['exhausted', 100]]) {
      for (const extraFlags of [[], ['--no-cache']]) {
        const label = extraFlags.length ? 'no-cache' : 'write';
        const cacheFile = `${dir}/rebal-${expectedState}-${label}.json`;
        const tFuture = Date.now() + 60_000;
        const resets = iso(tFuture + 84 * 3600_000);
        // 1. Seed healthy Codex/Claude cache at T (current time).
        fs.rmSync(agyPath, { force: true });
        expect((await cli('status', '--settings', settingsPath, '--cache-file', cacheFile, '--json')).code).toBe(0);

        // 2. Clock steps to T+60s (within 90s hub FRESH_TTL) and seeds future Google block while hub stays at T.
        fs.writeFileSync(agyPath, JSON.stringify({
          ...agyCatalog,
          checkedAt: iso(tFuture),
          usageLimits: {
            checkedAt: iso(tFuture),
            windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
          },
        }));
        const seeded = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath: cacheFile,
          now: tFuture,
        });
        expect(seeded.pools.google.state).toBe(expectedState);

        // 3. Roll back to T (leaving future T+60s antigravity.json in place) and record 1s rebalance cooldown.
        const cache = JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
        cache.rebalance = { 'owner-g': iso(Date.now() - 1_000) };
        fs.writeFileSync(cacheFile, JSON.stringify(cache), { mode: 0o600 });

        const rebal = await cli('rebalance', '--threads', threadsPath, '--settings', settingsPath,
          '--catalog-dir', `${dir}/t3/caches`, '--cache-file', cacheFile, ...extraFlags, '--json');
        expect(rebal.code, `${expectedState} (${label}) rebalance exit`).toBe(0);
        const out = rebal.json();
        expect(out.pools.openai.state, `${expectedState} (${label}) codex ok`).toBe('ok');
        expect(out.pools.google, `${expectedState} (${label}) google pool`).toMatchObject({
          state: expectedState,
          stale: true,
          degraded: true,
          knownAccounts: 0,
          viableAccounts: 0,
          quotaPressure: null,
          remaining: null,
          historicalBlock: true,
        });
        expect(out.switches, `${expectedState} (${label}) switches`).toEqual([]);
        expect(out.skipped, `${expectedState} (${label}) skipped`).toContainEqual(
          expect.objectContaining({ threadId: 'owner-g', reason: 'unknown-current-pool' }),
        );

        const picked = await cli('pick', '--role', 'axstack-driver', '--lab', 'google', '--settings', settingsPath,
          '--catalog-dir', `${dir}/t3/caches`, '--cache-file', cacheFile, ...extraFlags, '--json');
        expect(picked.code, `${expectedState} (${label}) pick exit`).toBe(2);
        expect(picked.json().action, `${expectedState} (${label}) pick held`).toBe('held');
      }
    }
  } finally { server.stop(true); }
}));

test('CLI status --json: future-only Claude blocks emit zero-leak fable gate matching state and Fable cap in both modes', () => withHome(async ({ dir, cli, put }) => {
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const sPath = put('settings.json', settings());
  const claudeAt = (windows, atMs) => ({
    ...account('c1', 'claudeAgent', windows, { email: 'c1@example.test' }),
    attempt: { at: iso(atMs), ok: true },
    usageLimits: {
      checkedAt: iso(atMs),
      windows,
      ...(windows.some((w) => w.kind === 'session') ? {} : { notApplicable: { session: 'verified Claude weekly-only response' } }),
    },
  });
  const localUsage = put('claude-ok.json', [hub([claudeAt([weekly(20), scoped('Fable', 10)], t0)], t0)]);
  const scenarios = [
    ['exhausted', [weekly(100), scoped('Fable', 97)], false],
    ['throttled', [weekly(20), session(95), scoped('Fable', 97)], false],
    ['reserve-fable-97', [weekly(95), scoped('Fable', 97)], false],
    ['reserve-fable-10', [weekly(95), scoped('Fable', 10)], true],
  ];

  for (const [name, windows, expectedCouncilOk] of scenarios) {
    const expectedState = name.startsWith('reserve') ? 'reserve' : name;
    const futureUsage = put(`claude-${name}.json`, [hub([claudeAt(windows, t1)], t1)]);
    for (const extraFlags of [[], ['--no-cache']]) {
      const label = extraFlags.length ? 'no-cache' : 'write';
      const cacheFile = `${dir}/cli-f3-${name}-${label}.json`;
      const seeded = await cli('status', '--settings', sPath, '--usage-file', futureUsage,
        '--cache-file', cacheFile, ...at(t1), '--json');
      expect(seeded.code, `seed ${name}`).toBe(0);
      expect(seeded.json().pools.claude.state, `seed state ${name}`).toBe(expectedState);

      const st = await cli('status', '--settings', sPath, '--usage-file', localUsage,
        '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
      expect(st.code, `${name} (${label}) exit`).toBe(0);
      expect(st.json().pools.claude, `${name} (${label}) pool`).toMatchObject({
        state: expectedState,
        stale: true,
        degraded: true,
        knownAccounts: 0,
        viableAccounts: 0,
        quotaPressure: null,
        remaining: null,
        oldestCheckedAt: null,
        historicalBlock: true,
        fable: { used: null, elapsed: 0, autoOk: false, councilOk: expectedCouncilOk },
      });
    }
  }
}));

test('CLI: disabling one of two exhausted Codex seats holds axstack-verifier with exit 2 in write and --no-cache modes', () => withHome(async ({ dir, cli, put }) => {
  const t0 = NOW;
  const t100s = NOW + 100_000;
  const sPath = put('settings.json', settings());
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const seedUsage = put('seed-2exh.json', [hub([codexSeat('a', 'ws-a', 100, t0), codexSeat('b', 'ws-b', 100, t0)], t0)]);
  const failOneUsage = put('fail-1exh.json', [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)]);

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/disable-exhausted-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', seedUsage, '--cache-file', cacheFile, ...at(t0), '--json')).code).toBe(0);

    const picked = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', failOneUsage,
      '--cache-file', cacheFile, ...at(t100s), ...extraFlags, '--json');
    expect(picked.code, `verifier exit (${label})`).toBe(2);
    expect(picked.json(), `verifier held (${label})`).toMatchObject({
      action: 'held',
      pools: { openai: { state: 'exhausted', historicalBlock: true } },
    });
  }
}));

test('CLI: rollback-observed Google block survives native 390001ms expiry and blocks default --apply and pick', () => withHome(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  for (const c of catalogs()) fs.writeFileSync(`${dir}/t3/caches/${c.instanceId}.json`, JSON.stringify(c));
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const agyCatalog = catalogs().find((c) => c.instanceId === 'antigravity');
  const astraSelection = { instanceId: 'codex', model: 'gpt-6.3-astra', options: [{ id: 'reasoningEffort', value: 'high' }] };
  const baseNow = Date.now();
  const tObs = baseNow - 385_000;
  const tNative = tObs - 10_000; // > 390_000ms old by baseNow
  const tFuture = tObs + 60_000;
  const weeklyReset = iso(baseNow + 84 * 3600_000);
  const sessionReset = iso(baseNow + 2 * 3600_000);

  const writeAgy = (windows, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
    ...agyCatalog,
    checkedAt: iso(atMs),
    usageLimits: { checkedAt: iso(atMs), windows },
  }));

  const cases = [
    ['exhausted', [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: weeklyReset, windowDurationMins: 10080 }]],
    ['reserve', [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 95, resetsAt: weeklyReset, windowDurationMins: 10080 }]],
    ['throttled', [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 },
      { id: 'gemini-5h', kind: 'session', usedPercent: 95, resetsAt: sessionReset, windowDurationMins: 300 },
    ]],
  ];

  for (const [expectedState, windows] of cases) {
    const cacheFile = `${dir}/rollback-google-${expectedState}.json`;
    const s = { ...settings(), defaultModelSelection: astraSelection, usageLimitSources: {} };
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    // Seed healthy Google at tFuture, then run ONE writable rollback gather at tObs with native block at tNative.
    writeAgy([{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 }], tFuture);
    const seeded = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: cacheFile, now: tFuture });
    expect(seeded.pools.google.state).toBe('ok');

    writeAgy(windows, tNative);
    const observed = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: cacheFile, now: tObs });
    expect(observed.pools.google.state, `${expectedState} @ tObs`).toBe(expectedState);
    expect(readCache(cacheFile).inventory.antigravity, `${expectedState} future inventory preserved`).toEqual({ at: iso(tFuture), ok: true });

    // Without any intervening refresh, native antigravity.json is now > 390s old (agyError).
    const st = await cli('status', '--settings', settingsPath, '--cache-file', cacheFile, '--json');
    expect(st.code, `${expectedState} status exit`).toBe(0);
    expect(st.json().sources.agy, `${expectedState} status source`).toBe('cache');
    expect(st.json().pools.google, `${expectedState} status pool`).toMatchObject({
      state: expectedState, stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
    });

    const picked = await cli('pick', '--role', 'axstack-driver', '--lab', 'google', '--settings', settingsPath,
      '--catalog-dir', `${dir}/t3/caches`, '--cache-file', cacheFile, '--json');
    expect(picked.code, `${expectedState} pick exit`).toBe(2);
    expect(picked.json().action, `${expectedState} pick held`).toBe('held');

    const def = await cli('default', '--apply', '--settings', settingsPath, '--cache-file', cacheFile, '--json');
    expect(def.json().action, `${expectedState} default action`).not.toBe('updated');
    expect(JSON.parse(fs.readFileSync(settingsPath, 'utf8')).defaultModelSelection.model,
      `${expectedState} default model`).toBe('gpt-6.3-astra');
  }
}));

test('CLI: overlapping hub 500 and single-seat 429 hold axstack-verifier with exit 2 in write and --no-cache modes', () => withHome(async ({ dir, cli, put }) => {
  const resets = iso(Date.now() + 84 * 3600_000);
  let activeCacheFile = null;
  let scenario = 'hub-500';
  let injected = false;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (activeCacheFile && !injected) {
        injected = true;
        // Timestamp strictly <= CLI wall clock so supersededClock is null and post-lock cleanAuth must restore it.
        const tCommit = Date.now() - 1_000;
        const exhSeat = {
          ...account('x1', 'codex', [weekly(100, 84, 'primary')], { email: 'x1@example.test' }),
          attempt: { at: iso(tCommit), ok: true },
          usageLimits: {
            checkedAt: iso(tCommit),
            windows: [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
            notApplicable: { session: 'verified Codex weekly-only response' },
          },
        };
        writeCache(activeCacheFile, remember(readCache(activeCacheFile), [exhSeat], tCommit, ['codex']));
      }
      if (scenario === 'hub-500') return new Response('boom', { status: 500 });
      if (path.endsWith('auth-files')) {
        return Response.json({
          files: [
            { id: 'c1', auth_index: 'c1', provider: 'claude', email: 'c1@example.test' },
            { id: 'x1', auth_index: 'x1', provider: 'codex', email: 'x1@example.test' },
          ],
        });
      }
      const body = await req.json();
      if (body.auth_index === 'x1') return Response.json({ status_code: 429, body: '' });
      return Response.json({
        status_code: 200,
        body: JSON.stringify({
          five_hour: null,
          seven_day: { utilization: 20, resets_at: resets },
          limits: [{ kind: 'weekly_all', group: 'weekly', is_active: true, percent: 20, resets_at: resets, scope: null }],
        }),
      });
    },
  });

  try {
    const path = hubSettings(put, server.port);
    for (const sc of ['hub-500', 'single-429']) {
      scenario = sc;
      for (const extraFlags of [[], ['--no-cache']]) {
        const label = extraFlags.length ? 'no-cache' : 'write';
        const cacheFile = `${dir}/overlap-outage-${sc}-${label}.json`;
        activeCacheFile = cacheFile;
        injected = false;
        const picked = await cli('pick', '--role', 'axstack-verifier', '--settings', path,
          '--cache-file', cacheFile, ...extraFlags, '--json');
        expect(picked.code, `${sc} exit (${label})`).toBe(2);
        expect(picked.json(), `${sc} held (${label})`).toMatchObject({
          action: 'held',
          pools: { openai: { state: 'exhausted', historicalBlock: true } },
        });
      }
    }
  } finally { server.stop(true); }
}));

test('CLI: failed Google publication preserves verified exhaustion against older healthy antigravity.json in both modes', () => withHome(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  for (const c of catalogs()) fs.writeFileSync(`${dir}/t3/caches/${c.instanceId}.json`, JSON.stringify(c));
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const agyCatalog = catalogs().find((c) => c.instanceId === 'antigravity');
  const s = { ...settings(), usageLimitSources: {} };
  fs.writeFileSync(settingsPath, JSON.stringify(s));

  const baseNow = Date.now();
  const t40 = baseNow - 80_000;
  const t100 = baseNow - 20_000;
  const t110 = baseNow - 10_000;
  const resets = iso(baseNow + 84 * 3600_000);
  const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
    ...agyCatalog,
    checkedAt: iso(atMs),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
    },
  }));

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/failed-pub-${label}.json`;
    writeAgy(100, t100);
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: cacheFile, now: t100 });
    fs.rmSync(agyPath, { force: true });
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: cacheFile, now: t110 });

    // Restore 60s-older healthy antigravity.json (checkedAt = t40) and query CLI at current wall clock.
    writeAgy(10, t40);
    const picked = await cli('pick', '--role', 'axstack-driver', '--lab', 'google', '--settings', settingsPath,
      '--catalog-dir', `${dir}/t3/caches`, '--cache-file', cacheFile, ...extraFlags, '--json');
    expect(picked.code, `pick exit (${label})`).toBe(2);
    expect(picked.json(), `pick held (${label})`).toMatchObject({
      action: 'held',
      pools: { google: { state: 'exhausted' } },
    });
  }
}));

test('CLI: Codex exhausted and reserve readings survive later 429 probe writing first and hold verifier with exit 2', () => withHome(async ({ dir, cli, put }) => {
  const sPath = put('settings.json', settings());
  const tPrior = NOW - 60_000;
  const tA = NOW;
  const tB = NOW + 1_000;
  const tNext = NOW + 2_000;
  const codexSeat = (used, atMs) => ({
    ...account('x1', 'codex', [weekly(used, 84, 'primary')], { workspaceId: 'ws-1' }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyX1 = accountKey(codexSeat(100, tA));
  const priorUsage = put('prior.json', [hub([codexSeat(10, tPrior)], tPrior)]);
  const failB = put('fail-b.json', [hub([failed('x1', 'codex', { workspaceId: 'ws-1' })], tB)]);
  const failNext = put('fail-next.json', [hub([failed('x1', 'codex', { workspaceId: 'ws-1' })], tNext)]);

  for (const [blockState, usedPercent] of [['exhausted', 100], ['reserve', 95]]) {
    const usageA = put(`a-${blockState}.json`, [hub([codexSeat(usedPercent, tA)], tA)]);
    for (const priorKind of ['windowless', 'prior-healthy']) {
      const cacheFile = `${dir}/late-429-${blockState}-${priorKind}.json`;
      if (priorKind === 'prior-healthy') {
        expect((await cli('status', '--settings', sPath, '--usage-file', priorUsage, '--cache-file', cacheFile, ...at(tPrior), '--json')).code).toBe(0);
      }
      expect((await cli('status', '--settings', sPath, '--usage-file', failB, '--cache-file', cacheFile, ...at(tB), '--json')).code).toBe(0);
      expect((await cli('status', '--settings', sPath, '--usage-file', usageA, '--cache-file', cacheFile, ...at(tA), '--json')).code).toBe(0);
      expect(readCache(cacheFile).accounts[keyX1].attempt, `attempt ${blockState} ${priorKind}`).toEqual({ at: iso(tB), ok: false });

      const picked = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', failNext,
        '--cache-file', cacheFile, ...at(tNext), '--json');
      expect(picked.code, `verifier exit ${blockState} ${priorKind}`).toBe(2);
      expect(picked.json(), `verifier held ${blockState} ${priorKind}`).toMatchObject({
        action: 'held',
        pools: { openai: { state: blockState, historicalBlock: true } },
      });
    }
  }
}));

test('CLI: removing sibling from two reserve Codex seats holds verifier exit 2 while healthy sibling drops to unknown', () => withHome(async ({ dir, cli, put }) => {
  const t0 = NOW;
  const t100s = NOW + 100_000;
  const sPath = put('settings.json', settings());
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const seedReserve = put('seed-2res.json', [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 95, t0)], t0)]);
  const seedMixed = put('seed-mixed.json', [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 10, t0)], t0)]);
  const failOne = put('fail-1.json', [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)]);

  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';

    // Two 95% reserve seats -> Seat B removed while Seat A fails 429 -> verifier holds with exit 2 (reserve).
    const cacheRes = `${dir}/reserve-shrink-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', seedReserve, '--cache-file', cacheRes, ...at(t0), '--json')).code).toBe(0);
    const picked = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', failOne,
      '--cache-file', cacheRes, ...at(t100s), ...extraFlags, '--json');
    expect(picked.code, `reserve exit (${label})`).toBe(2);
    expect(picked.json(), `reserve held (${label})`).toMatchObject({
      action: 'held',
      pools: { openai: { state: 'reserve', historicalBlock: true } },
    });

    // Control: 95% + 10% -> Seat B removed while Seat A fails 429 -> unknown.
    const cacheMixed = `${dir}/mixed-shrink-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', seedMixed, '--cache-file', cacheMixed, ...at(t0), '--json')).code).toBe(0);
    const st = await cli('status', '--settings', sPath, '--usage-file', failOne,
      '--cache-file', cacheMixed, ...at(t100s), ...extraFlags, '--json');
    expect(st.code, `mixed exit (${label})`).toBe(0);
    expect(st.json().pools.openai, `mixed unknown (${label})`).toMatchObject({
      state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
    });
    expect(st.json().pools.openai.historicalBlock, `mixed no block (${label})`).toBeUndefined();
  }
}));

test('CLI: concurrent roster pruning, multi-seat reserve, singleton cohort, commutativity, pre-reset, and asymmetric removal', () => withHome(async ({ dir, cli, put }) => {
  const sPath = put('settings.json', settings());
  const tMinus1 = NOW - 1_000;
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, windows, atMs) => ({
    ...account(id, 'codex', windows, { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows,
      ...(windows.some((w) => w.kind === 'session') ? {} : { notApplicable: { session: 'verified Codex weekly-only response' } }),
    },
  });

  // D1 + 503 chain: T+1s [A:95%/0%] -> T+2s 503 -> delayed T [A:95%/0%, B:5%/95%] -> verifier exit 2.
  const d1A = put('d1-a.json', [hub([codexSeat('a', 'ws-a', [weekly(95, 84, 'primary'), session(0, 2)], t1)], t1)]);
  const d1_503 = put('d1-503.json', [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }]);
  const d1Both = put('roster-both.json', [hub([
    codexSeat('a', 'ws-a', [weekly(95, 84, 'primary'), session(0, 2)], t0),
    codexSeat('b', 'ws-b', [weekly(5, 84, 'primary'), session(95, 2)], t0),
  ], t0)]);
  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheD1 = `${dir}/roster-503-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', d1A, '--cache-file', cacheD1, ...at(t1), '--json')).code).toBe(0);
    expect((await cli('status', '--settings', sPath, '--usage-file', d1_503, '--cache-file', cacheD1, ...at(t2), '--json')).code).toBe(0);
    const picked = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', d1Both,
      '--cache-file', cacheD1, ...at(t0), ...extraFlags, '--json');
    expect(picked.code, `roster-503 verifier exit (${label})`).toBe(2);
    expect(picked.json(), `roster-503 held (${label})`).toMatchObject({ action: 'held', pools: { openai: { state: 'reserve', historicalBlock: true } } });
  }

  // Multi-seat reserve: T+1s two 429s -> T [A:90%, B:95%] -> T+2s verifier holds exit 2 (reserve).
  const cacheD2 = `${dir}/multi-reserve.json`;
  const failAB = put('reserve-fail.json', [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)]);
  const resAB = put('reserve-both.json', [hub([codexSeat('a', 'ws-a', [weekly(90, 84, 'primary')], t0), codexSeat('b', 'ws-b', [weekly(95, 84, 'primary')], t0)], t0)]);
  const failAB2 = put('reserve-fail2.json', [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t2)]);
  expect((await cli('status', '--settings', sPath, '--usage-file', failAB, '--cache-file', cacheD2, ...at(t1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', resAB, '--cache-file', cacheD2, ...at(t0), '--json')).code).toBe(0);
  for (const extraFlags of [['--no-cache'], []]) {
    const picked = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', failAB2,
      '--cache-file', cacheD2, ...at(t2), ...extraFlags, '--json');
    expect(picked.code, `multi-reserve exit (${extraFlags})`).toBe(2);
    expect(picked.json()).toMatchObject({ action: 'held', pools: { openai: { state: 'reserve', historicalBlock: true } } });
  }

  // Failed sibling: seed [x1:fail, x2:88%] -> T+1s 503 -> T [x1:fail, x2:96%] -> T+2s verifier exit 2.
  const cacheD3 = `${dir}/failed-sibling.json`;
  const d3Seed = put('sibling-seed.json', [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', [weekly(88, 84, 'primary')], tMinus1)], tMinus1)]);
  const d3T0 = put('sibling-t0.json', [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', [weekly(96, 84, 'primary')], t0)], t0)]);
  const d3Fail2 = put('sibling-fail2.json', [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), failed('x2', 'codex', { workspaceId: 'ws-2' })], t2)]);
  expect((await cli('status', '--settings', sPath, '--usage-file', d3Seed, '--cache-file', cacheD3, ...at(tMinus1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', d1_503, '--cache-file', cacheD3, ...at(t1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', d3T0, '--cache-file', cacheD3, ...at(t0), '--json')).code).toBe(0);
  const d3Pick = await cli('pick', '--role', 'axstack-verifier', '--settings', sPath, '--usage-file', d3Fail2,
    '--cache-file', cacheD3, ...at(t2), '--no-cache', '--json');
  expect(d3Pick.code).toBe(2);
  expect(d3Pick.json()).toMatchObject({ action: 'held', pools: { openai: { state: 'reserve', historicalBlock: true } } });

  // Cohort commutativity (T-1s, T+1s, T) -> T+2s unknown (zero synthetic reserve).
  const cacheD4 = `${dir}/commutativity.json`;
  const d4Old = put('comm-old.json', [hub([codexSeat('a', 'ws-a', [weekly(95, 84, 'primary')], tMinus1), codexSeat('b', 'ws-b', [weekly(10, 84, 'primary')], tMinus1)], tMinus1)]);
  const d4New = put('comm-new.json', [hub([codexSeat('a', 'ws-a', [weekly(10, 84, 'primary')], t0), codexSeat('b', 'ws-b', [weekly(95, 84, 'primary')], t0)], t0)]);
  expect((await cli('status', '--settings', sPath, '--usage-file', d4Old, '--cache-file', cacheD4, ...at(tMinus1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', failAB, '--cache-file', cacheD4, ...at(t1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', d4New, '--cache-file', cacheD4, ...at(t0), '--json')).code).toBe(0);
  const d4Status = await cli('status', '--settings', sPath, '--usage-file', failAB2, '--cache-file', cacheD4, ...at(t2), '--no-cache', '--json');
  expect(d4Status.code).toBe(0);
  expect(d4Status.json().pools.openai).toMatchObject({ state: 'unknown', knownAccounts: 0 });
  expect(d4Status.json().pools.openai.historicalBlock).toBeUndefined();

  // Pre-reset exhaustion: T+1s post-reset 0% survives delayed T pre-reset 100% (resetsAt=T+500ms) -> T+2s cached status ok.
  const cacheD5 = `${dir}/prereset.json`;
  const wallT0 = Date.now() - 2_000;
  const wallReset = wallT0 + 500;
  const wallT1 = wallT0 + 1_000;
  const nextWeek = iso(wallT1 + 7 * 24 * 3600_000);
  const d5Post = put('prereset-post.json', [hub([codexSeat('x1', 'ws-1', [{ id: 'primary', kind: 'weekly', usedPercent: 0, resetsAt: nextWeek, windowDurationMins: 10080 }], wallT1)], wallT1)]);
  const d5Pre = put('prereset-pre.json', [hub([codexSeat('x1', 'ws-1', [{ id: 'primary', kind: 'weekly', usedPercent: 100, resetsAt: iso(wallReset), windowDurationMins: 10080 }], wallT0)], wallT0)]);
  expect((await cli('status', '--settings', sPath, '--usage-file', d5Post, '--cache-file', cacheD5, ...at(wallT1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', d5Pre, '--cache-file', cacheD5, ...at(wallT0), '--json')).code).toBe(0);
  const sNoHub = put('s-nohub.json', { ...settings(), usageLimitSources: {} });
  const d5AtT2 = await cli('status', '--settings', sNoHub, '--cache-file', cacheD5, '--json');
  expect(d5AtT2.code, d5AtT2.err).toBe(0);
  expect(d5AtT2.json().pools.openai).toMatchObject({ state: 'ok', knownAccounts: 1, viableAccounts: 1 });

  // Asymmetric [95%, 90%, 95%] cohort removal in reverse order yields unknown (both modes).
  const cacheAsym = `${dir}/asym-cohort.json`;
  const asymFull = put('asym-full.json', [hub([
    codexSeat('a', 'ws-a', [weekly(95, 84, 'primary')], t0),
    codexSeat('b', 'ws-b', [weekly(90, 84, 'primary')], t0),
    codexSeat('c', 'ws-c', [weekly(95, 84, 'primary')], t0),
  ], t0)]);
  expect((await cli('status', '--settings', sPath, '--usage-file', failAB, '--cache-file', cacheAsym, ...at(t1), '--json')).code).toBe(0);
  expect((await cli('status', '--settings', sPath, '--usage-file', asymFull, '--cache-file', cacheAsym, ...at(t0), '--json')).code).toBe(0);
  for (const extraFlags of [['--no-cache'], []]) {
    const asymSt = await cli('status', '--settings', sPath, '--usage-file', failAB2,
      '--cache-file', cacheAsym, ...at(t2), ...extraFlags, '--json');
    expect(asymSt.code, `asym exit (${extraFlags})`).toBe(0);
    expect(asymSt.json().pools.openai).toMatchObject({ state: 'unknown', knownAccounts: 0 });
    expect(asymSt.json().pools.openai.historicalBlock).toBeUndefined();
  }
}));

test('CLI: delayed 503, 429 shrunken reserve, and omit-then-relist stay consistent across status, pick, and rebalance', () => withHome(async ({ dir, cli, put }) => {
  const sPath = put('settings.json', settings());
  const catDir = `${dir}/catalogs`;
  fs.mkdirSync(catDir, { recursive: true });
  for (const c of catalogs()) fs.writeFileSync(`${catDir}/${c.instanceId}.json`, JSON.stringify(c));
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const agyOk = agy({ neonWeekly: 0.5 });
  const threadsPath = put('threads.json', [{
    threadId: 'owner-cli', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'codex', model: 'gpt-6.3-astra', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  }]);

  // 1. Delayed 14%/4% after newer inventory 503 -> historical reserve (degradedAccounts: 2) and no emergency rebalance inside cooldown.
  const u503 = put('u-503.json', [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }]);
  const u14_4 = put('u-14-4.json', [hub([codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)], t0), agy({ neonWeekly: 0.9 })]);
  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/cli-503-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', u503, '--cache-file', cacheFile, ...at(t1), '--json')).code).toBe(0);
    const cacheObj = readCache(cacheFile);
    writeCache(cacheFile, { ...cacheObj, rebalance: { 'owner-cli': iso(t0 - 60_000) } });

    const st = await cli('status', '--settings', sPath, '--usage-file', u14_4, '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
    expect(st.code, `503 status (${label})`).toBe(0);
    expect(st.json().pools.openai, `503 pool (${label})`).toMatchObject({
      state: 'reserve',
      historicalBlock: true,
      knownAccounts: 0,
      degradedAccounts: 2,
      stale: true,
      degraded: true,
      oldestCheckedAt: null,
    });

    const reb = await cli('rebalance', '--threads', threadsPath, '--settings', sPath, '--catalog-dir', catDir,
      '--usage-file', u14_4, '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
    expect(reb.code, `503 rebalance (${label})`).toBe(0);
    expect(reb.json().switches, `503 no emergency switch (${label})`).toEqual([]);
  }

  // 2. Delayed 14%/4% after newer [429, 4%] -> collapses to historical reserve (degradedAccounts: 2) without emergency switch.
  const u429_4 = put('u-429-4.json', [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), codexSeat('b', 'ws-b', 96, t1)], t1)]);
  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/cli-429-4-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', u429_4, '--cache-file', cacheFile, ...at(t1), '--json')).code).toBe(0);
    const cacheObj = readCache(cacheFile);
    writeCache(cacheFile, { ...cacheObj, rebalance: { 'owner-cli': iso(t0 - 60_000) } });

    const st = await cli('status', '--settings', sPath, '--usage-file', u14_4, '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
    expect(st.code, `429-4 status (${label})`).toBe(0);
    expect(st.json().pools.openai, `429-4 pool (${label})`).toMatchObject({
      state: 'reserve',
      historicalBlock: true,
      knownAccounts: 0,
      degradedAccounts: 2,
      stale: true,
      degraded: true,
      oldestCheckedAt: null,
    });

    const reb = await cli('rebalance', '--threads', threadsPath, '--settings', sPath, '--catalog-dir', catDir,
      '--usage-file', u14_4, '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
    expect(reb.code, `429-4 rebalance (${label})`).toBe(0);
    expect(reb.json().switches, `429-4 no emergency switch (${label})`).toEqual([]);
  }

  // 3. Omit-then-relist (T+2s both, T+1s omit B, T both) keeps OpenAI at 0.84x / 42% (2 known) and picks Google for driver.
  const uRelistT2 = put('u-relist-t2.json', [hub([codexSeat('a', 'ws-a', 20, t2), codexSeat('b', 'ws-b', 96, t2)], t2)]);
  const uRelistT1 = put('u-relist-t1.json', [hub([codexSeat('a', 'ws-a', 20, t1)], t1)]);
  const uRelistT0 = put('u-relist-t0.json', [hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 96, t0)], t0), agyOk]);
  for (const extraFlags of [[], ['--no-cache']]) {
    const label = extraFlags.length ? 'no-cache' : 'write';
    const cacheFile = `${dir}/cli-relist-${label}.json`;
    expect((await cli('status', '--settings', sPath, '--usage-file', uRelistT2, '--cache-file', cacheFile, ...at(t2), '--json')).code).toBe(0);
    expect((await cli('status', '--settings', sPath, '--usage-file', uRelistT1, '--cache-file', cacheFile, ...at(t1), '--json')).code).toBe(0);

    const picked = await cli('pick', '--role', 'axstack-driver', '--settings', sPath, '--catalog-dir', catDir,
      '--usage-file', uRelistT0, '--cache-file', cacheFile, ...at(t0), ...extraFlags, '--json');
    expect(picked.code, `relist pick (${label})`).toBe(0);
    const body = picked.json();
    expect(body.lab, `relist driver stays google (${label})`).toBe('google');
    expect(body.pools.openai, `relist openai seats (${label})`).toMatchObject({
      state: 'ok', knownAccounts: 2, degradedAccounts: 0, partial: false, degraded: false,
    });
    expect(body.pools.openai.quotaPressure, `relist openai pressure (${label})`).toBeCloseTo(0.84);
    expect(body.pools.openai.remaining, `relist openai remaining (${label})`).toBeCloseTo(42);
  }
}));
