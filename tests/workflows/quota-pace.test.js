import { expect, test } from 'bun:test';
import { normalizeWindow, paceAccount, pacePool, pacePools, rank } from '../../skills/axstack/scripts/quota-pace.js';
import { account, failed, liveIo, NOW, iso, scoped, session, uncorroborated, weekly } from './quota-fixtures.js';

const one = (windows, extra) => paceAccount(account('a', 'claudeAgent', windows, extra), NOW);

test('timed headroom is elapsed minus used; missing or invalid reset is untimed (remaining - 50)', () => {
  expect(one([weekly(20)]).headroom).toBeCloseTo(30);
  expect(one([weekly(20, null)]).headroom).toBeCloseTo(30); // (100 - 20) - 50
  expect(one([weekly(10, null)]).headroom).toBeCloseTo(40);
  const past = weekly(10); past.resetsAt = iso(NOW - 1000);
  const far = weekly(10); far.resetsAt = iso(NOW + 8 * 86400000);
  expect(one([past]).headroom).toBeCloseTo(40);
  expect(one([far]).headroom).toBeCloseTo(40);
  expect(one([weekly(10, 1)]).timed).toBe(true);
});

for (const bad of [-1, 101, Number.NaN, '20']) test(`malformed usedPercent ${bad} makes the account unavailable`, () => {
  expect(one([weekly(bad)]).unavailable).toBe(true);
});

test('applicable 5h session bottlenecks weekly headroom and remaining', () => {
  const a = one([weekly(20), session(80)]);
  expect(a.headroom).toBeCloseTo(-30);
  expect(a.remaining).toBeCloseTo(20);
  expect(a.sessionRemaining).toBeCloseTo(20);
});

test('viability: any applicable window at 99% or scoped Opus at 100% blocks the account', () => {
  expect(one([weekly(98.9)]).viable).toBe(true);
  expect(one([weekly(99)]).viable).toBe(false);
  expect(one([weekly(10), session(99)]).viable).toBe(false);
  expect(one([weekly(10), scoped('Opus', 100)]).viable).toBe(false);
  expect(one([weekly(10), scoped('Fable', 100)]).viable).toBe(true);
  expect(one([scoped('Fable', 10)]).unavailable).toBe(true); // scoped alone is not an aggregate week
});

test('live io: Claude 100%+42% seats pace on the viable seat; Codex 20%+16% seats are ok', () => {
  const pools = pacePools(liveIo(), { now: NOW });
  expect(pools.claude).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 1 });
  expect(pools.claude.remaining).toBeCloseTo(29);
  expect(pools.claude.headroom).toBeCloseTo(8);
  expect(pools.claude.fable).toMatchObject({ used: 34, autoOk: true, councilOk: true });
  expect(pools.openai).toMatchObject({ state: 'ok', knownAccounts: 2, viableAccounts: 2 });
  expect(pools.openai.headroom).toBeCloseTo(32);
  expect(pools.openai.remaining).toBeCloseTo(82);
  expect(pools.google).toMatchObject({ state: 'unknown', headroom: 0, remaining: null, knownAccounts: 0 });
});

test('duplicate identities are counted once and never hold', () => {
  const dup = account('other-id', 'claudeAgent', [weekly(0)], { email: 'seat2@example.test' });
  const pool = pacePools([...liveIo(), dup], { now: NOW }).claude;
  expect(pool.knownAccounts).toBe(2);
  expect(pool.duplicates).toBe(1);
});

test('a failed probe beside a healthy seat is partial; all failed is unknown', () => {
  const partial = pacePool('openai', [failed('x1', 'codex'), account('x2', 'codex', [weekly(16)])], { now: NOW });
  expect(partial).toMatchObject({ state: 'ok', partial: true, degradedAccounts: 1, knownAccounts: 1 });
  expect(partial.headroom).toBeCloseTo(34);
  const none = pacePool('openai', [failed('x1', 'codex'), failed('x2', 'codex')], { now: NOW });
  expect(none).toMatchObject({ state: 'unknown', headroom: 0, remaining: null, degradedAccounts: 2 });
});

