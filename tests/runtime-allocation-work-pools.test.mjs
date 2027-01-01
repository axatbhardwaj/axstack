import assert from 'node:assert/strict';
import test from 'node:test';
import { finalizeQuota, gather, mergeProbeIntoDisk, probeQuota } from '../runtime/allocation/quota-sources.mjs';

const now = Date.parse('2026-03-01T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const hour = 3_600_000;
const window = (kind, remaining, resetsAt, id = kind) => ({
  id, kind, usedPercent: 100 - remaining, resetsAt, windowDurationMins: kind === 'session' ? 300 : 10080,
});

function seat(id, weekly, session, { driver = 'codex', checked = now, failed = false, scoped = [] } = {}) {
  return {
    id, driver,
    ...(failed ? { attempt: { ok: false } } : {}),
    usageLimits: { checkedAt: iso(checked), windows: [
      window('weekly', weekly, iso(now + hour)), window('session', session, iso(now + hour)), ...scoped,
    ] },
  };
}

const read = (accounts, extra = []) => gather({ now, usage: [{ accounts }, ...extra] });
const work = (quota, lab = 'openai') => (quota.workPools ?? quota.pools)[lab];
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} should equal ${expected}`);

for (const [remaining, oldState, state] of [
  [0, 'exhausted', 'exhausted'], [1, 'exhausted', 'emergency'], [4.99, 'throttled', 'emergency'],
  [5, 'throttled', 'reserve'], [7.59, 'throttled', 'reserve'], [10, 'ok', 'reserve'], [10.01, 'ok', 'ok'],
]) {
  test(`tightest family window at ${remaining}% leaves legacy ${oldState} and new work ${state}`, async () => {
    for (const [weekly, session] of [[remaining, 70], [70, remaining]]) {
      const quota = await read([seat('first', weekly, session)]);
      const legacy = quota.pools.openai;
      // Weekly reserves have a separate legacy state from tight session windows.
      assert.equal(legacy.state, weekly === remaining && oldState === 'throttled' ? 'reserve' : oldState);
      const pool = work(quota);
      assert.equal(pool.state, state);
      assert.deepEqual(Object.keys(pool).sort(), Object.keys(legacy).sort());
      if (remaining > 0) {
        close(pool.remaining, weekly);
        close(pool.sessionRemaining, session);
        assert.equal(pool.viableAccounts, 1);
      } else {
        assert.equal(pool.viableAccounts, 0);
        assert.equal(pool.remaining, null);
      }
    }
  });
}

test('identical views omit workPools, including behind pacing above 10%', async () => {
  const behind = seat('behind', 10.01, 70);
  behind.usageLimits.windows[0].resetsAt = iso(now + 100 * hour);
  const quota = await read([behind]);
  assert.equal(quota.pools.openai.state, 'behind');
  assert.equal(Object.hasOwn(quota, 'workPools'), false);
});

test('6% and 1% in one family average to 3.5% and publish a complete map', async () => {
  const quota = await read([seat('first', 6, 70), seat('second', 1, 70)], [{
    kind: 'antigravity', buckets: [{ id: 'neon', window: 'weekly', remaining_fraction: 0.0759 }],
  }]);
  assert.equal(quota.pools.openai.remaining, 6);
  assert.equal(quota.pools.openai.viableAccounts, 1);
  assert.deepEqual(Object.keys(quota.workPools), Object.keys(quota.pools));
  assert.deepEqual(quota.workPools.claude, quota.pools.claude);
  assert.deepEqual(quota.workPools.google, quota.pools.google);
  assert.equal(quota.workPools.google.state, 'reserve');
  assert.equal(quota.workPools.openai.viableAccounts, 2);
  assert.equal(quota.workPools.openai.remaining, 3.5);
  assert.equal(quota.workPools.openai.state, 'emergency');
});

test('crossed windows use the tighter mean after deduplication and exclusion of either-window zeros', async () => {
  const quota = await read([
    seat('first', 2, 20), seat('second', 14, 1), seat('first', 90, 90),
    seat('weekly zero', 0, 100), seat('session zero', 100, 0),
    seat('stale', 99, 99, { checked: now - 90_001 }), seat('failed', 99, 99, { failed: true }),
  ]);
  const pool = work(quota);
  assert.equal(quota.pools.openai.state, 'reserve');
  assert.equal(pool.state, 'reserve');
  assert.equal(pool.remaining, 8);
  assert.equal(pool.sessionRemaining, 10.5);
  assert.equal(pool.knownAccounts, 4);
  assert.equal(pool.viableAccounts, 2);
  assert.equal(pool.duplicates, 1);
  assert.equal(pool.degradedAccounts, 2);
});

test('manual, failed-inventory and historical holds survive when another family changes', async () => {
  const usage = [
    { accounts: [seat('openai', 4, 80), seat('claude', 0, 80, { driver: 'claudeAgent', checked: now - 90_001 })] },
    { kind: 'antigravity', buckets: [{ id: 'neon', window: 'weekly', remaining_fraction: 0.01 }] },
  ];
  const probe = await probeQuota({ now, usage });
  const hold = iso(now + hour);
  const quota = finalizeQuota(probe, null, { openai: hold });
  assert.equal(quota.workPools.openai.state, 'exhausted');
  assert.equal(quota.workPools.openai.hold, hold);
  assert.equal(quota.workPools.claude.state, 'exhausted');
  assert.equal(quota.workPools.claude.historicalBlock, true);

  const failedInventory = await read([seat('openai', 4, 80)], [usage[1], { error: 'hub usage unavailable' }]);
  assert.equal(failedInventory.workPools.openai.knownAccounts, 0);
  assert.equal(failedInventory.workPools.openai.historicalBlock, true);
  assert.deepEqual(failedInventory.workPools.openai, failedInventory.pools.openai);
});

test('scoped model limits still bind in the work view', async () => {
  const quota = await read([
    seat('scoped stop', 50, 50, { driver: 'claudeAgent', scoped: [window('weekly', 0, iso(now + hour), 'seven_day_opus')] }),
    seat('usable', 6, 5, { driver: 'claudeAgent', scoped: [window('weekly', 3, iso(now + hour), 'seven_day_fable')] }),
  ]);
  const pool = work(quota, 'claude');
  assert.equal(pool.remaining, 6);
  assert.equal(pool.viableAccounts, 1);
  assert.equal(pool.state, 'reserve');
  assert.deepEqual(pool.fable, quota.pools.claude.fable);
  assert.equal(pool.fable.councilOk, false);
});

test('Fable still needs 20% weekly capacity after admitting a 1% seat', async () => {
  const scoped = [window('weekly', 80, iso(now + hour), 'seven_day_fable')];
  const quota = await read([
    seat('first', 38, 80, { driver: 'claudeAgent', scoped }),
    seat('second', 1, 80, { driver: 'claudeAgent', scoped }),
  ]);
  assert.equal(quota.pools.claude.fable.autoOk, true);
  assert.equal(work(quota, 'claude').remaining, 19.5);
  assert.equal(work(quota, 'claude').fable.autoOk, false);
});

async function reconcile(localWeekly, newerWeekly, session, stable = null) {
  const usage = (weekly, checked) => [{ accounts: [
    seat('shared', weekly, session, { checked }),
    ...(stable === null ? [] : [seat('stable', stable, session, { checked })]),
  ] }];
  const original = await probeQuota({ now, usage: usage(localWeekly, now) });
  const next = await probeQuota({ now: now + 1_000, usage: usage(newerWeekly, now + 1_000) });
  const cache = mergeProbeIntoDisk(next, { version: 1, accounts: {}, holds: {} });
  return finalizeQuota(original, cache, {});
}

test('the work view uses reconciled readings and preserves newer hard stops', async () => {
  const agreed = await reconcile(8, 8, 6);
  assert.equal(agreed.pools.openai.state, 'throttled');
  assert.equal(work(agreed).state, 'reserve');
  assert.equal(work(agreed).remaining, 8);

  const depleted = await reconcile(1, 0, 80);
  assert.equal(depleted.pools.openai.state, 'exhausted');
  assert.equal(work(depleted).state, 'exhausted');

  const disputed = await reconcile(8, 4, 80);
  assert.equal(disputed.pools.openai.state, 'reserve');
  assert.equal(work(disputed).state, 'emergency');
  assert.equal(work(disputed).historicalBlock, true);
  assert.equal(work(disputed).remaining, null);
});

test('a verified newer zero excludes that seat even while its family remains healthy', async () => {
  const quota = await reconcile(1, 0, 80, 40);
  assert.equal(work(quota).knownAccounts, 2);
  assert.equal(work(quota).viableAccounts, 1);
  assert.equal(work(quota).remaining, 40);
  assert.equal(Object.hasOwn(quota, 'workPools'), false);
});
