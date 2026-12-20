import { expect, test } from 'bun:test';
import { quotaCapture } from '../../skills/axstack/scripts/placement-capacity.js';

const NOW = Date.parse('2026-12-20T01:00:00.000Z');
const iso = (ms) => new Date(ms).toISOString();
const route = (lab) => ({ binding: { lab } });
const LOCAL = { local: { host: 'io' }, routes: [route('openai')] };
const INVENTORY = new Map([['io', {}], ['iobook', {}]]);

// One live `axstack quota status --no-cache --json` capture whose OpenAI pool has the given reading clock.
function capture(oldestCheckedAt, statusAt = NOW - 54) {
  const pool = { lab: 'openai', driver: 'codex', knownAccounts: 2, viableAccounts: 2, degradedAccounts: 0,
    partial: false, duplicates: 0, hold: null, stale: false, headroom: 1, remaining: 94, sessionRemaining: null,
    forecast: 19.74, fable: null, state: 'ok' };
  if (oldestCheckedAt !== undefined) pool.oldestCheckedAt = oldestCheckedAt;
  return { host: 'io', sentAt: statusAt - 1, receivedAt: statusAt + 9,
    status: { action: 'status', now: iso(statusAt), source: 'hub', sources: { hub: 'live', agy: 'unavailable' },
      pools: { openai: pool }, holds: {} } };
}
const openai = (quota, now = NOW) => quotaCapture(quota, LOCAL, INVENTORY, now)?.eligible.get('openai');

test('a live reading taken with the status keeps the existing 90-second window', () => {
  expect(openai(capture(iso(NOW - 54)))).toMatchObject({ age: 54 });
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
  const fresh = quotaCapture(quota, LOCAL, INVENTORY, NOW);
  expect(fresh.eligible.get('claude')).toMatchObject({ age: 5_000 });
  expect(fresh).toMatchObject({ oldest: NOW - 54, expiry: NOW - 54 + 90_000 });
  const claude = quotaCapture(quota, { ...LOCAL, routes: [route('claude')] }, INVENTORY, NOW);
  expect(claude).toMatchObject({ oldest: NOW - 54, expiry: NOW + 85_000 });
  const both = quotaCapture(quota, { ...LOCAL, routes: [route('openai'), route('claude')] }, INVENTORY, NOW);
  expect(both.expiry).toBe(NOW + 85_000);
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

test('a peer reading outside the bounded clock brackets is unprovable', () => {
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
