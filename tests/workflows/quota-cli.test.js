import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { quotaCapture } from '../../skills/axstack/scripts/placement-capacity.js';
import { accountKey } from '../../skills/axstack/scripts/quota-cache.js';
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
  expect(s.pools.google).toMatchObject({ state: 'unknown', headroom: 0, remaining: null });
  const native = put('u2.json', [hub(liveIo()), agy({ neonWeekly: 0.8 })]);
  const g = (await cli('status', '--usage-file', native, ...at(NOW), '--json')).json().pools.google;
  expect(g).toMatchObject({ state: 'ok', knownAccounts: 1 });
  expect(g.headroom).toBeCloseTo(30);
  const text = await cli('status', '--usage-file', native, ...at(NOW));
  expect(text.code).toBe(0);
  expect(text.out).toMatch(/google\s+ok/);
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
    expect(down.json().pools.claude).toMatchObject({ degraded: true, knownAccounts: 1 });
    const cacheText = fs.readFileSync(`${dir}/.cache/axstack/quota.json`, 'utf8');
    for (const text of [first.out, down.out, down.err, cacheText]) {
      expect(text).not.toContain('hub-key-sentinel');
      expect(text).not.toContain('@example.test');
    }
  } finally { server.stop(true); }
}));

test('a fresh --no-cache status keeps an older filled reading clock for placement', () => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const args = ['status', '--settings', hubSettings(put, server.port), '--no-cache', '--json'];
    expect((await cli(...args)).code).toBe(0);
    // Age the cached Codex reading by 60 seconds, then fail its live probe so that fillFailed restores it.
    const file = `${dir}/.cache/axstack/quota.json`;
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    const [key, entry] = Object.entries(cache.accounts).find(([, e]) => e.driver === 'codex');
    const old = iso(Date.parse(entry.checkedAt) - 60_000);
    cache.accounts[key] = { ...entry, checkedAt: old, usageLimits: { ...entry.usageLimits, checkedAt: old } };
    fs.writeFileSync(file, JSON.stringify(cache));
    state.fail = ['x1'];
    const sentAt = Date.now();
    const r = await cli(...args);
    const receivedAt = Date.now();
    const status = r.json();
    expect(status.sources.hub).toBe('live');
    expect(status.pools.openai).toMatchObject({ knownAccounts: 1, stale: false, oldestCheckedAt: old });
    expect(status.pools.claude.oldestCheckedAt).toBe(status.now);
    expect(status.pools.google.oldestCheckedAt).toBeNull();
    expect(r.out).not.toContain('@example.test');
    const capture = (now) => quotaCapture({ host: 'io', sentAt, receivedAt, status },
      { local: { host: 'io' }, routes: [{ binding: { lab: 'openai' } }] },
      new Map([['io', {}]]), now);
    const fresh = capture(receivedAt);
    expect(fresh.eligible.get('openai').age).toBe(receivedAt - Date.parse(old));
    expect(fresh.expiry).toBe(Date.parse(old) + 90_000);
    const expired = capture(Date.parse(old) + 90_000);
    expect(expired.eligible.has('openai')).toBe(false);
    expect(expired.eligible.has('claude')).toBe(true);
  } finally { server.stop(true); }
}));

// Two failed probes restore the cached Codex seat. Only a consistent original clock may survive, and never renewed.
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
])('repeated failed probes restore %s without inventing time', (_, edit, kept) => withHome(async ({ dir, cli, put }) => {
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
    expect(s.pools.openai).toMatchObject(kept ? { degradedAccounts: 0, knownAccounts: 2, oldestCheckedAt: iso(NOW) }
      : { degradedAccounts: 1, knownAccounts: 1, oldestCheckedAt: iso(ms) });
    const entry = JSON.parse(fs.readFileSync(file, 'utf8')).accounts[X1];
    expect(entry).toEqual(kept ? { ...cache.accounts[X1] } : undefined);
  }
  // The original reading still ages out at its own clock; usable unrelated pools stay fresh.
  const late = await status(probe(NOW + 90_001), NOW + 90_001);
  expect(late.pools.claude).toMatchObject({ stale: false, oldestCheckedAt: iso(NOW + 90_001) });
  expect(late.pools.openai).toMatchObject(kept ? { stale: true, oldestCheckedAt: iso(NOW) }
    : { stale: false, degradedAccounts: 1, oldestCheckedAt: iso(NOW + 90_001) });
}));

test.each([
  ['a missing inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: undefined } })],
  ['a newer inner clock', (e) => ({ ...e, usageLimits: { ...e.usageLimits, checkedAt: new Date().toISOString() } })],
])('a status served from the fresh cache never restores %s', (_, edit) => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0 };
  const server = hubServer(state);
  try {
    const args = ['status', '--settings', hubSettings(put, server.port), '--json'];
    const first = (await cli(...args, '--no-cache')).json();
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

// Same-email Codex files share one identity. The cached seat is 120 s old; pacing keeps the first row per identity.
const codex = (index, email) => ({ id: index, auth_index: index, provider: 'codex', email });
test.each([
  ['fresh first, failed duplicate', [codex('x1', 'd@x.test'), codex('x2', 'd@x.test')], { duplicates: 1, knownAccounts: 1, stale: false }, true],
  ['failed first, fresh duplicate', [codex('x2', 'd@x.test'), codex('x1', 'd@x.test')], { duplicates: 1, knownAccounts: 1, stale: true }, false],
  ['distinct failed account', [codex('x1', 'a@x.test'), codex('x2', 'd@x.test')], { duplicates: 0, knownAccounts: 2, stale: true }, false],
])('status clock follows pacing for %s', (_, files, pool, eligible) => withHome(async ({ dir, cli, put }) => {
  const state = { calls: 0, files };
  const server = hubServer(state);
  try {
    const args = ['status', '--settings', hubSettings(put, server.port), '--no-cache', '--json'];
    expect((await cli(...args)).code).toBe(0);
    const file = `${dir}/.cache/axstack/quota.json`;
    const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
    const key = accountKey({ driver: 'codex', email: 'd@x.test' });
    const old = iso(Date.parse(cache.accounts[key].checkedAt) - 120_000);
    cache.accounts[key] = { ...cache.accounts[key], checkedAt: old, usageLimits: { ...cache.accounts[key].usageLimits, checkedAt: old } };
    fs.writeFileSync(file, JSON.stringify(cache));
    state.fail = ['x2'];
    const sentAt = Date.now();
    const status = (await cli(...args)).json();
    const capture = quotaCapture({ host: 'io', sentAt, receivedAt: Date.now(), status },
      { local: { host: 'io' }, routes: [{ binding: { lab: 'openai' } }] }, new Map([['io', {}]]), Date.now());
    expect(status.pools.openai).toMatchObject({ ...pool, oldestCheckedAt: eligible ? status.now : old });
    expect(capture.eligible.has('openai')).toBe(eligible);
    expect(capture.eligible.has('claude')).toBe(true);
    if (eligible) expect(capture.expiry).toBe(Date.parse(status.now) + 90_000);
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
  expect(JSON.parse(fs.readFileSync(file, 'utf8')).accounts[X1]).toBeUndefined();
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
    const refresh = cli('status', '--settings', path, '--no-cache', '--json');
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
      ['--mode', 'video'], ['--current', 'claude-opus-5-5'], ['--apply'], ['--dry-run'], ['--until', iso(NOW)]]) {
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