for (const [name, windows, state] of [
  ['all seats blocked', [[weekly(99.5)], [weekly(100)]], 'exhausted'],
  ['5h nearly spent', [[weekly(10), session(95)]], 'throttled'],
  ['low remaining behind pace', [[weekly(95)]], 'reserve'],
  ['low remaining near reset is used, not reserved', [[weekly(95, 1)]], 'ok'],
  ['behind pace', [[weekly(70)]], 'behind'],
  ['on pace', [[weekly(50)]], 'ok'],
]) test(`pool state: ${name} -> ${state}`, () => {
  const accounts = windows.map((w, i) => account(`a${i}`, 'claudeAgent', w));
  expect(pacePool('claude', accounts, { now: NOW }).state).toBe(state);
});

test('manual hold exhausts until it expires; stale telemetry costs five points', () => {
  const accounts = [account('a', 'codex', [weekly(20)])];
  expect(pacePool('openai', accounts, { now: NOW, holdUntil: iso(NOW + 60000) }).state).toBe('exhausted');
  expect(pacePool('openai', accounts, { now: NOW, holdUntil: iso(NOW - 1) }).state).toBe('ok');
  const stale = pacePool('openai', [{ ...accounts[0], stale: true }], { now: NOW });
  expect(stale.headroom).toBeCloseTo(25);
  expect(stale.stale).toBe(true);
});

for (const [used, auto, council] of [[69, true, true], [70, false, true], [94, false, true], [95, false, false]]) {
  test(`Fable gate at ${used}% of its cap with half the week elapsed`, () => {
    const pool = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), scoped('Fable', used)])], { now: NOW });
    expect(pool.fable).toMatchObject({ used, autoOk: auto, councilOk: council });
  });
}

test('Fable gate caps at 80% late in the week and needs 20% pool remaining', () => {
  const late = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), scoped('Fable', 79, 1)])], { now: NOW });
  expect(late.fable.autoOk).toBe(true);
  const capped = pacePool('claude', [account('a', 'claudeAgent', [weekly(10), scoped('Fable', 80, 1)])], { now: NOW });
  expect(capped.fable.autoOk).toBe(false);
  const low = pacePool('claude', [account('a', 'claudeAgent', [weekly(85, 1), scoped('Fable', 5)])], { now: NOW });
  expect(low.fable.autoOk).toBe(false);
  const none = pacePool('claude', [account('a', 'claudeAgent', [weekly(10)])], { now: NOW });
  expect(none.fable).toMatchObject({ used: null, autoOk: false, councilOk: true });
});

const p = (lab, headroom, remaining) => ({ lab, headroom, remaining });
test('rank prefers headroom; within 3 points larger weight x remaining wins', () => {
  expect(rank([p('google', 10, 90), p('openai', 20, 10)]).map((x) => x.lab)).toEqual(['openai', 'google']);
  expect(rank([p('openai', 12, 90), p('claude', 10, 50)]).map((x) => x.lab)).toEqual(['claude', 'openai']);
  expect(rank([p('google', 0, null), p('openai', 2, 80)]).map((x) => x.lab)).toEqual(['openai', 'google']);
});

test('rank is transitive: only the band within 3 of the top headroom competes on weight x remaining', () => {
  const three = [p('google', 10, 95), p('openai', 12, 80), p('claude', 14, 25)];
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    expect(rank(order.map((i) => three[i])).map((x) => x.lab)).toEqual(['openai', 'claude', 'google']);
  }
  expect(rank(three, 'claude')[0].lab).toBe('claude');
  expect(rank([p('google', 5, 50), p('openai', 5, 50)], 'openai')[0].lab).toBe('openai');
  // Exact equality falls back to fixed lab order, so that the pick never depends on input order.
  expect(rank([p('google', 5, 50), p('openai', 5, 50 * 0.21 / 0.21)]).map((x) => x.lab))
    .toEqual(rank([p('openai', 5, 50), p('google', 5, 50)]).map((x) => x.lab));
});

for (const [name, windows] of [['null', [weekly(20), null]], ['string', [weekly(20), 'seven_day']],
  ['array', [weekly(20), []]], ['only null', [null]]]) test(`a ${name} window degrades the account instead of crashing`, () => {
  expect(one(windows).unavailable).toBe(true);
  const pool = pacePool('claude', [account('a', 'claudeAgent', windows), account('b', 'claudeAgent', [weekly(10)])], { now: NOW });
  expect(pool).toMatchObject({ knownAccounts: 1, degradedAccounts: 1 });
});

