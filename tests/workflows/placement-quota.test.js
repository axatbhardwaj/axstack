import { expect, test } from 'bun:test';
import * as placementCapacity from '../../skills/axstack/scripts/placement-capacity.js';

const { quotaCapture } = placementCapacity;

const NOW = Date.parse('2026-12-20T01:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const route = (lab) => ({ binding: { lab } });
const LOCAL = { local: { host: 'io' }, routes: [route('openai')] };
const GOOGLE_LOCAL = { local: { host: 'io' }, routes: [route('google')] };
const INVENTORY = new Map([['io', {}], ['iobook', {}]]);

// One live `axstack quota status --no-cache --json` capture whose OpenAI pool has the given reading clock.
function capture(oldestCheckedAt, statusAt = NOW - 54) {
  const pool = { lab: 'openai', driver: 'codex', knownAccounts: 2, viableAccounts: 2, degradedAccounts: 0,
    partial: false, duplicates: 0, hold: null, stale: false, historicalBlock: false,
    quotaPressure: 1.42, remaining: 94, sessionRemaining: null,
    forecast: 19.74, fable: null, state: 'ok', degraded: false };
  if (oldestCheckedAt !== undefined) pool.oldestCheckedAt = oldestCheckedAt;
  return { host: 'io', sentAt: statusAt - 1, receivedAt: statusAt + 9,
    status: { action: 'status', now: iso(statusAt), source: 'hub', sources: { hub: 'live', agy: 'unavailable' },
      pools: { openai: pool }, holds: {} } };
}

function googleCapture(oldestCheckedAt, statusAt = NOW - 54) {
  const pool = { lab: 'google', driver: 'antigravity', knownAccounts: 1, viableAccounts: 1, degradedAccounts: 0,
    partial: false, duplicates: 0, hold: null, stale: false, historicalBlock: false,
    quotaPressure: 4.63, remaining: 68.2, sessionRemaining: 84.5,
    forecast: 14.32, fable: null, state: 'ok', degraded: false };
  if (oldestCheckedAt !== undefined) pool.oldestCheckedAt = oldestCheckedAt;
  return { host: 'io', sentAt: statusAt - 1, receivedAt: statusAt,
    status: { action: 'status', now: iso(statusAt), source: 'agy', sources: { hub: 'unavailable', agy: 't3-cache' },
      pools: { google: pool }, holds: {} } };
}

const openai = (quota, now = NOW) => quotaCapture(quota, LOCAL, INVENTORY, now)?.eligible.get('openai');
const google = (quota, now = NOW) => quotaCapture(quota, GOOGLE_LOCAL, INVENTORY, now)?.eligible.get('google');

test('exports 90s hub and 390s google quota freshness limits', () => {
  expect(placementCapacity.QUOTA_MAX_AGE_MS).toBe(90_000);
  expect(placementCapacity.AGY_QUOTA_MAX_AGE_MS).toBe(390_000);
});

test('a live reading taken with the status keeps the existing 90-second window and emits quotaPressure', () => {
  const entry = openai(capture(iso(NOW - 54)));
  expect(entry).toEqual({ age: 54, quotaPressure: { poolId: 'openai', multiplier: 1.42, remainingPct: 94 } });
  expect(Object.hasOwn(entry, 'headroom')).toBe(false);
  expect(quotaCapture(capture(iso(NOW - 54)), LOCAL, INVENTORY, NOW).expiry).toBe(NOW - 54 + 90_000);
});

test('an older filled reading clamps age and expiry to its own clock', () => {
  const quota = capture(iso(NOW - 80_000));
  expect(openai(quota)).toMatchObject({ age: 80_000 });
  expect(quotaCapture(quota, LOCAL, INVENTORY, NOW).expiry).toBe(NOW + 10_000);
  expect(openai(quota, NOW + 9_999)).toMatchObject({ age: 89_999 });
  expect(openai(quota, NOW + 10_000)).toBeUndefined();
});

// Regression: an older in-window Claude reading made a fresh OpenAI recheck look older than its guard.
test('another lab reading never moves the capture time or vetoes the route expiry', () => {
  const quota = capture(iso(NOW - 54));
  quota.status.pools.claude = { ...quota.status.pools.openai, lab: 'claude', driver: 'claudeAgent',
    oldestCheckedAt: iso(NOW - 5_000) };
  quota.status.sources.agy = 't3-cache';
  quota.status.pools.google = { ...googleCapture(iso(NOW - 380_000)).status.pools.google };
  const fresh = quotaCapture(quota, LOCAL, INVENTORY, NOW);
  expect(fresh.eligible.get('claude')).toMatchObject({ age: 5_000 });
  expect(fresh.eligible.get('google')).toMatchObject({ age: 380_000 });
  expect(fresh).toMatchObject({ oldest: NOW - 54, expiry: NOW - 54 + 90_000 });
  const claude = quotaCapture(quota, { ...LOCAL, routes: [route('claude')] }, INVENTORY, NOW);
  expect(claude).toMatchObject({ oldest: NOW - 54, expiry: NOW + 85_000 });
  const gOnly = quotaCapture(quota, GOOGLE_LOCAL, INVENTORY, NOW);
  expect(gOnly).toMatchObject({ oldest: NOW - 54, expiry: NOW + 10_001 });
  const both = quotaCapture(quota, { ...LOCAL, routes: [route('openai'), route('claude')] }, INVENTORY, NOW);
  expect(both.expiry).toBe(NOW + 85_000);
  const withGoogle = quotaCapture(quota, { ...LOCAL, routes: [route('openai'), route('google')] }, INVENTORY, NOW);
  expect(withGoogle.expiry).toBe(NOW + 10_001);
});

test.each([
  ['an older installation without the field', undefined],
  ['an unproven reading clock', null],
  ['a non-canonical time', '2026-12-20T00:59:59Z'],
  ['a reading after the status clock', iso(NOW - 53)],
  ['an identity in place of a time', { account: 'seat@example.test' }],
  ['a reading already 90 seconds old', iso(NOW - 90_000)],
])('excludes %s', (_, value) => {
  expect(openai(capture(value))).toBeUndefined();
});

test.each([
  ['legacy headroom-only pool', (q) => {
    delete q.status.pools.openai.quotaPressure;
    q.status.pools.openai.headroom = 10;
  }],
  ['pool with legacy headroom alongside quotaPressure', (q) => {
    q.status.pools.openai.headroom = 10;
  }],
  ['negative quotaPressure', (q) => { q.status.pools.openai.quotaPressure = -0.01; }],
  ['quotaPressure above 10', (q) => { q.status.pools.openai.quotaPressure = 10.01; }],
  ['non-finite quotaPressure', (q) => { q.status.pools.openai.quotaPressure = Number.NaN; }],
  ['null quotaPressure', (q) => { q.status.pools.openai.quotaPressure = null; }],
  ['historicalBlock true', (q) => { q.status.pools.openai.historicalBlock = true; }],
  ['zero remaining', (q) => { q.status.pools.openai.remaining = 0; }],
])('rejects %s', (_, mutate) => {
  const quota = capture(iso(NOW - 54));
  mutate(quota);
  expect(openai(quota)).toBeUndefined();
});

test('local google t3-cache capture passes through 390000ms inclusive and rejects 390001ms or bad state', () => {
  const fresh = googleCapture(iso(NOW), NOW);
  expect(google(fresh, NOW)).toEqual({
    age: 0, quotaPressure: { poolId: 'google', multiplier: 4.63, remainingPct: 68.2 },
  });
  expect(quotaCapture(fresh, GOOGLE_LOCAL, INVENTORY, NOW).expiry).toBe(NOW + 90_000);

  const mid = googleCapture(iso(NOW - 240_000), NOW - 54);
  expect(google(mid, NOW)).toMatchObject({ age: 240_000 });
  expect(quotaCapture(mid, GOOGLE_LOCAL, INVENTORY, NOW).expiry).toBe(NOW - 54 + 90_000);

  const exact = googleCapture(iso(NOW - 390_000), NOW);
  expect(google(exact, NOW)).toMatchObject({ age: 390_000 });
  expect(quotaCapture(exact, GOOGLE_LOCAL, INVENTORY, NOW).expiry).toBe(NOW + 1);
  expect(google(exact, NOW + 1)).toBeUndefined();

  const expired = googleCapture(iso(NOW - 390_001), NOW);
  expect(google(expired, NOW)).toBeUndefined();

  const future = googleCapture(iso(NOW + 1), NOW);
  expect(google(future, NOW)).toBeUndefined();

  for (const mutate of [
    (q) => { q.status.sources.agy = 'live'; },
    (q) => { q.status.sources.agy = 'cache'; },
    (q) => { q.status.sources.agy = 'unavailable'; },
    (q) => { q.status.source = 'cache'; },
    (q) => { q.status.source = 'usage-file'; },
    (q) => { q.status.agyError = 'antigravity usage unavailable'; },
    (q) => { q.status.pools.google.stale = true; },
    (q) => { q.status.pools.google.partial = true; },
    (q) => { q.status.pools.google.degraded = true; },
    (q) => { q.status.pools.google.degradedAccounts = 1; },
    (q) => { q.status.pools.google.remaining = 0; },
    (q) => { q.status.pools.google.quotaPressure = 10.1; },
    (q) => { delete q.status.pools.google.quotaPressure; q.status.pools.google.headroom = 50; },
  ]) {
    const q = googleCapture(iso(NOW - 10_000));
    mutate(q);
    expect(google(q, NOW)).toBeUndefined();
  }
});

test('a peer reading outside the bounded clock brackets is unprovable for hub pools', () => {
  const peer = () => ({ ...capture(iso(NOW + 19_946), NOW + 19_946), host: 'iobook',
    sentAt: NOW - 60, receivedAt: NOW - 40,
    clockBrackets: [{ sentAt: NOW - 60, receivedAt: NOW - 60, peerAt: NOW + 19_940 },
      { sentAt: NOW - 40, receivedAt: NOW - 40, peerAt: NOW + 19_960 }] });
  const inside = peer();
  inside.status.pools.openai.oldestCheckedAt = iso(NOW + 19_946);
  expect(openai(inside)).toMatchObject({ age: 54 });
  const outside = peer();
  outside.status.pools.openai.oldestCheckedAt = iso(NOW + 19_900);
  expect(openai(outside)).toBeUndefined();
});

test('peer google capture brackets status.now and validates pre-bracket checkedAt through 390000ms', () => {
  const peer = (checkedAtMs, statusAtMs = NOW + 19_946) => ({
    ...googleCapture(iso(checkedAtMs), statusAtMs),
    host: 'iobook',
    sentAt: NOW - 60,
    receivedAt: NOW - 40,
    clockBrackets: [
      { sentAt: NOW - 60, receivedAt: NOW - 60, peerAt: NOW + 19_940 },
      { sentAt: NOW - 40, receivedAt: NOW - 40, peerAt: NOW + 19_960 },
    ],
  });

  // checkedAt is 380s before status.now (well before clock.from), clock offset is -20_000ms.
  const preBracket = peer(NOW + 19_946 - 380_000);
  const res = quotaCapture(preBracket, GOOGLE_LOCAL, INVENTORY, NOW);
  expect(res.eligible.get('google')).toMatchObject({ age: 380_054 });
  expect(res.expiry).toBe(NOW - 380_054 + 390_001);
  // Inclusive 390_000ms passes; 390_001ms rejects.
  expect(google(preBracket, NOW + 9_946)).toMatchObject({ age: 390_000 });
  expect(google(preBracket, NOW + 9_947)).toBeUndefined();

  // observedAt - checkedAt > 390_000 rejects even if now is close.
  expect(google(peer(NOW + 19_946 - 390_001), NOW)).toBeUndefined();
  // checkedAt > observedAt rejects.
  expect(google(peer(NOW + 19_947), NOW)).toBeUndefined();
  // status.now outside [clock.from, clock.through] still rejects the whole capture.
  expect(quotaCapture(peer(NOW + 19_900, NOW + 19_900), GOOGLE_LOCAL, INVENTORY, NOW)).toBeNull();
  // checkedAt + clock.max > now rejects future reading.
  const wideClock = peer(NOW + 19_946);
  wideClock.clockBrackets = [
    { sentAt: NOW - 100, receivedAt: NOW - 10, peerAt: NOW + 19_940 },
    { sentAt: NOW - 10, receivedAt: NOW, peerAt: NOW + 19_946 },
  ];
  wideClock.sentAt = NOW - 100;
  wideClock.receivedAt = NOW;
  expect(google(wideClock, NOW - 1)).toBeUndefined();
});
