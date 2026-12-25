// Google readings come from the official CLI or from T3's own published probe. Neither path reads a login file.
import * as fs from 'node:fs';
import { isGoogleId, normalizeWindow } from './quota-pace.js';

const windows = [
  ['weekly', 'weekly', 'gemini_weekly', 10080],
  ['5h', 'session', 'gemini_5h', 300],
];

// A missing session is valid. An invalid native reading must not clear a cached throttle.
export function normalizeAntigravity(s, now) {
  const groups = s.groups ?? s.command?.data?.groups ?? s.data?.groups ?? [];
  const buckets = [...(Array.isArray(s.buckets) ? s.buckets : []),
    ...(Array.isArray(groups) ? groups.flatMap((g) => (Array.isArray(g?.buckets) ? g.buckets : [])) : [])];
  const native = buckets.filter((b) => isGoogleId(b?.id));
  const readings = [];
  for (const [window, kind, id, windowDurationMins] of windows) {
    const matches = native.filter((b) => b.window === window);
    if (!matches.length && kind === 'session') continue;
    if (!matches.length || matches.some(({ remaining_fraction: f }) => !Number.isFinite(f) || f < 0 || f > 1)) return null;
    const worst = matches.reduce((a, b) => (b.remaining_fraction < a.remaining_fraction ? b : a));
    readings.push(normalizeWindow({ id, kind, usedPercent: (1 - worst.remaining_fraction) * 100,
      resetsAt: worst.reset_time, windowDurationMins }));
  }
  return { id: s.id ?? 'antigravity', driver: 'antigravity',
    usageLimits: { checkedAt: s.checkedAt ?? new Date(now).toISOString(), windows: readings } };
}

// Five minutes between T3 or timer refreshes plus the 90-second cache reuse.
export const RECENT_READING_MS = 390_000;

/** The Google windows T3 publishes for one instance, or null unless they are dated, recent and complete. */
export function publishedAntigravity(id, usageLimits, now) {
  const { checkedAt, windows: published } = usageLimits ?? {};
  const age = now - Date.parse(checkedAt);
  if (!(age >= 0 && age <= RECENT_READING_MS) || !Array.isArray(published)) return null;
  const buckets = published.map((w) => ({ id: w?.id, window: w?.kind === 'session' ? '5h' : w?.kind,
    remaining_fraction: typeof w?.usedPercent === 'number' ? 1 - w.usedPercent / 100 : Number.NaN, reset_time: w?.resetsAt }));
  return normalizeAntigravity({ id, checkedAt, buckets }, now);
}

function readPublished(settingsPath, instanceId, now) {
  try {
    const path = `${settingsPath.slice(0, settingsPath.lastIndexOf('/'))}/../caches/${instanceId}.json`;
    return publishedAntigravity(instanceId, JSON.parse(fs.readFileSync(path, 'utf8')).usageLimits, now);
  } catch { return null; }
}

function usageHome(settingsPath, instanceId) {
  const hash = new Bun.CryptoHasher('sha256').update(instanceId).digest('hex');
  const absolute = settingsPath.startsWith('/') ? settingsPath : `${process.cwd()}/${settingsPath}`;
  const dir = absolute.slice(0, absolute.lastIndexOf('/'));
  const home = `${dir}/providers/antigravity/${hash}/usage-home`;
  // Check each component before canonicalizing, because a symlink can hide behind a later "..".
  let at = '';
  for (const part of home.split('/').filter(Boolean)) {
    at += `/${part}`;
    if (!fs.lstatSync(at).isDirectory()) throw Error('invalid usage home');
  }
  return fs.realpathSync(home);
}

// T3 0.1.17 removes the login from its usage home before each probe, so that only a keyring login still works there.
// Fall back to the reading T3 publishes, because T3 keeps its own signed-in probe.
export function readAgy(settings, now = Date.now(), settingsPath) {
  const instances = Object.entries(settings?.providerInstances ?? {})
    .filter(([, p]) => p?.enabled === true && p.driver === 'antigravity');
  if (instances.length !== 1 || !settingsPath) return { accounts: [], error: 'antigravity usage unavailable' };
  const [instanceId, instance] = instances[0];
  const probe = probeCli(instanceId, instance, now, settingsPath);
  const published = probe.error && /^[a-zA-Z0-9_-]+$/.test(instanceId) ? readPublished(settingsPath, instanceId, now) : null;
  return published ? { accounts: [published] } : probe;
}

function probeCli(instanceId, instance, now, settingsPath) {
  const unavailable = { accounts: [], error: 'antigravity usage unavailable' };
  try {
    const binary = instance.config?.binaryPath;
    if (typeof binary !== 'string' || !binary.startsWith('/') || !fs.statSync(binary).isFile()) return unavailable;
    fs.accessSync(binary, fs.constants.X_OK);
    const result = Bun.spawnSync([binary, 'usage', '--json'], {
      env: { HOME: usageHome(settingsPath, instanceId), PATH: '/usr/bin:/bin' },
      stdin: 'ignore', stdout: 'pipe', stderr: 'ignore', timeout: 10_000,
    });
    if (!result.success) return unavailable;
    const data = JSON.parse(result.stdout.toString());
    const groups = data.command?.data?.groups ?? data.groups;
    const account = normalizeAntigravity({ id: instanceId, groups }, now);
    return account ? { accounts: [account] } : unavailable;
  } catch { return unavailable; }
}
