import { expect, test } from 'bun:test';
import { readHub } from '../../skills/axstack/scripts/hub-usage.js';
import { pacePools } from '../../skills/axstack/scripts/quota-pace.js';
import { gather } from '../../skills/axstack/scripts/quota-sources.js';
import { fixture, now } from './default-routing-fixtures.js';

const reset = new Date(now + 84 * 3600000).toISOString();
const weeklyOnly = (used = 20) => ({ five_hour: null,
  seven_day: { utilization: used, resets_at: reset },
  limits: [{ kind: 'weekly_all', group: 'weekly', is_active: true, percent: used, resets_at: reset, scope: null },
    { kind: 'weekly_scoped', group: 'weekly', is_active: false, percent: 25, resets_at: reset,
      scope: { model: { display_name: 'Fable' }, surface: null } }],
});
const ordinary = () => ({ ...weeklyOnly(60),
  five_hour: { utilization: 40, resets_at: new Date(now + 150 * 60000).toISOString() },
});

async function integrated(payloads, status = 200) {
  const f = fixture();
  const server = Bun.serve({ port: 0, hostname: '127.0.0.1', async fetch(req) {
    if (new URL(req.url).pathname.endsWith('auth-files')) return Response.json({
      files: payloads.map((_, i) => ({ id: `claude-${i}`, auth_index: String(i), provider: 'claude' })),
    });
    const request = await req.json();
    return Response.json({ status_code: status, body: JSON.stringify(payloads[Number(request.auth_index)]) });
  } });
  try {
    const snapshots = await readHub({ usageLimitSources: { hub: { enabled: true, kind: 'cliproxy',
      url: `http://127.0.0.1:${server.port}`, managementKey: 'fixture' } } }, now);
    f.usage[0].accounts = [...snapshots[0].accounts, f.usage[0].accounts[1]];
    return f;
  } finally { server.stop(true); }
}
const paced = (f) => pacePools(
  f.usage[0].accounts.map((a) => ({ attempt: { at: new Date(f.now).toISOString(), ok: !a.usageLimits?.unavailable }, ...a })),
  { now: f.now },
);

for (const allWeekly of [false, true]) test(`corroborated Claude weekly-only integrates with ${allWeekly ? 'weekly-only' : 'ordinary'} accounts`, async () => {
  const f = await integrated([weeklyOnly(), allWeekly ? weeklyOnly(60) : ordinary()]);
  const before = JSON.stringify(f);
  const p = paced(f);
  const u = f.usage[0].accounts[0].usageLimits;
  expect(u.notApplicable).toEqual({ session: 'verified Claude weekly-only response' });
  expect(u.windows.map((w) => [w.id, w.usedPercent, w.resetsAt])).toEqual([
    ['seven_day', 20, reset], ['seven_day_fable', 25, reset],
  ]);
  expect(p.claude).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 2,
    sessionRemaining: allWeekly ? null : 60 });
  expect(p.claude.remaining).toBeCloseTo(60);
  expect(p.claude.quotaPressure).toBeCloseTo(1.2);
  expect(p.claude.fable.used).toBe(25);
  expect(f.usage[0].accounts.map((a) => a.id)).toEqual(['claude-0', 'claude-1', 'b']);
  expect(JSON.stringify(f)).toBe(before);
});

const corruptions = [
  ['omitted session', (u) => { delete u.five_hour; }],
  ['false session', (u) => { u.five_hour = false; }],
  ['zero session', (u) => { u.five_hour = 0; }],
  ['malformed session', (u) => { u.five_hour = { utilization: null }; }],
  ['null alone', (u) => { delete u.limits; }],
  ['plan label without corroboration', (u) => { delete u.limits; u.plan = 'Ultra'; }],
  ['null limits', (u) => { u.limits = null; }],
  ['object limits', (u) => { u.limits = {}; }],
  ['empty limits', (u) => { u.limits = []; }],
  ['null row', (u) => { u.limits.push(null); }],
  ['missing weekly corroboration', (u) => { u.limits.shift(); }],
  ['duplicate weekly corroboration', (u) => { u.limits.push({ ...u.limits[0] }); }],
  ['inactive weekly corroboration', (u) => { u.limits[0].is_active = false; }],
  ['missing active flag', (u) => { delete u.limits[0].is_active; }],
  ['contradictory weekly group', (u) => { u.limits[0].group = 'session'; }],
  ['contradictory weekly usage', (u) => { u.limits[0].percent++; }],
  ['contradictory weekly reset', (u) => { u.limits[0].resets_at = new Date(now + 1000).toISOString(); }],
  ['scoped aggregate', (u) => { u.limits[0].scope = { model: { display_name: 'Opus' } }; }],
  ['inactive session row', (u) => { u.limits.push({ kind: 'session', group: 'session', is_active: false, percent: 4 }); }],
  ['active session row', (u) => { u.limits.push({ kind: 'session', group: 'session', is_active: true, percent: 4 }); }],
  ['unknown inactive limit', (u) => { u.limits.push({ ...u.limits[1], kind: 'future_limit' }); }],
  ['missing weekly', (u) => { delete u.seven_day; }],
  ['null weekly', (u) => { u.seven_day = null; }],
  ['string usage', (u) => { u.seven_day.utilization = '20'; u.limits[0].percent = '20'; }],
  ['negative usage', (u) => { u.seven_day.utilization = -1; u.limits[0].percent = -1; }],
  ['excess usage', (u) => { u.seven_day.utilization = 101; u.limits[0].percent = 101; }],
  ['malformed reset', (u) => { u.seven_day.resets_at = u.limits[0].resets_at = 'bad'; }],
  ['null reset', (u) => { u.seven_day.resets_at = u.limits[0].resets_at = null; }],
  ['missing reset', (u) => { delete u.seven_day.resets_at; delete u.limits[0].resets_at; }],
  ['expired reset', (u) => { u.seven_day.resets_at = u.limits[0].resets_at = new Date(now).toISOString(); }],
  ['distant reset', (u) => { u.seven_day.resets_at = u.limits[0].resets_at = new Date(now + 604800001).toISOString(); }],
  ['malformed scoped percent', (u) => { u.limits[1].percent = '0'; }],
  ['missing scoped active flag', (u) => { delete u.limits[1].is_active; }],
  ['malformed scoped reset', (u) => { u.limits[1].resets_at = 'bad'; }],
  ['missing scoped model', (u) => { u.limits[1].scope = null; }],
  ['unknown scoped surface', (u) => { u.limits[1].scope.surface = { display_name: 'Other' }; }],
  ['provider error', (u) => { u.error = 'refused'; }],
  ['provider errors', (u) => { u.errors = ['refused']; }],
  ['empty error field', (u) => { u.error = ''; }],
  ['uncorroborated flat scope', (u) => { u.seven_day_opus = { utilization: 100, resets_at: reset }; }],
];
for (const [name, corrupt] of corruptions) test(`uncorroborated Claude weekly-only never claims n/a: ${name}`, async () => {
  const payload = weeklyOnly(); corrupt(payload);
  const f = await integrated([ordinary(), payload]);
  expect(f.usage[0].accounts.map((a) => a.id)).toEqual(['claude-0', 'claude-1', 'b']);
  expect(f.usage[0].accounts[1].usageLimits.notApplicable).toBeUndefined();
  // The healthy seat still paces the pool; the corrupted seat never counts as capacity.
  const p = paced(f);
  expect(p.claude).toMatchObject({ knownAccounts: 1, degradedAccounts: 1, viableAccounts: 1 });
  expect(p.claude.remaining).toBeCloseTo(40);
  expect(p.claude.state).not.toBe('unknown');
});

