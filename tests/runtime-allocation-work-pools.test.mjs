import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readInputs } from '../runtime/allocation/dispatch.mjs';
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

for (const kind of ['weekly', 'session']) {
  for (const [newer, delayed, newerUsed, delayedUsed, councilOk] of [
    [14, 4, 20, 20, true], [14, 0, 20, 20, true], [7.59, 4, 20, 20, true], [7.59, 0, 20, 20, true],
    [7.59, 4, 95, 20, false], [14, 4, 20, 95, false], [14, 0, 20, 95, false],
  ]) {
    test(`reconciled ${kind} Fable gate uses ${newer}% over ${delayed}% with Fable usage ${newerUsed}% and ${delayedUsed}%`, async () => {
      const usage = (remaining, used, checked) => [{ accounts: [seat('shared', kind === 'weekly' ? remaining : 70,
        kind === 'session' ? remaining : 70, {
          driver: 'claudeAgent', checked, scoped: [window('weekly', 100 - used, iso(now + hour), 'seven_day_fable')],
        })] }];
      const current = await probeQuota({ now: now - 1_000, usage: usage(newer, newerUsed, now - 1_000) });
      const disk = mergeProbeIntoDisk(current, { version: 1, accounts: {}, holds: {} });
      const older = await probeQuota({ now, usage: usage(delayed, delayedUsed, now - 3_000) });
      const quota = finalizeQuota(older, mergeProbeIntoDisk(older, disk), {}, [], disk);
      const pool = work(quota, 'claude');
      close(kind === 'weekly' ? pool.remaining : pool.sessionRemaining, newer);
      assert.equal(pool.fable.used, newerUsed);
      assert.equal(pool.fable.councilOk, councilOk);
      assert.equal(pool.fable.autoOk, false);
    });
  }
}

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

