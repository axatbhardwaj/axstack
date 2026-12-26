import { expect, test } from 'bun:test';
import { readHub } from '../../skills/axstack/scripts/hub-usage.js';
import { pacePool } from '../../skills/axstack/scripts/quota-pace.js';
import { gather } from '../../skills/axstack/scripts/quota-sources.js';
import { fixture, now } from './default-routing-fixtures.js';

const pool = (f, i, lab) => pacePool(lab, [{ attempt: { at: new Date(now).toISOString(), ok: true }, ...f.usage[0].accounts[i] }], { now });

for (const account of [0, 1]) for (const window of [0, 1]) for (const reset of [null, undefined]) {
  test(`known usage with unknown reset is untimed, not unused: account ${account}, window ${window}, ${reset}`, () => {
    const f = fixture(); const ws = f.usage[0].accounts[account].usageLimits.windows;
    ws.forEach((w) => { w.usedPercent = 40; });
    ws[window].resetsAt = reset;
    const before = JSON.stringify(f.usage);
    const p = pool(f, account, account ? 'openai' : 'claude');
    expect(p.state).not.toBe('unknown');
    expect(p.remaining).toBeCloseTo(60);
    // Untimed allowance (100 - 40) / 50 = 1.20x equals the mid-window pace of the timed window here.
    expect(p.quotaPressure).toBeCloseTo(1.2);
    expect(JSON.stringify(f.usage)).toBe(before);
  });
}

test('unknown reset at 100% used still exhausts the account', () => {
  const f = fixture();
  f.usage[0].accounts[1].usageLimits.windows.forEach((w) => { w.usedPercent = 100; w.resetsAt = null; });
  expect(pool(f, 1, 'openai').state).toBe('exhausted');
});

for (const reset of [null, undefined]) for (const used of [0, 40, 100]) test(`unknown scoped Opus reset ${reset} keeps ${used}% usage`, () => {
  const f = fixture();
  f.usage[0].accounts[0].usageLimits.windows.push({ id: 'seven_day_opus', kind: 'weekly', label: 'Weekly · Opus',
    usedPercent: used, resetsAt: reset, windowDurationMins: 10080 });
  expect(pool(f, 0, 'claude').viableAccounts).toBe(used === 100 ? 0 : 1);
});

for (const bad of [false, 0, '', 'bad-date', new Date(now).toISOString(), new Date(now + 18000001).toISOString()]) {
  test(`malformed or expired reset counts usage as untimed: ${bad}`, () => {
    const f = fixture(); f.usage[0].accounts[0].usageLimits.windows[0].resetsAt = bad;
    const p = pool(f, 0, 'claude');
    expect(p.state).not.toBe('unknown');
    expect(p.remaining).toBeCloseTo(30);
  });
}

test('telemetry older than six hours is unknown even with unknown resets', async () => {
  const f = fixture(); const u = f.usage[0].accounts[0].usageLimits;
  u.windows.forEach((w) => { w.resetsAt = null; }); u.checkedAt = new Date(now - 6 * 3600000 - 1).toISOString();
  const g = await gather({ usage: f.usage, now });
  expect(g.pools.claude.state).toBe('unknown');
  expect(g.pools.openai.state).not.toBe('unknown');
});

test('hub rejects a malformed non-null Codex reset instead of silently dropping it', async () => {
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
    return Response.json(new URL(req.url).pathname.endsWith('auth-files')
      ? { files: [{ id: 'a', auth_index: 'a', provider: 'codex' }] }
      : { status_code: 200, body: JSON.stringify({ rate_limit: { primary_window: {
        used_percent: 0, limit_window_seconds: 604800, reset_at: 'bad-date',
      } } }) });
  } });
  try {
    const r = await readHub({ usageLimitSources: { hub: { enabled: true, kind: 'cliproxy',
      url: `http://127.0.0.1:${server.port}`, managementKey: 'fixture' } } }, now);
    expect(r[0].accounts[0].usageLimits.unavailable?.reason).toBe('probeFailed');
  } finally { server.stop(true); }
});

for (const provider of ['claude', 'codex']) test(`hub normalizes ${provider} unknown resets without a timestamp`, async () => {
  const usage = provider === 'claude' ? {
    five_hour: { utilization: 0, resets_at: null }, seven_day: { utilization: 20, resets_at: null },
    limits: [{ kind: 'weekly_scoped', percent: 60, resets_at: null, scope: { model: { display_name: 'Opus' } } }],
  } : { rate_limit: {
    primary_window: { used_percent: 40, limit_window_seconds: 18000 },
    secondary_window: { used_percent: 76, limit_window_seconds: 604800, reset_at: null },
  } };
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
    return Response.json(new URL(req.url).pathname.endsWith('auth-files')
      ? { files: [{ id: 'a', auth_index: 'a', provider }] }
      : { status_code: 200, body: JSON.stringify(usage) });
  } });
  try {
    const r = await readHub({ usageLimitSources: { hub: { enabled: true, kind: 'cliproxy',
      url: `http://127.0.0.1:${server.port}`, managementKey: 'fixture' } } }, now);
    const u = r[0].accounts[0].usageLimits;
    expect(u.unavailable).toBeUndefined();
    expect(u.windows.map((w) => w.usedPercent)).toEqual(provider === 'claude' ? [0, 20, 60] : [40, 76]);
    expect(u.windows.every((w) => !Object.hasOwn(w, 'resetsAt'))).toBe(true);
  } finally { server.stop(true); }
});