test('a present session remains applicable even when its limits row is inactive', async () => {
  const payload = ordinary();
  payload.five_hour.utilization = 4;
  payload.limits.push({ kind: 'session', group: 'session', is_active: false, percent: 4,
    resets_at: payload.five_hour.resets_at, scope: null });
  const f = await integrated([weeklyOnly(), payload]);
  expect(f.usage[0].accounts[1].usageLimits.notApplicable).toBeUndefined();
  expect(paced(f).claude.sessionRemaining).toBe(96);
});

for (const field of ['accountCheckedAt', 'unavailable']) test(`weekly-only never bypasses ${field}`, async () => {
  const f = await integrated([weeklyOnly(), ordinary()]);
  const u = f.usage[0].accounts[0].usageLimits;
  if (field === 'accountCheckedAt') u.checkedAt = new Date(now - 6 * 3600000 - 1).toISOString();
  else u.unavailable = { reason: 'probeFailed' };
  const g = await gather({ usage: f.usage, now });
  expect(g.pools.claude).toMatchObject({ knownAccounts: 1, degradedAccounts: 1, partial: true });
});

test('provider HTTP failure retains a failed account and leaves the pool unknown', async () => {
  const f = await integrated([weeklyOnly()], 500);
  expect(f.usage[0].accounts.map((a) => a.id)).toEqual(['claude-0', 'b']);
  expect(f.usage[0].accounts[0].usageLimits.unavailable?.reason).toBe('probeFailed');
  expect(paced(f).claude).toMatchObject({ state: 'unknown', degradedAccounts: 1 });
});

test('weekly exhaustion excludes non-viable seats from viable mean without creating session capacity', async () => {
  const f = await integrated([weeklyOnly(100), weeklyOnly(20)]);
  let p = paced(f);
  expect(p.claude).toMatchObject({ sessionRemaining: null, viableAccounts: 1, state: 'ok' });
  expect(p.claude.remaining).toBeCloseTo(80);
  f.usage[0].accounts[1].usageLimits.windows[0].usedPercent = 100;
  p = paced(f);
  expect(p.claude).toMatchObject({ remaining: null, quotaPressure: null, viableAccounts: 0, state: 'exhausted' });
});

test('inactive scoped Opus weekly capacity still constrains weekly-only eligibility', async () => {
  const payload = weeklyOnly();
  payload.limits[1].scope.model.display_name = 'Opus'; payload.limits[1].percent = 100;
  const f = await integrated([payload]);
  expect(paced(f).claude).toMatchObject({ viableAccounts: 0, state: 'exhausted' });
});

for (const remaining of [29.99, 30]) test(`weekly-only Claude remaining uses its real weekly ${remaining}%`, async () => {
  const f = await integrated([weeklyOnly(100 - remaining)]);
  expect(paced(f).claude.remaining).toBeCloseTo(remaining);
});

test('an uncorroborated missing-session seat alone leaves the pool unknown, never healthy', async () => {
  const payload = weeklyOnly(0); delete payload.limits;
  const f = await integrated([payload]);
  expect(f.usage[0].accounts[0].usageLimits.windows.map((w) => w.id)).toEqual(['seven_day']);
  expect(paced(f).claude).toMatchObject({ state: 'unknown', knownAccounts: 0, viableAccounts: 0, degradedAccounts: 1 });
});
