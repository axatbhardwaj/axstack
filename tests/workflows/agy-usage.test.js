import { expect, test } from 'bun:test';
import * as fs from 'node:fs';
import { AGY_FRESH_TTL, readPublishedAntigravity } from '../../skills/axstack/scripts/agy-usage.js';
import { gather } from '../../skills/axstack/scripts/quota-sources.js';
import { agy, hub, iso, liveIo, NOW } from './quota-fixtures.js';

const hours = (h) => iso(NOW + h * 3600_000);

function publishedPayload({
  outerCheckedAt = iso(NOW),
  innerCheckedAt = iso(NOW),
  weeklyUsed = 25,
  weeklyReset = hours(84),
  sessionUsed = 95,
  sessionReset = hours(2),
  includeSession = true,
  includeThreeP = true,
  weeklyId = 'gemini-weekly',
  sessionId = 'gemini-5h',
  extraWindows = [],
} = {}) {
  return {
    instanceId: 'personal',
    driver: 'antigravity',
    checkedAt: outerCheckedAt,
    enabled: true,
    installed: true,
    status: 'ready',
    usageLimits: {
      checkedAt: innerCheckedAt,
      windows: [
        { id: weeklyId, kind: 'weekly', label: 'Weekly · secret@example.test', usedPercent: weeklyUsed,
          resetsAt: weeklyReset, windowDurationMins: 10080 },
        ...(includeSession ? [{ id: sessionId, kind: 'session', label: '5h · secret@example.test',
          usedPercent: sessionUsed, resetsAt: sessionReset, windowDurationMins: 300 }] : []),
        ...(includeThreeP ? [
          { id: '3p-weekly', kind: 'weekly', label: '3p weekly', usedPercent: 100, resetsAt: hours(84), windowDurationMins: 10080 },
          { id: '3p-5h', kind: 'session', label: '3p 5h', usedPercent: 100, resetsAt: hours(2), windowDurationMins: 300 },
        ] : []),
        ...extraWindows,
      ],
    },
  };
}

