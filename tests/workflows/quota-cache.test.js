import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { accountKey, activeHolds, clearHold, defaultCachePath, fillFailed, fromCache, readCache, remember, setHold,
  writeCache } from '../../skills/axstack/scripts/quota-cache.js';
import { account, failed, iso, liveIo, NOW, weekly } from './quota-fixtures.js';

function withDir(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-cache-`);
  try { return run(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test('default path follows XDG_CACHE_HOME, then HOME/.cache', () => {
  expect(defaultCachePath({ XDG_CACHE_HOME: '/x', HOME: '/h' })).toBe('/x/axstack/quota.json');
  expect(defaultCachePath({ HOME: '/h' })).toBe('/h/.cache/axstack/quota.json');
});

test('missing cache reads empty; writes are private, atomic and secret-free', () => withDir((dir) => {
  const path = `${dir}/nested/axstack/quota.json`;
  expect(readCache(path)).toEqual({ version: 1, fetchedAt: null, accounts: {}, holds: {} });
  const secretive = account('c9', 'claudeAgent', [{ ...weekly(10), token: 'tok-secret' }],
    { email: 'private@example.test', managementKey: 'mgmt-secret', access_token: 'tok-secret' });
  writeCache(path, remember(readCache(path), [...liveIo(), secretive], NOW));
  expect(fs.statSync(`${dir}/nested/axstack`).mode & 0o777).toBe(0o700);
  expect(fs.statSync(path).mode & 0o777).toBe(0o600);
  expect(fs.readdirSync(`${dir}/nested/axstack`)).toEqual(['quota.json']);
  const text = fs.readFileSync(path, 'utf8');
  for (const leak of ['@example.test', 'mgmt-secret', 'tok-secret', 'ws-1', '"c1"']) expect(text).not.toContain(leak);
  expect(Object.keys(JSON.parse(text).accounts)).toContain(accountKey(liveIo()[0]));
  expect(accountKey(liveIo()[0])).toMatch(/^[0-9a-f]{64}$/);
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

test('fresh entries return as-is, older ones stale up to six hours, then drop', () => {
  const cache = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW);
  expect(fromCache(cache, NOW + 90000).every((a) => !a.stale)).toBe(true);
  const stale = fromCache(cache, NOW + 90001);
  expect(stale).toHaveLength(4);
  expect(stale.every((a) => a.stale === true && !a.email)).toBe(true);
  expect(fromCache(cache, NOW + 6 * 3600000 + 1)).toEqual([]);
  expect(fromCache(cache, NOW, ['codex'])).toHaveLength(2);
});

test('Anthropic 429 flap: failed seats are served from cache, stale after 90s, dropped after 6h', () => {
  const cache = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW);
  const flap = () => [failed('c1', 'claudeAgent', { email: 'seat1@example.test' }), liveIo()[1]];
  const soon = fillFailed(cache, flap(), NOW + 60000);
  expect(soon[0].usageLimits.unavailable).toBeUndefined();
  expect(soon[0].stale).toBeUndefined();
  expect(soon[0].usageLimits.windows[0].usedPercent).toBe(100);
  const later = fillFailed(cache, flap(), NOW + 7200000);
  expect(later[0].stale).toBe(true);
  expect(later[1]).toEqual(liveIo()[1]);
  expect(fillFailed(cache, flap(), NOW + 7 * 3600000)[0].usageLimits.unavailable).toBeTruthy();
});

test('remember keeps last-good readings when a probe fails', () => {
  const first = remember(readCache('/nonexistent/quota.json'), liveIo(), NOW);
  const next = remember(first, [failed('c1', 'claudeAgent', { email: 'seat1@example.test' })], NOW + 1000);
  expect(next.accounts[accountKey(liveIo()[0])].checkedAt).toBe(iso(NOW));
  expect(next.fetchedAt).toBe(iso(NOW + 1000));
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
