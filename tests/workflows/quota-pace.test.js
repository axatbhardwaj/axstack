import { expect, test } from 'bun:test';
import { paceAccount, pacePool, pacePools, rank } from '../../skills/axstack/scripts/quota-pace.js';
import { account, failed, liveIo, NOW, iso, scoped, session, weekly } from './quota-fixtures.js';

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

test('rank prefers headroom; within 3 points larger weight x remaining wins', () => {
  const p = (lab, headroom, remaining) => ({ lab, headroom, remaining });
  expect(rank([p('google', 10, 90), p('openai', 20, 10)]).map((x) => x.lab)).toEqual(['openai', 'google']);
  expect(rank([p('openai', 12, 90), p('claude', 10, 50)]).map((x) => x.lab)).toEqual(['claude', 'openai']);
  expect(rank([p('google', 0, null), p('openai', 2, 80)]).map((x) => x.lab)).toEqual(['openai', 'google']);
});
