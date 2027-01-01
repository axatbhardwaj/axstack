import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DRIVERS, pacePoolViews, WEEKLY_ONLY } from '../runtime/allocation/quota-pace.mjs';
import { finalizeQuota, gather, mergeProbeIntoDisk, probeQuota } from '../runtime/allocation/quota-sources.mjs';

const table = JSON.parse(readFileSync(new URL('./fixtures/family-quota.json', import.meta.url), 'utf8'));
const now = Date.parse('2026-03-01T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const hour = 3_600_000;
const reset = now + hour;
const window = (kind, remaining, resetsAt = reset, id = kind) => ({
  id, kind, usedPercent: 100 - remaining, resetsAt: iso(resetsAt), windowDurationMins: kind === 'session' ? 300 : 10080,
});

function seat(id, weekly, session, { lab = 'openai', checked = now, failed = false, extra = [] } = {}) {
  return {
    id, driver: DRIVERS[lab], attempt: { ok: !failed },
    usageLimits: { checkedAt: iso(checked), windows: [window('weekly', weekly), window('session', session), ...extra] },
  };
}

function snapshot(lab, windows) {
  if (lab !== 'google') return { accounts: [seat('synthetic seat', ...windows, { lab })] };
  return { kind: 'antigravity', checkedAt: iso(now), buckets: table.windows.map((kind, i) => ({
    id: 'neon', window: kind === 'session' ? '5h' : kind, remaining_fraction: windows[i] / 100, reset_time: iso(reset),
  })) };
}

const read = (accounts, extras = []) => gather({ now, usage: [{ accounts }, ...extras] });
const work = (quota, lab = 'openai') => (quota.workPools ?? quota.pools)[lab];

function assertEvidence(actual, { remaining, bindingWindow, checked = now, expiry }) {
  assert.ok(actual, 'Expected affirmative evidence from the verified work cohort');
  assert.ok(Math.abs(actual.remaining - remaining) < 1e-9);
  assert.deepEqual(actual, { remaining: actual.remaining, bindingWindow, oldestCheckedAt: iso(checked), validUntil: iso(expiry) });
}

for (const lab of table.labs) {
  for (const bindingWindow of table.windows) {
    for (const { remaining, tier } of table.thresholds) {
      test(`${lab} ${bindingWindow} at ${remaining}% supplies ${tier} quota evidence`, async () => {
        const windows = bindingWindow === 'weekly' ? [remaining, 70] : [70, remaining];
        const quota = await gather({ now, usage: [snapshot(lab, windows)] });
        const pool = work(quota, lab);
        assert.equal(pool.state, tier === 'normal' ? 'ok' : tier);
        assert.equal(pool.viableAccounts, remaining === 0 ? 0 : 1);
        assert.equal(Object.hasOwn(pool, 'familyEvidence'), false);
        assertEvidence(quota.familyEvidence?.[lab], { remaining, bindingWindow, expiry: now + (lab === 'google' ? 390_000 : 90_000) });
      });
    }
  }
}

for (const { seats, remaining, bindingWindow } of table.mixed) {
  test(`mixed seats ${JSON.stringify(seats)} give ${remaining}% from ${bindingWindow}`, async () => {
    const quota = await read(seats.map(([weekly, session], i) => seat(`seat ${i}`, weekly, session)));
    assertEvidence(quota.familyEvidence?.openai, { remaining, bindingWindow, expiry: now + 90_000 });
    assert.equal(work(quota).viableAccounts, seats.filter(([weekly, session]) => weekly > 0 && session > 0).length);
  });
}

test('proof expires at the earliest applicable reset or oldest reading expiry', async () => {
  const oldest = seat('oldest', 0, 70, { checked: now - 80_000 });
  const viable = seat('viable', 8, 70);
  viable.usageLimits.windows[1].resetsAt = iso(now + 4_000);
  const local = pacePoolViews('openai', [oldest, viable], { now });
  assertEvidence(local.familyEvidence, { remaining: 8, bindingWindow: 'weekly', checked: now - 80_000, expiry: now + 4_000 });
  assert.strictEqual(local.workPool, local.pool);
});

test('corroborated weekly-only hub quota stays private to the gathered decision', async () => {
  const account = seat('weekly only', 4.99, 70);
  account.usageLimits.windows.pop();
  account.usageLimits.notApplicable = { session: WEEKLY_ONLY.codex };
  const quota = await read([account]);
  assertEvidence(quota.familyEvidence?.openai, { remaining: 4.99, bindingWindow: 'weekly', expiry: now + 90_000 });
  assert.equal(Object.hasOwn(JSON.parse(JSON.stringify(quota)), 'familyEvidence'), false);
  assert.equal(Object.hasOwn({ ...quota }, 'familyEvidence'), false);
});

test('missing quota, failed inventory, and manual holds supply no evidence', async () => {
  const accounts = [seat('verified', 0, 70)];
  const missing = await read([]);
  assert.deepEqual(missing.familyEvidence, { claude: null, openai: null, google: null });
  const failed = await read(accounts, [{ error: 'hub usage unavailable' }]);
  assert.equal(failed.familyEvidence?.openai, null);
  const probe = await probeQuota({ now, usage: [{ accounts }] });
  const held = finalizeQuota(probe, null, { openai: iso(reset) });
  assert.equal(held.familyEvidence?.openai, null);
  assert.equal(held.pools.openai.hold, iso(reset));
});

for (const [label, create] of [
  ['stale subscription', () => seat('other', 0, 70, { checked: now - 90_001 })],
  ['failed subscription', () => seat('other', 0, 70, { failed: true })],
  ['future measurement', () => seat('other', 0, 70, { checked: now + 1 })],
  ['duplicate subscription', () => seat('verified', 0, 70)],
  ['unidentified subscription', () => seat('', 0, 70)],
  ['duplicate weekly window', () => seat('other', 0, 70, { extra: [window('weekly', 70)] })],
  ['expired session', () => ({
    ...seat('other', 0, 70), usageLimits: { checkedAt: iso(now), windows: [window('weekly', 0), window('session', 70, now)] },
  })],
  ['monthly hard stop', () => seat('other', 0, 70, { extra: [window('monthly', 0)] })],
]) {
  test(`${label} vetoes a fresh family number`, async () => {
    const quota = await read([seat('verified', 0, 70), create()]);
    assert.equal(quota.familyEvidence?.openai, null);
  });
}

test('last-good historical exhaustion is distinct from verified zero', async () => {
  const quota = await read([seat('historical', 0, 70, { checked: now - 90_001 })]);
  assert.equal(quota.pools.openai.historicalBlock, true);
  assert.equal(quota.familyEvidence?.openai, null);
});

test('workBlocked vetoes evidence even if it leaves a healthy work seat', () => {
  const views = pacePoolViews('openai', [seat('blocked', 0.5, 70), seat('other', 40, 70)], {
    now, workBlocked: new Set(['blocked']),
  });
  assert.equal(views.workPool.remaining, 40);
  assert.equal(views.familyEvidence, null);
});

for (const [id, remaining] of [['seven_day_opus', 0], ['seven_day_fable', 5], ['seven_day_other', 0]]) {
  test(`${id} is an independent allowance veto even when general quota is zero`, async () => {
    const quota = await read([seat('scoped', 0, 70, { lab: 'claude', extra: [window('weekly', remaining, reset, id)] })]);
    assert.equal(quota.familyEvidence?.claude, null);
  });
}

test('a scoped cap mislabeled as session cannot prove family exhaustion', async () => {
  const account = seat('scoped', 70, 70, { lab: 'claude' });
  account.usageLimits.windows[1] = window('session', 0, reset, 'seven_day_opus');
  const quota = await read([account]);
  assert.equal(quota.pools.claude.state, 'exhausted');
  assert.equal(quota.familyEvidence?.claude, null);
});

async function reconcile(cached, published, { cachedAt = now - 1_000, decisionAt = now } = {}) {
  const prior = await probeQuota({ now: cachedAt, usage: [{ accounts: cached }] });
  const disk = mergeProbeIntoDisk(prior, { version: 1, accounts: {}, holds: {} });
  const probe = await probeQuota({ now: decisionAt, usage: [{ accounts: published }] });
  return finalizeQuota(probe, mergeProbeIntoDisk(probe, disk), {}, [], disk);
}

test('affirmative evidence follows a newer whole work reading', async () => {
  const quota = await reconcile([seat('seat', 4, 70, { checked: now - 1_000 })], [seat('seat', 8, 70, { checked: now - 2_000 })]);
  assert.equal(quota.pools.openai.remaining, 8);
  assert.equal(work(quota).remaining, 4);
  assertEvidence(quota.familyEvidence?.openai, { remaining: 4, bindingWindow: 'weekly', checked: now - 1_000, expiry: now + 89_000 });
});

test('same-clock disagreement cannot become zero or positive evidence', async () => {
  for (const [first, second] of [[0, 4], [4, 0], [4, 8], [8, 4]]) {
    const checked = now - 1_000;
    const quota = await reconcile([seat('seat', first, 70, { checked })], [seat('seat', second, 70, { checked })]);
    assert.equal(quota.familyEvidence?.openai, null);
  }
});

test('a clock-skew work projection with workBlocked cannot supply affirmative evidence', async () => {
  const later = now + 1_000;
  const prior = await probeQuota({ now: later, usage: [{ accounts: [seat('shared', 0, 70, { checked: later }),
    seat('stable', 40, 70, { checked: later })] }] });
  const disk = mergeProbeIntoDisk(prior, { version: 1, accounts: {}, holds: {} });
  const local = await probeQuota({ now, usage: [{ accounts: [seat('shared', 1, 70), seat('stable', 40, 70)] }] });
  const quota = finalizeQuota(local, disk, {});
  assert.equal(work(quota).remaining, 40);
  assert.equal(quota.familyEvidence?.openai, null);
});