async function fixture(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/agy-`);
  try {
    fs.mkdirSync(`${dir}/userdata`, { recursive: true });
    fs.mkdirSync(`${dir}/caches`, { recursive: true });
    const binaryPath = `${dir}/mock-agy`;
    // Canary binary: must NEVER be spawned by cache-only reader.
    fs.writeFileSync(binaryPath, `#!/bin/sh\necho spawned >> '${dir}/spawned'\nexit 0\n`, { mode: 0o700 });
    const settings = {
      providerInstances: {
        off: { enabled: false, driver: 'antigravity' },
        personal: { enabled: true, driver: 'antigravity', config: { binaryPath } },
      },
    };
    const settingsPath = `${dir}/userdata/settings.json`;
    fs.writeFileSync(settingsPath, JSON.stringify(settings));
    const cachePath = `${dir}/quota.json`;
    const pubPath = `${dir}/caches/personal.json`;
    const writePub = (payload) => fs.writeFileSync(pubPath, typeof payload === 'string' ? payload : JSON.stringify(payload));
    writePub(publishedPayload());
    const read = (opts = {}) => gather({ settings, settingsPath, cachePath, now: NOW, ...opts });
    const spawned = () => fs.existsSync(`${dir}/spawned`);
    await run({ read, spawned, dir, pubPath, writePub, cachePath, settings, settingsPath });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('agy-usage has zero CLI spawn code and exports AGY_FRESH_TTL = 390000', () => {
  expect(AGY_FRESH_TTL).toBe(390_000);
  const source = fs.readFileSync(`${import.meta.dir}/../../skills/axstack/scripts/agy-usage.js`, 'utf8');
  expect(source).not.toContain('spawnSync');
  expect(source).not.toContain('usageHome');
  expect(source).not.toContain('probeCli');
});

test('reads native Antigravity cache-only at 0s, 240s, and 390s, drops 3p-* and never spawns a CLI', () =>
  fixture(async ({ read, spawned, cachePath, writePub }) => {
    for (const ageMs of [0, 240_000, 390_000]) {
      writePub(publishedPayload({ outerCheckedAt: iso(NOW), innerCheckedAt: iso(NOW - ageMs), sessionUsed: 15.5 }));
      const res = await read();
      expect(res.sources.agy).toBe('t3-cache');
      expect(res.agyError).toBeUndefined();
      expect(res.pools.google).toMatchObject({
        state: 'ok', stale: false, degraded: false, knownAccounts: 1, viableAccounts: 1, sessionRemaining: 84.5,
      });
      expect(res.pools.google.quotaPressure).toBeCloseTo(1.5, 2);
      expect(res.pools.google.remaining).toBeCloseTo(75);
    }
    expect(spawned()).toBe(false);
    const text = fs.readFileSync(cachePath, 'utf8');
    expect(text).not.toContain('@example.test');
    const entries = Object.values(JSON.parse(text).accounts);
    expect(entries).toHaveLength(1);
    expect(entries[0].usageLimits.windows).toMatchObject([
      { id: 'gemini_weekly', kind: 'weekly', usedPercent: 25, windowDurationMins: 10080, resetsAt: hours(84) },
      { id: 'gemini_5h', kind: 'session', usedPercent: 15.5, windowDurationMins: 300, resetsAt: hours(2) },
    ]);
  }));

test('nested usageLimits.checkedAt is enforced; outer checkedAt is ignored; >390s and future clocks reject', () =>
  fixture(async ({ read, spawned, writePub, dir }) => {
    // Fresh outer checkedAt cannot save a 390001ms old nested usageLimits.checkedAt.
    writePub(publishedPayload({ outerCheckedAt: iso(NOW), innerCheckedAt: iso(NOW - 390_001), sessionUsed: 10 }));
    const tooOld = await read();
    expect(tooOld.agyError).toBe('antigravity usage unavailable');
    expect(tooOld.sources.agy).toBe('unavailable');
    expect(tooOld.pools.google).toMatchObject({ state: 'unknown', degraded: true, quotaPressure: null });

    // Future nested usageLimits.checkedAt is rejected.
    writePub(publishedPayload({ outerCheckedAt: iso(NOW), innerCheckedAt: iso(NOW + 1), sessionUsed: 10 }));
    expect(readPublishedAntigravity(dir, 'personal', NOW)).toEqual({ accounts: [], error: 'antigravity usage unavailable' });

    // Non-canonical ISO string (missing milliseconds) is rejected.
    writePub(publishedPayload({ innerCheckedAt: '2026-12-12T12:00:00Z', sessionUsed: 10 }));
    expect(readPublishedAntigravity(dir, 'personal', NOW)).toEqual({ accounts: [], error: 'antigravity usage unavailable' });
    expect(spawned()).toBe(false);
  }));

test('rejects 3p-only, missing/duplicate weekly, wrong duration, or malformed usedPercent; preserves unexpired historical block', () =>
  fixture(async ({ read, writePub, spawned }) => {
    // Seed an unexpired throttled state first.
    writePub(publishedPayload({ sessionUsed: 95 }));
    const initial = await read();
    expect(initial.pools.google).toMatchObject({ state: 'throttled', sessionRemaining: 5, stale: false });

    const badPayloads = [
      'not json',
      { instanceId: 'personal', driver: 'antigravity', usageLimits: { checkedAt: iso(NOW), windows: [
        { id: '3p-weekly', kind: 'weekly', usedPercent: 10, windowDurationMins: 10080 },
      ] } },
      publishedPayload({ extraWindows: [{ id: 'gemini_weekly', kind: 'weekly', usedPercent: 10, windowDurationMins: 10080 }] }),
      publishedPayload({ weeklyUsed: -1 }),
      publishedPayload({ weeklyUsed: 101 }),
      publishedPayload({ weeklyUsed: '25' }),
      { instanceId: 'personal', driver: 'antigravity', usageLimits: { checkedAt: iso(NOW), windows: [
        { id: 'gemini-weekly', kind: 'weekly', usedPercent: 20, windowDurationMins: 300 },
      ] } },
    ];
    for (const payload of badPayloads) {
      writePub(payload);
      const res = await read({ now: NOW + 60_000 });
      expect(res.agyError).toBe('antigravity usage unavailable');
      expect(res.sources.agy).toBe('cache');
      expect(res.pools.google).toMatchObject({
        state: 'throttled', stale: true, degraded: true, quotaPressure: null, historicalBlock: true,
      });
    }
    // After the 5h throttle resets (> 2h), failure drops to unknown + unavailable.
    writePub('not json');
    const afterReset = await read({ now: NOW + 3 * 3600_000 });
    expect(afterReset.sources.agy).toBe('unavailable');
    expect(afterReset.pools.google).toMatchObject({ state: 'unknown', stale: true, degraded: true, quotaPressure: null });
    expect(afterReset.pools.google.historicalBlock).toBeUndefined();
    expect(spawned()).toBe(false);
  }));

test('weekly-only native Antigravity cache (no 5h window) and gemini_weekly id are accepted', () =>
  fixture(async ({ read, writePub }) => {
    writePub(publishedPayload({ includeSession: false, includeThreeP: false, weeklyId: 'gemini_weekly', weeklyUsed: 25 }));
    const res = await read();
    expect(res.sources.agy).toBe('t3-cache');
    expect(res.pools.google).toMatchObject({ state: 'ok', sessionRemaining: null, knownAccounts: 1 });
    expect(res.pools.google.quotaPressure).toBeCloseTo(1.5, 2);
  }));

test('refuses symlinks, non-regular files, invalid instanceId and ambiguous enabled instances', () =>
  fixture(async ({ read, dir, pubPath, settings, spawned }) => {
    // Symlinked file
    fs.renameSync(pubPath, `${pubPath}.real`);
    fs.symlinkSync(`${pubPath}.real`, pubPath);
    expect((await read()).agyError).toBe('antigravity usage unavailable');
    fs.unlinkSync(pubPath);
    fs.renameSync(`${pubPath}.real`, pubPath);

    // Symlinked caches directory
    fs.renameSync(`${dir}/caches`, `${dir}/caches.real`);
    fs.symlinkSync(`${dir}/caches.real`, `${dir}/caches`);
    expect((await read()).agyError).toBe('antigravity usage unavailable');
    fs.unlinkSync(`${dir}/caches`);
    fs.renameSync(`${dir}/caches.real`, `${dir}/caches`);

    // Symlink above settings file
    fs.symlinkSync(dir, `${dir}/alias`);
    const viaAlias = await read({ settingsPath: `${dir}/alias/userdata/settings.json`, agySettingsPath: `${dir}/alias/userdata/settings.json` });
    expect(viaAlias.agyError).toBe('antigravity usage unavailable');
    expect(viaAlias.pools.google.state).toBe('unknown');

    // Invalid instanceId
    expect(readPublishedAntigravity(dir, '../evil', NOW).error).toBe('antigravity usage unavailable');
    expect(readPublishedAntigravity(dir, 'a/b', NOW).error).toBe('antigravity usage unavailable');

    // Two enabled antigravity instances
    const two = { providerInstances: { ...settings.providerInstances, second: { enabled: true, driver: 'antigravity' } } };
    expect((await read({ settings: two })).agyError).toBe('antigravity usage unavailable');
    expect(spawned()).toBe(false);
  }));

test('snapshot files (--usage-file) retain normalizeAntigravity and never spawn a CLI', () =>
  fixture(async ({ read, spawned, dir, settingsPath }) => {
    const snap = agy({ neonWeekly: 0.75 });
    snap.groups[0].buckets[1].remaining_fraction = 0.01;
    const usage = [hub(liveIo()), snap];
    fs.writeFileSync(`${dir}/usage.json`, JSON.stringify(usage));
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'status',
      '--settings', settingsPath, '--usage-file', `${dir}/usage.json`, '--now', iso(NOW), '--json'], { env: { HOME: dir } });
    expect(r.exitCode).toBe(0);
    expect(JSON.parse(r.stdout.toString()).pools.google.state).toBe('exhausted');
    expect((await read({ usage: [agy()] })).pools.google.state).toBe('unknown');
    expect(spawned()).toBe(false);
  }));

