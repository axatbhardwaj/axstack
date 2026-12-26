import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import {
  accountKey, activeHolds, AGY_FRESH_TTL, clearHold, cohortFor, defaultCachePath, fillFailed, FRESH_TTL, freshTtlFor,
  fromCache, readCache, readCacheState, reconcileDriverPool, recordRebalance, remember, restorableCache, setHold, supersededClock, updateCache, writeCache,
} from '../../skills/axstack/scripts/quota-cache.js';
import { quotaCapture } from '../../skills/axstack/scripts/placement-capacity.js';
import { classificationTarget } from '../../skills/axstack/scripts/classification.js';
import { BLOCK_RANK, LAB_OF, pacePool, pacePools } from '../../skills/axstack/scripts/quota-pace.js';
import { pick } from '../../skills/axstack/scripts/quota-pick.js';
import { planRebalance } from '../../skills/axstack/scripts/quota-rebalance.js';
import { gather } from '../../skills/axstack/scripts/quota-sources.js';
import { account, agy, catalogs, failed, hub, iso, liveIo, NOW, scoped, session, settings, uncorroborated, weekly } from './quota-fixtures.js';

function withDir(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-cache-`);
  try { return run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const HUB = ['claudeAgent', 'codex'];
const keys = (cache) => Object.keys(cache.accounts).sort();

test('fresh TTL exports 90s for hub drivers and 390s for antigravity', () => {
  expect(FRESH_TTL).toBe(90_000);
  expect(AGY_FRESH_TTL).toBe(390_000);
  expect(freshTtlFor('claudeAgent')).toBe(90_000);
  expect(freshTtlFor('codex')).toBe(90_000);
  expect(freshTtlFor('antigravity')).toBe(390_000);
});

test('default path follows XDG_CACHE_HOME, then HOME/.cache', () => {
  expect(defaultCachePath({ XDG_CACHE_HOME: '/x', HOME: '/h' })).toBe('/x/axstack/quota.json');
  expect(defaultCachePath({ HOME: '/h' })).toBe('/h/.cache/axstack/quota.json');
});

test('missing cache reads empty; writes are private, atomic and secret-free', () => withDir((dir) => {
  const path = `${dir}/nested/axstack/quota.json`;
  expect(readCache(path)).toEqual({ version: 1, fetchedAt: null, accounts: {}, inventory: {}, holds: {} });
  const secretive = account('c9', 'claudeAgent', [{ ...weekly(10), token: 'tok-secret' }],
    { email: 'private@example.test', managementKey: 'mgmt-secret', access_token: 'tok-secret' });
  writeCache(path, remember(readCache(path), [...liveIo(), secretive], NOW, HUB));
  expect(fs.statSync(`${dir}/nested/axstack`).mode & 0o777).toBe(0o700);
  expect(fs.statSync(path).mode & 0o777).toBe(0o600);
  expect(fs.readdirSync(`${dir}/nested/axstack`)).toEqual(['quota.json']);
  const text = fs.readFileSync(path, 'utf8');
  for (const leak of ['@example.test', 'mgmt-secret', 'tok-secret', 'ws-1', '"c1"']) expect(text).not.toContain(leak);
  const parsed = JSON.parse(text);
  expect(Object.keys(parsed.accounts)).toContain(accountKey(liveIo()[0]));
  expect(accountKey(liveIo()[0])).toMatch(/^[0-9a-f]{64}$/);
  expect(parsed.accounts[accountKey(liveIo()[0])].attempt).toEqual({ at: iso(NOW), ok: true });
  expect(parsed.inventory).toEqual({
    claudeAgent: { at: iso(NOW), ok: true },
    codex: { at: iso(NOW), ok: true },
  });
}));

test('symlinked cache files or directories are refused', () => withDir((dir) => {
  fs.writeFileSync(`${dir}/real.json`, '{}');
  fs.symlinkSync(`${dir}/real.json`, `${dir}/link.json`);
  expect(() => readCache(`${dir}/link.json`)).toThrow(/symlink/);
  expect(() => writeCache(`${dir}/link.json`, readCache(`${dir}/none.json`))).toThrow(/symlink/);
  fs.mkdirSync(`${dir}/realdir`);
  fs.symlinkSync(`${dir}/realdir`, `${dir}/linkdir`);
  expect(() => writeCache(`${dir}/linkdir/quota.json`, readCache(`${dir}/none.json`))).toThrow(/symlink/);
}));

test('fresh entries return with attempt.ok=true, hub stale after 90s, google fresh up to 390s, dropped after 6h', () => {
  const googleSeat = account('g1', 'antigravity', [weekly(20, 84, 'gemini_weekly')]);
  const cache = remember(readCache('/nonexistent/quota.json'), [...liveIo(), googleSeat], NOW, [...HUB, 'antigravity']);
  expect(fromCache(cache, NOW + 90_000, HUB).every((a) => !a.stale && a.attempt.ok === true)).toBe(true);
  const hubStale = fromCache(cache, NOW + 90_001, HUB);
  expect(hubStale).toHaveLength(4);
  expect(hubStale.every((a) => a.stale === true && !a.email)).toBe(true);
  // Google stays fresh through 390s inclusive and flips stale at 390001ms; future clock is rejected.
  const g390 = fromCache(cache, NOW + 390_000, ['antigravity']);
  expect(g390).toHaveLength(1);
  expect(g390[0].stale).toBeUndefined();
  expect(g390[0].attempt.ok).toBe(true);
  expect(fromCache(cache, NOW + 390_001, ['antigravity'])[0].stale).toBe(true);
  expect(fromCache(cache, NOW - 1, ['antigravity'])).toEqual([]);
  expect(fromCache(cache, NOW + 6 * 3600000 + 1)).toEqual([]);
  expect(fromCache(cache, NOW, ['codex'])).toHaveLength(2);
});

test('Anthropic 429 flap: fillFailed restores windows for historical blocks but marks attempt.ok=false even <= 90s', () => {
  const cache = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW, HUB);
  const flap = () => [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }), liveIo()[1]];
  const soon = fillFailed(cache, flap(), NOW + 60_000);
  expect(soon[0].usageLimits.unavailable).toBeUndefined();
  expect(soon[0].attempt).toEqual({ at: iso(NOW + 60_000), ok: false });
  expect(soon[0].usageLimits.windows[0].usedPercent).toBe(100);
  const later = fillFailed(cache, flap(), NOW + 7_200_000);
  expect(later[0].stale).toBe(true);
  expect(later[0].attempt).toEqual({ at: iso(NOW + 7_200_000), ok: false });
  expect(later[1]).toEqual(liveIo()[1]);
  const expired = fillFailed(cache, flap(), NOW + 7 * 3600_000);
  expect(expired[0].usageLimits.unavailable).toBeTruthy();
  expect(expired[0].attempt).toEqual({ at: iso(NOW + 7 * 3600_000), ok: false });
});

test('remember keeps last-good windows on seat failure, records attempt.ok=false, and persists windowless failures', () => {
  const first = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW, HUB);
  const [c1, c2, x1] = liveIo();
  const neverSeen = failed('c-new', 'claudeAgent', { email: 'new@example.test' });
  const next = remember(first, [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }), c2, x1, neverSeen], NOW + 1000, HUB);
  // Failed seat with prior reading keeps checkedAt and usageLimits untouched while recording attempt.ok=false.
  const c1Entry = next.accounts[accountKey(c1)];
  expect(c1Entry.checkedAt).toBe(iso(NOW));
  expect(c1Entry.usageLimits).toEqual(first.accounts[accountKey(c1)].usageLimits);
  expect(c1Entry.attempt).toEqual({ at: iso(NOW + 1000), ok: false });
  // Windowless failed entry persists driver + attempt only and is retained up to 6h or pruned when omitted.
  const newEntry = next.accounts[accountKey(neverSeen)];
  expect(newEntry).toEqual({ driver: 'claudeAgent', attempt: { at: iso(NOW + 1000), ok: false } });
  const restored = fromCache(restorableCache(next, NOW + 2000), NOW + 2000, ['claudeAgent']);
  expect(restored.find((a) => a.id === accountKey(neverSeen))).toMatchObject({
    driver: 'claudeAgent',
    attempt: { at: iso(NOW + 1000), ok: false },
    usageLimits: { windows: [], unavailable: { reason: 'probeFailed' } },
  });
  expect(fromCache(restorableCache(next, NOW + 1000 + 6 * 3600_000 + 1), NOW + 1000 + 6 * 3600_000 + 1)).toEqual([]);
  // Next successful inventory omitting neverSeen prunes the windowless failure entry.
  const pruned = remember(next, [c1, c2, x1], NOW + 2000, HUB);
  expect(pruned.accounts[accountKey(neverSeen)]).toBeUndefined();
  expect(pruned.accounts[accountKey(c1)].attempt).toEqual({ at: iso(NOW + 2000), ok: true });
});

test('pre-upgrade version 1 entries lacking attempt or inventory are treated as unverified by fromCache', () => {
  const preUpgrade = {
    version: 1,
    fetchedAt: iso(NOW),
    accounts: {
      legacy: {
        driver: 'claudeAgent',
        checkedAt: iso(NOW),
        usageLimits: {
          checkedAt: iso(NOW),
          windows: [weekly(20)],
          notApplicable: { session: 'verified Claude weekly-only response' },
        },
      },
    },
    holds: {},
  };
  const rows = fromCache(preUpgrade, NOW + 10_000);
  expect(rows).toHaveLength(1);
  expect(rows[0].attempt.ok).toBe(false);
  // Missing inventory[driver] also holds entry as unverified even if attempt.ok is true.
  const noInventory = {
    ...preUpgrade,
    accounts: { legacy: { ...preUpgrade.accounts.legacy, attempt: { at: iso(NOW), ok: true } } },
  };
  expect(fromCache(noInventory, NOW + 10_000)[0].attempt.ok).toBe(false);
});

test('manual holds validate lab and time, and prune once expired', () => {
  let cache = readCache('/nonexistent/quota.json');
  cache = setHold(cache, 'google', iso(NOW + 3600000), NOW);
  expect(activeHolds(cache, NOW)).toEqual({ google: iso(NOW + 3600000) });
  expect(activeHolds(cache, NOW + 3600001)).toEqual({});
  expect(() => setHold(cache, 'mistral', iso(NOW + 1), NOW)).toThrow(/lab/);
  expect(() => setHold(cache, 'claude', 'soon', NOW)).toThrow(/until/);
  expect(() => setHold(cache, 'claude', iso(NOW - 1), NOW)).toThrow(/until/);
  expect(clearHold(cache, 'google').holds).toEqual({});
  const pruned = remember(setHold(cache, 'openai', iso(NOW + 10), NOW), [], NOW + 20);
  expect(pruned.holds).toEqual({ google: iso(NOW + 3600000) });
});

test('a relative cache file lands in the working directory, which keeps its mode', () => withDir((dir) => {
  fs.chmodSync(dir, 0o755);
  const cwd = process.cwd();
  process.chdir(dir);
  try { writeCache('quota.json', readCache('quota.json')); } finally { process.chdir(cwd); }
  expect(fs.readdirSync(dir)).toEqual(['quota.json']);
  expect(fs.statSync(dir).mode & 0o777).toBe(0o755);
  fs.mkdirSync(`${dir}/shared`, { mode: 0o755 });
  fs.chmodSync(`${dir}/shared`, 0o755);
  writeCache(`${dir}/shared/new/quota.json`, readCache(`${dir}/none.json`));
  expect(fs.statSync(`${dir}/shared`).mode & 0o777).toBe(0o755);
  expect(fs.statSync(`${dir}/shared/new`).mode & 0o777).toBe(0o700);
}));

test('a symlink anywhere on the cache path is refused', () => withDir((dir) => {
  fs.mkdirSync(`${dir}/real/deep`, { recursive: true });
  fs.symlinkSync(`${dir}/real`, `${dir}/link`);
  const path = `${dir}/link/deep/quota.json`;
  expect(() => writeCache(path, readCache(`${dir}/none.json`))).toThrow(/symlink/);
  expect(() => readCache(path)).toThrow(/symlink/);
  expect(() => updateCache(`${dir}/link/new/quota.json`, (c) => c)).toThrow(/symlink/);
  expect(fs.readdirSync(`${dir}/real/deep`)).toEqual([]);
}));

test('updateCache re-reads holds under a sibling lock and removes the lock', () => withDir((dir) => {
  const path = `${dir}/quota.json`;
  const stale = readCache(path);
  updateCache(path, (c) => setHold(c, 'openai', iso(NOW + 3600000), NOW));
  const next = updateCache(path, (disk) => remember(disk, liveIo(), NOW, HUB));
  expect(next.holds).toEqual({ openai: iso(NOW + 3600000) });
  expect(readCache(path).holds).toEqual({ openai: iso(NOW + 3600000) });
  expect(stale.holds).toEqual({});
  expect(fs.readdirSync(dir)).toEqual(['quota.json']);
  fs.mkdirSync(`${path}.lock`);
  const old = new Date(Date.now() - 120000);
  fs.utimesSync(`${path}.lock`, old, old);
  expect(updateCache(path, (c) => c).holds).toEqual({ openai: iso(NOW + 3600000) });
  expect(fs.readdirSync(dir)).toEqual(['quota.json']);
}));

test('a successful hub inventory prunes removed seats; a failed seat keeps its last-good reading', () => {
  const first = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW, HUB);
  const [c1, c2, x1, x2] = liveIo();
  const next = remember(first, [c2, x1, failed('x2', 'codex', { workspaceId: 'ws-2' })], NOW + 1000, HUB);
  expect(keys(next)).toEqual([c2, x1, x2].map(accountKey).sort());
  expect(next.accounts[accountKey(x2)].checkedAt).toBe(iso(NOW));
  expect(next.accounts[accountKey(x2)].attempt).toEqual({ at: iso(NOW + 1000), ok: false });
  expect(fromCache(next, NOW + 1000)).toHaveLength(3);
  expect(keys(remember(first, [c2], NOW + 1000))).toEqual(keys(first));
  expect(keys(remember(first, [c2], NOW + 1000, ['claudeAgent']))).toEqual([c2, x1, x2].map(accountKey).sort());
  expect(next.accounts[accountKey(c1)]).toBeUndefined();
});

test('duplicate identities store the first reading, as pacing does', () => {
  const a = account('a', 'codex', [weekly(10)], { workspaceId: 'w' });
  const b = account('b', 'codex', [weekly(90)], { workspaceId: 'w' });
  const cache = remember(readCache('/nonexistent/quota.json'), [a, b], NOW, HUB);
  expect(Object.values(cache.accounts).map((e) => e.usageLimits.windows[0].usedPercent)).toEqual([10]);
});

test('malformed readings never overwrite last-good telemetry and mark attempt.ok=false', () => {
  const first = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW, HUB);
  const base = liveIo()[1];
  const bad = [
    { ...base, usageLimits: { ...base.usageLimits, windows: [null] } },
    { ...base, usageLimits: { ...base.usageLimits, windows: [weekly(5), null] } },
    { ...base, usageLimits: { ...base.usageLimits, windows: [scoped('Fable', 5)] } },
    { ...base, usageLimits: { ...base.usageLimits, windows: [weekly(-5)] } },
    uncorroborated('c2', 'claudeAgent', [weekly(5)], { email: 'seat2@example.test' }),
  ];
  for (const reading of bad) {
    const next = remember(first, [reading], NOW + 1000, HUB);
    expect(next.accounts[accountKey(base)]).toEqual({
      ...first.accounts[accountKey(base)],
      attempt: { at: iso(NOW + 1000), ok: false },
    });
    const [filled] = fillFailed(first, [reading], NOW + 1000);
    expect(filled.usageLimits.windows[0].usedPercent).toBe(42);
    expect(filled.attempt.ok).toBe(false);
  }
});

test('cached windows hold fixed id and label tokens and verified corroboration only', () => {
  const raw = account('r', 'claudeAgent', [{ ...weekly(10), id: 'seven_day', label: 'label-sentinel' },
    { ...scoped('Fable', 5), id: 'seven_day_id-sentinel', label: 'Weekly · Fable label-sentinel' }]);
  const text = JSON.stringify(remember(readCache('/nonexistent/quota.json'), [raw], NOW, HUB));
  expect(text).not.toContain('sentinel');
  const entry = Object.values(JSON.parse(text).accounts)[0];
  expect(entry.usageLimits.windows.map((w) => [w.id, w.label])).toEqual([['seven_day', 'seven_day'],
    ['seven_day_fable', 'seven_day_fable']]);
  expect(entry.usageLimits.notApplicable).toEqual({ session: 'verified Claude weekly-only response' });
});

test('a symlink before a .. segment is refused although the resolved path has none', () => withDir((dir) => {
  fs.mkdirSync(`${dir}/other/sub`, { recursive: true });
  fs.symlinkSync(`${dir}/other/sub`, `${dir}/alias`);
  const path = `${dir}/alias/../q.json`;
  expect(() => readCache(path)).toThrow(/symlink/);
  expect(() => writeCache(path, readCache(`${dir}/none.json`))).toThrow(/symlink/);
  expect(() => updateCache(path, (c) => c)).toThrow(/symlink/);
  const cwd = process.cwd();
  process.chdir(dir);
  try { expect(() => writeCache('alias/../q.json', readCache(`${dir}/none.json`))).toThrow(/symlink/); }
  finally { process.chdir(cwd); }
  expect(fs.readdirSync(`${dir}/other`)).toEqual(['sub']);
  expect(fs.readdirSync(dir).sort()).toEqual(['alias', 'other']);
}));

test('a delayed older successful probe never overwrites a newer failure attempt or inventory stamp', () => {
  const [c1, c2] = liveIo();
  const t0 = NOW;
  const t1 = NOW + 10_000;
  const t2 = NOW + 20_000;
  const seeded = remember(readCache('/nonexistent/quota.json'), [c1, c2], t0, HUB);
  // Newer probe at t2 records a 429 seat failure for c2 and an inventory failure for codex.
  const newerFailure = remember(
    seeded,
    [c1, failed('c2', 'claudeAgent', { email: 'seat2@example.test' })],
    t2,
    ['claudeAgent'],
    { codex: { at: iso(t2), ok: false } },
  );
  expect(newerFailure.accounts[accountKey(c2)].attempt).toEqual({ at: iso(t2), ok: false });
  expect(newerFailure.inventory.codex).toEqual({ at: iso(t2), ok: false });

  // Delayed older probe from t1 arrives with a successful c2 reading and successful codex inventory.
  const olderC2 = { ...c2, usageLimits: { ...c2.usageLimits, checkedAt: iso(t1) } };
  const afterDelayed = remember(
    newerFailure,
    [c1, olderC2],
    t1,
    HUB,
    { claudeAgent: { at: iso(t1), ok: true }, codex: { at: iso(t1), ok: true } },
  );
  // Newer failure provenance must survive for both the seat attempt and driver inventory.
  expect(afterDelayed.accounts[accountKey(c2)].attempt).toEqual({ at: iso(t2), ok: false });
  expect(afterDelayed.inventory.codex).toEqual({ at: iso(t2), ok: false });
  expect(afterDelayed.inventory.claudeAgent).toEqual({ at: iso(t2), ok: true });
  const restored = fromCache(afterDelayed, t2 + 1000, ['claudeAgent']);
  expect(restored.find((a) => a.id === accountKey(c2)).attempt.ok).toBe(false);
});

test('delayed probe does not resurrect a seat pruned by a newer successful inventory', () => {
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const seatA = (used, atMs) => ({
    ...account('a', 'codex', [weekly(used, 24, 'primary')], { workspaceId: 'ws-a' }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 24, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const seatB = (used, atMs) => ({
    ...account('b', 'codex', [weekly(used, 24, 'primary')], { workspaceId: 'ws-b' }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 24, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(seatA(20, t0));
  const keyB = accountKey(seatB(20, t0));

  const seeded = remember(readCache('/nonexistent/quota.json'), [seatA(20, t0), seatB(20, t0)], t0, ['codex']);
  expect(keys(seeded)).toEqual([keyA, keyB].sort());

  // Newer t+2s inventory leaves only exhausted seat A and prunes seat B.
  const pruned = remember(seeded, [seatA(100, t2)], t2, ['codex']);
  expect(keys(pruned)).toEqual([keyA]);

  // Delayed t+1s probe arrives with [A (healthy), B (healthy)] and refreshed: ['codex'].
  const afterDelayed = remember(pruned, [seatA(20, t1), seatB(20, t1)], t1, ['codex']);
  expect(afterDelayed.accounts[keyB]).toBeUndefined();
  expect(afterDelayed.accounts[keyA].usageLimits.windows[0].usedPercent).toBe(100);
  expect(afterDelayed.accounts[keyA].attempt).toEqual({ at: iso(t2), ok: true });

  const readAt = t2 + 1_000;
  const restored = fromCache(restorableCache(afterDelayed, readAt), readAt);
  const pools = pacePools(restored, { now: readAt, inventory: afterDelayed.inventory });
  expect(pools.openai).toMatchObject({ state: 'exhausted', knownAccounts: 1, viableAccounts: 0 });
});

test('expiring last-good windows demote a fresh failed attempt to a windowless failure until attempt ages past 6h', () => {
  const T = NOW + 6 * 3600_000 - 1_000; // last-good B at NOW is 5h59m59s old at T
  const readAt = T + 2_000; // at T + 2s, B's windows are 6h0m01s old (expired), while attempt.at is 2s old
  const seatA = {
    ...account('a', 'codex', [weekly(20, 84, 'primary')], { workspaceId: 'ws-a' }),
    usageLimits: {
      checkedAt: iso(T),
      windows: [weekly(20, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  };
  const seatB = account('b', 'codex', [weekly(50, 84, 'primary')], { workspaceId: 'ws-b' });
  const keyA = accountKey(seatA);
  const keyB = accountKey(seatB);

  const initial = remember(readCache('/nonexistent/quota.json'), [seatB], NOW, ['codex']);
  const failedAtT = remember(
    initial,
    [seatA, failed('b', 'codex', { workspaceId: 'ws-b' })],
    T,
    ['codex'],
  );
  expect(failedAtT.accounts[keyB].checkedAt).toBe(iso(NOW));
  expect(failedAtT.accounts[keyB].attempt).toEqual({ at: iso(T), ok: false });

  // Cached read at T + 2s must demote B to windowless failure and keep partial/degraded intact.
  const restorable = restorableCache(failedAtT, readAt);
  expect(restorable.accounts[keyB]).toEqual({ driver: 'codex', attempt: { at: iso(T), ok: false } });
  const rows = fromCache(restorable, readAt, ['codex']);
  expect(rows.find((r) => r.id === keyB)).toMatchObject({
    driver: 'codex',
    attempt: { at: iso(T), ok: false },
    usageLimits: { windows: [], unavailable: { reason: 'probeFailed' } },
  });
  const pool = pacePool('openai', rows, { now: readAt, inventory: restorable.inventory });
  expect(pool).toMatchObject({ knownAccounts: 1, degradedAccounts: 1, partial: true, degraded: true });

  // remember() at T + 2s (e.g. non-codex refresh) also demotes B without persisting expired usageLimits.
  const remembered = remember(failedAtT, [], readAt, []);
  expect(remembered.accounts[keyB]).toEqual({ driver: 'codex', attempt: { at: iso(T), ok: false } });
  expect(remembered.accounts[keyA]).toBeDefined();

  // Direct fromCache on raw cache at T + 2s also preserves the windowless failure.
  expect(fromCache(failedAtT, readAt, ['codex']).find((r) => r.id === keyB)).toMatchObject({
    driver: 'codex',
    attempt: { at: iso(T), ok: false },
  });

  // Once attempt.at ages past 6h, seat B expires cleanly on both read and write.
  const expiredAt = T + 6 * 3600_000 + 1;
  expect(restorableCache(failedAtT, expiredAt).accounts[keyB]).toBeUndefined();
  expect(fromCache(failedAtT, expiredAt, ['codex']).find((r) => r.id === keyB)).toBeUndefined();
  expect(remember(failedAtT, [], expiredAt, []).accounts[keyB]).toBeUndefined();
});

test('fast-clock +24h cache recovers immediately when clock steps back to now in remember and gather', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-cache-`);
  try {
    const future24h = NOW + 24 * 3600_000;
    const futureSeat = {
      ...account('x1', 'codex', [weekly(90, 24, 'primary')], { workspaceId: 'ws-1' }),
      usageLimits: {
        checkedAt: iso(future24h),
        windows: [weekly(90, 24, 'primary')],
        notApplicable: { session: 'verified Codex weekly-only response' },
      },
    };
    const nowSeat = {
      ...account('x1', 'codex', [weekly(20, 84, 'primary')], { workspaceId: 'ws-1' }),
      usageLimits: {
        checkedAt: iso(NOW),
        windows: [weekly(20, 84, 'primary')],
        notApplicable: { session: 'verified Codex weekly-only response' },
      },
    };
    const key = accountKey(nowSeat);
    const fastCache = remember(readCache('/nonexistent/quota.json'), [futureSeat], future24h, ['codex']);
    expect(fastCache.fetchedAt).toBe(iso(future24h));

    // Stepping clock back to NOW discards >5m future timestamps in remember().
    const recovered = remember(fastCache, [nowSeat], NOW, ['codex']);
    expect(recovered.fetchedAt).toBe(iso(NOW));
    expect(recovered.inventory.codex).toEqual({ at: iso(NOW), ok: true });
    expect(recovered.accounts[key].checkedAt).toBe(iso(NOW));
    expect(recovered.accounts[key].usageLimits.windows[0].usedPercent).toBe(20);
    const pools = pacePools(fromCache(recovered, NOW), { now: NOW, inventory: recovered.inventory });
    expect(pools.openai).toMatchObject({ state: 'ok', knownAccounts: 1 });

    // Through gather(): hub failure drops far-future disk.fetchedAt instead of preserving +24h,
    // and subsequent usage snapshot recovers cleanly at NOW.
    const cachePath = `${dir}/quota.json`;
    writeCache(cachePath, fastCache);
    const failedGather = await gather({
      usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }],
      cachePath,
      now: NOW,
    });
    expect(failedGather.hubError).toBe('hub unavailable');
    expect(readCache(cachePath).fetchedAt).toBeNull();

    writeCache(cachePath, fastCache);
    const okGather = await gather({
      usage: [hub([nowSeat], NOW)],
      cachePath,
      now: NOW,
    });
    expect(okGather.pools.openai).toMatchObject({ state: 'ok', knownAccounts: 1 });
    expect(readCache(cachePath).fetchedAt).toBe(iso(NOW));
    expect(readCache(cachePath).inventory.codex).toEqual({ at: iso(NOW), ok: true });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('future skew up to 5m (+10s) preserves concurrent newer probes while +6m is discarded and replaced', () => {
  const plus10s = NOW + 10_000;
  const plus6m = NOW + 6 * 60_000;
  const seatAt = (used, atMs) => ({
    ...account('x1', 'codex', [weekly(used, 84, 'primary')], { workspaceId: 'ws-1' }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const key = accountKey(seatAt(20, NOW));

  const within5m = remember(readCache('/nonexistent/quota.json'), [seatAt(80, plus10s)], plus10s, ['codex']);
  const keptConcurrent = remember(within5m, [seatAt(20, NOW)], NOW, ['codex']);
  expect(keptConcurrent.fetchedAt).toBe(iso(plus10s));
  expect(keptConcurrent.inventory.codex).toEqual({ at: iso(plus10s), ok: true });
  expect(keptConcurrent.accounts[key].checkedAt).toBe(iso(plus10s));
  expect(keptConcurrent.accounts[key].usageLimits.windows[0].usedPercent).toBe(80);

  const beyond5m = remember(readCache('/nonexistent/quota.json'), [seatAt(80, plus6m)], plus6m, ['codex']);
  const replaced = remember(beyond5m, [seatAt(20, NOW)], NOW, ['codex']);
  expect(replaced.fetchedAt).toBe(iso(NOW));
  expect(replaced.inventory.codex).toEqual({ at: iso(NOW), ok: true });
  expect(replaced.accounts[key].checkedAt).toBe(iso(NOW));
  expect(replaced.accounts[key].usageLimits.windows[0].usedPercent).toBe(20);
});

test('cohort manifest preserves later exhausted cohort, invalidates pruned/empty cohorts, and keeps 10.2.1 rollback compatibility', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-cohort-`);
  const codexSeat = (id, ws, windows, atMs) => ({
    ...account(id, 'codex', windows, { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows,
      ...(windows.some((w) => w.kind === 'session') ? {} : { notApplicable: { session: 'verified Codex weekly-only response' } }),
    },
  });
  const t0 = NOW;
  const t10m = NOW + 10 * 60_000;
  const t20m = NOW + 20 * 60_000;
  const t2h = NOW + 2 * 3600_000;

  try {
    // 1. Repro A: T0 [A 10%, B 10%] -> T10m [A fail, B 100%] -> T20m [A fail, B fail] => exhausted + verifier held.
    const cacheA = `${dir}/a.json`;
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', [weekly(10, 70, 'primary')], t0), codexSeat('b', 'ws-b', [weekly(10, 70, 'primary')], t0)], t0)],
      cachePath: cacheA,
      now: t0,
    });
    await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), codexSeat('b', 'ws-b', [weekly(100, 70, 'primary')], t10m)], t10m)],
      cachePath: cacheA,
      now: t10m,
    });
    const reproA = await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t20m)],
      cachePath: cacheA,
      now: t20m,
    });
    expect(reproA.pools.openai).toMatchObject({
      state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
    });
    const verifier = pick({ role: 'axstack-verifier', pools: reproA.pools, settings: settings() });
    expect(verifier.action).toBe('held');

    // 2. Repro B1 (pruned sibling): T0 [A 95%, B 10%] -> T10m [A fail] (B pruned) => unknown, never false reserve.
    const cacheB1 = `${dir}/b1.json`;
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', [weekly(95, 70, 'primary')], t0), codexSeat('b', 'ws-b', [weekly(10, 70, 'primary')], t0)], t0)],
      cachePath: cacheB1,
      now: t0,
    });
    const reproB1 = await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t10m)],
      cachePath: cacheB1,
      now: t10m,
    });
    expect(reproB1.pools.openai).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
    expect(reproB1.pools.openai.historicalBlock).toBeUndefined();
    expect(readCache(cacheB1).cohorts.codex).toBeUndefined();

    // 3. Repro B2 (expired 5h exhaustion with older 5% sibling):
    // T0 [A 95%, B 10%] -> T10m [A fail, B 10% weekly + 100% 5h reset +1h] -> T+2h both fail => unknown.
    const cacheB2 = `${dir}/b2.json`;
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', [weekly(95, 70, 'primary')], t0), codexSeat('b', 'ws-b', [weekly(10, 70, 'primary')], t0)], t0)],
      cachePath: cacheB2,
      now: t0,
    });
    await gather({
      usage: [hub([
        failed('a', 'codex', { workspaceId: 'ws-a' }),
        codexSeat('b', 'ws-b', [weekly(10, 70, 'primary'), session(100, 1)], t10m),
      ], t10m)],
      cachePath: cacheB2,
      now: t10m,
    });
    const reproB2 = await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t2h)],
      cachePath: cacheB2,
      now: t2h,
    });
    expect(reproB2.pools.openai).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
    expect(reproB2.pools.openai.historicalBlock).toBeUndefined();

    // 4. Multi-timestamp single probe: T0 [A (T-10s, 95%), B (T-2s, 10%)] -> all fail later => unknown (47.5% mean).
    const cacheMulti = `${dir}/multi.json`;
    await gather({
      usage: [hub([
        codexSeat('a', 'ws-a', [weekly(95, 70, 'primary')], t0 - 10_000),
        codexSeat('b', 'ws-b', [weekly(10, 70, 'primary')], t0 - 2_000),
      ], t0)],
      cachePath: cacheMulti,
      now: t0,
    });
    const multiFailed = await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t10m)],
      cachePath: cacheMulti,
      now: t10m,
    });
    expect(multiFailed.pools.openai).toMatchObject({ state: 'unknown', stale: true, degraded: true, knownAccounts: 0 });
    expect(multiFailed.pools.openai.historicalBlock).toBeUndefined();

    // 5. Ghost block after empty inventory: T0 [A 100%] -> T10m [] => unknown.
    const cacheEmpty = `${dir}/empty.json`;
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', [weekly(100, 70, 'primary')], t0)], t0)],
      cachePath: cacheEmpty,
      now: t0,
    });
    const afterEmpty = await gather({
      usage: [hub([], t10m)],
      cachePath: cacheEmpty,
      now: t10m,
    });
    expect(afterEmpty.pools.openai).toMatchObject({ state: 'unknown', knownAccounts: 0, degradedAccounts: 0 });
    expect(readCache(cacheEmpty).cohorts.codex).toBeUndefined();

    // 6. 10.2.1 rollback compatibility: cache JSON with NO cohorts key and 1 unexpired exhausted seat preserves exhausted;
    // mixed-epoch cache with NO cohorts key drops to unknown.
    const keyA = accountKey(codexSeat('a', 'ws-a', [weekly(100, 70, 'primary')], t0));
    const keyB = accountKey(codexSeat('b', 'ws-b', [weekly(10, 70, 'primary')], t0));
    const cacheLegacyOne = `${dir}/legacy-one.json`;
    fs.writeFileSync(cacheLegacyOne, JSON.stringify({
      version: 1,
      fetchedAt: iso(t0),
      holds: {},
      inventory: { codex: { at: iso(t0), ok: true } },
      accounts: {
        [keyA]: {
          driver: 'codex',
          checkedAt: iso(t0),
          attempt: { at: iso(t0), ok: true },
          usageLimits: {
            checkedAt: iso(t0),
            windows: [weekly(100, 70, 'primary')],
            notApplicable: { session: 'verified Codex weekly-only response' },
          },
        },
      },
    }), { mode: 0o600 });
    expect(readCache(cacheLegacyOne).cohorts).toBeUndefined();
    const legacyOne = await gather({
      usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }],
      cachePath: cacheLegacyOne,
      now: t10m,
    });
    expect(legacyOne.pools.openai).toMatchObject({ state: 'exhausted', stale: true, historicalBlock: true });

    const cacheLegacyMixed = `${dir}/legacy-mixed.json`;
    fs.writeFileSync(cacheLegacyMixed, JSON.stringify({
      version: 1,
      fetchedAt: iso(t10m),
      holds: {},
      inventory: { codex: { at: iso(t10m), ok: true } },
      accounts: {
        [keyA]: {
          driver: 'codex',
          checkedAt: iso(t10m),
          attempt: { at: iso(t10m), ok: true },
          usageLimits: {
            checkedAt: iso(t10m),
            windows: [weekly(100, 70, 'primary')],
            notApplicable: { session: 'verified Codex weekly-only response' },
          },
        },
        [keyB]: {
          driver: 'codex',
          checkedAt: iso(t0),
          attempt: { at: iso(t10m), ok: false },
          usageLimits: {
            checkedAt: iso(t0),
            windows: [weekly(10, 70, 'primary')],
            notApplicable: { session: 'verified Codex weekly-only response' },
          },
        },
      },
    }), { mode: 0o600 });
    const legacyMixed = await gather({
      usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }],
      cachePath: cacheLegacyMixed,
      now: t20m,
      noCache: true,
    });
    expect(legacyMixed.pools.openai).toMatchObject({ state: 'unknown', stale: true });
    expect(legacyMixed.pools.openai.historicalBlock).toBeUndefined();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('authoritative reconciliation preserves holds at decisionNow, fails closed on future hub cache, and reconciles newer same-clock live readings', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-reconcile-`);
  const codexSeat = (used, atMs) => ({
    ...account('x1', 'codex', [weekly(used, 70, 'primary')], { workspaceId: 'ws-1' }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 70, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  try {
    // 3. Manual hold expiring at now + 2m is NOT prematurely expired when winning concurrent write is stamped at now + 4m.
    const cacheHold = `${dir}/hold.json`;
    const tPlus2m = NOW + 2 * 60_000;
    const tPlus4m = NOW + 4 * 60_000;
    let winning = remember(readCache('/nonexistent/quota.json'), [codexSeat(10, tPlus4m)], tPlus4m, ['codex']);
    winning = setHold(winning, 'openai', iso(tPlus2m), NOW);
    writeCache(cacheHold, winning);
    const holdRes = await gather({
      usage: [hub([codexSeat(10, NOW)], NOW)],
      cachePath: cacheHold,
      now: NOW,
    });
    expect(holdRes.pools.openai).toMatchObject({ state: 'exhausted', hold: iso(tPlus2m) });

    // 4. Losing T=1 probe with hubError preserves newer T=2 healthy cache on disk for merge ordering,
    // fails closed to unknown at T=1 (never promoting a future timestamp to ok), and recovers at now=T=2.
    const cacheHubErr = `${dir}/huberr.json`;
    const t2 = NOW + 10_000;
    const claudeSeat = {
      ...account('c1', 'claudeAgent', [weekly(20, 70)], { email: 'seat1@example.test' }),
      usageLimits: {
        checkedAt: iso(t2),
        windows: [weekly(20, 70)],
        notApplicable: { session: 'verified Claude weekly-only response' },
      },
    };
    writeCache(cacheHubErr, remember(readCache('/nonexistent/quota.json'), [claudeSeat, codexSeat(20, t2)], t2, HUB));
    const hubErrRes = await gather({
      usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }],
      cachePath: cacheHubErr,
      now: NOW,
      readingClock: true,
    });
    expect(hubErrRes.pools.claude).toMatchObject({
      state: 'unknown', degraded: true, knownAccounts: 0, oldestCheckedAt: null,
    });
    expect(hubErrRes.pools.openai).toMatchObject({
      state: 'unknown', degraded: true, knownAccounts: 0, oldestCheckedAt: null,
    });
    const preservedDisk = readCache(cacheHubErr);
    expect(preservedDisk.inventory.claudeAgent).toEqual({ at: iso(t2), ok: true });
    expect(preservedDisk.inventory.codex).toEqual({ at: iso(t2), ok: true });
    const sHub = settings();
    sHub.usageLimitSources = {};
    const followUp = await gather({
      settings: sHub,
      cachePath: cacheHubErr,
      now: t2,
      readingClock: true,
    });
    expect(followUp.pools.claude).toMatchObject({
      state: 'ok', degraded: false, knownAccounts: 1, oldestCheckedAt: iso(t2),
    });
    expect(followUp.pools.openai).toMatchObject({
      state: 'ok', degraded: false, knownAccounts: 1, oldestCheckedAt: iso(t2),
    });

    // 5. Live probe with older reading (checkedAt = T0) vs newer disk reading (checkedAt = T1, exhausted) at same wall clock now = T1.
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const t0 = NOW - 30_000;
    const t1 = NOW;
    const resets = iso(t1 + 70 * 3600_000);
    fs.writeFileSync(`${dir}/t3/caches/antigravity.json`, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(t0),
      usageLimits: {
        checkedAt: iso(t0),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));
    const cacheLive = `${dir}/live-same-clock.json`;
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });
    writeCache(cacheLive, {
      version: 1,
      fetchedAt: null,
      holds: {},
      inventory: { antigravity: { at: iso(t1), ok: true } },
      cohorts: { antigravity: { at: iso(t1), members: [{ key: keyG, checkedAt: iso(t1) }] } },
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: iso(t1),
          attempt: { at: iso(t1), ok: true },
          usageLimits: {
            checkedAt: iso(t1),
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
          },
        },
      },
    });
    const liveSameClock = await gather({
      settings: s,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: cacheLive,
      now: t1,
    });
    expect(liveSameClock.pools.google).toMatchObject({ state: 'exhausted', knownAccounts: 1, viableAccounts: 0 });
    const afterSameClock = readCache(cacheLive);
    expect(afterSameClock.accounts[keyG].attempt).toEqual({ at: iso(t1), ok: true });
    expect(afterSameClock.cohorts.antigravity.at).toBe(iso(t1));

    // Querying again at T1 + 1s must keep the verified exhausted reading verbatim without forging attempt.at or cohort.at.
    const liveNextSec = await gather({
      settings: s,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: cacheLive,
      now: t1 + 1_000,
    });
    expect(liveNextSec.pools.google).toMatchObject({ state: 'exhausted', knownAccounts: 1, viableAccounts: 0 });
    const afterNextSec = readCache(cacheLive);
    expect(afterNextSec.accounts[keyG].attempt).toEqual({ at: iso(t1), ok: true });
    expect(afterNextSec.cohorts.antigravity.at).toBe(iso(t1));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clock rollback never promotes future cached Google availability or overrides current exhaustion', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-rollback-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const tFuture = NOW + 60_000;
    const resets = iso(tFuture + 84 * 3600_000);
    const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));

    const seedCache = async (cachePath) => {
      writeAgy(20, tFuture);
      const seeded = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: tFuture,
        readingClock: true,
      });
      expect(seeded.pools.google).toMatchObject({ state: 'ok', knownAccounts: 1, oldestCheckedAt: iso(tFuture) });
    };

    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      // Case A: future T+60s antigravity.json remains in place during clock rollback to T.
      const cacheA = `${dir}/rollback-a-${modeLabel}.json`;
      await seedCache(cacheA);
      const resA = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath: cacheA,
        now: NOW,
        readingClock: true,
        ...opts,
      });
      expect(resA.pools.google, `Case A (${modeLabel})`).toMatchObject({
        state: 'unknown', degraded: true, knownAccounts: 0, quotaPressure: null, oldestCheckedAt: null,
      });
      expect(classificationTarget({ pools: resA.pools, settings: s, catalogs: catalogs() }), `Case A target (${modeLabel})`).toBeNull();

      // Case B: valid current T antigravity.json reports 100% weekly used (exhausted).
      const cacheB = `${dir}/rollback-b-${modeLabel}.json`;
      await seedCache(cacheB);
      writeAgy(100, NOW);
      const resB = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath: cacheB,
        now: NOW,
        readingClock: true,
        ...opts,
      });
      expect(resB.pools.google, `Case B (${modeLabel})`).toMatchObject({
        state: 'exhausted', knownAccounts: 1, viableAccounts: 0, oldestCheckedAt: iso(NOW),
      });
      expect(classificationTarget({ pools: resB.pools, settings: s, catalogs: catalogs() }), `Case B target (${modeLabel})`).toBeNull();
    }

    // Delayed healthy probe at T loses to newer T+10s exhaustion or HTTP 429 failure without emitting future oldestCheckedAt.
    const t2 = NOW + 10_000;
    const codexAt = (used, atMs) => ({
      ...account('x1', 'codex', [weekly(used, 70, 'primary')], { workspaceId: 'ws-1' }),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [weekly(used, 70, 'primary')],
        notApplicable: { session: 'verified Codex weekly-only response' },
      },
    });
    const cacheExh = `${dir}/delayed-exh.json`;
    writeCache(cacheExh, remember(readCache('/nonexistent/quota.json'), [codexAt(100, t2)], t2, ['codex']));
    const exhRes = await gather({
      usage: [hub([codexAt(10, NOW)], NOW)],
      cachePath: cacheExh,
      now: NOW,
      readingClock: true,
    });
    expect(exhRes.pools.openai).toMatchObject({
      state: 'exhausted',
      stale: true,
      degraded: true,
      knownAccounts: 0,
      viableAccounts: 0,
      quotaPressure: null,
      remaining: null,
      oldestCheckedAt: null,
      historicalBlock: true,
    });
    expect(pick({ role: 'axstack-verifier', pools: exhRes.pools, settings: settings() }).action).toBe('held');

    const cache429 = `${dir}/delayed-429.json`;
    const seeded429 = remember(readCache('/nonexistent/quota.json'), [codexAt(20, NOW - 10_000)], NOW - 10_000, ['codex']);
    writeCache(cache429, remember(seeded429, [failed('x1', 'codex', { workspaceId: 'ws-1' })], t2, ['codex']));
    const failRes = await gather({
      usage: [hub([codexAt(10, NOW)], NOW)],
      cachePath: cache429,
      now: NOW,
      readingClock: true,
    });
    expect(failRes.pools.openai).toMatchObject({
      state: 'unknown', degraded: true, knownAccounts: 0, oldestCheckedAt: null,
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('real 10.2.1 legacy caches (no cohorts/inventory/attempt) preserve intact exhaustion and reject pruned siblings in both write and no-cache modes', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-legacy-v1-`);
  const t0 = NOW;
  const t100s = NOW + 100_000;
  const codexSeat = (id, ws, used) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(t0),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const legacyEntry = (used) => ({
    driver: 'codex',
    checkedAt: iso(t0),
    usageLimits: {
      checkedAt: iso(t0),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 100));
  const keyB = accountKey(codexSeat('b', 'ws-b', 10));

  try {
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      // Defect 2A: intact single exhausted legacy seat survives first upgraded per-seat failure.
      const cache2A = `${dir}/legacy-2a-${modeLabel}.json`;
      fs.writeFileSync(cache2A, JSON.stringify({
        version: 1,
        fetchedAt: iso(t0),
        holds: {},
        accounts: { [keyA]: legacyEntry(100) },
      }), { mode: 0o600 });
      expect(readCache(cache2A).cohorts).toBeUndefined();
      const res2A = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)],
        cachePath: cache2A,
        now: t100s,
        ...opts,
      });
      expect(res2A.pools.openai, `2A (${modeLabel})`).toMatchObject({
        state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
      });
      expect(pick({ role: 'axstack-verifier', pools: res2A.pools, settings: settings() }).action, `2A pick (${modeLabel})`).toBe('held');
      if (modeLabel === 'write') {
        expect(readCache(cache2A).cohorts.codex).toEqual({
          at: iso(t0),
          members: [{ key: keyA, checkedAt: iso(t0) }],
        });
      }

      // Defect 2B: pruned sibling in legacy cache invalidates cohort -> unknown (never invented reserve).
      const cache2B = `${dir}/legacy-2b-${modeLabel}.json`;
      fs.writeFileSync(cache2B, JSON.stringify({
        version: 1,
        fetchedAt: iso(t0),
        holds: {},
        accounts: { [keyA]: legacyEntry(95), [keyB]: legacyEntry(10) },
      }), { mode: 0o600 });
      const res2B = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)],
        cachePath: cache2B,
        now: t100s,
        ...opts,
      });
      expect(res2B.pools.openai, `2B (${modeLabel})`).toMatchObject({
        state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
      });
      expect(res2B.pools.openai.historicalBlock, `2B no block (${modeLabel})`).toBeUndefined();
      if (modeLabel === 'write') {
        expect(readCache(cache2B).cohorts.codex).toBeUndefined();
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('overlapping healthy runs (T vs T+1s) preserve local readings while empty local probes still fail closed', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-overlap-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const seatAt = (id, driver, used, atMs, extra = {}) => ({
    ...account(id, driver, [weekly(used, 84, driver === 'codex' ? 'primary' : 'seven_day')], extra),
    attempt: { at: iso(atMs), ok: true },
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, driver === 'codex' ? 'primary' : 'seven_day')],
      notApplicable: { session: driver === 'codex' ? 'verified Codex weekly-only response' : 'verified Claude weekly-only response' },
    },
  });
  const agyAt = (remainingFraction, atMs) => ({
    ...agy({ neonWeekly: remainingFraction, threeP: false }),
    checkedAt: iso(atMs),
  });
  const s = settings();

  try {
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/overlap-${modeLabel}.json`;
      // Run B finishes first at T+1s with healthy readings across all three labs.
      const runB = await gather({
        usage: [
          hub([seatAt('c1', 'claudeAgent', 25, t1, { email: 'c1@example.test' }), seatAt('x1', 'codex', 75, t1, { workspaceId: 'ws-1' })], t1),
          agyAt(0.65, t1),
        ],
        cachePath,
        now: t1,
        readingClock: true,
      });
      expect(runB.pools.claude.state, `seed claude (${modeLabel})`).toBe('ok');
      expect(runB.pools.openai.state, `seed openai (${modeLabel})`).toBe('behind');
      expect(runB.pools.google.state, `seed google (${modeLabel})`).toBe('ok');

      // Run A started at T with valid local readings: Claude 1.60x, OpenAI 0.40x, Google 1.40x.
      const runA = await gather({
        usage: [
          hub([seatAt('c1', 'claudeAgent', 20, t0, { email: 'c1@example.test' }), seatAt('x1', 'codex', 80, t0, { workspaceId: 'ws-1' })], t0),
          agyAt(0.7, t0),
        ],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(runA.pools.claude, `Run A claude (${modeLabel})`).toMatchObject({
        state: 'ok', knownAccounts: 1, degraded: false, oldestCheckedAt: iso(t0),
      });
      expect(runA.pools.claude.quotaPressure).toBeCloseTo(1.6);
      expect(runA.pools.openai, `Run A openai (${modeLabel})`).toMatchObject({
        state: 'behind', knownAccounts: 1, degraded: false, oldestCheckedAt: iso(t0),
      });
      expect(runA.pools.openai.quotaPressure).toBeCloseTo(0.4);
      expect(runA.pools.google, `Run A google (${modeLabel})`).toMatchObject({
        state: 'ok', knownAccounts: 1, degraded: false, oldestCheckedAt: iso(t0),
      });
      expect(runA.pools.google.quotaPressure).toBeCloseTo(1.4);

      const picked = pick({ role: 'axstack-driver', pools: runA.pools, settings: s, catalogs: catalogs() });
      expect(picked.action, `Run A pick (${modeLabel})`).toBe('pick');
      expect(picked.lab, `Run A picks claude over overdrawn openai (${modeLabel})`).toBe('claude');

      // Empty local probe (knownAccounts === 0) against future-only healthy cache still fails closed to unknown.
      const failedA = await gather({
        usage: [
          hub([failed('c1', 'claudeAgent', { email: 'c1@example.test' }), failed('x1', 'codex', { workspaceId: 'ws-1' })], t0),
          { id: 'agy', kind: 'antigravity', error: 'antigravity usage unavailable' },
        ],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      for (const lab of ['claude', 'openai', 'google']) {
        expect(failedA.pools[lab], `failed local ${lab} (${modeLabel})`).toMatchObject({
          state: 'unknown', degraded: true, knownAccounts: 0, quotaPressure: null, oldestCheckedAt: null,
        });
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clock catch-up through equality and recovery (T, T+59_999ms, T+60s, T+61s) keeps exhausted native Google blocked', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-catchup-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const tFuture = NOW + 60_000;
    const resets = iso(tFuture + 84 * 3600_000);
    const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));

    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/catchup-${modeLabel}.json`;
      writeAgy(20, tFuture);
      const seeded = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: tFuture,
        readingClock: true,
      });
      expect(seeded.pools.google).toMatchObject({ state: 'ok', knownAccounts: 1, oldestCheckedAt: iso(tFuture) });

      // Roll back to T, publish 100% used in antigravity.json at T, and leave that file unchanged.
      writeAgy(100, NOW);
      for (const [stepLabel, queryNow] of [
        ['T', NOW],
        ['T+59_999ms', NOW + 59_999],
        ['T+60s', NOW + 60_000],
        ['T+61s', NOW + 61_000],
      ]) {
        const res = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: queryNow,
          readingClock: true,
          ...opts,
        });
        expect(res.pools.google, `${stepLabel} (${modeLabel})`).toMatchObject({
          state: 'exhausted', knownAccounts: 1, viableAccounts: 0, oldestCheckedAt: iso(NOW),
        });
        expect(classificationTarget({ pools: res.pools, settings: s, catalogs: catalogs() }),
          `${stepLabel} classificationTarget (${modeLabel})`).toBeNull();
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('future-only Google block during rebalance cooldown reports degraded historicalBlock and never triggers emergency rebalance', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-future-block-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const tFuture = NOW + 60_000;
    const resets = iso(tFuture + 84 * 3600_000);
    const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));
    const healthyCodex = pacePool('openai', [account('x1', 'codex', [weekly(10, 84, 'primary')], { workspaceId: 'ws-1' })], { now: NOW });
    const idleGoogleOwner = {
      threadId: 'owner-g', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
      providerInstanceId: 'antigravity', model: 'gemini-4-neon', settled: false, archived: false, snoozed: false,
      pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
      pendingBackgroundTasks: [], pendingRequestCount: 0,
    };

    for (const [expectedState, usedPercent] of [['reserve', 95], ['exhausted', 100]]) {
      for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
        const cachePath = `${dir}/future-${expectedState}-${modeLabel}.json`;
        writeAgy(usedPercent, tFuture);
        const seeded = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: tFuture,
        });
        expect(seeded.pools.google.state).toBe(expectedState);

        // Roll back to T leaving future T+60s antigravity.json in place (agyError).
        const res = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: NOW,
          readingClock: true,
          ...opts,
        });
        expect(res.agyError, `${expectedState} (${modeLabel}) agyError`).toBeTruthy();
        expect(res.sources.agy, `${expectedState} (${modeLabel}) sources.agy`).toBe('unavailable');
        expect(res.pools.google, `${expectedState} (${modeLabel}) pool`).toMatchObject({
          state: expectedState,
          stale: true,
          degraded: true,
          knownAccounts: 0,
          viableAccounts: 0,
          quotaPressure: null,
          remaining: null,
          sessionRemaining: null,
          oldestCheckedAt: null,
          historicalBlock: true,
        });

        const rebal = planRebalance({
          threads: [idleGoogleOwner],
          pools: { ...res.pools, openai: healthyCodex },
          settings: s,
          catalogs: catalogs(),
          now: NOW,
          lastSwitched: { 'owner-g': iso(NOW - 1_000) },
        });
        expect(rebal.switches, `${expectedState} (${modeLabel}) no emergency switch`).toEqual([]);
        expect(rebal.skipped, `${expectedState} (${modeLabel}) skipped`).toContainEqual(
          expect.objectContaining({ threadId: 'owner-g', reason: 'unknown-current-pool' }),
        );

        expect(pick({ role: 'axstack-driver', lab: 'google', pools: res.pools, settings: s, catalogs: catalogs() }).action,
          `${expectedState} (${modeLabel}) pick blocks google`).toBe('held');
      }
    }

    // A real verified active manual hold at T still applies directly (not degraded historicalBlock).
    const holdCache = `${dir}/future-with-hold.json`;
    writeAgy(100, tFuture);
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: holdCache, now: tFuture });
    const holdUntil = iso(NOW + 3600_000);
    updateCache(holdCache, (c) => setHold(c, 'google', holdUntil, NOW));
    const heldRes = await gather({
      settings: s,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: holdCache,
      now: NOW,
      readingClock: true,
    });
    expect(heldRes.pools.google).toMatchObject({
      state: 'exhausted', hold: holdUntil, knownAccounts: 0, degraded: true, stale: false, oldestCheckedAt: null,
    });
    expect(heldRes.pools.google.historicalBlock).toBeUndefined();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('unverified 10.2.1 legacy Google cache never overrides fresh native reading or defers pruning', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-legacy-google-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    const tNative = NOW - 120_000;
    const tLegacyPast = NOW - 30_000;
    const tLegacyFuture = NOW + 60_000;
    const resets = iso(NOW + 84 * 3600_000);
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });
    const keyAbsent = accountKey({ driver: 'antigravity', id: 'retired-agy' });

    // Native antigravity.json: T-120s at 80% used -> 0.40x (behind).
    fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(tNative),
      usageLimits: {
        checkedAt: iso(tNative),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 80, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));

    const seedLegacy = (path, checkedMs, extraAccounts = {}) => {
      const payload = JSON.stringify({
        version: 1,
        fetchedAt: iso(tLegacyPast),
        holds: {},
        accounts: {
          [keyG]: {
            driver: 'antigravity',
            checkedAt: iso(checkedMs),
            usageLimits: {
              checkedAt: iso(checkedMs),
              windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 20, resetsAt: resets, windowDurationMins: 10080 }],
            },
          },
          ...extraAccounts,
        },
      });
      fs.writeFileSync(path, payload, { mode: 0o600 });
      return payload;
    };

    for (const [label, opts] of [
      ['write', {}],
      ['readOnly', { readOnly: true }],
      ['no-cache', { noCache: true }],
    ]) {
      const cachePath = `${dir}/legacy-past-${label}.json`;
      const before = seedLegacy(cachePath, tLegacyPast);
      const res = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: NOW,
        readingClock: true,
        ...opts,
      });
      expect(res.pools.google, `past legacy (${label})`).toMatchObject({
        state: 'behind', knownAccounts: 1, viableAccounts: 1, degraded: false, oldestCheckedAt: iso(tNative),
      });
      expect(res.pools.google.quotaPressure, `past legacy pressure (${label})`).toBeCloseTo(0.4);
      if (label === 'write') {
        const saved = readCache(cachePath);
        expect(saved.accounts[keyG].checkedAt).toBe(iso(tNative));
        expect(saved.accounts[keyG].attempt).toEqual({ at: iso(NOW), ok: true });
        expect(saved.cohorts.antigravity).toEqual({
          at: iso(NOW),
          members: [{ key: keyG, checkedAt: iso(tNative) }],
        });
      } else {
        expect(fs.readFileSync(cachePath, 'utf8'), `past legacy bytes (${label})`).toBe(before);
      }
    }

    // Legacy entry with bounded-future checkedAt (T+60s) + absent future legacy seat.
    for (const [label, opts] of [['write', {}], ['no-cache', { noCache: true }]]) {
      const cachePath = `${dir}/legacy-future-${label}.json`;
      const before = seedLegacy(cachePath, tLegacyFuture, {
        [keyAbsent]: {
          driver: 'antigravity',
          checkedAt: iso(tLegacyFuture),
          usageLimits: {
            checkedAt: iso(tLegacyFuture),
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 10, resetsAt: resets, windowDurationMins: 10080 }],
          },
        },
      });
      const res = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: NOW,
        readingClock: true,
        ...opts,
      });
      expect(res.pools.google, `future legacy (${label})`).toMatchObject({
        state: 'behind', knownAccounts: 1, viableAccounts: 1, degraded: false, oldestCheckedAt: iso(tNative),
      });
      expect(res.pools.google.quotaPressure, `future legacy pressure (${label})`).toBeCloseTo(0.4);
      if (label === 'write') {
        const saved = readCache(cachePath);
        expect(saved.accounts[keyAbsent]).toBeUndefined();
        expect(saved.accounts[keyG].checkedAt).toBe(iso(tNative));
        expect(saved.cohorts.antigravity).toEqual({
          at: iso(NOW),
          members: [{ key: keyG, checkedAt: iso(tNative) }],
        });
      } else {
        expect(fs.readFileSync(cachePath, 'utf8'), `future legacy bytes (${label})`).toBe(before);
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('native Google block (exhausted/reserve/throttled) persists at equality and catch-up and survives 390001ms expiry', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-native-block-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    const tFuture = NOW + 60_000;
    const tNative = NOW + 30_000;
    const tExpired = tNative + 390_001;
    const weeklyReset = iso(tFuture + 84 * 3600_000);
    const sessionReset = iso(tFuture + 2 * 3600_000);
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });

    const writeAgy = (windows, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: { checkedAt: iso(atMs), windows },
    }));

    const cases = [
      ['exhausted', [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: weeklyReset, windowDurationMins: 10080 }]],
      ['reserve', [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 95, resetsAt: weeklyReset, windowDurationMins: 10080 }]],
      ['throttled', [
        { id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 },
        { id: 'gemini-5h', kind: 'session', usedPercent: 95, resetsAt: sessionReset, windowDurationMins: 300 },
      ]],
    ];

    for (const [expectedState, windows] of cases) {
      for (const [stepLabel, queryNow] of [['equality T+60s', tFuture], ['catch-up T+61s', tFuture + 1_000]]) {
        const cachePath = `${dir}/f2-${expectedState}-${queryNow}.json`;
        // Seed verified healthy 20% Google at T+60s.
        writeAgy([{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 }], tFuture);
        const seeded = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: tFuture,
        });
        expect(seeded.pools.google.state).toBe('ok');

        // Publish native T+30s block and run gather at T+60s (or independently T+61s).
        writeAgy(windows, tNative);
        const blocked = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: queryNow,
          readingClock: true,
        });
        expect(blocked.pools.google, `${expectedState} @ ${stepLabel}`).toMatchObject({
          state: expectedState, knownAccounts: 1, oldestCheckedAt: iso(tNative),
        });
        const saved = readCache(cachePath);
        expect(saved.accounts[keyG].checkedAt, `${expectedState} persisted checkedAt @ ${stepLabel}`).toBe(iso(tNative));
        expect(saved.cohorts.antigravity, `${expectedState} persisted cohort @ ${stepLabel}`).toEqual({
          at: iso(queryNow),
          members: [{ key: keyG, checkedAt: iso(tNative) }],
        });

        // Advance past 390s native publication TTL (agyError) -> historicalBlock must survive from cache.
        const expired = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: tExpired,
        });
        expect(expired.agyError, `${expectedState} expired agyError @ ${stepLabel}`).toBeTruthy();
        expect(expired.sources.agy, `${expectedState} expired source @ ${stepLabel}`).toBe('cache');
        expect(expired.pools.google, `${expectedState} expired pool @ ${stepLabel}`).toMatchObject({
          state: expectedState, stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
        });
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('non-blocking rollback (Spec line 234): native 0.40x beats verified healthy 1.60x at equality and catch-up in all modes', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-nonblock-rollback-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    const tFuture = NOW + 60_000;
    const tNative = NOW + 30_000;
    const resets = iso(tFuture + 84 * 3600_000);
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });
    const writeAgy = (usedPercent, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: resets, windowDurationMins: 10080 }],
      },
    }));

    for (const [stepLabel, queryNow] of [['T+60s', tFuture], ['T+61s', tFuture + 1_000]]) {
      for (const [modeLabel, opts] of [['write', {}], ['readOnly', { readOnly: true }], ['no-cache', { noCache: true }]]) {
        const cachePath = `${dir}/nb-${queryNow}-${modeLabel}.json`;
        writeAgy(20, tFuture);
        const seeded = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: tFuture,
        });
        expect(seeded.pools.google.state).toBe('ok');
        expect(seeded.pools.google.quotaPressure).toBeCloseTo(1.6);
        const before = fs.readFileSync(cachePath, 'utf8');

        // Publish native T+30s at 80% used (~0.40x, behind).
        writeAgy(80, tNative);
        const res = await gather({
          settings: s,
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: queryNow,
          readingClock: true,
          ...opts,
        });
        expect(res.pools.google, `${stepLabel} (${modeLabel})`).toMatchObject({
          state: 'behind', knownAccounts: 1, viableAccounts: 1, degraded: false, oldestCheckedAt: iso(tNative),
        });
        expect(res.pools.google.quotaPressure, `${stepLabel} pressure (${modeLabel})`).toBeCloseTo(0.4);
        if (modeLabel === 'write') {
          expect(readCache(cachePath).accounts[keyG].checkedAt).toBe(iso(tNative));
        } else {
          expect(fs.readFileSync(cachePath, 'utf8'), `${stepLabel} bytes (${modeLabel})`).toBe(before);
        }
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('future-only Claude blocks recompute fable cleanly without leaking future used or elapsed', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-future-fable-`);
  try {
    const t0 = NOW;
    const t1 = NOW + 1_000;
    const claudeAt = (windows, atMs) => ({
      ...account('c1', 'claudeAgent', windows, { email: 'c1@example.test' }),
      attempt: { at: iso(atMs), ok: true },
      usageLimits: {
        checkedAt: iso(atMs),
        windows,
        ...(windows.some((w) => w.kind === 'session') ? {} : { notApplicable: { session: 'verified Claude weekly-only response' } }),
      },
    });
    const healthyLocal = claudeAt([weekly(20), scoped('Fable', 10)], t0);

    const scenarios = [
      ['exhausted', [weekly(100), scoped('Fable', 97)], false],
      ['throttled', [weekly(20), session(95), scoped('Fable', 97)], false],
      ['reserve-fable-97', [weekly(95), scoped('Fable', 97)], false],
      ['reserve-fable-10', [weekly(95), scoped('Fable', 10)], true],
    ];

    for (const [name, windows, expectedCouncilOk] of scenarios) {
      const expectedState = name.startsWith('reserve') ? 'reserve' : name;
      for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true }]]) {
        const cachePath = `${dir}/f3-${name}-${modeLabel}.json`;
        const runB = await gather({
          usage: [hub([claudeAt(windows, t1)], t1)],
          cachePath,
          now: t1,
        });
        expect(runB.pools.claude.state, `seed ${name}`).toBe(expectedState);

        const runA = await gather({
          usage: [hub([healthyLocal], t0)],
          cachePath,
          now: t0,
          readingClock: true,
          ...opts,
        });
        expect(runA.pools.claude, `${name} (${modeLabel})`).toMatchObject({
          state: expectedState,
          stale: true,
          degraded: true,
          knownAccounts: 0,
          viableAccounts: 0,
          quotaPressure: null,
          remaining: null,
          oldestCheckedAt: null,
          historicalBlock: true,
          fable: { used: null, elapsed: 0, autoOk: false, councilOk: expectedCouncilOk },
        });
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('disabling one of two exhausted Codex seats keeps remaining failed seat exhausted in write and no-cache modes', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-disable-exhausted-`);
  const t0 = NOW;
  const t100s = NOW + 100_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  try {
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/disable-exhausted-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 100, t0), codexSeat('b', 'ws-b', 100, t0)], t0)],
        cachePath,
        now: t0,
      });
      // Operator disables seat B while remaining seat A fails (429).
      const afterDisable = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)],
        cachePath,
        now: t100s,
        ...opts,
      });
      expect(afterDisable.pools.openai, `remaining exhausted (${modeLabel})`).toMatchObject({
        state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
      });
      expect(pick({ role: 'axstack-verifier', pools: afterDisable.pools, settings: settings() }).action,
        `verifier held (${modeLabel})`).toBe('held');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('clock rollback preserves strictly stronger observed Google block without overwriting future inventory provenance', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-rollback-google-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    const tFuture = NOW + 60_000;
    const tNative = NOW - 10_000;
    const tExpired = tNative + 390_001;
    const weeklyReset = iso(tFuture + 84 * 3600_000);
    const sessionReset = iso(tFuture + 2 * 3600_000);
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });

    const writeAgy = (windows, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: { checkedAt: iso(atMs), windows },
    }));

    const cases = [
      ['exhausted', [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: weeklyReset, windowDurationMins: 10080 }]],
      ['reserve', [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 95, resetsAt: weeklyReset, windowDurationMins: 10080 }]],
      ['throttled', [
        { id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 },
        { id: 'gemini-5h', kind: 'session', usedPercent: 95, resetsAt: sessionReset, windowDurationMins: 300 },
      ]],
    ];

    for (const [expectedState, windows] of cases) {
      const cachePath = `${dir}/rollback-persist-${expectedState}.json`;
      writeAgy([{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: weeklyReset, windowDurationMins: 10080 }], tFuture);
      const seeded = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: tFuture,
      });
      expect(seeded.pools.google.state).toBe('ok');

      // Roll clock back to NOW; publish strictly stronger native block at NOW - 10s.
      writeAgy(windows, tNative);
      const observed = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: NOW, readingClock: true,
      });
      expect(observed.pools.google, `${expectedState} @ NOW`).toMatchObject({
        state: expectedState, knownAccounts: 1, oldestCheckedAt: iso(tNative),
      });

      const saved = readCache(cachePath);
      expect(saved.inventory.antigravity, `${expectedState} keeps future inventory`).toEqual({ at: iso(tFuture), ok: true });
      expect(saved.accounts[keyG].checkedAt, `${expectedState} persists block checkedAt`).toBe(iso(tNative));
      expect(saved.accounts[keyG].attempt, `${expectedState} real observed attempt.at`).toEqual({ at: iso(NOW), ok: true });
      expect(saved.cohorts.antigravity, `${expectedState} persists observed cohort`).toEqual({
        at: iso(NOW),
        members: [{ key: keyG, checkedAt: iso(tNative) }],
      });

      // Advance clock past native 390s TTL without any intervening refresh -> historicalBlock must survive from cache.
      const expired = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: tExpired,
      });
      expect(expired.agyError, `${expectedState} expired agyError`).toBeTruthy();
      expect(expired.sources.agy, `${expectedState} expired source`).toBe('cache');
      expect(expired.pools.google, `${expectedState} expired pool`).toMatchObject({
        state: expectedState, stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
      });
      expect(pick({ role: 'axstack-driver', lab: 'google', pools: expired.pools, settings: s, catalogs: catalogs() }).action,
        `${expectedState} pick blocks google`).toBe('held');
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('overlapping hub 500, single-seat 429 and agyError restore exhaustion committed at now in write and no-cache modes', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-overlap-outage-`);
  const T = NOW;
  const resets = iso(T + 84 * 3600_000);
  const exhaustedCodex = {
    ...account('x1', 'codex', [weekly(100, 84, 'primary')], { email: 'x1@example.test' }),
    attempt: { at: iso(T), ok: true },
    usageLimits: {
      checkedAt: iso(T),
      windows: [{ id: 'primary', kind: 'weekly', label: 'primary', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  };
  const exhaustedGoogle = {
    id: 'antigravity',
    driver: 'antigravity',
    attempt: { at: iso(T), ok: true },
    usageLimits: {
      checkedAt: iso(T),
      windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: resets, windowDurationMins: 10080 }],
    },
  };

  let activeCachePath = null;
  let scenario = 'hub-500';
  let injected = false;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (activeCachePath && !injected) {
        injected = true;
        const seedRows = scenario === 'agy-error' ? [exhaustedCodex, exhaustedGoogle] : [exhaustedCodex];
        const seedDrivers = scenario === 'agy-error' ? ['codex', 'antigravity'] : ['codex'];
        writeCache(activeCachePath, remember(readCache(activeCachePath), seedRows, T, seedDrivers));
      }
      if (scenario === 'hub-500' || scenario === 'agy-error') return new Response('boom', { status: 500 });
      if (path.endsWith('auth-files')) {
        return Response.json({
          files: [
            { id: 'c1', auth_index: 'c1', provider: 'claude', email: 'c1@example.test' },
            { id: 'x1', auth_index: 'x1', provider: 'codex', email: 'x1@example.test' },
          ],
        });
      }
      const body = await req.json();
      if (body.auth_index === 'x1') return Response.json({ status_code: 429, body: '' });
      return Response.json({
        status_code: 200,
        body: JSON.stringify({
          five_hour: null,
          seven_day: { utilization: 20, resets_at: resets },
          limits: [{ kind: 'weekly_all', group: 'weekly', is_active: true, percent: 20, resets_at: resets, scope: null }],
        }),
      });
    },
  });

  try {
    const s = settings();
    s.usageLimitSources = {
      hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` },
    };
    const settingsPath = `${dir}/settings.json`;
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    for (const sc of ['hub-500', 'single-429', 'agy-error']) {
      scenario = sc;
      for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
        const cachePath = `${dir}/overlap-${sc}-${modeLabel}.json`;
        activeCachePath = cachePath;
        injected = false;
        const res = await gather({
          settings: s,
          settingsPath,
          cachePath,
          now: T,
          ...opts,
        });
        expect(res.pools.openai, `${sc} openai (${modeLabel})`).toMatchObject({
          state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
        });
        expect(pick({ role: 'axstack-verifier', pools: res.pools, settings: s }).action,
          `${sc} verifier (${modeLabel})`).toBe('held');
        if (sc === 'hub-500' || sc === 'agy-error') {
          expect(res.sources.hub, `${sc} sources.hub (${modeLabel})`).toBe('cache');
        }
        if (sc === 'agy-error') {
          expect(res.sources.agy, `${sc} sources.agy (${modeLabel})`).toBe('cache');
          expect(res.pools.google, `${sc} google (${modeLabel})`).toMatchObject({
            state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
          });
        }
      }
    }
  } finally {
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('failed Google publication preserves verified exhaustion against older healthy telemetry, clears on reset or newer healthy reading, and ignores legacy caches', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-failed-pub-`);
  try {
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));

    const t40 = NOW + 40_000;
    const t100 = NOW + 100_000;
    const t110 = NOW + 110_000;
    const t115 = NOW + 115_000;
    const t120 = NOW + 120_000;
    const tReset = NOW + 125_000;
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });

    const writeAgy = (usedPercent, atMs, resetMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt: iso(resetMs), windowDurationMins: 10080 }],
      },
    }));

    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/f2-${modeLabel}.json`;
      // 1. Verified 100% Google exhaustion at T=100s.
      writeAgy(100, t100, tReset);
      const seeded = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t100 });
      expect(seeded.pools.google.state).toBe('exhausted');

      // 2. Missing/failed publication at T=110s marks inventory.antigravity.ok = false.
      fs.rmSync(agyPath, { force: true });
      const failedPub = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t110 });
      expect(failedPub.agyError).toBeTruthy();
      expect(readCache(cachePath).inventory.antigravity).toEqual({ at: iso(t110), ok: false });

      // 3. Restoring 60s-older healthy 1.80x antigravity.json (checkedAt = 40s) at T=120s must stay exhausted.
      writeAgy(10, t40, t120 + 84 * 3600_000);
      const restoredOld = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t120, ...opts,
      });
      expect(restoredOld.pools.google, `older healthy blocked (${modeLabel})`).toMatchObject({ state: 'exhausted' });
      expect(pick({ role: 'axstack-driver', lab: 'google', pools: restoredOld.pools, settings: s, catalogs: catalogs() }).action,
        `pick held (${modeLabel})`).toBe('held');
      expect(classificationTarget({ pools: restoredOld.pools, settings: s, catalogs: catalogs() }),
        `classificationTarget null (${modeLabel})`).toBeNull();

      // 4. Once resetsAt <= now (T=125s), the block clears cleanly.
      const afterReset = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: tReset, ...opts,
      });
      expect(afterReset.pools.google, `cleared after reset (${modeLabel})`).toMatchObject({
        state: 'ok', knownAccounts: 1, viableAccounts: 1,
      });
    }

    // 5. Genuinely newer healthy reading (checkedAt = 115s > 100s) clears the block in both modes.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/f2-newer-${modeLabel}.json`;
      writeAgy(100, t100, t120 + 84 * 3600_000);
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t100 });
      fs.rmSync(agyPath, { force: true });
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t110 });
      writeAgy(10, t115, t120 + 84 * 3600_000);
      const newer = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t120, ...opts,
      });
      expect(newer.pools.google, `newer healthy clears (${modeLabel})`).toMatchObject({
        state: 'ok', knownAccounts: 1, viableAccounts: 1,
      });
    }

    // 6. Legacy 10.2.1 cache (no verified/attempt/inventory) never overrides fresh native antigravity.json
    // and never gets verified: true forged across a failed probe.
    const legacyCache = `${dir}/f2-legacy.json`;
    fs.writeFileSync(legacyCache, JSON.stringify({
      version: 1,
      fetchedAt: iso(t100),
      holds: {},
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: iso(t100),
          usageLimits: {
            checkedAt: iso(t100),
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: iso(t120 + 84 * 3600_000), windowDurationMins: 10080 }],
          },
        },
      },
    }), { mode: 0o600 });
    fs.rmSync(agyPath, { force: true });
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: legacyCache, now: t110 });
    expect(readCache(legacyCache).accounts[keyG].verified).toBeUndefined();
    writeAgy(10, t40, t120 + 84 * 3600_000);
    const legacyRes = await gather({
      settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: legacyCache, now: t120,
    });
    expect(legacyRes.pools.google).toMatchObject({ state: 'ok', knownAccounts: 1, viableAccounts: 1 });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('exhausted and reserve readings survive when a later 429 probe writes first without regressing failure stamp', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-late-429-`);
  const tPrior = NOW - 60_000;
  const tA = NOW;
  const tB = NOW + 1_000;
  const tNext = NOW + 2_000;
  const codexSeat = (used, atMs) => ({
    ...account('x1', 'codex', [weekly(used, 84, 'primary')], { workspaceId: 'ws-1' }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyX1 = accountKey(codexSeat(100, tA));

  try {
    for (const [blockState, usedPercent] of [['exhausted', 100], ['reserve', 95]]) {
      for (const priorKind of ['windowless', 'prior-healthy']) {
        const cachePath = `${dir}/f3-${blockState}-${priorKind}.json`;
        if (priorKind === 'prior-healthy') {
          await gather({
            usage: [hub([codexSeat(10, tPrior)], tPrior)],
            cachePath,
            now: tPrior,
          });
        }
        // Run B starts later (T+1s), fails 429, and writes first.
        await gather({
          usage: [hub([failed('x1', 'codex', { workspaceId: 'ws-1' })], tB)],
          cachePath,
          now: tB,
        });
        expect(readCache(cachePath).accounts[keyX1].attempt).toEqual({ at: iso(tB), ok: false });

        // Run A started at T with 100% / 95% reading and writes second.
        const runA = await gather({
          usage: [hub([codexSeat(usedPercent, tA)], tA)],
          cachePath,
          now: tA,
        });
        expect(runA.pools.openai.state, `Run A ${blockState} ${priorKind}`).toBe(blockState);
        const saved = readCache(cachePath);
        expect(saved.accounts[keyX1].checkedAt, `saved checkedAt ${blockState} ${priorKind}`).toBe(iso(tA));
        expect(saved.accounts[keyX1].attempt, `preserve T+1s failure stamp ${blockState} ${priorKind}`).toEqual({
          at: iso(tB), ok: false,
        });
        expect(saved.cohorts.codex, `saved cohort ${blockState} ${priorKind}`).toEqual({
          at: iso(tA),
          members: [{ key: keyX1, checkedAt: iso(tA) }],
        });

        // Next pick at T+2s (with ongoing 429 or cached read) stays blocked.
        const nextFail = await gather({
          usage: [hub([failed('x1', 'codex', { workspaceId: 'ws-1' })], tNext)],
          cachePath,
          now: tNext,
          noCache: true,
          readOnly: true,
        });
        expect(nextFail.pools.openai, `next fail ${blockState} ${priorKind}`).toMatchObject({
          state: blockState, stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
        });
        expect(pick({ role: 'axstack-verifier', pools: nextFail.pools, settings: settings() }).action,
          `verifier held ${blockState} ${priorKind}`).toBe('held');
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('removing sibling from two reserve Codex seats shrinks blocked cohort while mixed healthy sibling drops to unknown', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-reserve-shrink-`);
  const t0 = NOW;
  const t100s = NOW + 100_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 95, t0));

  try {
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      // Case 4A: both seats 95% (reserve), Seat B removed while Seat A fails 429 -> shrinks cohort to [Seat A], stays reserve.
      const cacheReserve = `${dir}/f4-reserve-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 95, t0)], t0)],
        cachePath: cacheReserve,
        now: t0,
      });
      const resReserve = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)],
        cachePath: cacheReserve,
        now: t100s,
        ...opts,
      });
      expect(resReserve.pools.openai, `shrunk reserve (${modeLabel})`).toMatchObject({
        state: 'reserve', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
      });
      expect(pick({ role: 'axstack-verifier', pools: resReserve.pools, settings: settings() }).action,
        `verifier held (${modeLabel})`).toBe('held');
      if (modeLabel === 'write') {
        expect(readCache(cacheReserve).cohorts.codex).toEqual({
          at: iso(t0),
          members: [{ key: keyA, checkedAt: iso(t0) }],
        });
      }

      // Case 4B (Control): Seat A = 95%, Seat B = 10%, Seat B removed while Seat A fails 429 -> unknown.
      const cacheMixed = `${dir}/f4-mixed-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 10, t0)], t0)],
        cachePath: cacheMixed,
        now: t0,
      });
      const resMixed = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t100s)],
        cachePath: cacheMixed,
        now: t100s,
        ...opts,
      });
      expect(resMixed.pools.openai, `mixed control unknown (${modeLabel})`).toMatchObject({
        state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
      });
      expect(resMixed.pools.openai.historicalBlock, `mixed control no block (${modeLabel})`).toBeUndefined();
      if (modeLabel === 'write') {
        expect(readCache(cacheMixed).cohorts.codex).toBeUndefined();
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('delayed full roster after 503 never resurrects pruned sibling or clears surviving reserve', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-roster-503-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const t3 = NOW + 3_000;
  const seatWith5h = (id, ws, weeklyUsed, sessionUsed, atMs) => ({
    ...account(id, 'codex', [weekly(weeklyUsed, 84, 'primary'), session(sessionUsed, 2)], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(weeklyUsed, 84, 'primary'), session(sessionUsed, 2)],
    },
  });
  const keyA = accountKey(seatWith5h('a', 'ws-a', 95, 0, t0));
  const keyB = accountKey(seatWith5h('b', 'ws-b', 5, 95, t0));

  try {
    for (const with503 of [false, true]) {
      for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
        const cachePath = `${dir}/roster-${with503 ? '503' : 'direct'}-${modeLabel}.json`;
        // T+1s: [A: 95% weekly / 0% 5h] (B pruned).
        const r1 = await gather({
          usage: [hub([seatWith5h('a', 'ws-a', 95, 0, t1)], t1)],
          cachePath,
          now: t1,
        });
        expect(r1.pools.openai.state).toBe('reserve');

        if (with503) {
          // Optional T+2s 503: updates inventory only, never erases listedAt.
          const r503 = await gather({
            usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }],
            cachePath,
            now: t2,
          });
          expect(r503.pools.openai).toMatchObject({ state: 'reserve', historicalBlock: true });
        }

        // Delayed T: [A: 95%/0%, B: 5%/95%] arrives -> B must stay absent, A stays reserve, verifier held.
        const delayed = await gather({
          usage: [hub([seatWith5h('a', 'ws-a', 95, 0, t0), seatWith5h('b', 'ws-b', 5, 95, t0)], t0)],
          cachePath,
          now: t0,
          ...opts,
        });
        expect(delayed.pools.openai, `delayed T (503=${with503}, ${modeLabel})`).toMatchObject({
          state: 'reserve', historicalBlock: true,
        });
        expect(pick({ role: 'axstack-verifier', pools: delayed.pools, settings: settings() }).action,
          `delayed verifier (503=${with503}, ${modeLabel})`).toBe('held');

        if (modeLabel === 'write') {
          const saved = readCache(cachePath);
          expect(saved.accounts[keyB], `B absent (503=${with503})`).toBeUndefined();
          expect(saved.accounts[keyA].usageLimits.windows[0].usedPercent).toBe(95);
          // Follow-up at T+3s under 429 stays reserve.
          const followUp = await gather({
            usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' })], t3)],
            cachePath,
            now: t3,
            noCache: true,
            readOnly: true,
          });
          expect(followUp.pools.openai, `followUp (503=${with503})`).toMatchObject({
            state: 'reserve', historicalBlock: true,
          });
        }
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('multi-seat reserve [90%, 95%] survives earlier T+1s 429s on both empty and prior-healthy caches', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-multi-reserve-`);
  const tPrior = NOW - 60_000;
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 90, t0));
  const keyB = accountKey(codexSeat('b', 'ws-b', 95, t0));

  try {
    for (const priorKind of ['empty', 'prior-healthy']) {
      const cachePath = `${dir}/multi-reserve-${priorKind}.json`;
      if (priorKind === 'prior-healthy') {
        await gather({
          usage: [hub([codexSeat('a', 'ws-a', 10, tPrior), codexSeat('b', 'ws-b', 10, tPrior)], tPrior)],
          cachePath,
          now: tPrior,
        });
      }
      // T+1s: two 429s write first.
      await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)],
        cachePath,
        now: t1,
      });
      // T: [A:90%, B:95%] writes second -> both windows saved beneath T+1s failures, cohort [A@T, B@T].
      const delayedWrite = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 90, t0), codexSeat('b', 'ws-b', 95, t0)], t0)],
        cachePath,
        now: t0,
      });
      expect(delayedWrite.pools.openai.state, `delayed write (${priorKind})`).toBe('reserve');
      const saved = readCache(cachePath);
      expect(saved.accounts[keyA].checkedAt, `A checkedAt (${priorKind})`).toBe(iso(t0));
      expect(saved.accounts[keyB].checkedAt, `B checkedAt (${priorKind})`).toBe(iso(t0));
      expect(saved.accounts[keyA].attempt, `A keeps T+1s fail (${priorKind})`).toEqual({ at: iso(t1), ok: false });
      expect(saved.accounts[keyB].attempt, `B keeps T+1s fail (${priorKind})`).toEqual({ at: iso(t1), ok: false });
      expect(saved.cohorts.codex, `cohort (${priorKind})`).toEqual({
        at: iso(t0),
        members: [{ key: keyA, checkedAt: iso(t0) }, { key: keyB, checkedAt: iso(t0) }],
      });

      // T+2s under 429 stays reserve in both write and no-cache modes.
      for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
        const nextFail = await gather({
          usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t2)],
          cachePath,
          now: t2,
          ...opts,
        });
        expect(nextFail.pools.openai, `T+2s ${priorKind} (${modeLabel})`).toMatchObject({
          state: 'reserve', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
        });
        expect(pick({ role: 'axstack-verifier', pools: nextFail.pools, settings: settings() }).action,
          `verifier held ${priorKind} (${modeLabel})`).toBe('held');
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('failed sibling [x1:fail, x2:96%/100%] commits singleton cohort [x2@T] across T+1s 429 or 503', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-failed-sibling-`);
  const tSeed = NOW - 10_000;
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyX2 = accountKey(codexSeat('x2', 'ws-2', 96, t0));

  try {
    for (const [blockState, usedPercent] of [['reserve', 96], ['exhausted', 100]]) {
      for (const outageKind of ['429', '503']) {
        const cachePath = `${dir}/failed-sibling-${blockState}-${outageKind}.json`;
        // Seed [x1:fail, x2:88%].
        await gather({
          usage: [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', 88, tSeed)], tSeed)],
          cachePath,
          now: tSeed,
        });
        // T+1s: 503 or 429 writes first.
        await gather({
          usage: outageKind === '503'
            ? [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }]
            : [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), failed('x2', 'codex', { workspaceId: 'ws-2' })], t1)],
          cachePath,
          now: t1,
        });
        // Delayed T: [x1:fail, x2:96%/100%] writes second -> singleton cohort [x2@T].
        await gather({
          usage: [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', usedPercent, t0)], t0)],
          cachePath,
          now: t0,
        });
        const saved = readCache(cachePath);
        expect(saved.accounts[keyX2].checkedAt, `${blockState}/${outageKind} checkedAt`).toBe(iso(t0));
        expect(saved.cohorts.codex, `${blockState}/${outageKind} singleton cohort`).toEqual({
          at: iso(t0),
          members: [{ key: keyX2, checkedAt: iso(t0) }],
        });

        for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
          const nextFail = await gather({
            usage: [hub([failed('x1', 'codex', { workspaceId: 'ws-1' }), failed('x2', 'codex', { workspaceId: 'ws-2' })], t2)],
            cachePath,
            now: t2,
            ...opts,
          });
          expect(nextFail.pools.openai, `T+2s ${blockState}/${outageKind} (${modeLabel})`).toMatchObject({
            state: blockState, stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
          });
          expect(pick({ role: 'axstack-verifier', pools: nextFail.pools, settings: settings() }).action,
            `verifier ${blockState}/${outageKind} (${modeLabel})`).toBe('held');
        }
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('overlapping cohort commutativity yields exact [A:10%@T, B:95%@T] and unknown across all completion orders', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-commutativity-`);
  const tMinus1 = NOW - 1_000;
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 10, t0));
  const keyB = accountKey(codexSeat('b', 'ws-b', 95, t0));

  const batches = {
    'T-1s': { now: tMinus1, rows: [codexSeat('a', 'ws-a', 95, tMinus1), codexSeat('b', 'ws-b', 10, tMinus1)] },
    T: { now: t0, rows: [codexSeat('a', 'ws-a', 10, t0), codexSeat('b', 'ws-b', 95, t0)] },
    'T+1s': { now: t1, rows: [failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })] },
  };
  const orders = [
    ['T-1s', 'T+1s', 'T'],
    ['T', 'T+1s', 'T-1s'],
    ['T+1s', 'T-1s', 'T'],
    ['T+1s', 'T', 'T-1s'],
  ];

  try {
    for (const order of orders) {
      const cachePath = `${dir}/commutativity-${order.join('_')}.json`;
      for (const step of order) {
        const b = batches[step];
        await gather({ usage: [hub(b.rows, b.now)], cachePath, now: b.now });
      }
      const saved = readCache(cachePath);
      expect(saved.accounts[keyA].checkedAt, `${order} A checkedAt`).toBe(iso(t0));
      expect(saved.accounts[keyA].usageLimits.windows[0].usedPercent, `${order} A used`).toBe(10);
      expect(saved.accounts[keyB].checkedAt, `${order} B checkedAt`).toBe(iso(t0));
      expect(saved.accounts[keyB].usageLimits.windows[0].usedPercent, `${order} B used`).toBe(95);
      expect(saved.accounts[keyA].attempt, `${order} A attempt`).toEqual({ at: iso(t1), ok: false });
      expect(saved.accounts[keyB].attempt, `${order} B attempt`).toEqual({ at: iso(t1), ok: false });
      expect(saved.cohorts.codex, `${order} cohort`).toEqual({
        at: iso(t0),
        members: [{ key: keyA, checkedAt: iso(t0) }, { key: keyB, checkedAt: iso(t0) }],
      });

      for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
        const nextFail = await gather({
          usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t2)],
          cachePath,
          now: t2,
          ...opts,
        });
        expect(nextFail.pools.openai, `T+2s ${order} (${modeLabel})`).toMatchObject({
          state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
        });
        expect(nextFail.pools.openai.historicalBlock, `no synthetic reserve ${order} (${modeLabel})`).toBeUndefined();
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('delayed pre-reset 100% exhaustion never overwrites T+1s post-reset 0% success on Codex hub and native Google', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-prereset-`);
  const t0 = NOW;
  const tReset = NOW + 500;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const nextWeek = iso(t1 + 7 * 24 * 3600_000);

  const codexPreReset = {
    ...account('x1', 'codex', [{ id: 'primary', kind: 'weekly', usedPercent: 100, resetsAt: iso(tReset), windowDurationMins: 10080 }], { workspaceId: 'ws-1' }),
    usageLimits: {
      checkedAt: iso(t0),
      windows: [{ id: 'primary', kind: 'weekly', usedPercent: 100, resetsAt: iso(tReset), windowDurationMins: 10080 }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  };
  const codexPostReset = {
    ...account('x1', 'codex', [{ id: 'primary', kind: 'weekly', usedPercent: 0, resetsAt: nextWeek, windowDurationMins: 10080 }], { workspaceId: 'ws-1' }),
    usageLimits: {
      checkedAt: iso(t1),
      windows: [{ id: 'primary', kind: 'weekly', usedPercent: 0, resetsAt: nextWeek, windowDurationMins: 10080 }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  };
  const keyX1 = accountKey(codexPostReset);

  try {
    // 1. Codex hub pre-reset (write & no-cache).
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/prereset-codex-${modeLabel}.json`;
      await gather({ usage: [hub([codexPostReset], t1)], cachePath, now: t1 });
      await gather({ usage: [hub([codexPreReset], t0)], cachePath, now: t0, ...opts });
      const saved = readCache(cachePath);
      expect(saved.accounts[keyX1].checkedAt, `codex ${modeLabel} checkedAt`).toBe(iso(t1));
      expect(saved.accounts[keyX1].usageLimits.windows[0].usedPercent, `codex ${modeLabel} usedPercent`).toBe(0);
      expect(saved.accounts[keyX1].attempt, `codex ${modeLabel} attempt`).toEqual({ at: iso(t1), ok: true });

      const s = settings();
      s.usageLimitSources = {};
      const atT2 = await gather({ settings: s, cachePath, now: t2 });
      expect(atT2.pools.openai, `codex T+2s ${modeLabel}`).toMatchObject({ state: 'ok', knownAccounts: 1, viableAccounts: 1 });
    }

    // 2. Native Google pre-reset (write & no-cache).
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });
    const writeAgy = (usedPercent, atMs, resetsAt) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent, resetsAt, windowDurationMins: 10080 }],
      },
    }));

    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/prereset-google-${modeLabel}.json`;
      writeAgy(0, t1, nextWeek);
      const seeded = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t1 });
      expect(seeded.pools.google.state).toBe('ok');

      // Delayed T with 100% exhaustion whose reset (T+500ms) already passed before T+1s.
      writeAgy(100, t0, iso(tReset));
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t0, ...opts });
      const saved = readCache(cachePath);
      expect(saved.accounts[keyG].checkedAt, `google ${modeLabel} checkedAt`).toBe(iso(t1));
      expect(saved.accounts[keyG].usageLimits.windows[0].usedPercent, `google ${modeLabel} usedPercent`).toBe(0);
      expect(saved.accounts[keyG].attempt, `google ${modeLabel} attempt`).toEqual({ at: iso(t1), ok: true });

      // At T+2s with T+1s 0% publication (or cached read via fromCache), pool is ok.
      writeAgy(0, t1, nextWeek);
      const atT2 = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t2 });
      expect(atT2.pools.google, `google T+2s ${modeLabel}`).toMatchObject({ state: 'ok', knownAccounts: 1, viableAccounts: 1 });
      const fromDisk = pacePool('google', fromCache(restorableCache(saved, t2), t2, ['antigravity']), {
        now: t2, inventory: saved.inventory,
      });
      expect(fromDisk, `google fromCache T+2s ${modeLabel}`).toMatchObject({ state: 'ok', knownAccounts: 1 });
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('absentAt: removed->re-added failed seat rejects delayed pre-removal success, retroactive delayed omission invalidates windows, equal-ms intro succeeds', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-absent-at-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const t3 = NOW + 3_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 20, t0));
  const keyB = accountKey(codexSeat('b', 'ws-b', 95, t0));

  try {
    // 6a. Empty -> T+1s empty roster -> T+2s re-add B with 429 -> delayed T B:95% -> discarded by absentAt -> unknown.
    const cache6a = `${dir}/6a.json`;
    await gather({ usage: [hub([], t1)], cachePath: cache6a, now: t1 });
    await gather({ usage: [hub([failed('b', 'codex', { workspaceId: 'ws-b' })], t2)], cachePath: cache6a, now: t2 });
    await gather({ usage: [hub([codexSeat('b', 'ws-b', 95, t0)], t0)], cachePath: cache6a, now: t0 });
    const saved6a = readCache(cache6a);
    expect(saved6a.accounts[keyB]).toEqual({ driver: 'codex', attempt: { at: iso(t2), ok: false } });
    expect(saved6a.cohorts.codex).toBeUndefined();
    for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
      const atT3 = await gather({
        usage: [hub([failed('b', 'codex', { workspaceId: 'ws-b' })], t3)],
        cachePath: cache6a,
        now: t3,
        ...opts,
      });
      expect(atT3.pools.openai, `6a T+3s (${modeLabel})`).toMatchObject({ state: 'unknown', knownAccounts: 0 });
      expect(atT3.pools.openai.historicalBlock).toBeUndefined();
    }

    // 6b. Reverse completion: T+2s B 429 -> T B:95% -> T+1s empty roster omitting B -> retroactively invalidates windows & cohort -> unknown.
    const cache6b = `${dir}/6b.json`;
    await gather({ usage: [hub([failed('b', 'codex', { workspaceId: 'ws-b' })], t2)], cachePath: cache6b, now: t2 });
    await gather({ usage: [hub([codexSeat('b', 'ws-b', 95, t0)], t0)], cachePath: cache6b, now: t0 });
    expect(readCache(cache6b).accounts[keyB].checkedAt).toBe(iso(t0));
    await gather({ usage: [hub([], t1)], cachePath: cache6b, now: t1 });
    const saved6b = readCache(cache6b);
    expect(saved6b.accounts[keyB]).toEqual({ driver: 'codex', attempt: { at: iso(t2), ok: false } });
    expect(saved6b.cohorts.codex).toBeUndefined();
    expect(saved6b.history?.codex?.absentAt?.[keyB]).toBe(iso(t1));
    for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
      const atT3 = await gather({
        usage: [hub([failed('b', 'codex', { workspaceId: 'ws-b' })], t3)],
        cachePath: cache6b,
        now: t3,
        ...opts,
      });
      expect(atT3.pools.openai, `6b T+3s (${modeLabel})`).toMatchObject({ state: 'unknown', knownAccounts: 0 });
      expect(atT3.pools.openai.historicalBlock).toBeUndefined();
    }

    // 6c. Equal-ms introducing batch: T [A:20%] then same-ms T [A:20%, B:95%] -> B is NOT self-rejected.
    const cache6c = `${dir}/6c.json`;
    await gather({ usage: [hub([codexSeat('a', 'ws-a', 20, t0)], t0)], cachePath: cache6c, now: t0 });
    await gather({ usage: [hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 95, t0)], t0)], cachePath: cache6c, now: t0 });
    const saved6c = readCache(cache6c);
    expect(saved6c.accounts[keyA].checkedAt).toBe(iso(t0));
    expect(saved6c.accounts[keyB].checkedAt).toBe(iso(t0));
    expect(saved6c.accounts[keyB].usageLimits.windows[0].usedPercent).toBe(95);
    expect(saved6c.history?.codex?.absentAt?.[keyB]).toBeUndefined();

    // 6d. readCache sanitizes malformed history; pure mergeCache requires explicit keyOf.
    const badHistPath = `${dir}/bad-history.json`;
    fs.writeFileSync(badHistPath, JSON.stringify({
      version: 1,
      fetchedAt: iso(t0),
      accounts: {},
      inventory: {},
      holds: {},
      history: {
        codex: { listedAt: 'not-a-date', measuredAt: iso(t0), goodAt: { ok: iso(t0), bad: 123 }, absentAt: ['nope'] },
        antigravity: { listedAt: iso(t0) },
      },
    }), { mode: 0o600 });
    const sanitized = readCache(badHistPath);
    expect(sanitized.history).toEqual({
      codex: { measuredAt: iso(t0), goodAt: { ok: iso(t0) } },
    });
    const cacheMod = await import('../../skills/axstack/scripts/quota-cache.js');
    expect(typeof cacheMod.mergeCache).toBe('function');
    expect(() => cacheMod.mergeCache(readCache('/nonexistent/quota.json'), [], t0)).toThrow(/keyOf/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('asymmetric [95%, 90%, 95%] cohort removal yields unknown in both chronological and reverse orders across both modes', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-asym-cohort-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 95, t0));
  const keyB = accountKey(codexSeat('b', 'ws-b', 90, t0));

  try {
    // Chronological order: T [A:95%, B:90%, C:95%] -> T+1s [A:fail, B:fail] (C removed) -> unknown in write & no-cache.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cacheChrono = `${dir}/asym-chrono-${modeLabel}.json`;
      const seeded = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 90, t0), codexSeat('c', 'ws-c', 95, t0)], t0)],
        cachePath: cacheChrono,
        now: t0,
      });
      expect(seeded.pools.openai.state).toBe('reserve');

      const afterPrune = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)],
        cachePath: cacheChrono,
        now: t1,
        ...opts,
      });
      expect(afterPrune.pools.openai, `chrono (${modeLabel})`).toMatchObject({
        state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
      });
      expect(afterPrune.pools.openai.historicalBlock, `chrono no block (${modeLabel})`).toBeUndefined();
      if (modeLabel === 'write') expect(readCache(cacheChrono).cohorts.codex).toBeUndefined();
    }

    // Reverse order: T+1s [A:fail, B:fail] writes first -> delayed T [A:95%, B:90%, C:95%] writes second -> T+2s unknown.
    const cacheRev = `${dir}/asym-rev.json`;
    await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)],
      cachePath: cacheRev,
      now: t1,
    });
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 90, t0), codexSeat('c', 'ws-c', 95, t0)], t0)],
      cachePath: cacheRev,
      now: t0,
    });
    expect(readCache(cacheRev).cohorts.codex).toBeUndefined();
    for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
      const atT2 = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t2)],
        cachePath: cacheRev,
        now: t2,
        ...opts,
      });
      expect(atT2.pools.openai, `reverse T+2s (${modeLabel})`).toMatchObject({
        state: 'unknown', stale: true, degraded: true, knownAccounts: 0,
      });
      expect(atT2.pools.openai.historicalBlock, `reverse no block (${modeLabel})`).toBeUndefined();
    }

    // Control: symmetric [95%, 95%, 95%] in reverse order projects [A@T, B@T] -> reserve in both modes.
    const cacheSymRev = `${dir}/sym-rev.json`;
    await gather({
      usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)],
      cachePath: cacheSymRev,
      now: t1,
    });
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 95, t0), codexSeat('c', 'ws-c', 95, t0)], t0)],
      cachePath: cacheSymRev,
      now: t0,
    });
    expect(readCache(cacheSymRev).cohorts.codex).toEqual({
      at: iso(t0),
      members: [{ key: keyA, checkedAt: iso(t0) }, { key: keyB, checkedAt: iso(t0) }],
    });
    for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
      const atT2 = await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t2)],
        cachePath: cacheSymRev,
        now: t2,
        ...opts,
      });
      expect(atT2.pools.openai, `sym reverse T+2s (${modeLabel})`).toMatchObject({
        state: 'reserve', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
      });
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('delayed overlapping hub gather reconciles per-seat failure and removal without promoting future timestamps', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-overlap-seat-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const localEvidence = { local: { host: 'io' }, routes: [{ binding: { lab: 'openai' } }] };
  const inventory = new Map([['io', {}]]);
  const wrapLiveCapture = (gathered, atMs) => ({
    host: 'io',
    sentAt: atMs - 5,
    receivedAt: atMs + 5,
    status: {
      action: 'status',
      now: iso(atMs),
      ...gathered,
      source: 'hub',
      sources: { hub: 'live', agy: 'unavailable' },
    },
  });

  try {
    // 1. Newer per-seat HTTP 429 failure at T+1s reconciles delayed T [A:80%, B:0%] to partial behind (remaining 20%).
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/overlap-429-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t1), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)],
        cachePath,
        now: t1,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t0), codexSeat('b', 'ws-b', 0, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `429 delayed (${modeLabel})`).toMatchObject({
        state: 'behind',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 1,
        partial: true,
        degraded: true,
        oldestCheckedAt: iso(t0),
      });
      expect(delayed.pools.openai.remaining, `429 remaining (${modeLabel})`).toBeCloseTo(20);
      expect(delayed.pools.openai.quotaPressure, `429 pressure (${modeLabel})`).toBeCloseTo(0.4);
      const captured = quotaCapture(wrapLiveCapture(delayed, t0), localEvidence, inventory, t0 + 10);
      expect(captured?.eligible.has('openai'), `429 quotaCapture ineligible (${modeLabel})`).toBe(false);
    }

    // 2. Newer roster removal at T+1s excludes dropped seat B from delayed T local capacity.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/overlap-removed-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t1)], t1)],
        cachePath,
        now: t1,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t0), codexSeat('b', 'ws-b', 0, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `removed delayed (${modeLabel})`).toMatchObject({
        state: 'behind',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 0,
        partial: false,
        oldestCheckedAt: iso(t0),
      });
      expect(delayed.pools.openai.remaining, `removed remaining (${modeLabel})`).toBeCloseTo(20);
      expect(delayed.pools.openai.quotaPressure, `removed pressure (${modeLabel})`).toBeCloseTo(0.4);
    }

    // 3. When all local seats are dropped or failed by T+1s, delayed T falls back to unknown degraded without future timestamps.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/overlap-none-left-${modeLabel}.json`;
      await gather({
        usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), codexSeat('c', 'ws-c', 20, t1)], t1)],
        cachePath,
        now: t1,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t0), codexSeat('b', 'ws-b', 0, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `none-left delayed (${modeLabel})`).toMatchObject({
        state: 'unknown',
        knownAccounts: 0,
        viableAccounts: 0,
        degraded: true,
        oldestCheckedAt: null,
      });
    }

    // 4. Missing keyOf fails closed when newer disk pool is partial or degraded.
    const cacheNoKey = `${dir}/overlap-nokey.json`;
    await gather({
      usage: [hub([codexSeat('a', 'ws-a', 80, t1), failed('b', 'codex', { workspaceId: 'ws-b' })], t1)],
      cachePath: cacheNoKey,
      now: t1,
    });
    const localRows = [
      { ...codexSeat('a', 'ws-a', 80, t0), attempt: { at: iso(t0), ok: true } },
      { ...codexSeat('b', 'ws-b', 0, t0), attempt: { at: iso(t0), ok: true } },
    ];
    const localPool = pacePool('openai', localRows, {
      now: t0,
      inventory: { codex: { at: iso(t0), ok: true } },
      readingClock: true,
    });
    const noKeyRes = reconcileDriverPool('codex', localPool, readCache(cacheNoKey), localRows, t0, null, {
      live: false,
      readingClock: true,
    });
    expect(noKeyRes.pool).toMatchObject({
      state: 'unknown',
      knownAccounts: 0,
      degraded: true,
      oldestCheckedAt: null,
    });

    // 5. Control: all-healthy overlap at T+1s returns delayed T local readings unchanged and eligible.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/overlap-healthy-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t1), codexSeat('b', 'ws-b', 0, t1)], t1)],
        cachePath,
        now: t1,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t0), codexSeat('b', 'ws-b', 0, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `healthy control (${modeLabel})`).toMatchObject({
        state: 'ok',
        knownAccounts: 2,
        viableAccounts: 2,
        degradedAccounts: 0,
        partial: false,
        degraded: false,
        oldestCheckedAt: iso(t0),
      });
      expect(delayed.pools.openai.remaining, `healthy remaining (${modeLabel})`).toBeCloseTo(60);
      const captured = quotaCapture(wrapLiveCapture(delayed, t0), localEvidence, inventory, t0 + 10);
      expect(captured?.eligible.has('openai'), `healthy quotaCapture eligible (${modeLabel})`).toBe(true);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('retroactive seat omission retains blocked reserve cohort across all six arrival orders while mixed sibling stays unknown', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-retro-perm-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const t3 = NOW + 3_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const keyA = accountKey(codexSeat('a', 'ws-a', 95, t0));
  const perms = [
    ['T', 'T+1', 'T+2'],
    ['T', 'T+2', 'T+1'],
    ['T+1', 'T', 'T+2'],
    ['T+1', 'T+2', 'T'],
    ['T+2', 'T', 'T+1'],
    ['T+2', 'T+1', 'T'],
  ];

  try {
    // Blocked pair [A:95%, B:95%]: all 6 permutations retain [A@T], yield reserve, and hold axstack-verifier.
    const blockedBatches = {
      T: { now: t0, rows: [codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 95, t0)] },
      'T+1': { now: t1, rows: [failed('a', 'codex', { workspaceId: 'ws-a' })] },
      'T+2': { now: t2, rows: [failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })] },
    };
    for (const order of perms) {
      const cachePath = `${dir}/blocked-${order.join('_')}.json`;
      for (const step of order) {
        const b = blockedBatches[step];
        await gather({ usage: [hub(b.rows, b.now)], cachePath, now: b.now });
      }
      expect(readCache(cachePath).cohorts.codex, `blocked cohort ${order}`).toEqual({
        at: iso(t0),
        members: [{ key: keyA, checkedAt: iso(t0) }],
      });
      for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
        const atT3 = await gather({
          usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t3)],
          cachePath,
          now: t3,
          ...opts,
        });
        expect(atT3.pools.openai, `blocked T+3s ${order} (${modeLabel})`).toMatchObject({
          state: 'reserve',
          stale: true,
          degraded: true,
          knownAccounts: 0,
          historicalBlock: true,
        });
        expect(pick({ role: 'axstack-verifier', pools: atT3.pools, settings: settings() }).action,
          `verifier held ${order} (${modeLabel})`).toBe('held');
      }
    }

    // Control: mixed healthy sibling [A:95%, B:10%] yields unknown across all 6 permutations in both modes.
    const mixedBatches = {
      T: { now: t0, rows: [codexSeat('a', 'ws-a', 95, t0), codexSeat('b', 'ws-b', 10, t0)] },
      'T+1': { now: t1, rows: [failed('a', 'codex', { workspaceId: 'ws-a' })] },
      'T+2': { now: t2, rows: [failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })] },
    };
    for (const order of perms) {
      const cachePath = `${dir}/mixed-${order.join('_')}.json`;
      for (const step of order) {
        const b = mixedBatches[step];
        await gather({ usage: [hub(b.rows, b.now)], cachePath, now: b.now });
      }
      expect(readCache(cachePath).cohorts.codex, `mixed cohort ${order}`).toBeUndefined();
      for (const [modeLabel, opts] of [['no-cache', { noCache: true, readOnly: true }], ['write', {}]]) {
        const atT3 = await gather({
          usage: [hub([failed('a', 'codex', { workspaceId: 'ws-a' }), failed('b', 'codex', { workspaceId: 'ws-b' })], t3)],
          cachePath,
          now: t3,
          ...opts,
        });
        expect(atT3.pools.openai, `mixed T+3s ${order} (${modeLabel})`).toMatchObject({
          state: 'unknown',
          stale: true,
          degraded: true,
          knownAccounts: 0,
        });
        expect(atT3.pools.openai.historicalBlock, `mixed no block ${order} (${modeLabel})`).toBeUndefined();
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('older native Google publication never erases a longer verified weekly block across equal-rank or session-throttle overlap', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-google-window-block-`);
  const cliScript = `${import.meta.dir}/../../skills/axstack/scripts/quota.js`;
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const s = settings();
  s.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(s));
  const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });

  const t0 = NOW;
  const tOld = NOW - 60_000;
  const t1 = NOW + 1_000;
  const tSessionReset = NOW + 36_000;
  const t40 = NOW + 40_000;
  const tWeeklyReset = NOW + 84 * 3600_000;

  const writeAgy = (atMs, weeklyUsed, sessionUsed = null) => {
    const windows = [
      { id: 'gemini-weekly', kind: 'weekly', usedPercent: weeklyUsed, resetsAt: iso(tWeeklyReset), windowDurationMins: 10080 },
    ];
    if (sessionUsed !== null) {
      windows.push({ id: 'gemini-5h', kind: 'session', usedPercent: sessionUsed, resetsAt: iso(tSessionReset), windowDurationMins: 300 });
    }
    fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: { checkedAt: iso(atMs), windows },
    }));
  };

  try {
    const cases = [
      {
        label: 'equal-rank-exhausted',
        seed: { weeklyUsed: 100, sessionUsed: 100 },
        older: { weeklyUsed: 90, sessionUsed: 100 },
        expectedState: 'exhausted',
        expectedWeekly: 100,
      },
      {
        label: 'weekly-reserve-vs-session-throttle',
        seed: { weeklyUsed: 95, sessionUsed: null },
        older: { weeklyUsed: 50, sessionUsed: 95 },
        expectedState: 'reserve',
        expectedWeekly: 95,
      },
    ];

    for (const c of cases) {
      for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
        const cachePath = `${dir}/${c.label}-${modeLabel}.json`;
        // 1. Publish newer verified weekly block at T.
        writeAgy(t0, c.seed.weeklyUsed, c.seed.sessionUsed);
        const seeded = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t0 });
        expect(seeded.pools.google.state, `${c.label} seed (${modeLabel})`).toBe(c.expectedState);

        // 2. Restore older publication (T-60s) at T+1s; verify persisted weekly block is never erased and supersededClock flags it.
        writeAgy(tOld, c.older.weeklyUsed, c.older.sessionUsed);
        await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t1, ...opts });
        const afterOld = readCache(cachePath);
        expect(afterOld.accounts[keyG].checkedAt, `${c.label} kept checkedAt (${modeLabel})`).toBe(iso(t0));
        expect(afterOld.accounts[keyG].usageLimits.windows[0].usedPercent, `${c.label} kept weekly (${modeLabel})`).toBe(c.expectedWeekly);

        const olderAccount = {
          id: 'antigravity',
          driver: 'antigravity',
          attempt: { at: iso(t1), ok: true },
          usageLimits: {
            checkedAt: iso(tOld),
            windows: [
              { id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: c.older.weeklyUsed, resetsAt: iso(tWeeklyReset), windowDurationMins: 10080 },
              { id: 'gemini_5h', kind: 'session', label: 'gemini_5h', usedPercent: c.older.sessionUsed, resetsAt: iso(tSessionReset), windowDurationMins: 300 },
            ],
          },
        };
        expect(supersededClock(afterOld, [olderAccount], 'antigravity', t1, { live: true, keyOf: accountKey }),
          `${c.label} supersededClock live (${modeLabel})`).toBe(t1);

        // 3. Remove publication at T+40s (past 36s session reset): Google must remain blocked in gather and CLI pick.
        fs.rmSync(agyPath, { force: true });
        const atT40 = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t40, ...opts });
        expect(atT40.pools.google, `${c.label} T+40s (${modeLabel})`).toMatchObject({
          state: c.expectedState,
          stale: true,
          degraded: true,
          knownAccounts: 0,
          historicalBlock: true,
        });

        const googleOnlySettingsPath = `${dir}/${c.label}-${modeLabel}-google-settings.json`;
        fs.writeFileSync(googleOnlySettingsPath, JSON.stringify({
          providerInstances: { antigravity: s.providerInstances.antigravity },
          usageLimitSources: {},
        }));
        const emptyUsagePath = `${dir}/${c.label}-${modeLabel}-usage.json`;
        fs.writeFileSync(emptyUsagePath, JSON.stringify([{ kind: 'antigravity', error: 'antigravity usage unavailable' }]));
        for (const role of ['axstack-owner', 'axstack-verifier']) {
          const pickProc = Bun.spawnSync([
            process.execPath, cliScript, 'pick',
            '--role', role,
            '--settings', googleOnlySettingsPath,
            '--usage-file', emptyUsagePath,
            '--cache-file', cachePath,
            '--now', iso(t40),
            '--no-cache',
            '--json',
          ], { stdout: 'pipe', stderr: 'pipe', env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR } });
          expect(pickProc.exitCode, `${c.label} CLI pick ${role} exit (${modeLabel})`).toBe(2);
          expect(JSON.parse(new TextDecoder().decode(pickProc.stdout)).action, `${c.label} CLI pick ${role} held (${modeLabel})`).toBe('held');
        }
      }
    }

    // Future-skew branch: delayed T with shorter session throttle never overwrites T+1s weekly reserve,
    // while delayed T covering the weekly reserve and adding an unexpired session throttle is accepted.
    const skewCache = `${dir}/future-skew-window.json`;
    writeAgy(t1, 95, null);
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: skewCache, now: t1 });
    writeAgy(t0, 50, 95);
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: skewCache, now: t0 });
    expect(readCache(skewCache).accounts[keyG].checkedAt).toBe(iso(t1));
    expect(readCache(skewCache).accounts[keyG].usageLimits.windows[0].usedPercent).toBe(95);
    writeAgy(t0, 95, 95);
    await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: skewCache, now: t0 });
    expect(readCache(skewCache).accounts[keyG].checkedAt).toBe(iso(t0));
    expect(readCache(skewCache).accounts[keyG].usageLimits.windows.map((w) => w.usedPercent)).toEqual([95, 95]);

    // Control: non-blocking rollback (prev at T+60s is 1.60x ok, entry at T+30s is 0.40x behind) still accepts entry.
    const t30 = NOW + 30_000;
    const t60 = NOW + 60_000;
    const t61 = NOW + 61_000;
    const ctrlCache = `${dir}/non-blocking-rollback.json`;
    writeAgy(t60, 20, null);
    const healthy = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: ctrlCache, now: t60 });
    expect(healthy.pools.google.state).toBe('ok');
    writeAgy(t30, 80, null);
    const rolledBack = await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath: ctrlCache, now: t61 });
    expect(rolledBack.pools.google.state).toBe('behind');
    expect(readCache(ctrlCache).accounts[keyG].checkedAt).toBe(iso(t30));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reintroduced failed seat after intervening omission stays partial and ineligible across completion orders', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-reintro-failed-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const resetSec = Math.floor((t0 + 84 * 3600_000) / 1000);
  const seatFiles = {
    a: { id: 'a', auth_index: 'a', provider: 'codex', id_token: { chatgpt_account_id: 'ws-a' } },
    b: { id: 'b', auth_index: 'b', provider: 'codex', id_token: { chatgpt_account_id: 'ws-b' } },
  };
  const weeklyBody = (usedPercent) => JSON.stringify({
    rate_limit: { primary_window: { used_percent: usedPercent, reset_at: resetSec, limit_window_seconds: 604800 } },
  });
  let gateT2 = null;
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const tag = pathname.split('/')[1];
      if (pathname.endsWith('auth-files')) {
        const files = tag === 't1' ? [seatFiles.a] : [seatFiles.a, seatFiles.b];
        return Response.json({ files });
      }
      const body = await req.json();
      if (tag === 't2') {
        if (gateT2) await gateT2;
        if (body.auth_index === 'b') return Response.json({ status_code: 429, body: '' });
        return Response.json({ status_code: 200, body: weeklyBody(20) });
      }
      if (tag === 't1') return Response.json({ status_code: 200, body: weeklyBody(20) });
      return Response.json({ status_code: 200, body: weeklyBody(body.auth_index === 'a' ? 20 : 0) });
    },
  });

  const makeSettings = (tag) => {
    const s = settings();
    s.usageLimitSources = {
      hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}/${tag}/` },
    };
    return s;
  };
  const settingsPath = `${dir}/settings.json`;
  fs.writeFileSync(settingsPath, JSON.stringify(makeSettings('t0')));

  const localEvidence = { local: { host: 'io' }, routes: [{ binding: { lab: 'openai' } }] };
  const inventory = new Map([['io', {}]]);
  const wrapLiveCapture = (gathered, atMs) => ({
    host: 'io',
    sentAt: atMs - 5,
    receivedAt: atMs + 5,
    status: {
      action: 'status',
      now: iso(atMs),
      ...gathered,
      source: 'hub',
      sources: { hub: 'live', agy: 'unavailable' },
    },
  });

  try {
    for (const order of [['t2', 't1', 't0'], ['t1', 't2', 't0']]) {
      for (const [modeLabel, t0Opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
        const cachePath = `${dir}/reintro-${order.join('-')}-${modeLabel}.json`;
        if (order[0] === 't2') {
          gateT2 = null;
          await gather({ settings: makeSettings('t2'), settingsPath, cachePath, now: t2, readingClock: true });
          await gather({ settings: makeSettings('t1'), settingsPath, cachePath, now: t1, readingClock: true });
        } else {
          let releaseT2;
          gateT2 = new Promise((resolve) => { releaseT2 = resolve; });
          const p1 = gather({ settings: makeSettings('t1'), settingsPath, cachePath, now: t1, readingClock: true });
          const p2 = gather({ settings: makeSettings('t2'), settingsPath, cachePath, now: t2, readingClock: true });
          await p1;
          releaseT2();
          await p2;
          gateT2 = null;
        }
        const delayed = await gather({
          settings: makeSettings('t0'),
          settingsPath,
          cachePath,
          now: t0,
          readingClock: true,
          ...t0Opts,
        });
        expect(delayed.pools.openai, `${order.join('->')} (${modeLabel})`).toMatchObject({
          knownAccounts: 1,
          viableAccounts: 1,
          degradedAccounts: 1,
          partial: true,
          degraded: true,
          oldestCheckedAt: iso(t0),
        });
        expect(delayed.pools.openai.remaining, `${order.join('->')} remaining (${modeLabel})`).toBeCloseTo(80);
        const captured = quotaCapture(wrapLiveCapture(delayed, t0), localEvidence, inventory, t0 + 10);
        expect(captured?.eligible.has('openai'), `${order.join('->')} ineligible (${modeLabel})`).toBe(false);
      }
    }
  } finally {
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('blocked-to-partial overlap reconciles per-seat failure before block ranking and respects rebalance cooldown', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-blocked-partial-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const resetSec = Math.floor((t0 + 84 * 3600_000) / 1000);
  const seatFiles = [
    { id: 'a', auth_index: 'a', provider: 'codex', id_token: { chatgpt_account_id: 'ws-a' } },
    { id: 'b', auth_index: 'b', provider: 'codex', id_token: { chatgpt_account_id: 'ws-b' } },
  ];
  const weeklyBody = (usedPercent) => JSON.stringify({
    rate_limit: { primary_window: { used_percent: usedPercent, reset_at: resetSec, limit_window_seconds: 604800 } },
  });
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const { pathname } = new URL(req.url);
      const tag = pathname.split('/')[1];
      if (pathname.endsWith('auth-files')) return Response.json({ files: seatFiles });
      const body = await req.json();
      if (tag === 't2') {
        if (body.auth_index === 'b') return Response.json({ status_code: 429, body: '' });
        return Response.json({ status_code: 200, body: weeklyBody(86) });
      }
      if (tag === 'all-fail') return Response.json({ status_code: 429, body: '' });
      if (tag === 'all-exhausted') return Response.json({ status_code: 200, body: weeklyBody(100) });
      return Response.json({ status_code: 200, body: weeklyBody(body.auth_index === 'a' ? 86 : 96) });
    },
  });

  const makeSettings = (tag) => {
    const s = settings();
    s.usageLimitSources = {
      hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}/${tag}/` },
    };
    return s;
  };
  const settingsPath = `${dir}/settings.json`;
  fs.writeFileSync(settingsPath, JSON.stringify(makeSettings('t0')));
  const healthyGoogle = pacePool('google', [account('g1', 'antigravity', [weekly(10, 84, 'gemini_weekly')])], { now: t0 });
  const idleCodexOwner = {
    threadId: 'owner-x', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'codex', model: 'gpt-6.3-astra', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  };

  try {
    for (const [modeLabel, t0Opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/blocked-partial-${modeLabel}.json`;
      const seeded = await gather({ settings: makeSettings('t2'), settingsPath, cachePath, now: t2, readingClock: true });
      expect(seeded.pools.openai, `seed (${modeLabel})`).toMatchObject({
        state: 'behind', knownAccounts: 1, degradedAccounts: 1, partial: true,
      });

      const delayed = await gather({
        settings: makeSettings('t0'),
        settingsPath,
        cachePath,
        now: t0,
        readingClock: true,
        ...t0Opts,
      });
      expect(delayed.pools.openai, `delayed (${modeLabel})`).toMatchObject({
        state: 'behind',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 1,
        partial: true,
        degraded: true,
        oldestCheckedAt: iso(t0),
      });
      expect(delayed.pools.openai.remaining, `delayed remaining (${modeLabel})`).toBeCloseTo(14);

      const rebal = planRebalance({
        threads: [idleCodexOwner],
        pools: { ...delayed.pools, google: healthyGoogle },
        settings: makeSettings('t0'),
        catalogs: catalogs(),
        now: t0,
        lastSwitched: { 'owner-x': iso(t0 - 60_000) },
      });
      expect(rebal.switches, `no emergency switch (${modeLabel})`).toEqual([]);
      expect(rebal.skipped, `cooldown skipped (${modeLabel})`).toContainEqual(
        expect.objectContaining({ threadId: 'owner-x', reason: 'cooldown' }),
      );
    }

    // Control: when every local exhausted seat fails at T+1s, verified historical exhaustion still holds pick without emergency rebalance.
    for (const [modeLabel, t0Opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/all-fail-exhausted-${modeLabel}.json`;
      await gather({ settings: makeSettings('all-exhausted'), settingsPath, cachePath, now: t0 - 91_000, readingClock: true });
      const failedAtT1 = await gather({ settings: makeSettings('all-fail'), settingsPath, cachePath, now: t1, readingClock: true });
      expect(failedAtT1.sources.hub, `all-fail live seed (${modeLabel})`).toBe('live');
      expect(failedAtT1.pools.openai, `all-fail seed (${modeLabel})`).toMatchObject({
        state: 'exhausted', stale: true, degraded: true, knownAccounts: 0, historicalBlock: true,
      });
      const delayed = await gather({
        settings: makeSettings('all-exhausted'),
        settingsPath,
        cachePath,
        now: t0,
        readingClock: true,
        ...t0Opts,
      });
      expect(delayed.pools.openai, `all-fail exhausted (${modeLabel})`).toMatchObject({
        state: 'exhausted',
        stale: true,
        degraded: true,
        knownAccounts: 0,
        historicalBlock: true,
        oldestCheckedAt: null,
      });
      expect(pick({ role: 'axstack-verifier', pools: delayed.pools, settings: settings() }).action,
        `all-fail holds pick (${modeLabel})`).toBe('held');
      const rebal = planRebalance({
        threads: [idleCodexOwner],
        pools: { ...delayed.pools, google: healthyGoogle },
        settings: makeSettings('t0'),
        catalogs: catalogs(),
        now: t0,
        lastSwitched: { 'owner-x': iso(t0 - 60_000) },
      });
      expect(rebal.switches, `all-fail non-emergency (${modeLabel})`).toEqual([]);
    }
  } finally {
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('delayed 14%/4% probe after newer inventory 503 emits historical reserve without emergency rebalance', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-delay-503-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const healthyGoogle = pacePool('google', [account('g1', 'antigravity', [weekly(10, 84, 'gemini_weekly')])], { now: t0 });
  const idleCodexOwner = {
    threadId: 'owner-503', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'codex', model: 'gpt-6.3-astra', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  };
  try {
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/delay-503-${modeLabel}.json`;
      await gather({
        usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }],
        cachePath,
        now: t1,
        readingClock: true,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `503 delayed (${modeLabel})`).toMatchObject({
        state: 'reserve',
        historicalBlock: true,
        knownAccounts: 0,
        viableAccounts: 0,
        degradedAccounts: 2,
        stale: true,
        degraded: true,
        oldestCheckedAt: null,
      });
      const rebal = planRebalance({
        threads: [idleCodexOwner],
        pools: { ...delayed.pools, google: healthyGoogle },
        settings: settings(),
        catalogs: catalogs(),
        now: t0,
        lastSwitched: { 'owner-503': iso(t0 - 60_000) },
      });
      expect(rebal.switches, `503 no emergency switch (${modeLabel})`).toEqual([]);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('delayed probes after newer per-seat 429 failures preserve exact seat counts and collapse shrunken reserve blocks', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-delay-429-matrix-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const healthyGoogle = pacePool('google', [account('g1', 'antigravity', [weekly(10, 84, 'gemini_weekly')])], { now: t0 });
  const idleCodexOwner = {
    threadId: 'owner-429', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'codex', model: 'gpt-6.3-astra', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  };
  const f = (id, ws) => failed(id, 'codex', { workspaceId: ws });

  const cases = [
    {
      name: '80-70-zero-429',
      t1Rows: [codexSeat('a', 'ws-a', 20, t1), codexSeat('b', 'ws-b', 30, t1)],
      t0Rows: [codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 30, t0)],
      expected: { state: 'ok', knownAccounts: 2, degradedAccounts: 0, partial: false, stale: false, degraded: false, oldestCheckedAt: iso(t0) },
      historical: false,
    },
    {
      name: '80-70-one-429',
      t1Rows: [codexSeat('a', 'ws-a', 20, t1), f('b', 'ws-b')],
      t0Rows: [codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 30, t0)],
      expected: { state: 'ok', knownAccounts: 1, degradedAccounts: 1, partial: true, stale: false, degraded: true, oldestCheckedAt: iso(t0) },
      historical: false,
    },
    {
      name: '80-70-two-429',
      t1Rows: [f('a', 'ws-a'), f('b', 'ws-b')],
      t0Rows: [codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 30, t0)],
      expected: { state: 'unknown', knownAccounts: 0, degradedAccounts: 2, partial: false, stale: true, degraded: true, oldestCheckedAt: null },
      historical: false,
    },
    {
      name: '14-4-zero-429',
      t1Rows: [codexSeat('a', 'ws-a', 86, t1), codexSeat('b', 'ws-b', 96, t1)],
      t0Rows: [codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)],
      expected: { state: 'reserve', knownAccounts: 2, degradedAccounts: 0, partial: false, stale: false, degraded: false, oldestCheckedAt: iso(t0) },
      historical: false,
    },
    {
      name: '14-4-one-429-survivor-14',
      t1Rows: [codexSeat('a', 'ws-a', 86, t1), f('b', 'ws-b')],
      t0Rows: [codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)],
      expected: { state: 'behind', knownAccounts: 1, degradedAccounts: 1, partial: true, stale: false, degraded: true, oldestCheckedAt: iso(t0) },
      historical: false,
    },
    {
      name: '14-4-one-429-survivor-4',
      t1Rows: [f('a', 'ws-a'), codexSeat('b', 'ws-b', 96, t1)],
      t0Rows: [codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)],
      expected: { state: 'reserve', historicalBlock: true, knownAccounts: 0, degradedAccounts: 2, partial: false, stale: true, degraded: true, oldestCheckedAt: null },
      historical: true,
    },
    {
      name: '14-4-two-429',
      t1Rows: [f('a', 'ws-a'), f('b', 'ws-b')],
      t0Rows: [codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)],
      expected: { state: 'reserve', historicalBlock: true, knownAccounts: 0, degradedAccounts: 2, partial: false, stale: true, degraded: true, oldestCheckedAt: null },
      historical: true,
    },
    {
      name: 'three-seat-partial-14-4-429-to-429-4-429',
      t1Rows: [f('a', 'ws-a'), codexSeat('b', 'ws-b', 96, t1), f('c', 'ws-c')],
      t0Rows: [codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0), f('c', 'ws-c')],
      expected: { state: 'reserve', historicalBlock: true, knownAccounts: 0, degradedAccounts: 3, partial: false, stale: true, degraded: true, oldestCheckedAt: null },
      historical: true,
    },
  ];

  try {
    for (const c of cases) {
      for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
        const cachePath = `${dir}/${c.name}-${modeLabel}.json`;
        await gather({ usage: [hub(c.t1Rows, t1)], cachePath, now: t1, readingClock: true });
        const delayed = await gather({
          usage: [hub(c.t0Rows, t0)],
          cachePath,
          now: t0,
          readingClock: true,
          ...opts,
        });
        expect(delayed.pools.openai, `${c.name} (${modeLabel})`).toMatchObject(c.expected);
        if (!c.historical) {
          expect(delayed.pools.openai.historicalBlock, `${c.name} non-historical (${modeLabel})`).toBeUndefined();
        } else {
          const rebal = planRebalance({
            threads: [idleCodexOwner],
            pools: { ...delayed.pools, google: healthyGoogle },
            settings: settings(),
            catalogs: catalogs(),
            now: t0,
            lastSwitched: { 'owner-429': iso(t0 - 60_000) },
          });
          expect(rebal.switches, `${c.name} no emergency switch (${modeLabel})`).toEqual([]);
        }
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('three-probe omit then re-list projects authoritative roster on both healthy and failed re-list', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-omit-relist-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const agyAt = (frac, atMs) => ({ ...agy({ neonWeekly: frac }), checkedAt: iso(atMs) });

  try {
    // 1. Successful re-list at T+2s -> omit B at T+1s -> delayed T [A:20% used, B:96% used] keeps both seats (0.84x / 42%) and picks Google.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/relist-ok-${modeLabel}.json`;
      await gather({ usage: [hub([codexSeat('a', 'ws-a', 20, t2), codexSeat('b', 'ws-b', 96, t2)], t2)], cachePath, now: t2, readingClock: true });
      await gather({ usage: [hub([codexSeat('a', 'ws-a', 20, t1)], t1)], cachePath, now: t1, readingClock: true });
      const delayed = await gather({
        usage: [
          hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 96, t0)], t0),
          agyAt(0.5, t0),
        ],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `relist ok (${modeLabel})`).toMatchObject({
        state: 'ok',
        knownAccounts: 2,
        viableAccounts: 2,
        degradedAccounts: 0,
        partial: false,
        degraded: false,
        oldestCheckedAt: iso(t0),
      });
      expect(delayed.pools.openai.quotaPressure, `relist ok pressure (${modeLabel})`).toBeCloseTo(0.84);
      expect(delayed.pools.openai.remaining, `relist ok remaining (${modeLabel})`).toBeCloseTo(42);
      const picked = pick({ role: 'axstack-driver', pools: delayed.pools, settings: settings(), catalogs: catalogs() });
      expect(picked.action, `relist ok pick action (${modeLabel})`).toBe('pick');
      expect(picked.lab, `relist ok keeps google (${modeLabel})`).toBe('google');
    }

    // 2. Failed 429 re-list at T+2s -> omit B at T+1s -> delayed T projects 1 known + 1 degraded partial pool.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/relist-429-${modeLabel}.json`;
      await gather({ usage: [hub([codexSeat('a', 'ws-a', 20, t2), failed('b', 'codex', { workspaceId: 'ws-b' })], t2)], cachePath, now: t2, readingClock: true });
      await gather({ usage: [hub([codexSeat('a', 'ws-a', 20, t1)], t1)], cachePath, now: t1, readingClock: true });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 96, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `relist 429 (${modeLabel})`).toMatchObject({
        state: 'ok',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 1,
        partial: true,
        degraded: true,
        oldestCheckedAt: iso(t0),
      });
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('delayed pre-reset exhaustion, recovering third seat, and fresh-at-now Antigravity rollback project conservatively', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-proj-edge-`);
  const t0 = NOW;
  const tReset = NOW + 500;
  const t1 = NOW + 1_000;
  const nextWeek = iso(t1 + 7 * 24 * 3600_000);
  const codexSeat = (id, ws, used, atMs, resetsAt = iso(atMs + 84 * 3600_000)) => ({
    ...account(id, 'codex', [{ id: 'primary', kind: 'weekly', usedPercent: used, resetsAt, windowDurationMins: 10080 }], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [{ id: 'primary', kind: 'weekly', usedPercent: used, resetsAt, windowDurationMins: 10080 }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const healthyGoogle = pacePool('google', [account('g1', 'antigravity', [weekly(10, 84, 'gemini_weekly')])], { now: t0 });
  const idleCodexOwner = {
    threadId: 'owner-edge', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'codex', model: 'gpt-6.3-astra', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  };

  try {
    // 1. Delayed pre-reset 100% at T vs post-reset 0% at T+1s collapses to historicalBlock (no live emergency).
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/prereset-no-emerg-${modeLabel}.json`;
      await gather({ usage: [hub([codexSeat('x1', 'ws-1', 0, t1, nextWeek)], t1)], cachePath, now: t1, readingClock: true });
      const delayed = await gather({
        usage: [hub([codexSeat('x1', 'ws-1', 100, t0, iso(tReset))], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `prereset delayed (${modeLabel})`).toMatchObject({
        state: 'exhausted',
        historicalBlock: true,
        knownAccounts: 0,
        degradedAccounts: 1,
        stale: true,
        degraded: true,
        oldestCheckedAt: null,
      });
      const rebal = planRebalance({
        threads: [idleCodexOwner],
        pools: { ...delayed.pools, google: healthyGoogle },
        settings: settings(),
        catalogs: catalogs(),
        now: t0,
        lastSwitched: { 'owner-edge': iso(t0 - 60_000) },
      });
      expect(rebal.switches, `prereset no emergency (${modeLabel})`).toEqual([]);
    }

    // 2. Recovering third seat: [96%, 96%, 429] at T vs [96%, 96%, 20%] at T+1s never emits live emergency reserve.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/recover-third-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 96, t1), codexSeat('b', 'ws-b', 96, t1), codexSeat('c', 'ws-c', 20, t1)], t1)],
        cachePath,
        now: t1,
        readingClock: true,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 96, t0), codexSeat('b', 'ws-b', 96, t0), failed('c', 'codex', { workspaceId: 'ws-c' })], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `recovering third (${modeLabel})`).toMatchObject({
        state: 'reserve',
        historicalBlock: true,
        knownAccounts: 0,
        degradedAccounts: 3,
        stale: true,
        degraded: true,
        oldestCheckedAt: null,
      });
      const rebal = planRebalance({
        threads: [idleCodexOwner],
        pools: { ...delayed.pools, google: healthyGoogle },
        settings: settings(),
        catalogs: catalogs(),
        now: t0,
        lastSwitched: { 'owner-edge': iso(t0 - 60_000) },
      });
      expect(rebal.switches, `recovering third no emergency (${modeLabel})`).toEqual([]);
    }

    // 3. Fresh-at-now Antigravity rollback (tNative = now - 350s, clock = now + 60s) stays live with knownAccounts: 1.
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const tClock = NOW + 60_000;
    const tNative = NOW - 350_000;
    const writeAgy = (used, atMs) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: used, resetsAt: iso(tClock + 84 * 3600_000), windowDurationMins: 10080 }],
      },
    }));
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/agy-rollback-fresh-${modeLabel}.json`;
      writeAgy(20, tClock);
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: tClock, readingClock: true });
      writeAgy(25, tNative);
      const rolled = await gather({
        settings: s,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: NOW,
        readingClock: true,
        ...opts,
      });
      expect(rolled.pools.google, `fresh rollback (${modeLabel})`).toMatchObject({
        state: 'ok',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 0,
        degraded: false,
        oldestCheckedAt: iso(tNative),
      });
      expect(rolled.pools.google.remaining, `fresh rollback remaining (${modeLabel})`).toBeCloseTo(75);
    }

    // 4. Native Google delayed pre-reset 100% at T vs post-reset 0% at T+1s never emits live emergency exhaustion.
    const idleGoogleOwner = { ...idleCodexOwner, threadId: 'owner-g', providerInstanceId: 'antigravity', model: 'gemini-4-neon' };
    const healthyCodex = pacePool('openai', [codexSeat('x1', 'ws-1', 10, t0)], { now: t0 });
    const writeAgyReset = (used, atMs, resetsAt) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: used, resetsAt, windowDurationMins: 10080 }],
      },
    }));
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/agy-prereset-no-emerg-${modeLabel}.json`;
      writeAgyReset(0, t1, nextWeek);
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t1, readingClock: true });
      writeAgyReset(100, t0, iso(tReset));
      const delayed = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t0, readingClock: true, ...opts,
      });
      expect(delayed.pools.google, `google prereset delayed (${modeLabel})`).toMatchObject({
        state: 'exhausted',
        historicalBlock: true,
        knownAccounts: 0,
        degradedAccounts: 1,
        stale: true,
        degraded: true,
        oldestCheckedAt: null,
      });
      const rebal = planRebalance({
        threads: [idleGoogleOwner],
        pools: { ...delayed.pools, openai: healthyCodex },
        settings: settings(),
        catalogs: catalogs(),
        now: t0,
        lastSwitched: { 'owner-g': iso(t0 - 60_000) },
      });
      expect(rebal.switches, `google prereset no emergency (${modeLabel})`).toEqual([]);
    }

    // 5. Newly-blocked seat at T+1s (exhausted or reserve) is never priced from T's stale healthy reading.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/newly-blocked-seat-${modeLabel}.json`;
      await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t1), codexSeat('b', 'ws-b', 96, t1)], t1)],
        cachePath,
        now: t1,
        readingClock: true,
      });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 80, t0), codexSeat('b', 'ws-b', 0, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `newly blocked seat degraded (${modeLabel})`).toMatchObject({
        state: 'behind',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 1,
        partial: true,
        degraded: true,
        oldestCheckedAt: iso(t0),
      });
      expect(delayed.pools.openai.remaining, `newly blocked seat remaining (${modeLabel})`).toBeCloseTo(20);
    }

    // 6. Duplicate counts from localPool are preserved across both projected and collapsed exits.
    const dupCache = `${dir}/dup-preserve.json`;
    await gather({ usage: [hub([codexSeat('a', 'ws-a', 96, t1)], t1)], cachePath: dupCache, now: t1, readingClock: true });
    const dupDelayed = await gather({
      usage: [hub([codexSeat('a1', 'ws-a', 20, t0), codexSeat('a2', 'ws-a', 30, t0)], t0)],
      cachePath: dupCache,
      now: t0,
      readingClock: true,
    });
    expect(dupDelayed.pools.openai).toMatchObject({
      state: 'reserve',
      historicalBlock: true,
      knownAccounts: 0,
      degradedAccounts: 1,
      duplicates: 1,
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('all six completion orders across overlap matrices preserve pool invariants and write/no-cache parity', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-perm-invariants-`);
  const t0 = NOW;
  const t1 = NOW + 1_000;
  const t2 = NOW + 2_000;
  const nextWeek = iso(t2 + 7 * 24 * 3600_000);
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0],
  ];
  const codexSeat = (id, ws, used, atMs, resetsAt = iso(atMs + 84 * 3600_000)) => ({
    ...account(id, 'codex', [{ id: 'primary', kind: 'weekly', usedPercent: used, resetsAt, windowDurationMins: 10080 }], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [{ id: 'primary', kind: 'weekly', usedPercent: used, resetsAt, windowDurationMins: 10080 }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const claudeSeat = (id, email, used, fableUsed, atMs) => ({
    ...account(id, 'claudeAgent', [weekly(used), scoped('Fable', fableUsed)], { email }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used), scoped('Fable', fableUsed)],
      notApplicable: { session: 'verified Claude weekly-only response' },
    },
  });
  const hubErr = () => [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }];
  const f = (id, ws) => failed(id, 'codex', { workspaceId: ws });

  const matrices = [
    {
      name: 'two-seat-429-and-503',
      driver: 'codex',
      steps: [
        { now: t0, usage: [hub([codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)], t0)] },
        { now: t1, usage: [hub([f('a', 'ws-a'), codexSeat('b', 'ws-b', 96, t1)], t1)] },
        { now: t2, usage: hubErr() },
      ],
    },
    {
      name: 'two-seat-omit-relist-ok',
      driver: 'codex',
      steps: [
        { now: t0, usage: [hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 96, t0)], t0)] },
        { now: t1, usage: [hub([codexSeat('a', 'ws-a', 20, t1)], t1)] },
        { now: t2, usage: [hub([codexSeat('a', 'ws-a', 20, t2), codexSeat('b', 'ws-b', 96, t2)], t2)] },
      ],
    },
    {
      name: 'two-seat-omit-relist-429',
      driver: 'codex',
      steps: [
        { now: t0, usage: [hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 30, t0)], t0)] },
        { now: t1, usage: [hub([codexSeat('a', 'ws-a', 20, t1)], t1)] },
        { now: t2, usage: [hub([codexSeat('a', 'ws-a', 20, t2), f('b', 'ws-b')], t2)] },
      ],
    },
    {
      name: 'two-seat-prereset-and-429',
      driver: 'codex',
      steps: [
        { now: t0, usage: [hub([codexSeat('a', 'ws-a', 100, t0, iso(t0 + 500)), codexSeat('b', 'ws-b', 100, t0, iso(t0 + 500))], t0)] },
        { now: t1, usage: [hub([codexSeat('a', 'ws-a', 0, t1, nextWeek), codexSeat('b', 'ws-b', 0, t1, nextWeek)], t1)] },
        { now: t2, usage: [hub([codexSeat('a', 'ws-a', 0, t2, nextWeek), f('b', 'ws-b')], t2)] },
      ],
    },
    {
      name: 'three-seat-partial-shrink-and-recover',
      driver: 'codex',
      steps: [
        { now: t0, usage: [hub([codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0), f('c', 'ws-c')], t0)] },
        { now: t1, usage: [hub([f('a', 'ws-a'), codexSeat('b', 'ws-b', 96, t1), f('c', 'ws-c')], t1)] },
        { now: t2, usage: [hub([codexSeat('a', 'ws-a', 96, t2), codexSeat('b', 'ws-b', 96, t2), codexSeat('c', 'ws-c', 20, t2)], t2)] },
      ],
    },
    {
      name: 'two-seat-active-hold',
      driver: 'codex',
      holdUntil: iso(t2 + 3600_000),
      steps: [
        { now: t0, usage: [hub([codexSeat('a', 'ws-a', 20, t0), codexSeat('b', 'ws-b', 30, t0)], t0)] },
        { now: t1, usage: [hub([codexSeat('a', 'ws-a', 96, t1), f('b', 'ws-b')], t1)] },
        { now: t2, usage: hubErr() },
      ],
    },
    {
      name: 'claude-fable-cap-and-503',
      driver: 'claudeAgent',
      steps: [
        { now: t0, usage: [hub([claudeSeat('c1', 'c1@example.test', 86, 10, t0), claudeSeat('c2', 'c2@example.test', 96, 10, t0)], t0)] },
        { now: t1, usage: [hub([claudeSeat('c1', 'c1@example.test', 95, 97, t1), failed('c2', 'claudeAgent', { email: 'c2@example.test' })], t1)] },
        { now: t2, usage: hubErr() },
      ],
    },
  ];

  try {
    for (const m of matrices) {
      const lab = LAB_OF[m.driver];
      for (const perm of perms) {
        const prefixCache = `${dir}/${m.name}-${perm.join('')}-prefix.json`;
        if (m.holdUntil) writeCache(prefixCache, setHold(readCache(prefixCache), lab, m.holdUntil, t0));
        for (const idx of perm.slice(0, 2)) {
          const step = m.steps[idx];
          await gather({ usage: step.usage, cachePath: prefixCache, now: step.now, readingClock: true });
        }
        const finalStep = m.steps[perm[2]];
        const writeCachePath = `${dir}/${m.name}-${perm.join('')}-write.json`;
        const noCachePath = `${dir}/${m.name}-${perm.join('')}-nocache.json`;
        fs.copyFileSync(prefixCache, writeCachePath);
        fs.copyFileSync(prefixCache, noCachePath);

        const resWrite = await gather({ usage: finalStep.usage, cachePath: writeCachePath, now: finalStep.now, readingClock: true });
        const resNoCache = await gather({
          usage: finalStep.usage, cachePath: noCachePath, now: finalStep.now, readingClock: true, noCache: true, readOnly: true,
        });
        const tag = `${m.name} [${perm.join(',')}]`;
        const out = resWrite.pools[lab];
        expect(resNoCache.pools[lab], `${tag} write === no-cache`).toEqual(out);

        // Invariant 1: oldestCheckedAt never exceeds caller's clock.
        if (out.oldestCheckedAt !== null) {
          expect(Date.parse(out.oldestCheckedAt), `${tag} oldestCheckedAt <= now`).toBeLessThanOrEqual(finalStep.now);
        }

        // Compute authoritative disk view and caller local view for invariant verification.
        const saved = readCache(writeCachePath);
        const clock = supersededClock(saved, [], m.driver, finalStep.now, { live: false });
        const evalClock = clock ?? finalStep.now;
        const cleanDisk = restorableCache(saved, evalClock);
        const diskRows = fromCache(cleanDisk, evalClock, [m.driver]);
        const diskPool = pacePool(lab, diskRows, {
          now: evalClock,
          decisionNow: finalStep.now,
          holdUntil: m.holdUntil ?? null,
          inventory: cleanDisk.inventory,
          cohort: cohortFor(cleanDisk, m.driver, evalClock),
          readingClock: true,
        });

        // Invariant 2: knownAccounts + degradedAccounts equals authoritative roster size.
        expect(out.knownAccounts + out.degradedAccounts, `${tag} roster size`).toBe(diskRows.length);

        // Invariant 3: monotonic block rank against authoritative disk state.
        const outRank = BLOCK_RANK[out.state] ?? 0;
        const diskRank = BLOCK_RANK[diskPool.state] ?? 0;
        expect(outRank, `${tag} block rank >= disk`).toBeGreaterThanOrEqual(diskRank);

        // Invariant 4: when superseded by a future stamp, any live non-hold emergency block requires
        // both caller and disk live agreement, intact inventory, and unchanged supporting population.
        if (clock !== null && clock > finalStep.now && outRank > 0 && out.historicalBlock !== true && !out.hold) {
          const localOnly = await gather({ usage: finalStep.usage, now: finalStep.now, readingClock: true });
          const localPool = localOnly.pools[lab];
          const localLiveRank = localPool.historicalBlock === true ? 0 : (BLOCK_RANK[localPool.state] ?? 0);
          const diskLiveRank = diskPool.historicalBlock === true ? 0 : diskRank;
          expect(cleanDisk.inventory?.[m.driver]?.ok !== false, `${tag} live emergency requires intact inventory`).toBe(true);
          expect(localLiveRank, `${tag} live emergency matches caller`).toBe(outRank);
          expect(diskLiveRank, `${tag} live emergency matches disk`).toBe(outRank);
          expect(out.knownAccounts, `${tag} live emergency unchanged known`).toBe(localPool.knownAccounts);
          expect(out.degradedAccounts, `${tag} live emergency unchanged degraded`).toBe(localPool.degradedAccounts);
        }
      }
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reconcileDriverPool preserves current blocks under future failed inventory while rejecting ghost and post-reset resurrections', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-future-fail-guards-`);
  const t0 = NOW;
  const tPre = NOW - 2_000;
  const tReset = NOW + 10_000;
  const tPost = NOW + 30_000;
  const tFail = NOW + 60_000;
  const nextWeek = iso(tPost + 7 * 24 * 3600_000);
  const codexSeat = (id, ws, used, atMs, resetsAt = iso(atMs + 84 * 3600_000)) => ({
    ...account(id, 'codex', [{ id: 'primary', kind: 'weekly', usedPercent: used, ...(resetsAt ? { resetsAt } : {}), windowDurationMins: 10080 }], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [{ id: 'primary', kind: 'weekly', usedPercent: used, ...(resetsAt ? { resetsAt } : {}), windowDurationMins: 10080 }],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  const healthyGoogle = pacePool('google', [account('g1', 'antigravity', [weekly(10, 84, 'gemini_weekly')])], { now: t0 });
  const idleCodexOwner = {
    threadId: 'owner-ff', environmentId: 'local', title: 'Owner', status: 'idle', role: 'axstack-owner',
    providerInstanceId: 'codex', model: 'gpt-6.3-astra', settled: false, archived: false, snoozed: false,
    pinned: false, activeRunId: null, parentThreadId: null, relationshipToParent: null, blockedOnThreadWait: false,
    pendingBackgroundTasks: [], pendingRequestCount: 0,
  };
  const idleGoogleOwner = { ...idleCodexOwner, threadId: 'owner-ff-g', providerInstanceId: 'antigravity', model: 'gemini-4-neon' };

  try {
    // 1. Untimed 100% weekly under future failed inventory collapses to historicalBlock exhaustion (respects rebalance cooldown).
    const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });
    const untimedAgy = {
      id: 'antigravity',
      driver: 'antigravity',
      attempt: { at: iso(t0), ok: true },
      usageLimits: {
        checkedAt: iso(tPre),
        windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, windowDurationMins: 10080 }],
      },
    };
    const localExh = pacePool('google', [untimedAgy], { now: t0, inventory: { antigravity: { at: iso(t0), ok: true } }, readingClock: true });
    expect(localExh.state).toBe('exhausted');
    const authUntimed = {
      version: 1,
      fetchedAt: iso(t0),
      holds: {},
      inventory: { antigravity: { at: iso(tFail), ok: false } },
      cohorts: { antigravity: { at: iso(t0), members: [{ key: keyG, checkedAt: iso(tPre) }] } },
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: iso(tPre),
          verified: true,
          attempt: { at: iso(t0), ok: true },
          usageLimits: untimedAgy.usageLimits,
        },
      },
    };
    const resUntimed = reconcileDriverPool('antigravity', localExh, authUntimed, [untimedAgy], t0, null, {
      live: true, readingClock: true, keyOf: accountKey,
    }).pool;
    expect(resUntimed).toMatchObject({
      state: 'exhausted',
      historicalBlock: true,
      stale: true,
      degraded: true,
      knownAccounts: 0,
      degradedAccounts: 1,
      oldestCheckedAt: null,
    });
    const rebalG = planRebalance({
      threads: [idleGoogleOwner],
      pools: { google: resUntimed, openai: pacePool('openai', [codexSeat('x1', 'ws-1', 10, t0)], { now: t0 }) },
      settings: settings(),
      catalogs: catalogs(),
      now: t0,
      lastSwitched: { 'owner-ff-g': iso(t0 - 60_000) },
    });
    expect(rebalG.switches).toEqual([]);

    // 2. Missing-cohort reserve under future failed inventory collapses to historicalBlock reserve (no cooldown bypass).
    const reserveAgy = {
      id: 'antigravity',
      driver: 'antigravity',
      attempt: { at: iso(t0), ok: true },
      usageLimits: {
        checkedAt: iso(tPre),
        windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 95, resetsAt: nextWeek, windowDurationMins: 10080 }],
      },
    };
    const localReserve = pacePool('google', [reserveAgy], { now: t0, inventory: { antigravity: { at: iso(t0), ok: true } }, readingClock: true });
    const authNoCohort = {
      version: 1,
      fetchedAt: iso(tPre),
      holds: {},
      inventory: { antigravity: { at: iso(tFail), ok: false } },
      cohorts: {},
      accounts: {
        [keyG]: {
          driver: 'antigravity',
          checkedAt: iso(tPre - 30_000),
          verified: true,
          attempt: { at: iso(tPre - 30_000), ok: true },
          usageLimits: {
            checkedAt: iso(tPre - 30_000),
            windows: [{ id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 95, resetsAt: nextWeek, windowDurationMins: 10080 }],
          },
        },
      },
    };
    const resNoCohort = reconcileDriverPool('antigravity', localReserve, authNoCohort, [reserveAgy], t0, null, {
      live: true, readingClock: true, keyOf: accountKey,
    }).pool;
    expect(resNoCohort).toMatchObject({
      state: 'reserve',
      historicalBlock: true,
      stale: true,
      degraded: true,
      knownAccounts: 0,
      degradedAccounts: 1,
      oldestCheckedAt: null,
    });

    // 3. Ghost-block guard: T 2-seat reserve [A:86%, B:96%] -> T+1s omit B [A:86%] -> T+2s 503 MUST NOT resurrect reserve.
    const t1 = t0 + 1_000;
    const t2 = t0 + 2_000;
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/ghost-omit-503-${modeLabel}.json`;
      await gather({ usage: [hub([codexSeat('a', 'ws-a', 86, t1)], t1)], cachePath, now: t1, readingClock: true });
      await gather({ usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }], cachePath, now: t2, readingClock: true });
      const delayed = await gather({
        usage: [hub([codexSeat('a', 'ws-a', 86, t0), codexSeat('b', 'ws-b', 96, t0)], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `ghost guard (${modeLabel})`).toMatchObject({
        state: 'unknown',
        knownAccounts: 0,
        degradedAccounts: 1,
        degraded: true,
        oldestCheckedAt: null,
      });
      expect(delayed.pools.openai.historicalBlock, `ghost guard no historicalBlock (${modeLabel})`).toBeUndefined();
    }

    // 4. Post-reset guard (Hub + Antigravity): T-2s pre-reset 100% -> T+30s post-reset 0% -> T+60s failed inventory MUST NOT resurrect exhaustion.
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/postreset-hub-${modeLabel}.json`;
      await gather({ usage: [hub([codexSeat('x1', 'ws-1', 0, tPost, nextWeek)], tPost)], cachePath, now: tPost, readingClock: true });
      await gather({ usage: [{ id: 'hub', kind: 'cliproxy', accounts: [], error: 'hub unavailable' }], cachePath, now: tFail, readingClock: true });
      const delayed = await gather({
        usage: [hub([codexSeat('x1', 'ws-1', 100, tPre, iso(tReset))], t0)],
        cachePath,
        now: t0,
        readingClock: true,
        ...opts,
      });
      expect(delayed.pools.openai, `post-reset hub (${modeLabel})`).toMatchObject({
        state: 'unknown',
        knownAccounts: 0,
        degradedAccounts: 1,
        degraded: true,
        oldestCheckedAt: null,
      });
      expect(delayed.pools.openai.historicalBlock, `post-reset hub no historicalBlock (${modeLabel})`).toBeUndefined();
    }

    // Antigravity post-reset guard through live gather and direct reconcileDriverPool.
    fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
    const settingsPath = `${dir}/t3/userdata/settings.json`;
    const agyPath = `${dir}/t3/caches/antigravity.json`;
    const s = settings();
    s.usageLimitSources = {};
    fs.writeFileSync(settingsPath, JSON.stringify(s));
    const writeAgy = (used, atMs, resetsAt) => fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(atMs),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: used, resetsAt, windowDurationMins: 10080 }],
      },
    }));
    for (const [modeLabel, opts] of [['write', {}], ['no-cache', { noCache: true, readOnly: true }]]) {
      const cachePath = `${dir}/postreset-agy-${modeLabel}.json`;
      writeAgy(0, tPost, nextWeek);
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: tPost, readingClock: true });
      fs.rmSync(agyPath);
      await gather({ settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: tFail, readingClock: true });
      writeAgy(100, tPre, iso(tReset));
      const delayed = await gather({
        settings: s, settingsPath, agySettingsPath: settingsPath, cachePath, now: t0, readingClock: true, ...opts,
      });
      expect(delayed.pools.google, `post-reset agy (${modeLabel})`).toMatchObject({
        state: 'unknown',
        knownAccounts: 0,
        degradedAccounts: 1,
        degraded: true,
        oldestCheckedAt: null,
      });
      expect(delayed.pools.google.historicalBlock, `post-reset agy no historicalBlock (${modeLabel})`).toBeUndefined();
    }
    expect(healthyGoogle.state).toBe('ok');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('cache-hit gather materializes post-lock hub rows on concurrent seat failure across write, readOnly, and forward-skewed writes', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-cachehit-contention-`);
  const tInit = NOW - 10_000;
  const tRead = NOW;
  const tSkew = NOW + 1_000;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });
  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const baseSettings = settings();
  baseSettings.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(baseSettings));
  fs.writeFileSync(agyPath, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(tRead - 2_000),
    usageLimits: {
      checkedAt: iso(tRead - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(tRead + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  }));

  const seedInitial = (cachePath) => {
    const seeded = remember(
      readCache('/nonexistent/quota.json'),
      [codexSeat('x1', 'ws-1', 10, tInit), codexSeat('x2', 'ws-2', 95, tInit)],
      tInit,
      ['codex'],
    );
    writeCache(cachePath, seeded);
  };

  const commitWriterB = (cachePath, atMs, x2Used = 95) => {
    updateCache(cachePath, (disk) => remember(
      disk,
      [failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', x2Used, atMs)],
      atMs,
      ['codex'],
    ));
  };

  const makeContendingSettings = (onPreLockRead) => {
    let fired = false;
    return {
      ...baseSettings,
      get providerInstances() {
        if (!fired) {
          fired = true;
          onPreLockRead();
        }
        return baseSettings.providerInstances;
      },
    };
  };

  try {
    // 1. Same-clock Writer B (tB = tRead): write mode and readOnly mode MUST both see 5% remaining reserve on the very first read.
    for (const [modeLabel, opts] of [['write', {}], ['readOnly', { readOnly: true }]]) {
      const cachePath = `${dir}/contend-same-${modeLabel}.json`;
      seedInitial(cachePath);
      const first = await gather({
        settings: makeContendingSettings(() => commitWriterB(cachePath, tRead, 95)),
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: tRead,
        readingClock: true,
        ...opts,
      });
      expect(first.sources.hub, `${modeLabel} hub source`).toBe('cache');
      expect(first.pools.openai, `${modeLabel} first read`).toMatchObject({
        state: 'reserve',
        knownAccounts: 1,
        viableAccounts: 1,
        degradedAccounts: 1,
        partial: true,
        degraded: true,
      });
      expect(first.pools.openai.remaining, `${modeLabel} first remaining`).toBeCloseTo(5);
      expect(pick({ role: 'axstack-verifier', pools: first.pools, settings: baseSettings }).action,
        `${modeLabel} holds placement`).toBe('held');

      const second = await gather({
        settings: baseSettings,
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: tRead,
        readingClock: true,
        ...opts,
      });
      expect(second.pools.openai, `${modeLabel} matches subsequent read`).toEqual(first.pools.openai);
    }

    // 2. Forward-skewed Writer B (tB = tRead + 1s): MUST fail closed and never report pre-lock 47.5% healthy capacity.
    for (const [caseLabel, x2Used, expectedState] of [['reserve-survivor', 95, 'reserve'], ['healthy-survivor', 20, 'unknown']]) {
      for (const [modeLabel, opts] of [['write', {}], ['readOnly', { readOnly: true }]]) {
        const cachePath = `${dir}/contend-skew-${caseLabel}-${modeLabel}.json`;
        seedInitial(cachePath);
        const first = await gather({
          settings: makeContendingSettings(() => commitWriterB(cachePath, tSkew, x2Used)),
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: tRead,
          readingClock: true,
          ...opts,
        });
        expect(first.pools.openai, `skew ${caseLabel} (${modeLabel})`).toMatchObject({
          state: expectedState,
          knownAccounts: 0,
          viableAccounts: 0,
          degradedAccounts: 2,
          remaining: null,
          degraded: true,
          oldestCheckedAt: null,
        });
        if (expectedState === 'reserve') {
          expect(first.pools.openai.historicalBlock, `skew ${caseLabel} historicalBlock (${modeLabel})`).toBe(true);
        }
      }
    }

    // 3. Real two-process updateCache lock contention: Reader A blocks on quota.json.lock while Writer B commits failed x1.
    const lockCache = `${dir}/two-proc-lock.json`;
    seedInitial(lockCache);
    const readyFile = `${dir}/reader-past-prelock`;
    const childScript = `${dir}/reader-child.mjs`;
    fs.writeFileSync(childScript, `
import * as fs from 'node:fs';
import { gather } from ${JSON.stringify(`${import.meta.dir}/../../skills/axstack/scripts/quota-sources.js`)};
const [settingsPath, cachePath, readyFile, nowStr] = process.argv.slice(2);
const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
let signaled = false;
const hooked = {
  ...raw,
  get providerInstances() {
    if (!signaled) {
      signaled = true;
      fs.writeFileSync(readyFile, '1');
    }
    return raw.providerInstances;
  },
};
const res = await gather({
  settings: hooked,
  settingsPath,
  agySettingsPath: settingsPath,
  cachePath,
  now: Number(nowStr),
  readingClock: true,
});
console.log(JSON.stringify(res));
`);
    fs.mkdirSync(`${lockCache}.lock`, { mode: 0o700 });
    const child = Bun.spawn([process.execPath, childScript, settingsPath, lockCache, readyFile, String(tRead)], {
      stdout: 'pipe', stderr: 'pipe',
    });
    try {
      const deadline = Date.now() + 3_000;
      while (!fs.existsSync(readyFile) && Date.now() < deadline) Bun.sleepSync(5);
      expect(fs.existsSync(readyFile), 'reader reached post-prelock stage').toBe(true);
      // Let child enter lock() retry loop, commit Writer B directly under our held lock, then release.
      Bun.sleepSync(25);
      writeCache(lockCache, remember(
        readCache(lockCache),
        [failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', 95, tRead)],
        tRead,
        ['codex'],
      ));
    } finally {
      try { fs.rmdirSync(`${lockCache}.lock`); } catch { /* already removed */ }
    }
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode, `two-proc child stderr: ${stderr}`).toBe(0);
    const contended = JSON.parse(stdout.trim());
    expect(contended.sources.hub).toBe('cache');
    expect(contended.pools.openai).toMatchObject({
      state: 'reserve',
      knownAccounts: 1,
      viableAccounts: 1,
      degradedAccounts: 1,
      partial: true,
      degraded: true,
    });
    expect(contended.pools.openai.remaining).toBeCloseTo(5);
    const followUp = await gather({
      settings: baseSettings,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: lockCache,
      now: tRead,
      readingClock: true,
    });
    expect(followUp.pools.openai).toEqual(contended.pools.openai);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('newer Google weekly exhaustion persists over older session throttle under future failed inventory', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-google-crossed-window-`);
  const tNow = NOW;
  const tOld = tNow - 100_000;
  const tPub = tNow - 2_000;
  const tSessionReset = tNow + 30_000;
  const tFutureFail = tNow + 60_000;
  const tAfter = tNow + 61_000;
  const tWeeklyReset = tNow + 24 * 3600_000;
  const tNewSessionReset = tNow + 5 * 3600_000;
  const keyG = accountKey({ driver: 'antigravity', id: 'antigravity' });

  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const baseSettings = settings();
  baseSettings.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(baseSettings));

  const seedCrossedCache = (extraAttempt = null) => ({
    version: 1,
    fetchedAt: iso(tOld),
    holds: {},
    inventory: { antigravity: { at: iso(tFutureFail), ok: false } },
    cohorts: { antigravity: { at: iso(tOld), members: [{ key: keyG, checkedAt: iso(tOld) }] } },
    accounts: {
      [keyG]: {
        driver: 'antigravity',
        checkedAt: iso(tOld),
        verified: true,
        attempt: extraAttempt ?? { at: iso(tOld), ok: true },
        usageLimits: {
          checkedAt: iso(tOld),
          windows: [
            { id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 50, resetsAt: iso(tWeeklyReset), windowDurationMins: 10080 },
            { id: 'gemini_5h', kind: 'session', label: 'gemini_5h', usedPercent: 95, resetsAt: iso(tSessionReset), windowDurationMins: 300 },
          ],
        },
      },
    },
  });

  const newerExhaustedAccount = {
    id: 'antigravity',
    driver: 'antigravity',
    attempt: { at: iso(tNow), ok: true },
    usageLimits: {
      checkedAt: iso(tPub),
      windows: [
        { id: 'gemini_weekly', kind: 'weekly', label: 'gemini_weekly', usedPercent: 100, resetsAt: iso(tWeeklyReset), windowDurationMins: 10080 },
        { id: 'gemini_5h', kind: 'session', label: 'gemini_5h', usedPercent: 0, resetsAt: iso(tNewSessionReset), windowDurationMins: 300 },
      ],
    },
  };

  try {
    // 1. Direct remember() persists strictly newer weekly 100% reading while preserving future failed inventory and future attempt provenance.
    const futureAttempt = { at: iso(tNow + 50_000), ok: false };
    const mergedDirect = remember(
      seedCrossedCache(futureAttempt),
      [newerExhaustedAccount],
      tNow,
      ['antigravity'],
      { antigravity: { at: iso(tNow), ok: true } },
    );
    expect(mergedDirect.accounts[keyG].checkedAt).toBe(iso(tPub));
    expect(mergedDirect.accounts[keyG].usageLimits.windows.find((w) => w.kind === 'weekly')?.usedPercent).toBe(100);
    expect(mergedDirect.accounts[keyG].attempt).toEqual(futureAttempt);
    expect(mergedDirect.inventory.antigravity).toEqual({ at: iso(tFutureFail), ok: false });
    expect(cohortFor(mergedDirect, 'antigravity', tAfter)?.[0]?.checkedAt).toBe(iso(tPub));
    expect(fromCache(mergedDirect, tAfter, ['antigravity'])[0]?.usageLimits?.windows?.find((w) => w.kind === 'weekly')?.usedPercent).toBe(100);

    // 2. End-to-end gather(): write newer publication at T, then remove antigravity.json at T+61s (after old T+30s session reset).
    const cachePath = `${dir}/crossed-window.json`;
    writeCache(cachePath, seedCrossedCache());
    fs.writeFileSync(agyPath, JSON.stringify({
      instanceId: 'antigravity',
      driver: 'antigravity',
      checkedAt: iso(tPub),
      usageLimits: {
        checkedAt: iso(tPub),
        windows: [
          { id: 'gemini-weekly', kind: 'weekly', usedPercent: 100, resetsAt: iso(tWeeklyReset), windowDurationMins: 10080 },
          { id: 'gemini-5h', kind: 'session', usedPercent: 0, resetsAt: iso(tNewSessionReset), windowDurationMins: 300 },
        ],
      },
    }));

    const atT = await gather({
      settings: baseSettings,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath,
      now: tNow,
      readingClock: true,
    });
    expect(atT.pools.google).toMatchObject({
      state: 'exhausted',
      historicalBlock: true,
      knownAccounts: 0,
      degraded: true,
    });
    const persisted = readCache(cachePath);
    expect(persisted.accounts[keyG].checkedAt).toBe(iso(tPub));
    expect(persisted.accounts[keyG].usageLimits.windows.find((w) => w.kind === 'weekly')?.usedPercent).toBe(100);
    expect(persisted.inventory.antigravity).toEqual({ at: iso(tFutureFail), ok: false });

    // At T+61s with antigravity.json unavailable, Google must remain exhausted via historicalBlock.
    fs.rmSync(agyPath, { force: true });
    const atAfter = await gather({
      settings: baseSettings,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath,
      now: tAfter,
      readingClock: true,
    });
    expect(atAfter.pools.google).toMatchObject({
      state: 'exhausted',
      historicalBlock: true,
      stale: true,
      degraded: true,
      knownAccounts: 0,
    });
    const googleOnly = { providerInstances: { antigravity: baseSettings.providerInstances.antigravity }, usageLimitSources: {} };
    expect(pick({ role: 'axstack-owner', pools: atAfter.pools, settings: googleOnly }).action).toBe('held');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('updateCache lock timeout re-reads post-lock disk state and fails closed when cache becomes unreadable', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-lock-timeout-`);
  const tInit = NOW - 10_000;
  const tRead = NOW;
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });

  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const baseSettings = settings();
  baseSettings.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(baseSettings));
  fs.writeFileSync(agyPath, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(tRead - 2_000),
    usageLimits: {
      checkedAt: iso(tRead - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(tRead + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  }));

  const seedInitial = (cachePath) => {
    const seeded = remember(
      readCache('/nonexistent/quota.json'),
      [codexSeat('x1', 'ws-1', 10, tInit), codexSeat('x2', 'ws-2', 95, tInit)],
      tInit,
      ['codex'],
    );
    writeCache(cachePath, seeded);
  };

  const makeContendingSettings = (onPreLockRead) => {
    let fired = false;
    return {
      ...baseSettings,
      get providerInstances() {
        if (!fired) {
          fired = true;
          onPreLockRead();
        }
        return baseSettings.providerInstances;
      },
    };
  };

  try {
    // 1. Writer B commits failed x1 + 5% x2 and retains .lock past Reader A's retry budget.
    const lockTimeoutCache = `${dir}/lock-timeout-valid.json`;
    seedInitial(lockTimeoutCache);
    const res = await gather({
      settings: makeContendingSettings(() => {
        writeCache(lockTimeoutCache, remember(
          readCache(lockTimeoutCache),
          [failed('x1', 'codex', { workspaceId: 'ws-1' }), codexSeat('x2', 'ws-2', 95, tRead)],
          tRead,
          ['codex'],
        ));
        fs.mkdirSync(`${lockTimeoutCache}.lock`, { mode: 0o700 });
      }),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: lockTimeoutCache,
      now: tRead,
      readingClock: true,
    });
    expect(res.warnings).toContain('quota cache locked');
    expect(res.sources.hub).toBe('cache');
    expect(res.pools.openai).toMatchObject({
      state: 'reserve',
      knownAccounts: 1,
      viableAccounts: 1,
      degradedAccounts: 1,
      partial: true,
      degraded: true,
    });
    expect(res.pools.openai.remaining).toBeCloseTo(5);
    expect(pick({ role: 'axstack-verifier', pools: res.pools, settings: baseSettings }).action).toBe('held');
    fs.rmdirSync(`${lockTimeoutCache}.lock`);

    // 2. Lock timeout + symlinked cache on disk: re-read fails and must fail closed without falling back to pre-lock cache.
    const symlinkCache = `${dir}/lock-timeout-symlink.json`;
    const symlinkTarget = `${dir}/symlink-target.json`;
    fs.writeFileSync(symlinkTarget, '{}');
    seedInitial(symlinkCache);
    const symRes = await gather({
      settings: makeContendingSettings(() => {
        fs.rmSync(symlinkCache);
        fs.symlinkSync(symlinkTarget, symlinkCache);
        fs.mkdirSync(`${symlinkCache}.lock`, { mode: 0o700 });
      }),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: symlinkCache,
      now: tRead,
      readingClock: true,
    });
    expect(symRes.warnings?.some((w) => w.includes('symlink refused'))).toBe(true);
    expect(symRes.sources.hub).toBe('unavailable');
    expect(symRes.hubError).toBe('quota cache unavailable');
    expect(symRes.pools.openai).toMatchObject({ state: 'unknown', knownAccounts: 0, remaining: null, degraded: true });
    expect(symRes.pools.claude).toMatchObject({ state: 'unknown', knownAccounts: 0, remaining: null, degraded: true });
    expect(pick({ role: 'axstack-verifier', rebalance: 'normal', pools: symRes.pools, settings: baseSettings }).action).toBe('held');
    expect(pick({ role: 'axstack-driver', pools: symRes.pools, settings: baseSettings }).lab).toBe('google');
    fs.rmdirSync(`${symlinkCache}.lock`);

    // 3. Lock timeout + corrupt cache on disk: re-read returns empty and must fail closed without falling back to pre-lock cache.
    const corruptCache = `${dir}/lock-timeout-corrupt.json`;
    seedInitial(corruptCache);
    const corruptRes = await gather({
      settings: makeContendingSettings(() => {
        fs.writeFileSync(corruptCache, '{not-valid-json');
        fs.mkdirSync(`${corruptCache}.lock`, { mode: 0o700 });
      }),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: corruptCache,
      now: tRead,
      readingClock: true,
    });
    expect(corruptRes.warnings).toContain('quota cache locked');
    expect(corruptRes.sources.hub).toBe('unavailable');
    expect(corruptRes.hubError).toBe('quota cache unavailable');
    expect(corruptRes.pools.openai).toMatchObject({ state: 'unknown', knownAccounts: 0, remaining: null, degraded: true });
    expect(corruptRes.pools.claude).toMatchObject({ state: 'unknown', knownAccounts: 0, remaining: null, degraded: true });
    expect(pick({ role: 'axstack-verifier', rebalance: 'normal', pools: corruptRes.pools, settings: baseSettings }).action).toBe('held');
    expect(pick({ role: 'axstack-driver', pools: corruptRes.pools, settings: baseSettings }).lab).toBe('google');
    fs.rmdirSync(`${corruptCache}.lock`);

    // 4. readOnly mid-probe symlinked cache must also fail closed and never fall back to pre-lock cache.
    const readOnlySymCache = `${dir}/readonly-symlink.json`;
    seedInitial(readOnlySymCache);
    const roRes = await gather({
      settings: makeContendingSettings(() => {
        fs.rmSync(readOnlySymCache);
        fs.symlinkSync(symlinkTarget, readOnlySymCache);
      }),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: readOnlySymCache,
      now: tRead,
      readOnly: true,
      readingClock: true,
    });
    expect(roRes.warnings?.some((w) => w.includes('symlink refused'))).toBe(true);
    expect(roRes.sources.hub).toBe('unavailable');
    expect(roRes.hubError).toBe('quota cache unavailable');
    expect(roRes.pools.openai).toMatchObject({ state: 'unknown', knownAccounts: 0, remaining: null, degraded: true });
    expect(roRes.pools.claude).toMatchObject({ state: 'unknown', knownAccounts: 0, remaining: null, degraded: true });
    expect(pick({ role: 'axstack-verifier', rebalance: 'normal', pools: roRes.pools, settings: baseSettings }).action).toBe('held');
    expect(pick({ role: 'axstack-driver', pools: roRes.pools, settings: baseSettings }).lab).toBe('google');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 20_000);

test('lock timeout preserves verified manual holds when cache becomes unreadable and honors valid clear-hold', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-holds-lock-`);
  const tInit = NOW - 10_000;
  const tRead = NOW;
  const holdUntil = iso(tRead + 3600_000);
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });

  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const baseSettings = settings();
  baseSettings.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(baseSettings));
  const freshAgyPayload = JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(tRead - 2_000),
    usageLimits: {
      checkedAt: iso(tRead - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(tRead + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  });
  fs.writeFileSync(agyPath, freshAgyPayload);

  const seedWithHolds = (cachePath) => {
    let seeded = remember(
      readCache('/nonexistent/quota.json'),
      [codexSeat('x1', 'ws-1', 10, tInit), codexSeat('x2', 'ws-2', 20, tInit)],
      tInit,
      ['codex'],
    );
    seeded = setHold(seeded, 'openai', holdUntil, tInit);
    seeded = setHold(seeded, 'google', holdUntil, tInit);
    writeCache(cachePath, seeded);
    return seeded;
  };

  const makeContendingSettings = (onPreLockRead) => {
    let fired = false;
    return {
      ...baseSettings,
      get providerInstances() {
        if (!fired) {
          fired = true;
          onPreLockRead();
        }
        return baseSettings.providerInstances;
      },
    };
  };

  const modes = [
    ['corrupt', (p) => fs.writeFileSync(p, '{not-valid-json')],
    ['invalid-schema', (p) => fs.writeFileSync(p, JSON.stringify({ version: 2, accounts: {}, holds: {} }))],
    ['deleted', (p) => fs.rmSync(p, { force: true })],
    ['eisdir', (p) => { fs.rmSync(p, { force: true }); fs.mkdirSync(p, { mode: 0o700 }); }],
  ];
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    modes.push(['eacces', (p) => fs.chmodSync(p, 0o000)]);
  }

  try {
    // 1. Lock timeout + unreadable/corrupt/deleted cache preserves verified holds and discards pre-lock telemetry.
    for (const [label, breakCache] of modes) {
      const cachePath = `${dir}/lock-holds-${label}.json`;
      seedWithHolds(cachePath);
      const res = await gather({
        settings: makeContendingSettings(() => {
          breakCache(cachePath);
          fs.mkdirSync(`${cachePath}.lock`, { mode: 0o700 });
        }),
        settingsPath,
        agySettingsPath: settingsPath,
        cachePath,
        now: tRead,
        readingClock: true,
      });
      expect(res.warnings, `${label} lock warning`).toContain('quota cache locked');
      expect(res.holds, `${label} holds preserved`).toEqual({ openai: holdUntil, google: holdUntil });
      expect(res.sources.hub, `${label} hub unavailable`).toBe('unavailable');
      expect(res.hubError, `${label} hubError`).toBe('quota cache unavailable');
      expect(res.pools.openai, `${label} openai held`).toMatchObject({
        state: 'exhausted',
        hold: holdUntil,
        knownAccounts: 0,
        remaining: null,
        degraded: true,
      });
      expect(res.pools.google, `${label} google held`).toMatchObject({
        state: 'exhausted',
        hold: holdUntil,
      });
      expect(pick({ role: 'axstack-driver', lab: 'openai', pools: res.pools, settings: baseSettings }).action, `${label} refuse astra`).toBe('held');
      expect(pick({ role: 'axstack-driver', lab: 'google', pools: res.pools, settings: baseSettings }).action, `${label} refuse neon`).toBe('held');
      const astraAndNeonOnly = {
        providerInstances: {
          codex: baseSettings.providerInstances.codex,
          antigravity: baseSettings.providerInstances.antigravity,
        },
        usageLimitSources: {},
      };
      expect(pick({ role: 'axstack-driver', pools: res.pools, settings: astraAndNeonOnly }).action, `${label} refuse astra and neon`).toBe('held');
      expect(pick({ role: 'axstack-verifier', pools: res.pools, settings: baseSettings }).action, `${label} refuse verifier`).toBe('held');
      fs.rmdirSync(`${cachePath}.lock`);
      if (label === 'eacces') fs.chmodSync(cachePath, 0o600);
    }

    // 2. When readAgy also fails, initial google hold stays exhausted while unverified cached google telemetry is discarded.
    fs.rmSync(agyPath, { force: true });
    const agyMissingCache = `${dir}/lock-holds-agy-missing.json`;
    let agySeeded = remember(
      readCache('/nonexistent/quota.json'),
      [
        codexSeat('x1', 'ws-1', 10, tInit),
        {
          id: 'antigravity',
          driver: 'antigravity',
          usageLimits: { checkedAt: iso(tInit), windows: [weekly(20, 84, 'gemini-weekly')] },
        },
      ],
      tInit,
      ['codex', 'antigravity'],
    );
    agySeeded = setHold(agySeeded, 'google', holdUntil, tInit);
    writeCache(agyMissingCache, agySeeded);
    const agyMissRes = await gather({
      settings: makeContendingSettings(() => {
        fs.writeFileSync(agyMissingCache, '{corrupt');
        fs.mkdirSync(`${agyMissingCache}.lock`, { mode: 0o700 });
      }),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: agyMissingCache,
      now: tRead,
      readingClock: true,
    });
    expect(agyMissRes.holds).toEqual({ google: holdUntil });
    expect(agyMissRes.sources.hub).toBe('unavailable');
    expect(agyMissRes.sources.agy).toBe('unavailable');
    expect(agyMissRes.pools.google).toMatchObject({ state: 'exhausted', hold: holdUntil, knownAccounts: 0, degraded: true });
    expect(pick({ role: 'axstack-driver', lab: 'google', pools: agyMissRes.pools, settings: baseSettings }).action).toBe('held');
    fs.rmdirSync(`${agyMissingCache}.lock`);
    fs.writeFileSync(agyPath, freshAgyPayload);

    // 3. Valid concurrent clear-hold IS honored during lock timeout.
    const clearCache = `${dir}/valid-clear-hold-lock.json`;
    const seeded = seedWithHolds(clearCache);
    const cleared = clearHold(clearHold(seeded, 'openai'), 'google');
    const clearRes = await gather({
      settings: makeContendingSettings(() => {
        writeCache(clearCache, cleared);
        fs.mkdirSync(`${clearCache}.lock`, { mode: 0o700 });
      }),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: clearCache,
      now: tRead,
      readingClock: true,
    });
    expect(clearRes.holds).toEqual({});
    expect(clearRes.pools.openai).toMatchObject({ state: 'ok', hold: null, knownAccounts: 2 });
    expect(clearRes.pools.google).toMatchObject({ state: 'ok', hold: null, knownAccounts: 1 });
    expect(pick({ role: 'axstack-driver', lab: 'openai', pools: clearRes.pools, settings: baseSettings }).action).toBe('pick');
    expect(pick({ role: 'axstack-driver', lab: 'google', pools: clearRes.pools, settings: baseSettings }).action).toBe('pick');
    fs.rmdirSync(`${clearCache}.lock`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}, 30_000);

