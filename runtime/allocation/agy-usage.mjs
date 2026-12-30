// Adapted from Axstack 12.0.0, skills/axstack/scripts/agy-usage.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Cache-only Antigravity quota reader: reads T3's local publication file with zero CLI spawns.
import * as fs from 'node:fs';
import * as nodePath from 'node:path';
import { AGY_FRESH_TTL, isGoogleId, normalizeWindow } from './quota-pace.mjs';

export { AGY_FRESH_TTL };

const INSTANCE_ID = /^[a-zA-Z0-9_-]+$/;
const UNAVAILABLE = Object.freeze({ accounts: [], error: 'antigravity usage unavailable' });
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const percent = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const canonicalIso = (v) => {
  if (typeof v !== 'string') return Number.NaN;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v ? ms : Number.NaN;
};

const snapshotWindows = [
  ['weekly', 'weekly', 'gemini_weekly', 10080],
  ['5h', 'session', 'gemini_5h', 300],
];

// Offline `--usage-file` snapshot normalizer. A missing session is valid; an invalid reading returns null.
export function normalizeAntigravity(s, now) {
  const groups = s.groups ?? s.command?.data?.groups ?? s.data?.groups ?? [];
  const buckets = [...(Array.isArray(s.buckets) ? s.buckets : []),
    ...(Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : [])) : [])];
  const native = buckets.filter((b) => isGoogleId(b?.id));
  const readings = [];
  for (const [window, kind, id, windowDurationMins] of snapshotWindows) {
    const matches = native.filter((b) => b.window === window);
    if (!matches.length && kind === 'session') continue;
    if (!matches.length || matches.some(({ remaining_fraction: f }) => !Number.isFinite(f) || f < 0 || f > 1)) return null;
    const worst = matches.reduce((a, b) => (b.remaining_fraction < a.remaining_fraction ? b : a));
    readings.push(normalizeWindow({ id, kind, usedPercent: (1 - worst.remaining_fraction) * 100,
      resetsAt: worst.reset_time, windowDurationMins }));
  }
  return { id: s.id ?? 'antigravity', driver: 'antigravity',
    attempt: { at: new Date(now).toISOString(), ok: true },
    usageLimits: { checkedAt: s.checkedAt ?? new Date(now).toISOString(), windows: readings } };
}

function refuseSymlinksOnRaw(path) {
  const raw = nodePath.isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  for (const candidate of [raw, nodePath.resolve(raw)]) {
    let at = '';
    for (const part of candidate.split('/').filter(Boolean)) {
      at += `/${part}`;
      try {
        if (fs.lstatSync(at).isSymbolicLink()) return false;
      } catch (err) {
        if (err.code !== 'ENOENT') return false;
      }
    }
  }
  return true;
}

// Verify every path component before `..` collapses and after resolution: real directories and final regular file.
function verifyRegularFile(filePath) {
  const raw = nodePath.isAbsolute(filePath) ? filePath : `${process.cwd()}/${filePath}`;
  for (const candidate of [raw, nodePath.resolve(raw)]) {
    const parts = candidate.split('/').filter(Boolean);
    let at = '';
    for (let i = 0; i < parts.length; i++) {
      at += `/${parts[i]}`;
      const info = fs.lstatSync(at);
      if (i < parts.length - 1 ? !info.isDirectory() : !info.isFile()) return null;
    }
  }
  return nodePath.resolve(raw);
}

function baseDirFromSettings(settingsPath) {
  if (typeof settingsPath !== 'string' || !settingsPath) return null;
  if (!refuseSymlinksOnRaw(settingsPath)) return null;
  const resolved = nodePath.resolve(nodePath.isAbsolute(settingsPath) ? settingsPath : `${process.cwd()}/${settingsPath}`);
  return nodePath.dirname(nodePath.dirname(resolved));
}