test('read-only gather honors concurrently written holds without modifying quota.json', () =>
  fixture(async ({ read, cachePath }) => {
    const holds = { openai: iso(NOW + 60_000) };
    const concurrent = JSON.stringify({ version: 1, accounts: {}, inventory: {}, holds });
    fs.writeFileSync(cachePath, concurrent, { mode: 0o600 });
    const result = await read({ readOnly: true });
    expect(result.holds).toEqual(holds);
    expect(result.pools.openai).toMatchObject({ state: 'exhausted', hold: holds.openai });
    expect(result.pools.google.knownAccounts).toBe(1);
    expect(fs.readFileSync(cachePath, 'utf8')).toBe(concurrent);
  }));

test('summarySource treats agy=t3-cache as live/fresh alongside hub=live and hub=cache', () =>
  fixture(async ({ read, settings, writePub }) => {
    await read({ usage: [hub(liveIo())] });
    writePub(publishedPayload({ outerCheckedAt: iso(NOW + 1000), innerCheckedAt: iso(NOW + 1000), sessionUsed: 15 }));
    const combined = await read({ now: NOW + 1000 });
    expect(combined).toMatchObject({ source: 'mixed', sources: { hub: 'cache', agy: 't3-cache' } });

    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => Response.json({ files: [] }) });
    try {
      settings.usageLimitSources = { h: { enabled: true, kind: 'cliproxy', managementKey: 'fixture',
        url: `http://127.0.0.1:${server.port}` } };
      const bothLive = await read({ now: NOW + 95_000 });
      expect(bothLive).toMatchObject({ source: 'hub', sources: { hub: 'live', agy: 't3-cache' } });
    } finally {
      server.stop(true);
    }
  }));