test('readOnly/noCache reloads preserve verified manual holds on unreadable cache, honor valid clear-hold, and updateCache refuses IO errors', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-holds-reload-`);
  const tInit = NOW - 10_000;
  const tRead = NOW;
  const holdUntil = iso(tRead + 3600_000);
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });

  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const baseSettings = settings();
  baseSettings.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(baseSettings));
  fs.writeFileSync(agyPath, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(tRead - 2_000),
    usageLimits: {
      checkedAt: iso(tRead - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(tRead + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  }));

  const seedWithHolds = (cachePath) => {
    let seeded = remember(
      readCache('/nonexistent/quota.json'),
      [codexSeat('x1', 'ws-1', 10, tInit), codexSeat('x2', 'ws-2', 20, tInit)],
      tInit,
      ['codex'],
    );
    seeded = setHold(seeded, 'openai', holdUntil, tInit);
    seeded = setHold(seeded, 'google', holdUntil, tInit);
    writeCache(cachePath, seeded);
    return seeded;
  };

  const makeContendingSettings = (onPreLockRead) => {
    let fired = false;
    return {
      ...baseSettings,
      get providerInstances() {
        if (!fired) {
          fired = true;
          onPreLockRead();
        }
        return baseSettings.providerInstances;
      },
    };
  };

  const modes = [
    ['corrupt', (p) => fs.writeFileSync(p, '{not-valid-json')],
    ['invalid-schema', (p) => fs.writeFileSync(p, JSON.stringify({ version: 2, accounts: {}, holds: {} }))],
    ['deleted', (p) => fs.rmSync(p, { force: true })],
    ['eisdir', (p) => { fs.rmSync(p, { force: true }); fs.mkdirSync(p, { mode: 0o700 }); }],
  ];
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    modes.push(['eacces', (p) => fs.chmodSync(p, 0o000)]);
  }

  try {
    // 1. readOnly and noCache reloads preserve verified holds and discard unverified telemetry on unreadable/corrupt/deleted cache.
    for (const [reloadMode, extraOpts] of [['readOnly', { readOnly: true }], ['noCache', { noCache: true }]]) {
      for (const [label, breakCache] of modes) {
        const cachePath = `${dir}/${reloadMode}-holds-${label}.json`;
        seedWithHolds(cachePath);
        const res = await gather({
          settings: makeContendingSettings(() => breakCache(cachePath)),
          settingsPath,
          agySettingsPath: settingsPath,
          cachePath,
          now: tRead,
          readingClock: true,
          ...extraOpts,
        });
        expect(res.holds, `${reloadMode}/${label} holds preserved`).toEqual({ openai: holdUntil, google: holdUntil });
        expect(res.pools.openai, `${reloadMode}/${label} openai held`).toMatchObject({
          state: 'exhausted',
          hold: holdUntil,
          knownAccounts: 0,
          remaining: null,
          degraded: true,
        });
        expect(res.pools.google, `${reloadMode}/${label} google held`).toMatchObject({
          state: 'exhausted',
          hold: holdUntil,
        });
        expect(res.sources.hub, `${reloadMode}/${label} hub unavailable`).toBe('unavailable');
        expect(pick({ role: 'axstack-driver', lab: 'openai', pools: res.pools, settings: baseSettings }).action, `${reloadMode}/${label} refuse astra`).toBe('held');
        expect(pick({ role: 'axstack-driver', lab: 'google', pools: res.pools, settings: baseSettings }).action, `${reloadMode}/${label} refuse neon`).toBe('held');
        if (label === 'eacces') fs.chmodSync(cachePath, 0o600);
      }
    }

    // 2. Valid concurrent clear-hold IS honored during readOnly reload.
    const clearCache = `${dir}/valid-clear-hold-readonly.json`;
    const seeded = seedWithHolds(clearCache);
    const cleared = clearHold(clearHold(seeded, 'openai'), 'google');
    const clearRes = await gather({
      settings: makeContendingSettings(() => writeCache(clearCache, cleared)),
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: clearCache,
      now: tRead,
      readOnly: true,
      readingClock: true,
    });
    expect(clearRes.holds).toEqual({});
    expect(clearRes.pools.openai).toMatchObject({ state: 'ok', hold: null, knownAccounts: 2 });
    expect(clearRes.pools.google).toMatchObject({ state: 'ok', hold: null, knownAccounts: 1 });
    expect(pick({ role: 'axstack-driver', lab: 'openai', pools: clearRes.pools, settings: baseSettings }).action).toBe('pick');
    expect(pick({ role: 'axstack-driver', lab: 'google', pools: clearRes.pools, settings: baseSettings }).action).toBe('pick');

    // 3. readOnly gather against a never-existent cache path produces zero spurious ENOENT warnings.
    const neverExisted = `${dir}/never-existed.json`;
    const freshRo = await gather({
      settings: baseSettings,
      settingsPath,
      agySettingsPath: settingsPath,
      cachePath: neverExisted,
      now: tRead,
      readOnly: true,
    });
    expect(freshRo.warnings).toBeUndefined();
    expect(freshRo.pools.google).toMatchObject({ state: 'ok', hold: null, knownAccounts: 1 });

    // 4. readCacheState distinguishes valid, missing, ioError, invalid JSON/schema, and still refuses symlinks.
    expect(readCacheState(neverExisted)).toMatchObject({ ok: false, missing: true, ioError: false });
    const badJson = `${dir}/state-bad.json`;
    fs.writeFileSync(badJson, '{bad');
    expect(readCacheState(badJson)).toMatchObject({ ok: false, missing: false, ioError: false, error: 'quota cache invalid' });
    const badSchema = `${dir}/state-schema.json`;
    fs.writeFileSync(badSchema, JSON.stringify({ version: 1, accounts: null, holds: {} }));
    expect(readCacheState(badSchema)).toMatchObject({ ok: false, missing: false, ioError: false, error: 'quota cache invalid' });
    const dirAsCache = `${dir}/update-eisdir.json`;
    fs.mkdirSync(dirAsCache, { mode: 0o700 });
    expect(readCacheState(dirAsCache)).toMatchObject({ ok: false, missing: false, ioError: true });
    const symTarget = `${dir}/state-target.json`;
    const symPath = `${dir}/state-link.json`;
    fs.writeFileSync(symTarget, '{}');
    fs.symlinkSync(symTarget, symPath);
    expect(() => readCacheState(symPath)).toThrow(/symlink refused/);

    // 5. updateCache throws before invoking change on IO errors (EISDIR, plus EACCES when non-root), while ENOENT still creates cleanly.
    let changeCalled = false;
    expect(() => updateCache(dirAsCache, (c) => { changeCalled = true; return c; })).toThrow(/EISDIR|directory|unreadable/i);
    expect(changeCalled).toBe(false);
    expect(fs.existsSync(`${dirAsCache}.lock`)).toBe(false);

    if (typeof process.getuid === 'function' && process.getuid() !== 0) {
      const eaccesCache = `${dir}/update-eacces.json`;
      seedWithHolds(eaccesCache);
      fs.chmodSync(eaccesCache, 0o000);
      let eaccesChangeCalled = false;
      expect(() => updateCache(eaccesCache, (c) => { eaccesChangeCalled = true; return c; })).toThrow(/EACCES|permission|unreadable/i);
      expect(eaccesChangeCalled).toBe(false);
      expect(fs.existsSync(`${eaccesCache}.lock`)).toBe(false);
      fs.chmodSync(eaccesCache, 0o600);
      expect(activeHolds(readCache(eaccesCache), tRead)).toEqual({ openai: holdUntil, google: holdUntil });
    }

    const freshCreateCache = `${dir}/update-enoent-create.json`;
    const created = updateCache(freshCreateCache, (c) => setHold(c, 'openai', holdUntil, tRead));
    expect(activeHolds(created, tRead)).toEqual({ openai: holdUntil });
    expect(activeHolds(readCache(freshCreateCache), tRead)).toEqual({ openai: holdUntil });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('updateCache with requireValid rejects invalid JSON, invalid schema, and missing files without invoking change', () => withDir((dir) => {
  const holdUntil = iso(NOW + 3600_000);

  // Invalid JSON: throws before invoking change and leaves bytes untouched.
  const corruptPath = `${dir}/corrupt.json`;
  const corruptBytes = '{not-valid-json';
  fs.writeFileSync(corruptPath, corruptBytes);
  let corruptCalled = false;
  expect(() => updateCache(corruptPath, (c) => { corruptCalled = true; return c; }, { requireValid: true }))
    .toThrow(/quota cache invalid/);
  expect(corruptCalled).toBe(false);
  expect(fs.readFileSync(corruptPath, 'utf8')).toBe(corruptBytes);
  expect(fs.existsSync(`${corruptPath}.lock`)).toBe(false);

  // Invalid schema: throws before invoking change and leaves bytes untouched.
  const schemaPath = `${dir}/invalid-schema.json`;
  const schemaBytes = JSON.stringify({ version: 2, accounts: {}, holds: {} });
  fs.writeFileSync(schemaPath, schemaBytes);
  let schemaCalled = false;
  expect(() => updateCache(schemaPath, (c) => { schemaCalled = true; return c; }, { requireValid: true }))
    .toThrow(/quota cache invalid/);
  expect(schemaCalled).toBe(false);
  expect(fs.readFileSync(schemaPath, 'utf8')).toBe(schemaBytes);
  expect(fs.existsSync(`${schemaPath}.lock`)).toBe(false);

  // Missing file (ENOENT): throws before invoking change and keeps file absent.
  const missingPath = `${dir}/missing.json`;
  let missingCalled = false;
  expect(() => updateCache(missingPath, (c) => { missingCalled = true; return c; }, { requireValid: true }))
    .toThrow(/ENOENT|no such file|unreadable/i);
  expect(missingCalled).toBe(false);
  expect(fs.existsSync(missingPath)).toBe(false);
  expect(fs.existsSync(`${missingPath}.lock`)).toBe(false);

  // Default requireValid=false still creates a brand-new cache cleanly on ENOENT.
  const created = updateCache(missingPath, (c) => setHold(c, 'google', holdUntil, NOW));
  expect(activeHolds(created, NOW)).toEqual({ google: holdUntil });
  expect(activeHolds(readCache(missingPath), NOW)).toEqual({ google: holdUntil });
  expect(fs.existsSync(`${missingPath}.lock`)).toBe(false);
}));

test('pre-timeout lock release rejects corrupt, invalid-schema, and deleted caches while honoring clear-hold and first-time creation', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-pretimeout-`);
  const tInit = NOW - 10_000;
  const tRead = NOW;
  const holdUntil = iso(tRead + 3600_000);
  const codexSeat = (id, ws, used, atMs) => ({
    ...account(id, 'codex', [weekly(used, 84, 'primary')], { workspaceId: ws }),
    usageLimits: {
      checkedAt: iso(atMs),
      windows: [weekly(used, 84, 'primary')],
      notApplicable: { session: 'verified Codex weekly-only response' },
    },
  });

  fs.mkdirSync(`${dir}/t3/userdata`, { recursive: true });
  fs.mkdirSync(`${dir}/t3/caches`, { recursive: true });
  const settingsPath = `${dir}/t3/userdata/settings.json`;
  const agyPath = `${dir}/t3/caches/antigravity.json`;
  const baseSettings = settings();
  baseSettings.usageLimitSources = {};
  fs.writeFileSync(settingsPath, JSON.stringify(baseSettings));
  fs.writeFileSync(agyPath, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(tRead - 2_000),
    usageLimits: {
      checkedAt: iso(tRead - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(tRead + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  }));

  const childScript = `${dir}/gather-pretimeout-child.mjs`;
  fs.writeFileSync(childScript, `
import * as fs from 'node:fs';
import { gather } from ${JSON.stringify(`${import.meta.dir}/../../skills/axstack/scripts/quota-sources.js`)};
const [settingsPath, cachePath, readyFile, nowStr] = process.argv.slice(2);
const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
let signaled = false;
const hooked = {
  ...raw,
  get providerInstances() {
    if (!signaled) {
      signaled = true;
      fs.writeFileSync(readyFile, '1');
    }
    return raw.providerInstances;
  },
};
const res = await gather({
  settings: hooked,
  settingsPath,
  agySettingsPath: settingsPath,
  cachePath,
  now: Number(nowStr),
  readingClock: true,
});
console.log(JSON.stringify(res));
`);

  const seedGatherCache = (cachePath) => {
    let seeded = remember(
      readCache('/nonexistent/quota.json'),
      [codexSeat('x1', 'ws-1', 10, tInit), codexSeat('x2', 'ws-2', 20, tInit)],
      tInit,
      ['codex'],
    );
    seeded = setHold(seeded, 'openai', holdUntil, tInit);
    seeded = setHold(seeded, 'google', holdUntil, tInit);
    seeded.rebalance = { 'thread-gather': iso(tInit) };
    writeCache(cachePath, seeded);
    return seeded;
  };

  const runContendedGather = async (label, cachePath, mutateUnderLock) => {
    const readyFile = `${dir}/ready-${label}`;
    fs.mkdirSync(`${cachePath}.lock`, { mode: 0o700 });
    const child = Bun.spawn([process.execPath, childScript, settingsPath, cachePath, readyFile, String(tRead)], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR },
    });
    try {
      const deadline = Date.now() + 3_000;
      while (!fs.existsSync(readyFile) && Date.now() < deadline) Bun.sleepSync(5);
      expect(fs.existsSync(readyFile), `${label}: child reached post-initial-read stage`).toBe(true);
      // Let child wait on quota.json.lock, mutate before timeout (~100ms), then release.
      Bun.sleepSync(100);
      mutateUnderLock(cachePath);
    } finally {
      try { fs.rmdirSync(`${cachePath}.lock`); } catch { /* already removed */ }
    }
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    expect(exitCode, `${label} stderr: ${stderr}`).toBe(0);
    return JSON.parse(stdout.trim());
  };

  // Part B: real CLI `axstack quota pick --role axstack-driver` with pre-timeout lock release.
  const cliHome = `${dir}/cli-home`;
  fs.mkdirSync(`${cliHome}/.t3/userdata`, { recursive: true });
  fs.mkdirSync(`${cliHome}/.t3/caches`, { recursive: true });
  const wallNow = Date.now();
  const cliHoldUntil = iso(wallNow + 3600_000);
  const cliRebalanceAt = iso(wallNow - 60_000);
  fs.writeFileSync(`${cliHome}/.t3/caches/antigravity.json`, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(wallNow - 2_000),
    usageLimits: {
      checkedAt: iso(wallNow - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, resetsAt: iso(wallNow + 84 * 3600_000), windowDurationMins: 10080 }],
    },
  }));

  let activeHook = null;
  const timers = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch() {
      if (activeHook) {
        const hook = activeHook;
        activeHook = null;
        fs.mkdirSync(`${hook.cachePath}.lock`, { mode: 0o700 });
        const timer = setTimeout(() => {
          try { hook.mutate(hook.cachePath); }
          finally {
            try { fs.rmdirSync(`${hook.cachePath}.lock`); } catch { /* already removed */ }
          }
        }, 100);
        timers.push(timer);
      }
      return new Response('', { status: 503 });
    },
  });

  const cliSettings = settings();
  cliSettings.usageLimitSources = {
    hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` },
  };
  const cliSettingsPath = `${cliHome}/.t3/userdata/settings.json`;
  fs.writeFileSync(cliSettingsPath, JSON.stringify(cliSettings));
  const axstackBin = `${import.meta.dir}/../../bin/axstack.js`;

  const seedCliCache = (cachePath) => {
    const staleAt = wallNow - 120_000;
    let seeded = remember(
      readCache('/nonexistent/quota.json'),
      [codexSeat('x1', 'ws-1', 10, staleAt)],
      staleAt,
      ['codex'],
    );
    seeded = setHold(seeded, 'google', cliHoldUntil, wallNow);
    seeded = setHold(seeded, 'openai', cliHoldUntil, wallNow);
    seeded = setHold(seeded, 'claude', cliHoldUntil, wallNow);
    seeded.rebalance = { 'thread-cli': cliRebalanceAt };
    writeCache(cachePath, seeded);
    return seeded;
  };

  const runContendedCliPick = async (cachePath, mutate) => {
    activeHook = { cachePath, mutate };
    const p = Bun.spawn(
      [
        process.execPath, axstackBin, 'quota', 'pick', '--role', 'axstack-driver',
        '--settings', cliSettingsPath, '--cache-file', cachePath, '--json',
      ],
      {
        cwd: cliHome,
        stdout: 'pipe',
        stderr: 'pipe',
        env: { PATH: process.env.PATH, HOME: cliHome, TMPDIR: process.env.TMPDIR },
      },
    );
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, out, err, json: () => JSON.parse(out) };
  };

  const invalidJsonPayload = '{not-valid-json-pre-release';
  const invalidSchemaPayload = JSON.stringify({ version: 2, accounts: {}, holds: {} });

  try {
    // (a) Invalid JSON written before lock release.
    const corruptGatherCache = `${dir}/gather-corrupt.json`;
    seedGatherCache(corruptGatherCache);
    const corruptGather = await runContendedGather('corrupt', corruptGatherCache, (p) => {
      fs.writeFileSync(p, invalidJsonPayload);
    });
    expect(corruptGather.warnings).not.toContain('quota cache locked');
    expect(corruptGather.warnings).toContain('quota cache invalid');
    expect(fs.readFileSync(corruptGatherCache, 'utf8')).toBe(invalidJsonPayload);
    expect(corruptGather.holds).toEqual({ openai: holdUntil, google: holdUntil });
    expect(corruptGather.sources.hub).toBe('unavailable');
    expect(corruptGather.hubError).toBe('quota cache unavailable');
    expect(corruptGather.pools.openai).toMatchObject({
      state: 'exhausted', hold: holdUntil, knownAccounts: 0, remaining: null, degraded: true,
    });
    expect(corruptGather.pools.google).toMatchObject({ state: 'exhausted', hold: holdUntil });

    const corruptCliCache = `${dir}/cli-corrupt.json`;
    seedCliCache(corruptCliCache);
    const corruptCli = await runContendedCliPick(corruptCliCache, (p) => {
      fs.writeFileSync(p, invalidJsonPayload);
    });
    expect(corruptCli.code, `corrupt cli stderr: ${corruptCli.err}`).toBe(2);
    expect(corruptCli.json().action).toBe('held');
    expect(fs.readFileSync(corruptCliCache, 'utf8')).toBe(invalidJsonPayload);

    // (b) Invalid schema written before lock release.
    const schemaGatherCache = `${dir}/gather-schema.json`;
    seedGatherCache(schemaGatherCache);
    const schemaGather = await runContendedGather('schema', schemaGatherCache, (p) => {
      fs.writeFileSync(p, invalidSchemaPayload);
    });
    expect(schemaGather.warnings).not.toContain('quota cache locked');
    expect(schemaGather.warnings).toContain('quota cache invalid');
    expect(fs.readFileSync(schemaGatherCache, 'utf8')).toBe(invalidSchemaPayload);
    expect(schemaGather.holds).toEqual({ openai: holdUntil, google: holdUntil });
    expect(schemaGather.sources.hub).toBe('unavailable');
    expect(schemaGather.hubError).toBe('quota cache unavailable');
    expect(schemaGather.pools.openai).toMatchObject({
      state: 'exhausted', hold: holdUntil, knownAccounts: 0, remaining: null, degraded: true,
    });
    expect(schemaGather.pools.google).toMatchObject({ state: 'exhausted', hold: holdUntil });

    const schemaCliCache = `${dir}/cli-schema.json`;
    seedCliCache(schemaCliCache);
    const schemaCli = await runContendedCliPick(schemaCliCache, (p) => {
      fs.writeFileSync(p, invalidSchemaPayload);
    });
    expect(schemaCli.code, `schema cli stderr: ${schemaCli.err}`).toBe(2);
    expect(schemaCli.json().action).toBe('held');
    expect(fs.readFileSync(schemaCliCache, 'utf8')).toBe(invalidSchemaPayload);

    // (c) Deleted cache file (ENOENT) before lock release.
    const deletedGatherCache = `${dir}/gather-deleted.json`;
    seedGatherCache(deletedGatherCache);
    const deletedGather = await runContendedGather('deleted', deletedGatherCache, (p) => {
      fs.rmSync(p, { force: true });
    });
    expect(deletedGather.warnings).not.toContain('quota cache locked');
    expect(deletedGather.warnings?.some((w) => /ENOENT|no such file|unreadable/i.test(w))).toBe(true);
    expect(fs.existsSync(deletedGatherCache)).toBe(false);
    expect(deletedGather.holds).toEqual({ openai: holdUntil, google: holdUntil });
    expect(deletedGather.sources.hub).toBe('unavailable');
    expect(deletedGather.hubError).toBe('quota cache unavailable');
    expect(deletedGather.pools.openai).toMatchObject({
      state: 'exhausted', hold: holdUntil, knownAccounts: 0, remaining: null, degraded: true,
    });
    expect(deletedGather.pools.google).toMatchObject({ state: 'exhausted', hold: holdUntil });

    const deletedCliCache = `${dir}/cli-deleted.json`;
    seedCliCache(deletedCliCache);
    const deletedCli = await runContendedCliPick(deletedCliCache, (p) => {
      fs.rmSync(p, { force: true });
    });
    expect(deletedCli.code, `deleted cli stderr: ${deletedCli.err}`).toBe(2);
    expect(deletedCli.json().action).toBe('held');
    expect(fs.existsSync(deletedCliCache)).toBe(false);

    // (d) Valid concurrent clear-hold committed before lock release succeeds and picks Google.
    const clearedGatherCache = `${dir}/gather-clear-hold.json`;
    const seededGather = seedGatherCache(clearedGatherCache);
    const clearedGather = await runContendedGather('clear-hold', clearedGatherCache, (p) => {
      writeCache(p, clearHold(clearHold(seededGather, 'openai'), 'google'));
    });
    expect(clearedGather.warnings).toBeUndefined();
    expect(clearedGather.holds).toEqual({});
    expect(clearedGather.sources.hub).toBe('cache');
    expect(clearedGather.pools.openai).toMatchObject({ state: 'ok', hold: null, knownAccounts: 2 });
    expect(clearedGather.pools.google).toMatchObject({ state: 'ok', hold: null, knownAccounts: 1 });
    const mergedGatherDisk = readCache(clearedGatherCache);
    expect(mergedGatherDisk.holds).toEqual({});
    expect(mergedGatherDisk.rebalance).toEqual({ 'thread-gather': iso(tInit) });

    const clearedCliCache = `${dir}/cli-clear-hold.json`;
    const seededCli = seedCliCache(clearedCliCache);
    const clearedCli = await runContendedCliPick(clearedCliCache, (p) => {
      writeCache(p, clearHold(seededCli, 'google'));
    });
    expect(clearedCli.code, `clear-hold cli stderr: ${clearedCli.err}`).toBe(0);
    expect(clearedCli.json()).toMatchObject({ action: 'pick', lab: 'google' });
    const mergedCliDisk = readCache(clearedCliCache);
    expect(mergedCliDisk.holds).toEqual({ openai: cliHoldUntil, claude: cliHoldUntil });
    expect(mergedCliDisk.rebalance).toEqual({ 'thread-cli': cliRebalanceAt });

    // (e) First-time cache creation when quota.json is absent before gather/CLI starts.
    const firstGatherCache = `${dir}/gather-first-create.json`;
    const firstGather = await runContendedGather('first-create', firstGatherCache, () => {});
    expect(firstGather.warnings).toBeUndefined();
    expect(fs.existsSync(firstGatherCache)).toBe(true);
    expect(readCacheState(firstGatherCache).ok).toBe(true);
    expect(firstGather.pools.google).toMatchObject({ state: 'ok', hold: null, knownAccounts: 1 });

    const firstCliCache = `${dir}/cli-first-create.json`;
    const firstCli = await runContendedCliPick(firstCliCache, () => {});
    expect(firstCli.code, `first-create cli stderr: ${firstCli.err}`).toBe(0);
    expect(firstCli.json()).toMatchObject({ action: 'pick', lab: 'google' });
    expect(fs.existsSync(firstCliCache)).toBe(true);
    expect(readCacheState(firstCliCache).ok).toBe(true);
  } finally {
    for (const t of timers) clearTimeout(t);
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test('malformed initial telemetry preserves valid manual holds and cooldowns without overwriting disk', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-malformed-init-`);
  const holdUntil = iso(NOW + 3600_000);
  const rebalanceAt = iso(NOW - 60_000);
  const allHolds = { claude: holdUntil, openai: holdUntil, google: holdUntil };
  const keepRebalance = { 'thread-keep': rebalanceAt };
  const usageSnapshots = [
    hub([
      account('c1', 'claudeAgent', [weekly(10, 84)], { email: 'c1@example.test' }),
      account('x1', 'codex', [weekly(10, 84, 'primary')], { workspaceId: 'ws-1' }),
    ], NOW),
    agy({ neonWeekly: 0.9 }),
  ];
  const usagePath = `${dir}/usage.json`;
  const settingsPath = `${dir}/settings.json`;
  fs.writeFileSync(usagePath, JSON.stringify(usageSnapshots));
  fs.writeFileSync(settingsPath, JSON.stringify(settings()));
  const axstackBin = `${import.meta.dir}/../../bin/axstack.js`;

  try {
    for (const [label, badAccounts] of [['accounts-null', null], ['accounts-array', []]]) {
      const cachePath = `${dir}/malformed-${label}.json`;
      const payload = JSON.stringify({
        version: 1,
        fetchedAt: iso(NOW - 120_000),
        accounts: badAccounts,
        inventory: {},
        holds: allHolds,
        rebalance: keepRebalance,
      });
      fs.writeFileSync(cachePath, payload, { mode: 0o600 });

      // 1. readCacheState reports invalid while recovering valid holds and rebalance cooldowns.
      const state = readCacheState(cachePath);
      expect(state, `${label} readCacheState`).toMatchObject({
        ok: false,
        missing: false,
        ioError: false,
        error: 'quota cache invalid',
      });
      expect(state.cache.holds, `${label} recovered holds`).toEqual(allHolds);
      expect(state.cache.rebalance, `${label} recovered rebalance`).toEqual(keepRebalance);
      expect(state.cache.accounts, `${label} empty accounts`).toEqual({});

      // 2. updateCache rejects existing malformed cache even when requireValid defaults to false.
      let invoked = false;
      expect(() => updateCache(cachePath, (c) => { invoked = true; return c; }), `${label} updateCache throws`)
        .toThrow(/quota cache invalid/);
      expect(invoked, `${label} callback not invoked`).toBe(false);
      expect(fs.existsSync(`${cachePath}.lock`), `${label} lock cleaned`).toBe(false);
      expect(fs.readFileSync(cachePath, 'utf8'), `${label} disk untouched after updateCache`).toBe(payload);

      // 3. gather() in both write mode and --no-cache preserves holds, deduplicates warnings, and leaves disk intact.
      for (const [modeLabel, extra] of [['write', {}], ['no-cache', { noCache: true }]]) {
        const res = await gather({
          settings: settings(),
          usage: usageSnapshots,
          cachePath,
          now: NOW,
          ...extra,
        });
        expect(res.holds, `${label}/${modeLabel} gather holds`).toEqual(allHolds);
        expect(res.warnings, `${label}/${modeLabel} warning deduplicated`).toEqual(['quota cache invalid']);
        for (const lab of ['claude', 'openai', 'google']) {
          expect(res.pools[lab], `${label}/${modeLabel} ${lab} held`).toMatchObject({
            state: 'exhausted',
            hold: holdUntil,
          });
        }
        expect(fs.readFileSync(cachePath, 'utf8'), `${label}/${modeLabel} disk untouched after gather`).toBe(payload);

        // 4. Real CLI `axstack quota pick` exits 2 held and never overwrites holds or cooldowns.
        const args = [
          process.execPath, axstackBin, 'quota', 'pick', '--role', 'axstack-driver',
          '--settings', settingsPath, '--usage-file', usagePath, '--cache-file', cachePath,
          '--now', iso(NOW), '--json', ...(extra.noCache ? ['--no-cache'] : []),
        ];
        const proc = Bun.spawnSync(args, {
          cwd: dir,
          stdout: 'pipe',
          stderr: 'pipe',
          env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR },
        });
        const stdout = new TextDecoder().decode(proc.stdout);
        const stderr = new TextDecoder().decode(proc.stderr);
        expect(proc.exitCode, `${label}/${modeLabel} pick exit stderr: ${stderr}`).toBe(2);
        expect(JSON.parse(stdout).action, `${label}/${modeLabel} pick action`).toBe('held');
        expect(fs.readFileSync(cachePath, 'utf8'), `${label}/${modeLabel} disk untouched after pick`).toBe(payload);
      }
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rebalance dry-run and --record guard cache rereads across corruption, contention, concurrent updates, and first-time creation', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-rebalance-guard-`);
  const cliHome = `${dir}/cli-home`;
  fs.mkdirSync(`${cliHome}/.t3/userdata`, { recursive: true });
  fs.mkdirSync(`${cliHome}/.t3/caches`, { recursive: true });
  const wallNow = Date.now();
  const holdUntil = iso(wallNow + 3600_000);
  const recentSwitchAt = iso(wallNow - 60_000);
  const resetsIso = iso(wallNow + 84 * 3600_000);
  const resetsUnix = Math.floor((wallNow + 84 * 3600_000) / 1000);

  // Google at 50% (1.00x), OpenAI at 30% (1.40x) => 0.40x lead triggers switch from google to openai unless guarded.
  fs.writeFileSync(`${cliHome}/.t3/caches/antigravity.json`, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(wallNow - 2_000),
    usageLimits: {
      checkedAt: iso(wallNow - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 50, resetsAt: resetsIso, windowDurationMins: 10080 }],
    },
  }));

  const idleThread = {
    threadId: 'owner',
    environmentId: 'local',
    title: 'Planning',
    status: 'idle',
    role: 'axstack-owner',
    providerInstanceId: 'antigravity',
    model: 'gemini-4-neon',
    settled: false,
    archived: false,
    snoozed: false,
    pinned: false,
    activeRunId: null,
    parentThreadId: null,
    relationshipToParent: null,
    blockedOnThreadWait: false,
    pendingBackgroundTasks: [],
    pendingRequestCount: 0,
  };
  const threadsPath = `${dir}/threads.json`;
  fs.writeFileSync(threadsPath, JSON.stringify([idleThread]));

  let activeHook = null;
  const timers = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v0/management/auth-files') {
        if (activeHook) {
          const hook = activeHook;
          activeHook = null;
          hook();
        }
        return Response.json({
          files: [{ id: 'x1', provider: 'codex', auth_index: 'idx-x1', id_token: { chatgpt_account_id: 'ws-1' } }],
        });
      }
      if (url.pathname === '/v0/management/api-call') {
        return Response.json({
          status_code: 200,
          body: JSON.stringify({
            rate_limit: {
              primary_window: { used_percent: 30, limit_window_seconds: 604800, reset_at: resetsUnix },
            },
          }),
        });
      }
      return new Response('', { status: 404 });
    },
  });

  const cliSettings = settings();
  cliSettings.usageLimitSources = {
    hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` },
  };
  const settingsPath = `${cliHome}/.t3/userdata/settings.json`;
  fs.writeFileSync(settingsPath, JSON.stringify(cliSettings));
  const axstackBin = `${import.meta.dir}/../../bin/axstack.js`;

  const seedRebalanceCache = (cachePath, { holds = { claude: holdUntil }, rebalance = { owner: recentSwitchAt } } = {}) => {
    const staleAt = wallNow - 120_000;
    const codexSeat = {
      ...account('x1', 'codex', [weekly(30, 84, 'primary')], { workspaceId: 'ws-1' }),
      usageLimits: {
        checkedAt: iso(staleAt),
        windows: [weekly(30, 84, 'primary')],
        notApplicable: { session: 'verified Codex weekly-only response' },
      },
    };
    let seeded = remember(readCache('/nonexistent/quota.json'), [codexSeat], staleAt, ['codex']);
    for (const [lab, until] of Object.entries(holds)) seeded = setHold(seeded, lab, until, wallNow);
    seeded.rebalance = rebalance;
    writeCache(cachePath, seeded);
    return seeded;
  };

  const runCliRebalance = async (cachePath, { record = false, onHub = null } = {}) => {
    activeHook = onHub;
    const args = [
      process.execPath, axstackBin, 'quota', 'rebalance',
      '--threads', threadsPath, '--settings', settingsPath, '--cache-file', cachePath, '--json',
      ...(record ? ['--record'] : []),
    ];
    const p = Bun.spawn(args, {
      cwd: cliHome,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH, HOME: cliHome, TMPDIR: process.env.TMPDIR },
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, out, err, json: () => JSON.parse(out) };
  };

  const invalidJsonPayload = '{not-valid-rebalance-json';
  const invalidSchemaPayload = JSON.stringify({ version: 2, accounts: {}, holds: {} });
  const malformedAccountsPayload = JSON.stringify({
    version: 1,
    fetchedAt: iso(wallNow - 120_000),
    accounts: null,
    inventory: {},
    holds: { claude: holdUntil },
    rebalance: { owner: recentSwitchAt },
  });

  const mutations = [
    ['corrupt', (p) => fs.writeFileSync(p, invalidJsonPayload), (p) => expect(fs.readFileSync(p, 'utf8')).toBe(invalidJsonPayload)],
    ['invalid-schema', (p) => fs.writeFileSync(p, invalidSchemaPayload), (p) => expect(fs.readFileSync(p, 'utf8')).toBe(invalidSchemaPayload)],
    ['malformed-accounts', (p) => fs.writeFileSync(p, malformedAccountsPayload), (p) => expect(fs.readFileSync(p, 'utf8')).toBe(malformedAccountsPayload)],
    ['deleted', (p) => fs.rmSync(p, { force: true }), (p) => expect(fs.existsSync(p)).toBe(false)],
    ['eisdir', (p) => { fs.rmSync(p, { force: true }); fs.mkdirSync(p, { mode: 0o700 }); }, (p) => expect(fs.lstatSync(p).isDirectory()).toBe(true)],
  ];
  if (typeof process.getuid === 'function' && process.getuid() !== 0) {
    mutations.push([
      'eacces',
      (p) => fs.chmodSync(p, 0o000),
      (p) => {
        fs.chmodSync(p, 0o600);
        expect(readCache(p)).toMatchObject({ holds: { claude: holdUntil }, rebalance: { owner: recentSwitchAt } });
      },
    ]);
  }

  try {
    // 1. Direct corruption/deletion/unreadable between initial read and final read: both dry-run and --record fail closed.
    for (const record of [false, true]) {
      const mode = record ? 'record' : 'dry-run';
      for (const [label, mutate, verifyDisk] of mutations) {
        const cachePath = `${dir}/direct-${mode}-${label}.json`;
        seedRebalanceCache(cachePath);
        const res = await runCliRebalance(cachePath, { record, onHub: () => mutate(cachePath) });
        expect(res.code, `direct ${mode}/${label} exit (out=${res.out}, err=${res.err})`).toBe(1);
        expect(res.out.trim(), `direct ${mode}/${label} zero output`).toBe('');
        verifyDisk(cachePath);
      }
    }

    // 2. Pre-timeout lock release contention: both dry-run and --record fail closed with zero switches and untouched disk.
    for (const record of [false, true]) {
      const mode = record ? 'record' : 'dry-run';
      for (const [label, mutate, verifyDisk] of mutations.slice(0, 4)) {
        const cachePath = `${dir}/pretimeout-${mode}-${label}.json`;
        seedRebalanceCache(cachePath);
        const res = await runCliRebalance(cachePath, {
          record,
          onHub: () => {
            fs.mkdirSync(`${cachePath}.lock`, { mode: 0o700 });
            if (!record) {
              mutate(cachePath);
              timers.push(setTimeout(() => { try { fs.rmdirSync(`${cachePath}.lock`); } catch { /* removed */ } }, 80));
            } else {
              timers.push(setTimeout(() => {
                try { mutate(cachePath); }
                finally { try { fs.rmdirSync(`${cachePath}.lock`); } catch { /* removed */ } }
              }, 100));
            }
          },
        });
        expect(res.code, `pretimeout ${mode}/${label} exit (out=${res.out}, err=${res.err})`).toBe(1);
        expect(res.out.trim(), `pretimeout ${mode}/${label} zero output`).toBe('');
        verifyDisk(cachePath);
        try { fs.rmdirSync(`${cachePath}.lock`); } catch { /* removed */ }
      }
    }

    // 3. Lock timeout on --record fails closed with quota cache locked and keeps original holds/cooldowns intact.
    const lockTimeoutCache = `${dir}/lock-timeout-record.json`;
    seedRebalanceCache(lockTimeoutCache);
    const beforeLockTimeout = fs.readFileSync(lockTimeoutCache, 'utf8');
    const lockRes = await runCliRebalance(lockTimeoutCache, {
      record: true,
      onHub: () => { fs.mkdirSync(`${lockTimeoutCache}.lock`, { mode: 0o700 }); },
    });
    fs.rmdirSync(`${lockTimeoutCache}.lock`);
    expect(lockRes.code, `lock timeout exit (out=${lockRes.out})`).toBe(1);
    expect(lockRes.out.trim()).toBe('');
    expect(lockRes.err).toContain('quota cache locked');
    expect(fs.readFileSync(lockTimeoutCache, 'utf8')).toBe(beforeLockTimeout);

    // 4. Valid concurrent recordRebalance (cooldown added mid-flight) is honored by both dry-run and --record.
    for (const record of [false, true]) {
      const mode = record ? 'record' : 'dry-run';
      const concurrentCoolCache = `${dir}/concurrent-cool-${mode}.json`;
      const seeded = seedRebalanceCache(concurrentCoolCache, { rebalance: {} });
      const res = await runCliRebalance(concurrentCoolCache, {
        record,
        onHub: () => {
          writeCache(concurrentCoolCache, { ...seeded, rebalance: { owner: recentSwitchAt } });
        },
      });
      expect(res.code, `concurrent cooldown ${mode} stderr: ${res.err}`).toBe(0);
      expect(res.json().switches, `concurrent cooldown ${mode} switches`).toEqual([]);
      expect(res.json().skipped, `concurrent cooldown ${mode} skipped`).toEqual([
        { threadId: 'owner', environmentId: 'local', title: 'Planning', reason: 'cooldown' },
      ]);
      expect(readCache(concurrentCoolCache).rebalance).toEqual({ owner: recentSwitchAt });
    }

    // 5. Valid concurrent clear-hold is honored by both dry-run and --record.
    for (const record of [false, true]) {
      const mode = record ? 'record' : 'dry-run';
      const clearCache = `${dir}/concurrent-clear-${mode}.json`;
      const seeded = seedRebalanceCache(clearCache, { holds: { openai: holdUntil }, rebalance: {} });
      const res = await runCliRebalance(clearCache, {
        record,
        onHub: () => { writeCache(clearCache, clearHold(seeded, 'openai')); },
      });
      expect(res.code, `concurrent clear-hold ${mode} stderr: ${res.err}`).toBe(0);
      expect(res.json().switches.map((s) => [s.threadId, s.to.lab]), `concurrent clear-hold ${mode}`).toEqual([['owner', 'openai']]);
      expect(readCache(clearCache).holds).toEqual({});
    }

    // 6. Concurrent new hold committed under lock contention blocks switching to openai without a lock-timeout warning.
    const lateHoldCache = `${dir}/late-hold-record.json`;
    const seededLate = seedRebalanceCache(lateHoldCache, { holds: { claude: holdUntil }, rebalance: {} });
    const lateRes = await runCliRebalance(lateHoldCache, {
      record: true,
      onHub: () => {
        fs.mkdirSync(`${lateHoldCache}.lock`, { mode: 0o700 });
        // Release the lock well below the 2.25s lock timeout so rebalance acquires it cleanly on one pass.
        timers.push(setTimeout(() => {
          try {
            writeCache(lateHoldCache, setHold(seededLate, 'openai', holdUntil, wallNow));
          } finally {
            try { fs.rmdirSync(`${lateHoldCache}.lock`); } catch { /* removed */ }
          }
        }, 900));
      },
    });
    expect(lateRes.code, `late hold stderr: ${lateRes.err}`).toBe(0);
    expect(lateRes.json().warnings, 'late hold zero lock timeout warning').toBeUndefined();
    expect(lateRes.json().switches, 'late hold blocks switch to openai').toEqual([]);
    expect(lateRes.json().holds, 'late hold reflected in output holds').toMatchObject({ claude: holdUntil, openai: holdUntil });
    expect(lateRes.json().pools.openai, 'late hold reflected in output pool').toMatchObject({ state: 'exhausted', hold: holdUntil });
    expect(readCache(lateHoldCache).rebalance ?? {}).toEqual({});
    expect(readCache(lateHoldCache).holds).toEqual({ claude: holdUntil, openai: holdUntil });

    // Direct recordRebalance guard unit check: requireValid=true rejects ENOENT and passes activeHolds to plan.
    const missingRecordPath = `${dir}/record-missing.json`;
    expect(() => recordRebalance(missingRecordPath, wallNow, () => ({ switches: [] }), { requireValid: true }))
      .toThrow(/ENOENT|no such file|unreadable/i);
    expect(fs.existsSync(missingRecordPath)).toBe(false);

    // 7. First-time rebalance (missing quota.json) succeeds cleanly for both dry-run and --record.
    const firstDryCache = `${dir}/first-dry.json`;
    const firstDry = await runCliRebalance(firstDryCache, { record: false });
    expect(firstDry.code, `first dry stderr: ${firstDry.err}`).toBe(0);
    expect(firstDry.json().switches.map((s) => [s.threadId, s.to.lab])).toEqual([['owner', 'openai']]);
    expect(fs.existsSync(firstDryCache)).toBe(false);

    const firstRecCache = `${dir}/first-rec.json`;
    const firstRec = await runCliRebalance(firstRecCache, { record: true });
    expect(firstRec.code, `first record stderr: ${firstRec.err}`).toBe(0);
    expect(firstRec.json().switches.map((s) => [s.threadId, s.to.lab])).toEqual([['owner', 'openai']]);
    expect(fs.existsSync(firstRecCache)).toBe(true);
    expect(readCacheState(firstRecCache).ok).toBe(true);
    expect(typeof readCache(firstRecCache).rebalance?.owner).toBe('string');
  } finally {
    for (const t of timers) clearTimeout(t);
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test('rebalance honors late cleared holds under cooldown and hold/clear-hold report actionable corrupt-cache errors', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-late-clear-`);
  const cliHome = `${dir}/cli-home`;
  fs.mkdirSync(`${cliHome}/.t3/userdata`, { recursive: true });
  fs.mkdirSync(`${cliHome}/.t3/caches`, { recursive: true });
  const wallNow = Date.now();
  const holdUntil = iso(wallNow + 3600_000);
  const recentSwitchAt = iso(wallNow - 60_000);
  const resetsIso = iso(wallNow + 84 * 3600_000);
  const resetsUnix = Math.floor((wallNow + 84 * 3600_000) / 1000);

  // Healthy Google at 50% (1.00x), OpenAI at 30% (1.40x) => 0.40x lead switches only if cooldown is bypassed.
  fs.writeFileSync(`${cliHome}/.t3/caches/antigravity.json`, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(wallNow - 2_000),
    usageLimits: {
      checkedAt: iso(wallNow - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 50, resetsAt: resetsIso, windowDurationMins: 10080 }],
    },
  }));

  const idleThread = {
    threadId: 'owner',
    environmentId: 'local',
    title: 'Planning',
    status: 'idle',
    role: 'axstack-owner',
    providerInstanceId: 'antigravity',
    model: 'gemini-4-neon',
    settled: false,
    archived: false,
    snoozed: false,
    pinned: false,
    activeRunId: null,
    parentThreadId: null,
    relationshipToParent: null,
    blockedOnThreadWait: false,
    pendingBackgroundTasks: [],
    pendingRequestCount: 0,
  };
  const threadsPath = `${dir}/threads.json`;
  fs.writeFileSync(threadsPath, JSON.stringify([idleThread]));

  let activeHook = null;
  const timers = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v0/management/auth-files') {
        if (activeHook) {
          const hook = activeHook;
          activeHook = null;
          hook();
        }
        return Response.json({
          files: [{ id: 'x1', provider: 'codex', auth_index: 'idx-x1', id_token: { chatgpt_account_id: 'ws-1' } }],
        });
      }
      if (url.pathname === '/v0/management/api-call') {
        return Response.json({
          status_code: 200,
          body: JSON.stringify({
            rate_limit: {
              primary_window: { used_percent: 30, limit_window_seconds: 604800, reset_at: resetsUnix },
            },
          }),
        });
      }
      return new Response('', { status: 404 });
    },
  });

  const cliSettings = settings();
  cliSettings.usageLimitSources = {
    hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` },
  };
  const settingsPath = `${cliHome}/.t3/userdata/settings.json`;
  fs.writeFileSync(settingsPath, JSON.stringify(cliSettings));
  const axstackBin = `${import.meta.dir}/../../bin/axstack.js`;

  const seedRebalanceCache = (cachePath, { holds = {}, rebalance = { owner: recentSwitchAt } } = {}) => {
    const staleAt = wallNow - 120_000;
    const codexSeat = {
      ...account('x1', 'codex', [weekly(30, 84, 'primary')], { workspaceId: 'ws-1' }),
      usageLimits: {
        checkedAt: iso(staleAt),
        windows: [weekly(30, 84, 'primary')],
        notApplicable: { session: 'verified Codex weekly-only response' },
      },
    };
    let seeded = remember(readCache('/nonexistent/quota.json'), [codexSeat], staleAt, ['codex']);
    for (const [lab, until] of Object.entries(holds)) seeded = setHold(seeded, lab, until, wallNow);
    seeded.rebalance = rebalance;
    writeCache(cachePath, seeded);
    return seeded;
  };

  const runCli = async (args) => {
    const p = Bun.spawn([process.execPath, axstackBin, ...args], {
      cwd: cliHome,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH, HOME: cliHome, TMPDIR: process.env.TMPDIR },
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, out, err, json: () => JSON.parse(out) };
  };

  const runCliRebalance = async (cachePath, { record = false, onHub = null } = {}) => {
    activeHook = onHub;
    return runCli([
      'quota', 'rebalance',
      '--threads', threadsPath, '--settings', settingsPath, '--cache-file', cachePath, '--json',
      ...(record ? ['--record'] : []),
    ]);
  };

  try {
    // 1. Late hold clear to {} (--record): incumbent hold cleared before single-lock release preserves cooldown.
    const clearAllCache = `${dir}/late-clear-all.json`;
    const seededAll = seedRebalanceCache(clearAllCache, { holds: {}, rebalance: { owner: recentSwitchAt } });
    const clearAllRes = await runCliRebalance(clearAllCache, {
      record: true,
      onHub: () => {
        const withGoogleHold = setHold(seededAll, 'google', holdUntil, wallNow);
        writeCache(clearAllCache, withGoogleHold);
        fs.mkdirSync(`${clearAllCache}.lock`, { mode: 0o700 });
        timers.push(setTimeout(() => {
          try {
            writeCache(clearAllCache, clearHold(withGoogleHold, 'google'));
          } finally {
            try { fs.rmdirSync(`${clearAllCache}.lock`); } catch { /* removed */ }
          }
        }, 900));
      },
    });
    expect(clearAllRes.code, `late clear-all stderr: ${clearAllRes.err}`).toBe(0);
    expect(clearAllRes.json().warnings, 'late clear-all zero lock timeout warning').toBeUndefined();
    expect(clearAllRes.json().switches, 'late clear-all preserves cooldown').toEqual([]);
    expect(clearAllRes.json().skipped, 'late clear-all reports cooldown skip').toEqual([
      { threadId: 'owner', environmentId: 'local', title: 'Planning', reason: 'cooldown' },
    ]);
    expect(clearAllRes.json().holds, 'late clear-all output holds empty').toEqual({});
    expect(clearAllRes.json().pools.google.hold, 'late clear-all google hold cleared').toBeNull();
    expect(clearAllRes.json().pools.google.state, 'late clear-all google pool healthy').toBe('ok');
    expect(readCache(clearAllCache).rebalance?.owner, 'late clear-all cooldown timestamp preserved').toBe(recentSwitchAt);
    expect(readCache(clearAllCache).holds, 'late clear-all disk holds empty').toEqual({});

    // 2. Late hold clear with unrelated remaining hold (claude remains held, google cleared, --record).
    const clearPartialCache = `${dir}/late-clear-partial.json`;
    const seededPartial = seedRebalanceCache(clearPartialCache, { holds: {}, rebalance: { owner: recentSwitchAt } });
    const clearPartialRes = await runCliRebalance(clearPartialCache, {
      record: true,
      onHub: () => {
        const withBothHolds = setHold(setHold(seededPartial, 'google', holdUntil, wallNow), 'claude', holdUntil, wallNow);
        writeCache(clearPartialCache, withBothHolds);
        fs.mkdirSync(`${clearPartialCache}.lock`, { mode: 0o700 });
        timers.push(setTimeout(() => {
          try {
            writeCache(clearPartialCache, clearHold(withBothHolds, 'google'));
          } finally {
            try { fs.rmdirSync(`${clearPartialCache}.lock`); } catch { /* removed */ }
          }
        }, 900));
      },
    });
    expect(clearPartialRes.code, `late partial clear stderr: ${clearPartialRes.err}`).toBe(0);
    expect(clearPartialRes.json().warnings, 'late partial clear zero lock timeout warning').toBeUndefined();
    expect(clearPartialRes.json().switches, 'late partial clear preserves cooldown').toEqual([]);
    expect(clearPartialRes.json().skipped, 'late partial clear reports cooldown skip').toEqual([
      { threadId: 'owner', environmentId: 'local', title: 'Planning', reason: 'cooldown' },
    ]);
    expect(clearPartialRes.json().holds, 'late partial clear retains only claude hold').toEqual({ claude: holdUntil });
    expect(clearPartialRes.json().pools.google.hold, 'late partial clear google hold cleared').toBeNull();
    expect(clearPartialRes.json().pools.google.state, 'late partial clear google pool healthy').toBe('ok');
    expect(clearPartialRes.json().pools.claude, 'late partial clear claude remains held').toMatchObject({
      state: 'exhausted',
      hold: holdUntil,
    });
    expect(readCache(clearPartialCache).rebalance?.owner, 'late partial clear cooldown timestamp preserved').toBe(recentSwitchAt);
    expect(readCache(clearPartialCache).holds, 'late partial clear disk holds retain only claude').toEqual({ claude: holdUntil });

    // 3. Dry-run concurrent clear of incumbent hold preserves cooldown and classifies google healthy.
    const dryClearCache = `${dir}/dry-clear-google.json`;
    const seededDry = seedRebalanceCache(dryClearCache, { holds: { google: holdUntil }, rebalance: { owner: recentSwitchAt } });
    const dryClearRes = await runCliRebalance(dryClearCache, {
      record: false,
      onHub: () => { writeCache(dryClearCache, clearHold(seededDry, 'google')); },
    });
    expect(dryClearRes.code, `dry-run clear stderr: ${dryClearRes.err}`).toBe(0);
    expect(dryClearRes.json().switches, 'dry-run clear preserves cooldown').toEqual([]);
    expect(dryClearRes.json().skipped, 'dry-run clear reports cooldown skip').toEqual([
      { threadId: 'owner', environmentId: 'local', title: 'Planning', reason: 'cooldown' },
    ]);
    expect(dryClearRes.json().holds, 'dry-run clear holds empty').toEqual({});
    expect(dryClearRes.json().pools.google.hold, 'dry-run clear google hold cleared').toBeNull();
    expect(dryClearRes.json().pools.google.state, 'dry-run clear google pool healthy').toBe('ok');
    expect(readCache(dryClearCache).rebalance?.owner, 'dry-run clear cooldown timestamp preserved').toBe(recentSwitchAt);

    // 4. Corrupt cache hold and clear-hold fail closed with actionable path and fix/remove guidance.
    const corruptCache = `${dir}/corrupt-hold.json`;
    const corruptPayload = '{not-valid-quota-cache-json';
    fs.writeFileSync(corruptCache, corruptPayload);

    const holdRes = await runCli(['quota', 'hold', '--lab', 'google', '--until', holdUntil, '--cache-file', corruptCache]);
    expect(holdRes.code, `corrupt hold exit (out=${holdRes.out})`).toBe(1);
    expect(holdRes.out.trim()).toBe('');
    expect(holdRes.err).toContain('quota cache invalid');
    expect(holdRes.err).toContain(corruptCache);
    expect(holdRes.err).toMatch(/fix or remove/i);
    expect(fs.readFileSync(corruptCache, 'utf8')).toBe(corruptPayload);

    const clearRes = await runCli(['quota', 'clear-hold', '--lab', 'google', '--cache-file', corruptCache]);
    expect(clearRes.code, `corrupt clear-hold exit (out=${clearRes.out})`).toBe(1);
    expect(clearRes.out.trim()).toBe('');
    expect(clearRes.err).toContain('quota cache invalid');
    expect(clearRes.err).toContain(corruptCache);
    expect(clearRes.err).toMatch(/fix or remove/i);
    expect(fs.readFileSync(corruptCache, 'utf8')).toBe(corruptPayload);
  } finally {
    for (const t of timers) clearTimeout(t);
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 20_000);

test('rebalance uses one final cache snapshot across mixed-epoch hold clears, lock timeout, and cache faults', async () => {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-single-snapshot-`);
  const cliHome = `${dir}/cli-home`;
  fs.mkdirSync(`${cliHome}/.t3/userdata`, { recursive: true });
  fs.mkdirSync(`${cliHome}/.t3/caches`, { recursive: true });
  const wallNow = Date.now();
  const holdUntil = iso(wallNow + 3600_000);
  const recentSwitchAt = iso(wallNow - 60_000);
  const resetsIso = iso(wallNow + 84 * 3600_000);
  const resetsUnix = Math.floor((wallNow + 84 * 3600_000) / 1000);

  // Healthy Google at 50% (1.00x); hub returns healthy OpenAI at 30% (1.40x) so owner switches unless OpenAI is blocked.
  fs.writeFileSync(`${cliHome}/.t3/caches/antigravity.json`, JSON.stringify({
    instanceId: 'antigravity',
    driver: 'antigravity',
    checkedAt: iso(wallNow - 2_000),
    usageLimits: {
      checkedAt: iso(wallNow - 2_000),
      windows: [{ id: 'gemini-weekly', kind: 'weekly', usedPercent: 50, resetsAt: resetsIso, windowDurationMins: 10080 }],
    },
  }));

  const idleThread = {
    threadId: 'owner',
    environmentId: 'local',
    title: 'Planning',
    status: 'idle',
    role: 'axstack-owner',
    providerInstanceId: 'antigravity',
    model: 'gemini-4-neon',
    settled: false,
    archived: false,
    snoozed: false,
    pinned: false,
    activeRunId: null,
    parentThreadId: null,
    relationshipToParent: null,
    blockedOnThreadWait: false,
    pendingBackgroundTasks: [],
    pendingRequestCount: 0,
  };
  const threadsPath = `${dir}/threads.json`;
  fs.writeFileSync(threadsPath, JSON.stringify([idleThread]));

  let activeHook = null;
  const timers = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      const url = new URL(req.url);
      if (url.pathname === '/v0/management/auth-files') {
        if (activeHook) {
          const hook = activeHook;
          activeHook = null;
          hook();
        }
        return Response.json({
          files: [{ id: 'x1', provider: 'codex', auth_index: 'idx-x1', id_token: { chatgpt_account_id: 'ws-1' } }],
        });
      }
      if (url.pathname === '/v0/management/api-call') {
        return Response.json({
          status_code: 200,
          body: JSON.stringify({
            rate_limit: {
              primary_window: { used_percent: 30, limit_window_seconds: 604800, reset_at: resetsUnix },
            },
          }),
        });
      }
      return new Response('', { status: 404 });
    },
  });

  const cliSettings = settings();
  cliSettings.usageLimitSources = {
    hub: { enabled: true, kind: 'cliproxy', managementKey: 'hub-key-sentinel', url: `http://127.0.0.1:${server.port}` },
  };
  const settingsPath = `${cliHome}/.t3/userdata/settings.json`;
  fs.writeFileSync(settingsPath, JSON.stringify(cliSettings));
  const axstackBin = `${import.meta.dir}/../../bin/axstack.js`;

  const makeCodexCache = ({ usedPercent, atMs, holds = {}, rebalance = { other: recentSwitchAt } }) => {
    const codexSeat = {
      ...account('x1', 'codex', [weekly(usedPercent, 84, 'primary')], { workspaceId: 'ws-1' }),
      usageLimits: {
        checkedAt: iso(atMs),
        windows: [weekly(usedPercent, 84, 'primary')],
        notApplicable: { session: 'verified Codex weekly-only response' },
      },
    };
    let seeded = remember(readCache('/nonexistent/quota.json'), [codexSeat], atMs, ['codex']);
    for (const [lab, until] of Object.entries(holds)) seeded = setHold(seeded, lab, until, wallNow);
    seeded.rebalance = rebalance;
    return seeded;
  };

  const runCliRebalance = async (cachePath, { record = false, onHub = null } = {}) => {
    activeHook = onHub;
    const p = Bun.spawn([
      process.execPath, axstackBin, 'quota', 'rebalance',
      '--threads', threadsPath, '--settings', settingsPath, '--cache-file', cachePath, '--json',
      ...(record ? ['--record'] : []),
    ], {
      cwd: cliHome,
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH, HOME: cliHome, TMPDIR: process.env.TMPDIR },
    });
    const [out, err, code] = await Promise.all([
      new Response(p.stdout).text(),
      new Response(p.stderr).text(),
      p.exited,
    ]);
    return { code, out, err, json: () => JSON.parse(out) };
  };

  try {
    // 1. Mixed-epoch telemetry + hold clear: both dry-run and --record, with empty {} and remaining { claude } hold maps.
    for (const [holdLabel, initialHolds, expectedHolds] of [
      ['clear-to-empty', { openai: holdUntil }, {}],
      ['keep-claude-hold', { openai: holdUntil, claude: holdUntil }, { claude: holdUntil }],
    ]) {
      for (const record of [false, true]) {
        const mode = record ? 'record' : 'dry-run';
        const exhaustedAtMs = Date.now() + 5_000;
        const finalCacheObj = makeCodexCache({
          usedPercent: 100,
          atMs: exhaustedAtMs,
          holds: expectedHolds,
          rebalance: { other: recentSwitchAt },
        });
        const controlPath = `${dir}/control-${holdLabel}-${mode}.json`;
        writeCache(controlPath, finalCacheObj);
        const control = await runCliRebalance(controlPath, { record });
        expect(control.code, `control ${holdLabel}/${mode} stderr: ${control.err}`).toBe(0);
        const controlJson = control.json();
        expect(controlJson.switches, `control ${holdLabel}/${mode} switches`).toEqual([]);
        expect(controlJson.pools.openai.state, `control ${holdLabel}/${mode} openai exhausted`).toBe('exhausted');
        expect(controlJson.pools.openai.hold, `control ${holdLabel}/${mode} openai hold cleared`).toBeNull();
        expect(controlJson.holds, `control ${holdLabel}/${mode} holds`).toEqual(expectedHolds);

        const scenarios = record
          ? [['direct', 0], ['contended-900ms', 900]]
          : [['direct', 0]];
        for (const [raceLabel, delayMs] of scenarios) {
          const cachePath = `${dir}/mixed-${holdLabel}-${mode}-${raceLabel}.json`;
          writeCache(cachePath, makeCodexCache({
            usedPercent: 30,
            atMs: wallNow - 120_000,
            holds: initialHolds,
            rebalance: { other: recentSwitchAt },
          }));
          const res = await runCliRebalance(cachePath, {
            record,
            onHub: () => {
              if (delayMs > 0) {
                fs.mkdirSync(`${cachePath}.lock`, { mode: 0o700 });
                timers.push(setTimeout(() => {
                  try { writeCache(cachePath, finalCacheObj); }
                  finally { try { fs.rmdirSync(`${cachePath}.lock`); } catch { /* removed */ } }
                }, delayMs));
              } else {
                writeCache(cachePath, finalCacheObj);
              }
            },
          });
          const tag = `${holdLabel}/${mode}/${raceLabel}`;
          expect(res.code, `${tag} stderr: ${res.err}`).toBe(0);
          const outJson = res.json();
          expect(outJson.warnings, `${tag} zero lock-timeout warnings`).toBeUndefined();
          expect(outJson.switches, `${tag} never switches to exhausted openai`).toEqual([]);
          expect(outJson.holds, `${tag} matches final holds`).toEqual(expectedHolds);
          expect(outJson.pools.openai.state, `${tag} openai exhausted`).toBe('exhausted');
          expect(outJson.pools.openai.hold, `${tag} openai hold cleared`).toBeNull();
          expect(readCache(cachePath).rebalance, `${tag} cooldown untouched`).toEqual({ other: recentSwitchAt });
          expect(readCache(cachePath).holds, `${tag} disk holds match`).toEqual(expectedHolds);
          // Equivalence to control run seeded with the final cache from the start.
          expect(outJson.switches, `${tag} switches equal control`).toEqual(controlJson.switches);
          expect(outJson.skipped, `${tag} skipped equal control`).toEqual(controlJson.skipped);
          expect(outJson.holds, `${tag} holds equal control`).toEqual(controlJson.holds);
          expect(outJson.pools.openai.state, `${tag} openai state equals control`).toBe(controlJson.pools.openai.state);
          expect(outJson.pools.google.state, `${tag} google state equals control`).toBe(controlJson.pools.google.state);
          expect(outJson.pools.claude.state, `${tag} claude state equals control`).toBe(controlJson.pools.claude.state);
        }
      }
    }

    // 2. Explicit single-lock timeout (2_600ms > 2_250ms) fails closed with exit 1, empty stdout, and untouched disk.
    const timeoutCache = `${dir}/single-lock-timeout.json`;
    writeCache(timeoutCache, makeCodexCache({
      usedPercent: 30,
      atMs: wallNow - 120_000,
      holds: { openai: holdUntil },
      rebalance: { other: recentSwitchAt },
    }));
    const beforeTimeoutBytes = fs.readFileSync(timeoutCache, 'utf8');
    let timeoutTimer = null;
    const timeoutRes = await runCliRebalance(timeoutCache, {
      record: true,
      onHub: () => {
        fs.mkdirSync(`${timeoutCache}.lock`, { mode: 0o700 });
        timeoutTimer = setTimeout(() => {
          try {
            writeCache(timeoutCache, makeCodexCache({
              usedPercent: 100,
              atMs: Date.now() + 1_000,
              holds: {},
              rebalance: { other: recentSwitchAt },
            }));
          } finally {
            try { fs.rmdirSync(`${timeoutCache}.lock`); } catch { /* removed */ }
          }
        }, 2_600);
        timers.push(timeoutTimer);
      },
    });
    if (timeoutTimer) clearTimeout(timeoutTimer);
    try { fs.rmdirSync(`${timeoutCache}.lock`); } catch { /* removed */ }
    expect(timeoutRes.code, `single-lock timeout exit (out=${timeoutRes.out}, err=${timeoutRes.err})`).toBe(1);
    expect(timeoutRes.out.trim(), 'single-lock timeout empty stdout').toBe('');
    expect(timeoutRes.err, 'single-lock timeout stderr').toContain('quota cache locked');
    expect(fs.readFileSync(timeoutCache, 'utf8'), 'single-lock timeout disk untouched').toBe(beforeTimeoutBytes);

    // 3. Cache lifecycle faults across both dry-run and --record: missing->created->deleted, deleted, corrupt, EISDIR, symlink.
    const corruptPayload = '{not-valid-rebalance-snapshot';
    const symlinkTarget = `${dir}/symlink-target.json`;
    writeCache(symlinkTarget, makeCodexCache({ usedPercent: 30, atMs: wallNow - 120_000, holds: {} }));

    for (const record of [false, true]) {
      const mode = record ? 'record' : 'dry-run';

      // Missing -> created-with-hold during probe honors the hold cleanly.
      const createdDuringProbe = `${dir}/missing-to-hold-${mode}.json`;
      const createdRes = await runCliRebalance(createdDuringProbe, {
        record,
        onHub: () => {
          writeCache(createdDuringProbe, makeCodexCache({
            usedPercent: 30,
            atMs: wallNow - 120_000,
            holds: { openai: holdUntil },
            rebalance: { other: recentSwitchAt },
          }));
        },
      });
      expect(createdRes.code, `missing->hold ${mode} stderr: ${createdRes.err}`).toBe(0);
      expect(createdRes.json().switches, `missing->hold ${mode} honors hold`).toEqual([]);
      expect(readCache(createdDuringProbe).holds, `missing->hold ${mode} disk hold`).toEqual({ openai: holdUntil });

      // Missing -> created-with-hold before rebalance -> deleted during probe fails closed without recreating file.
      const createdThenDeleted = `${dir}/created-then-deleted-${mode}.json`;
      expect(fs.existsSync(createdThenDeleted)).toBe(false);
      writeCache(createdThenDeleted, makeCodexCache({
        usedPercent: 30,
        atMs: wallNow - 120_000,
        holds: { openai: holdUntil },
        rebalance: { other: recentSwitchAt },
      }));
      const ctdRes = await runCliRebalance(createdThenDeleted, {
        record,
        onHub: () => { fs.rmSync(createdThenDeleted, { force: true }); },
      });
      expect(ctdRes.code, `created->deleted ${mode} exit (out=${ctdRes.out})`).toBe(1);
      expect(ctdRes.out.trim(), `created->deleted ${mode} empty stdout`).toBe('');
      expect(fs.existsSync(createdThenDeleted), `created->deleted ${mode} stays absent`).toBe(false);

      // Present -> corrupt during probe fails closed with actionable error including path and fix/remove guidance.
      const corruptDuring = `${dir}/present-corrupt-${mode}.json`;
      writeCache(corruptDuring, makeCodexCache({ usedPercent: 30, atMs: wallNow - 120_000, holds: { openai: holdUntil } }));
      const corruptRes = await runCliRebalance(corruptDuring, {
        record,
        onHub: () => { fs.writeFileSync(corruptDuring, corruptPayload); },
      });
      expect(corruptRes.code, `corrupt ${mode} exit (out=${corruptRes.out})`).toBe(1);
      expect(corruptRes.out.trim(), `corrupt ${mode} empty stdout`).toBe('');
      expect(corruptRes.err, `corrupt ${mode} actionable message`).toContain('quota cache invalid');
      expect(corruptRes.err, `corrupt ${mode} includes path`).toContain(corruptDuring);
      expect(corruptRes.err, `corrupt ${mode} includes fix/remove`).toMatch(/fix or remove/i);
      expect(fs.readFileSync(corruptDuring, 'utf8'), `corrupt ${mode} disk unchanged`).toBe(corruptPayload);

      // Present -> EISDIR during probe fails closed and keeps directory intact.
      const eisdirPath = `${dir}/present-eisdir-${mode}.json`;
      writeCache(eisdirPath, makeCodexCache({ usedPercent: 30, atMs: wallNow - 120_000, holds: { openai: holdUntil } }));
      const eisdirRes = await runCliRebalance(eisdirPath, {
        record,
        onHub: () => {
          fs.rmSync(eisdirPath, { force: true });
          fs.mkdirSync(eisdirPath, { mode: 0o700 });
        },
      });
      expect(eisdirRes.code, `eisdir ${mode} exit (out=${eisdirRes.out})`).toBe(1);
      expect(eisdirRes.out.trim(), `eisdir ${mode} empty stdout`).toBe('');
      expect(fs.lstatSync(eisdirPath).isDirectory(), `eisdir ${mode} remains directory`).toBe(true);

      // Present -> symlink during probe (and initially symlink) fails closed and leaves symlink untouched.
      const symDuring = `${dir}/present-symlink-${mode}.json`;
      writeCache(symDuring, makeCodexCache({ usedPercent: 30, atMs: wallNow - 120_000, holds: { openai: holdUntil } }));
      const symDuringRes = await runCliRebalance(symDuring, {
        record,
        onHub: () => {
          fs.rmSync(symDuring, { force: true });
          fs.symlinkSync(symlinkTarget, symDuring);
        },
      });
      expect(symDuringRes.code, `symlink-during ${mode} exit (out=${symDuringRes.out})`).toBe(1);
      expect(symDuringRes.out.trim(), `symlink-during ${mode} empty stdout`).toBe('');
      expect(symDuringRes.err, `symlink-during ${mode} stderr`).toMatch(/symlink/i);
      expect(fs.lstatSync(symDuring).isSymbolicLink(), `symlink-during ${mode} unchanged`).toBe(true);

      const symInitial = `${dir}/initial-symlink-${mode}.json`;
      fs.symlinkSync(symlinkTarget, symInitial);
      const symInitialRes = await runCliRebalance(symInitial, { record });
      expect(symInitialRes.code, `symlink-initial ${mode} exit (out=${symInitialRes.out})`).toBe(1);
      expect(symInitialRes.out.trim(), `symlink-initial ${mode} empty stdout`).toBe('');
      expect(symInitialRes.err, `symlink-initial ${mode} stderr`).toMatch(/symlink/i);
      expect(fs.lstatSync(symInitial).isSymbolicLink(), `symlink-initial ${mode} unchanged`).toBe(true);
    }
  } finally {
    for (const t of timers) clearTimeout(t);
    server.stop(true);
    fs.rmSync(dir, { recursive: true, force: true });
  }
}, 25_000);
