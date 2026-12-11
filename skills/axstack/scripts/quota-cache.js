// Private read-through quota cache and manual holds. Stores no emails, ids, keys or tokens.
import * as fs from 'node:fs';
import { identity, LABS } from './quota-pace.js';

export const FRESH_TTL = 90_000;
export const STALE_TTL = 6 * 3600_000;
const iso = (ms) => new Date(ms).toISOString();
const empty = () => ({ version: 1, fetchedAt: null, accounts: {}, holds: {} });
const healthy = (a) => a?.usageLimits && !a.usageLimits.unavailable && Array.isArray(a.usageLimits.windows);
const WINDOW_FIELDS = ['id', 'kind', 'label', 'usedPercent', 'resetsAt', 'windowDurationMins'];

export function defaultCachePath(env = process.env) {
  return `${env.XDG_CACHE_HOME ?? `${env.HOME}/.cache`}/axstack/quota.json`;
}

export const accountKey = (a) => new Bun.CryptoHasher('sha256').update(identity(a)).digest('hex');

function refuseLink(path) {
  try {
    if (fs.lstatSync(path).isSymbolicLink()) throw Error(`quota cache symlink refused: ${path}`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
}

export function readCache(path) {
  refuseLink(path);
  refuseLink(path.slice(0, path.lastIndexOf('/')));
  let data;
  try { data = JSON.parse(fs.readFileSync(path, 'utf8')); }
  catch { return empty(); } // Missing or corrupt cache is only lost history.
  if (data?.version !== 1 || typeof data.accounts !== 'object' || typeof data.holds !== 'object') return empty();
  return { ...empty(), ...data };
}

export function writeCache(path, cache) {
  const dir = path.slice(0, path.lastIndexOf('/'));
  refuseLink(dir);
  refuseLink(path);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = fs.lstatSync(dir);
  if (!info.isDirectory() || info.isSymbolicLink()) throw Error('quota cache directory invalid');
  if ((info.mode & 0o777) !== 0o700) fs.chmodSync(dir, 0o700);
  const temp = `${dir}/.quota-${crypto.randomUUID()}.tmp`;
  let fd;
  try {
    fd = fs.openSync(temp, 'wx', 0o600);
    fs.writeFileSync(fd, `${JSON.stringify(cache)}\n`);
    fs.fsyncSync(fd);
    fs.closeSync(fd); fd = undefined;
    fs.renameSync(temp, path);
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
    fs.rmSync(temp, { force: true });
  }
}

const age = (entry, now) => now - Date.parse(entry?.checkedAt);
const within = (entry, now) => age(entry, now) >= 0 && age(entry, now) <= STALE_TTL;

// Copy only window metrics, so that no provider payload field can carry a secret into the cache.
function sanitize(a, now) {
  const u = a.usageLimits;
  const checkedAt = typeof u.checkedAt === 'string' ? u.checkedAt : iso(now);
  const windows = u.windows.map((w) => Object.fromEntries(WINDOW_FIELDS.filter((k) => w?.[k] !== undefined).map((k) => [k, w[k]])));
  return { driver: a.driver, checkedAt, usageLimits: { checkedAt, windows } };
}

export function remember(cache, accounts, now) {
  const kept = Object.entries(cache.accounts ?? {}).filter(([, e]) => within(e, now));
  const next = { version: 1, fetchedAt: iso(now), accounts: Object.fromEntries(kept), holds: activeHolds(cache, now) };
  for (const a of accounts) if (healthy(a)) next.accounts[accountKey(a)] = sanitize(a, now);
  return next;
}

const restore = (base, entry, now) => ({ ...base, usageLimits: entry.usageLimits,
  ...(age(entry, now) > FRESH_TTL ? { stale: true } : {}) });

export function fromCache(cache, now, drivers = null) {
  return Object.entries(cache.accounts ?? {})
    .filter(([, e]) => within(e, now) && (!drivers || drivers.includes(e.driver)))
    .map(([key, e]) => restore({ id: key, driver: e.driver }, e, now));
}

export function fillFailed(cache, accounts, now) {
  return accounts.map((a) => {
    const entry = healthy(a) ? null : cache.accounts?.[accountKey(a)];
    return entry && within(entry, now) ? restore(a, entry, now) : a;
  });
}

function lab(value) {
  if (!LABS.includes(value)) throw Error(`invalid lab ${value}; expected ${LABS.join('|')}`);
  return value;
}

export function activeHolds(cache, now) {
  return Object.fromEntries(Object.entries(cache.holds ?? {}).filter(([k, v]) => LABS.includes(k) && Date.parse(v) > now));
}

export function setHold(cache, name, until, now) {
  const at = typeof until === 'string' ? Date.parse(until) : Number.NaN;
  if (!Number.isFinite(at) || at <= now) throw Error('hold --until must be a future ISO time');
  return { ...cache, holds: { ...activeHolds(cache, now), [lab(name)]: iso(at) } };
}

export function clearHold(cache, name) {
  const holds = { ...cache.holds };
  delete holds[lab(name)];
  return { ...cache, holds };
}