test('default JSON carries probe failures and cache warnings without upstream diagnostics', () =>
  fixture(async ({ settingsPath, dir, pubPath }) => {
    fs.unlinkSync(pubPath);
    fs.symlinkSync(dir, `${dir}/link`);
    const r = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack-quota.js`, 'default',
      '--settings', settingsPath, '--cache-file', `${dir}/link/missing.json`, '--json'], { env: { HOME: dir } });
    expect(r.exitCode).toBe(2);
    expect(JSON.parse(r.stdout.toString())).toMatchObject({
      agyError: 'antigravity usage unavailable',
      warnings: [expect.stringContaining('symlink refused')],
    });
    expect(r.stdout.toString() + r.stderr.toString()).not.toContain('@example.test');
  }));

test('dispatch help discloses local T3 Antigravity cache read and no agy CLI probe', () => {
  const help = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../bin/axstack.js`, 'dispatch', '--help']);
  expect(help.stdout.toString()).not.toContain('agy usage --json');
  expect(help.stdout.toString().toLowerCase()).toContain('antigravity');
});

test('healthy Google quota stays valid when T3 publishes a newer antigravity.json during a slow hub probe', () =>
  fixture(async ({ read, settings, writePub }) => {
    writePub(publishedPayload({ outerCheckedAt: iso(NOW), innerCheckedAt: iso(NOW - 10_000), sessionUsed: 15 }));
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      async fetch() {
        await Bun.sleep(40);
        // Simulate T3 publishing a newer reading mid-hub-probe (timestamp after caller's NOW).
        writePub(publishedPayload({ outerCheckedAt: iso(NOW + 25), innerCheckedAt: iso(NOW + 25), sessionUsed: 15 }));
        return Response.json({ files: [] });
      },
    });
    try {
      settings.usageLimitSources = {
        hub: { enabled: true, kind: 'cliproxy', managementKey: 'fixture', url: `http://127.0.0.1:${server.port}` },
      };
      const res = await read({ now: NOW });
      expect(res.agyError).toBeUndefined();
      expect(res.sources.agy).toBe('t3-cache');
      expect(res.pools.google).toMatchObject({ state: 'ok', stale: false, degraded: false, knownAccounts: 1 });
    } finally {
      server.stop(true);
    }
  }));