test('a hub seat with no 5h window needs verified weekly-only corroboration', () => {
  for (const driver of ['claudeAgent', 'codex']) {
    expect(paceAccount(uncorroborated('a', driver, [weekly(20)]), NOW).unavailable).toBe(true);
    expect(paceAccount(account('a', driver, [weekly(20)]), NOW).unavailable).toBeUndefined();
    const wrong = account('a', driver, [weekly(20)]);
    wrong.usageLimits.notApplicable = { session: 'plan says weekly' };
    expect(paceAccount(wrong, NOW).unavailable).toBe(true);
  }
  const swapped = account('a', 'codex', [weekly(20)]);
  swapped.usageLimits.notApplicable = { session: 'verified Claude weekly-only response' };
  expect(paceAccount(swapped, NOW).unavailable).toBe(true);
  expect(paceAccount(uncorroborated('a', 'claudeAgent', [weekly(20), session(10)]), NOW).unavailable).toBeUndefined();
  expect(paceAccount(uncorroborated('g', 'antigravity', [weekly(20)]), NOW).unavailable).toBeUndefined();
  const pool = pacePool('claude', [uncorroborated('a', 'claudeAgent', [weekly(0)]), account('b', 'claudeAgent', [weekly(40)])], { now: NOW });
  expect(pool).toMatchObject({ knownAccounts: 1, viableAccounts: 1, degradedAccounts: 1 });
  expect(pool.headroom).toBeCloseTo(10);
});

test('duplicate identities keep the first reading', () => {
  const first = account('a', 'codex', [weekly(10)], { workspaceId: 'w' });
  const second = account('b', 'codex', [weekly(90)], { workspaceId: 'w' });
  expect(pacePool('openai', [first, second], { now: NOW }).remaining).toBeCloseTo(90);
  expect(pacePool('openai', [second, first], { now: NOW }).remaining).toBeCloseTo(10);
});

test('normalized windows keep only fixed id and label tokens', () => {
  const raw = { id: 'seven_day_fable_5_2', kind: 'weekly', label: 'Weekly · secret-label', usedPercent: 5,
    resetsAt: iso(NOW + 1000), windowDurationMins: 10080, token: 'tok' };
  expect(normalizeWindow(raw)).toEqual({ id: 'seven_day_fable', kind: 'weekly', label: 'seven_day_fable', usedPercent: 5,
    resetsAt: iso(NOW + 1000), windowDurationMins: 10080 });
  expect(normalizeWindow({ ...raw, id: 'seven_day_secret', label: 'x' }).id).toBe('seven_day_other');
  expect(normalizeWindow({ ...raw, id: 'seven_day_opus', label: 'x' }).id).toBe('seven_day_opus');
  expect(normalizeWindow({ ...raw, id: 'upstream-secret', kind: 'weekly' })).toMatchObject({ id: 'weekly', label: 'weekly' });
  expect(normalizeWindow({ ...raw, id: 'x', kind: 'upstream-kind' })).toMatchObject({ id: 'other', kind: 'other' });
  for (const id of ['five_hour', 'seven_day', 'primary', 'secondary', 'gemini_weekly']) expect(normalizeWindow({ ...raw, id }).id).toBe(id);
  expect(normalizeWindow({ ...raw, resetsAt: 'secret' }).resetsAt).toBeUndefined();
  expect(normalizeWindow(null)).toBeNull();
});

test('a malformed scoped Opus window makes the account unavailable rather than viable', () => {
  const { usedPercent, ...noUsage } = scoped('Opus', 0);
  expect(usedPercent).toBe(0);
  for (const bad of [noUsage, { ...scoped('Opus', 0), usedPercent: null }, { ...scoped('Opus', 0), usedPercent: 101 },
    { ...scoped('Opus', 0), windowDurationMins: 0 }]) {
    expect(one([weekly(10), bad]).unavailable).toBe(true);
  }
  expect(one([weekly(10), scoped('Opus', 50)]).viable).toBe(true);
});
