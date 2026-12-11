import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { accountKey, activeHolds, clearHold, defaultCachePath, fillFailed, fromCache, readCache, remember, setHold,
  updateCache, writeCache } from '../../skills/axstack/scripts/quota-cache.js';
import { account, failed, iso, liveIo, NOW, scoped, uncorroborated, weekly } from './quota-fixtures.js';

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

const HUB = ['claudeAgent', 'codex'];
const keys = (cache) => Object.keys(cache.accounts).sort();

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

test('malformed readings never overwrite last-good telemetry', () => {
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
    expect(next.accounts[accountKey(base)]).toEqual(first.accounts[accountKey(base)]);
    const [filled] = fillFailed(first, [reading], NOW + 1000);
    expect(filled.usageLimits.windows[0].usedPercent).toBe(42);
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