/**
 * Read T3 Code's native `<t3BaseDir>/caches/<instanceId>.json` publication read-only.
 * Validates nested `usageLimits.checkedAt` within `0..390_000ms` (ignoring outer `checkedAt`),
 * drops `3p-*` windows unconditionally, and refuses symlinks/non-regular files on every component.
 * @param {string} t3BaseDir @param {string} instanceId @param {number} [now]
 * @returns {{ accounts: any[], error?: string }}
 */
export function readPublishedAntigravity(t3BaseDir, instanceId, now = Date.now()) {
  try {
    if (typeof t3BaseDir !== 'string' || !t3BaseDir || typeof instanceId !== 'string'
      || !INSTANCE_ID.test(instanceId) || !Number.isFinite(now)) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const target = verifyRegularFile(`${t3BaseDir}/caches/${instanceId}.json`);
    if (!target) return { ...UNAVAILABLE, accounts: [] };
    const data = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!plain(data)) return { ...UNAVAILABLE, accounts: [] };
    if (data.driver !== undefined && data.driver !== 'antigravity') return { ...UNAVAILABLE, accounts: [] };
    if (data.instanceId !== undefined && data.instanceId !== instanceId) return { ...UNAVAILABLE, accounts: [] };
    const u = data.usageLimits;
    if (!plain(u) || u.unavailable || !Array.isArray(u.windows) || !u.windows.every(plain)) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const checkedMs = canonicalIso(u.checkedAt);
    const age = now - checkedMs;
    if (!Number.isFinite(checkedMs) || age < 0 || age > AGY_FRESH_TTL) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const kept = u.windows.filter((w) => !(typeof w.id === 'string' && w.id.startsWith('3p-')));
    const weeklyIds = ['gemini-weekly', 'gemini_weekly'];
    const sessionIds = ['gemini-5h', 'gemini_5h'];
    if (kept.some((w) => (weeklyIds.includes(w.id) && w.kind !== 'weekly')
      || (sessionIds.includes(w.id) && w.kind !== 'session'))) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const weeklies = kept.filter((w) => w.kind === 'weekly' && weeklyIds.includes(w.id));
    const sessions = kept.filter((w) => w.kind === 'session' && sessionIds.includes(w.id));
    if (weeklies.length !== 1 || sessions.length > 1) return { ...UNAVAILABLE, accounts: [] };
    const [weekly] = weeklies;
    if (weekly.windowDurationMins !== 10080 || !percent(weekly.usedPercent)) return { ...UNAVAILABLE, accounts: [] };
    const readings = [normalizeWindow({ ...weekly, id: 'gemini_weekly', kind: 'weekly', windowDurationMins: 10080 })];
    if (sessions.length === 1) {
      const [session] = sessions;
      if (session.windowDurationMins !== 300 || !percent(session.usedPercent)) return { ...UNAVAILABLE, accounts: [] };
      readings.push(normalizeWindow({ ...session, id: 'gemini_5h', kind: 'session', windowDurationMins: 300 }));
    }
    return {
      accounts: [{
        id: instanceId,
        driver: 'antigravity',
        attempt: { at: new Date(now).toISOString(), ok: true },
        usageLimits: { checkedAt: u.checkedAt, windows: readings },
      }],
    };
  } catch {
    return { ...UNAVAILABLE, accounts: [] };
  }
}

/** @param {any} settings @param {number} [now] @param {string} [settingsPath] @returns {{ accounts: any[], error?: string }} */
export function readAgy(settings, now = Date.now(), settingsPath) {
  try {
    const instances = Object.entries(settings?.providerInstances ?? {})
      .filter(([, p]) => p?.enabled === true && p.driver === 'antigravity');
    if (instances.length !== 1 || !settingsPath) return { ...UNAVAILABLE, accounts: [] };
    const [instanceId] = instances[0];
    if (!INSTANCE_ID.test(instanceId)) return { ...UNAVAILABLE, accounts: [] };
    const t3BaseDir = baseDirFromSettings(settingsPath);
    if (!t3BaseDir) return { ...UNAVAILABLE, accounts: [] };
    return readPublishedAntigravity(t3BaseDir, instanceId, now);
  } catch {
    return { ...UNAVAILABLE, accounts: [] };
  }
}