async function nativeQuota(t, kind, remaining, weekly, reset) {
  const base = mkdtempSync(join(tmpdir(), 'axstack-work-pools-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, 'caches'));
  mkdirSync(join(base, 'userdata'));
  const settings = { providerInstances: { antigravity: { driver: 'antigravity', enabled: true } } };
  const settingsPath = join(base, 'userdata', 'settings.json');
  const cachePath = join(base, 'quota.json');
  writeFileSync(settingsPath, JSON.stringify(settings));
  const publish = (value, checkedAt, resetAt = now + hour, weekly = kind === 'weekly' ? value : 70) => {
    const resetTime = resetAt === null ? undefined : iso(resetAt);
    const weeklyReset = kind === 'weekly' ? resetTime : (resetTime ?? iso(now + hour));
    const windows = [window('weekly', weekly, weeklyReset, 'gemini_weekly')];
    if (kind === 'session' && value !== null) windows.push(window('session', value, resetTime, 'gemini_5h'));
    writeFileSync(join(base, 'caches', 'antigravity.json'), JSON.stringify({ usageLimits: { checkedAt: iso(checkedAt), windows } }));
  };
  const writeQuota = (at = now) => gather({ now: at, cachePath, settingsPath, settings });
  publish(remaining, now - 1_000, reset, weekly);
  await writeQuota(now - 1_000);
  const dispatch = async (at = now) => (await readInputs({
    '--now': iso(at), '--cache-file': cachePath, '--settings': settingsPath,
  })).g;
  const saved = () => Object.values(JSON.parse(readFileSync(cachePath, 'utf8')).accounts)[0];
  return { cachePath, publish, dispatch, writeQuota, saved };
}

for (const kind of ['weekly', 'session']) {
  for (const [local, newer, legacyWeekly, expectedState] of [
    [1, 0, 'exhausted', 'exhausted'], [7.59, 0, 'exhausted', 'exhausted'], [8, 4, 'reserve', 'emergency'],
    [12, 10, 'ok', 'reserve'], [2, 14, 'reserve', 'ok'],
    [7.59, 7.59, 'reserve', 'reserve'],
    ...(kind === 'session' ? [[4, null, 'throttled', 'ok'], [0, null, 'exhausted', 'ok']] : []),
  ]) {
    const savedReading = newer === null ? 'weekly-only' : `${newer}%`;
    test(`a write with delayed native ${kind} at ${local}% preserves the newer ${savedReading} reading`, async (t) => {
      const { cachePath, publish, dispatch, writeQuota, saved } = await nativeQuota(t, kind, newer);
      const persisted = readFileSync(cachePath);
      const reading = saved();
      const metric = kind === 'weekly' ? 'remaining' : 'sessionRemaining';
      publish(local, now - 3_000);
      const expectedLegacy = legacyWeekly === 'reserve' && kind === 'session' ? 'throttled' : legacyWeekly;
      const before = await dispatch();
      assert.equal(before.pools.google.state, expectedLegacy);
      assert.equal(readFileSync(cachePath).compare(persisted), 0);
      assert.equal(work(before, 'google').state, expectedState);

      const status = await writeQuota(now + 1_000);
      assert.equal(status.sources.agy, 't3-cache');
      assert.equal(work(status, 'google').state, expectedState);
      const written = saved();
      const afterWrite = readFileSync(cachePath);
      const subsequent = await dispatch(now + 2_000);
      assert.equal(subsequent.sources.agy, 't3-cache');
      assert.deepEqual(readFileSync(cachePath), afterWrite);
      assert.equal(subsequent.pools.google.state, expectedLegacy);
      const pool = work(subsequent, 'google');
      assert.equal(pool.state, expectedState);
      if (newer === 0 || newer === null) assert.equal(pool[metric], null);
      else close(pool[metric], newer);
      assert.deepEqual(written, reading);
    });
  }

  test(`a newer non-future ${kind} reading can move the family mean to 10%`, async () => {
    const accounts = (remaining, checked) => [14, remaining].map((value, i) => (
      seat(`seat ${i}`, kind === 'weekly' ? value : 70, kind === 'session' ? value : 70, { checked })
    ));
    const local = await probeQuota({ now, usage: [{ accounts: accounts(8, now - 2_000) }] });
    const newer = await probeQuota({ now: now - 1_000, usage: [{ accounts: accounts(6, now - 1_000) }] });
    const disk = mergeProbeIntoDisk(newer, { version: 1, accounts: {}, holds: {} });
    const quota = finalizeQuota(local, disk, {});
    const metric = kind === 'weekly' ? 'remaining' : 'sessionRemaining';
    assert.equal(quota.pools.openai[metric], 11);
    assert.equal(work(quota).state, 'reserve');
    assert.equal(work(quota)[metric], 10);
    assert.equal(work(quota).viableAccounts, 2);
  });

  const reset = now + hour;
  const boundary = now + 2_000;
  const acrossReset = { clocks: [boundary, boundary], at: boundary, label: 'a reset after observation' };
  const equalTimeCases = [
    [0, 1, 'exhausted', 0],
    [0, 7.59, 'exhausted', 0, { clocks: [reset, reset + 1_000], label: 'different resets' }],
    [4, 8, 'emergency', 4, { clocks: [reset, reset + 1_000], label: 'different resets' }],
    [4, 8, 'emergency', 4, { clocks: [null, reset], label: 'no reset on the stricter reading' }],
    [4, 8, 'emergency', 4, { clocks: [reset, null], label: 'no reset on the looser reading' }],
    [0, 7.59, 'exhausted', 0, acrossReset], [4, 8, 'emergency', 4, acrossReset],
    [10, 12, 'reserve', 10, acrossReset], [4, 16, 'emergency', 4, acrossReset],
    ...(kind === 'session' ? [
      [4, null, 'emergency', 4], [0, null, 'exhausted', 0, { weeklies: [70, 12] }],
      [4, 70, 'emergency', 4, { weeklies: [70, 8, 8] }], [10, 70, 'reserve', 10, { weeklies: [70, 12] }],
    ] : []),
  ];
  for (const [a, b, state, lower, options = {}] of equalTimeCases) {
    const {
      clocks: [resetA, resetB] = [reset, reset], weeklies: [weeklyA, weeklyB, expectedWeekly] = [], at = now, label,
    } = options;
    for (const [[cached, cachedWeekly, cachedReset], [published, publishedWeekly, publishedReset]] of [
      [[a, weeklyA, resetA], [b, weeklyB, resetB]], [[b, weeklyB, resetB], [a, weeklyA, resetA]],
    ]) {
      const describe = (level, weekly) => {
        const remaining = level === null ? 'missing' : `${level}%`;
        return weekly === undefined ? remaining : `${remaining} (weekly ${weekly}%)`;
      };
      const order = `${describe(cached, cachedWeekly)} then ${describe(published, publishedWeekly)}`;
      test(`equal-time native ${kind} readings at ${order}${label ? ` with ${label}` : ''} keep ${lower}%`, async (t) => {
        const { cachePath, publish, dispatch, writeQuota, saved } = await nativeQuota(t, kind, cached, cachedWeekly, cachedReset);
        const checkedAt = now - 1_000;
        const metric = kind === 'weekly' ? 'remaining' : 'sessionRemaining';
        const assertWork = (quota) => {
          assert.equal(quota.sources.agy, 't3-cache');
          const pool = work(quota, 'google');
          assert.equal(pool.state, state);
          if (lower === 0) {
            assert.equal(pool.viableAccounts, 0);
            assert.equal(pool[metric], null);
          } else {
            close(pool[metric], lower);
            if (expectedWeekly !== undefined) close(pool.remaining, expectedWeekly);
          }
        };

        publish(published, checkedAt, publishedReset, publishedWeekly);
        const before = readFileSync(cachePath);
        await t.test('current work', async () => {
          if (at === boundary) {
            assertWork(await dispatch(at - 1));
            assert.deepEqual(readFileSync(cachePath), before);
          }
          assertWork(await dispatch(at));
          assert.deepEqual(readFileSync(cachePath), before);
        });

        const status = await writeQuota(at + 1_000);
        const after = readFileSync(cachePath);
        await t.test('status write', () => {
          const reading = saved();
          assert.equal(reading.checkedAt, iso(checkedAt));
          assert.equal(reading.usageLimits.checkedAt, iso(checkedAt));
          const windows = reading.usageLimits.windows;
          const stricter = windows.find((w) => w.kind === kind);
          close(100 - stricter?.usedPercent, lower);
          assert.equal(stricter.resetsAt, resetA === null ? undefined : iso(resetA));
          if (expectedWeekly !== undefined) close(100 - windows.find((w) => w.kind === 'weekly').usedPercent, expectedWeekly);
          assertWork(status);
        });
        await t.test('separate read after the write', async () => {
          assertWork(await dispatch(at + 2_000));
          assert.deepEqual(readFileSync(cachePath), after);
        });
      });
    }
  }

  for (const [stricter, looser, state, reset] of [[4, 8, 'emergency', now + hour], [10, 12, 'reserve', now]]) {
    for (const [cached, published] of [[stricter, looser], [looser, stricter]]) {
      test(`equal-time native ${kind} at ${cached}% then ${published}% preserves ${stricter}% through clock skew`, async (t) => {
        const { cachePath, publish, dispatch, writeQuota, saved } = await nativeQuota(t, kind, cached, undefined, reset);
        const later = now + 5_000;
        const at = now - 1_000;
        const metric = kind === 'weekly' ? 'remaining' : 'sessionRemaining';
        await writeQuota(later);
        const before = JSON.parse(readFileSync(cachePath, 'utf8'));
        const reading = saved();
        assert.deepEqual(reading.attempt, { at: iso(later), ok: true });
        assert.deepEqual(before.inventory.antigravity, reading.attempt);

        publish(published, at, reset);
        for (const quota of [await dispatch(), await writeQuota(now + 1_000)]) {
          const pool = work(quota, 'google');
          assert.equal(pool.state, state);
          if (cached === 10) assert.equal(pool[metric], null);
        }
        const stored = saved();
        const clocked = JSON.parse(readFileSync(cachePath, 'utf8'));
        assert.deepEqual(stored.attempt, reading.attempt);
        assert.deepEqual(clocked.inventory.antigravity, before.inventory.antigravity);
        assert.deepEqual(clocked.cohorts.antigravity, before.cohorts.antigravity);
        assert.equal(stored.checkedAt, iso(at));
        assert.equal(stored.usageLimits.checkedAt, iso(at));
        const window = stored.usageLimits.windows.find((w) => w.kind === kind);
        close(100 - window.usedPercent, stricter);
        assert.equal(window.resetsAt, iso(reset));

        publish(looser, at, reset);
        const subsequent = work(await dispatch(later + 1_000), 'google');
        assert.equal(subsequent.state, state);
        close(subsequent[metric], stricter);
      });
    }
  }

  for (const [label, early] of [['shorter', now + 120_000], ['expired', now - 2_000], ['missing', null]]) {
    const later = now + 2 * hour;
    for (const [cached, published] of [[early, later], [later, early]]) {
      const order = cached === early ? `${label} then later` : `later then ${label}`;
      test(`equal-time native ${kind} keeps the later reset through clock skew (${order})`, async (t) => {
        const { cachePath, publish, dispatch, writeQuota, saved } = await nativeQuota(t, kind, 8, undefined, cached);
        await writeQuota(now + 5_000);
        const before = JSON.parse(readFileSync(cachePath, 'utf8'));
        const reading = saved();
        publish(8, now - 1_000, published);
        await writeQuota(now + 1_000);
        const stored = saved();
        const after = JSON.parse(readFileSync(cachePath, 'utf8'));
        assert.deepEqual(stored.attempt, reading.attempt);
        assert.deepEqual(after.inventory.antigravity, before.inventory.antigravity);
        assert.deepEqual(after.cohorts.antigravity, before.cohorts.antigravity);
        assert.equal(stored.checkedAt, reading.checkedAt);
        assert.equal(stored.usageLimits.checkedAt, reading.usageLimits.checkedAt);
        assert.equal(stored.usageLimits.windows.find((w) => w.kind === kind).resetsAt, iso(later));

        const stale = (await dispatch(now + 620_000)).pools.google;
        assert.equal(stale.state, kind === 'weekly' ? 'reserve' : 'throttled');
        assert.equal(stale.historicalBlock, true);
      });
    }
  }
}

for (const [kind, lower, conflict, restricted, refills] of [
  ['weekly', 0, 7.59, 'exhausted', [[7.59, 'reserve'], [14, 'ok']]],
  ['session', 4, null, 'emergency', [[16, 'ok'], [4, 'emergency'], [null, 'ok']]],
]) {
  test(`a genuinely newer native ${kind} publication restores capacity after an equal-time conflict`, async (t) => {
    const { publish, dispatch, writeQuota, saved } = await nativeQuota(t, kind, lower, undefined, now);
    publish(conflict, now - 1_000, now);
    await writeQuota();
    assert.equal(work(await dispatch(), 'google').state, restricted);

    const metric = kind === 'weekly' ? 'remaining' : 'sessionRemaining';
    for (const [index, [remaining, state]] of refills.entries()) {
      const at = now + 1_000 + 2_000 * index;
      publish(remaining, at);
      await writeQuota(at);
      const reading = saved();
      assert.equal(reading.checkedAt, iso(at));
      assert.equal(reading.usageLimits.checkedAt, iso(at));
      const restored = reading.usageLimits.windows.find((w) => w.kind === kind);
      const pool = work(await dispatch(at + 1_000), 'google');
      assert.equal(pool.state, state);
      if (remaining === null) {
        assert.equal(restored, undefined);
        assert.equal(pool[metric], null);
      } else {
        close(100 - restored.usedPercent, remaining);
        close(pool[metric], remaining);
      }
    }
  });
}

test('a cached native reset already expired at observation does not override an equal-time publication', async (t) => {
  const { publish, dispatch, writeQuota, saved } = await nativeQuota(t, 'weekly', 4, undefined, now - 2_000);
  publish(8, now - 1_000, now + hour);
  close(work(await dispatch(), 'google').remaining, 8);
  await writeQuota(now + 1_000);
  assert.equal(saved().usageLimits.windows[0].resetsAt, iso(now + hour));
  close(work(await dispatch(now + 2_000), 'google').remaining, 8);
});

test('a later unexpired reset preserves the newer restriction when legacy ranks tie', async (t) => {
  const { publish, dispatch } = await nativeQuota(t, 'weekly', 4);
  publish(8, now - 3_000, now + hour / 2);
  const quota = await dispatch();
  assert.equal(quota.pools.google.state, 'reserve');
  assert.equal(quota.pools.google.remaining, 8);
  assert.equal(work(quota, 'google').state, 'emergency');
  assert.equal(work(quota, 'google').remaining, 4);
});

test('a later native cache reading with a failed attempt cannot restore capacity', async (t) => {
  const { cachePath, publish, dispatch, writeQuota, saved } = await nativeQuota(t, 'weekly', 14);
  const cached = JSON.parse(readFileSync(cachePath, 'utf8'));
  Object.values(cached.accounts)[0].attempt.ok = false;
  writeFileSync(cachePath, JSON.stringify(cached));
  const failed = saved();
  publish(2, now - 3_000);
  const pool = work(await dispatch(), 'google');
  assert.equal(pool.state, 'emergency');
  assert.equal(pool.remaining, 2);
  await writeQuota(now + 1_000);
  assert.deepEqual(saved(), failed);
  const subsequent = work(await dispatch(now + 2_000), 'google');
  assert.equal(subsequent.state, 'emergency');
  assert.equal(subsequent.remaining, 2);
});

for (const failed of ['attempt', 'inventory']) {
  test(`equal-time native readings do not treat a skewed failed ${failed} as verified`, async (t) => {
    const { cachePath, publish, writeQuota, saved } = await nativeQuota(t, 'weekly', 4, undefined, now);
    await writeQuota(now + 5_000);
    const before = JSON.parse(readFileSync(cachePath, 'utf8'));
    const failedStamp = failed === 'attempt' ? Object.values(before.accounts)[0].attempt : before.inventory.antigravity;
    failedStamp.ok = false;
    writeFileSync(cachePath, JSON.stringify(before));

    publish(8, now - 1_000, now + hour);
    await writeQuota(now + 1_000);
    const after = JSON.parse(readFileSync(cachePath, 'utf8'));
    const retained = failed === 'attempt' ? saved().attempt : after.inventory.antigravity;
    assert.deepEqual(retained, failedStamp);
    close(100 - saved().usageLimits.windows[0].usedPercent, 8);
  });
}
