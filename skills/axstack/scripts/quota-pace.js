// Pure pacing: subscription windows -> per-lab pool state. No I/O, clock passed in.
export const LABS = ['claude', 'openai', 'google'];
export const DRIVERS = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
export const LAB_OF = { claudeAgent: 'claude', codex: 'openai', antigravity: 'google' };
// Weights only break near-ties and forecast status; they never enter headroom.
export const WEIGHTS = { claude: 0.58, openai: 0.21, google: 0.21 };

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const percent = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const isScoped = (w) => String(w.id ?? '').startsWith('seven_day_');
const isFable = (w) => w.id === 'seven_day_fable' || /fable/i.test(w.label ?? '');
const isOpus = (w) => isScoped(w) && /opus/i.test(`${w.id} ${w.label ?? ''}`);

// A window with a bad reset still counts its usage, but earns a fixed untimed allowance.
function pace(w, now) {
  if (!percent(w?.usedPercent) || !(w.windowDurationMins > 0) || !Number.isFinite(w.windowDurationMins)) return null;
  const span = w.windowDurationMins * 60000;
  const reset = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : Number.NaN;
  const timed = Number.isFinite(reset) && reset > now && reset - now <= span;
  const elapsed = timed ? Math.min(1, Math.max(0, 1 - (reset - now) / span)) : 0;
  const used = w.usedPercent;
  return { used, remaining: 100 - used, elapsed, timed, headroom: timed ? 100 * elapsed - used : 100 - used - 50 };
}

export function paceAccount(account, now) {
  const u = account?.usageLimits;
  if (!u || u.unavailable || !Array.isArray(u.windows)) return { unavailable: true };
  const weeklyRaw = u.windows.filter((w) => w?.kind === 'weekly' && !isScoped(w));
  const sessionRaw = u.windows.filter((w) => w?.kind === 'session');
  const weekly = weeklyRaw.map((w) => pace(w, now));
  const session = sessionRaw.map((w) => pace(w, now));
  if (weekly.length !== 1 || session.length > 1 || [...weekly, ...session].includes(null)) return { unavailable: true };
  const applicable = [weekly[0], ...session];
  const opus = u.windows.filter(isOpus).map((w) => pace(w, now));
  const fableRaw = u.windows.find(isFable);
  const fable = fableRaw ? pace(fableRaw, now) : null;
  return {
    headroom: Math.min(...applicable.map((w) => w.headroom)),
    remaining: Math.min(...applicable.map((w) => w.remaining)),
    sessionRemaining: session[0]?.remaining ?? null,
    viable: applicable.every((w) => w.used < 99) && opus.every((w) => w === null || w.used < 100),
    timed: applicable.every((w) => w.timed),
    stale: account.stale === true,
    fable: fable && { used: fable.used, elapsed: fable.elapsed },
  };
}

export const identity = (a) => `${a.driver}:${a.workspaceId ?? a.email ?? a.id}`;

/** @param {string} lab @param {any[]} accounts @param {{ now?: number, holdUntil?: string | null }} [opts] */
export function pacePool(lab, accounts, { now = Date.now(), holdUntil = null } = {}) {
  const seen = new Set();
  let duplicates = 0;
  const unique = accounts.filter((a) => {
    const key = identity(a);
    if (seen.has(key)) { duplicates++; return false; }
    seen.add(key);
    return true;
  });
  const rows = unique.map((a) => paceAccount(a, now));
  const known = rows.filter((r) => !r.unavailable);
  const viable = known.filter((r) => r.viable);
  const held = typeof holdUntil === 'string' && Date.parse(holdUntil) > now;
  const pool = { lab, driver: DRIVERS[lab], weight: WEIGHTS[lab], knownAccounts: known.length,
    viableAccounts: viable.length, degradedAccounts: rows.length - known.length,
    partial: known.length > 0 && known.length < rows.length, duplicates, hold: held ? holdUntil : null,
    stale: false, headroom: 0, remaining: null, sessionRemaining: null, forecast: null, fable: null };
  if (known.length) {
    const contributing = viable.length ? viable : known;
    pool.stale = contributing.some((r) => r.stale);
    pool.remaining = mean(known.map((r) => r.remaining));
    pool.headroom = mean(contributing.map((r) => r.headroom)) - (pool.stale ? 5 : 0);
    const sessions = viable.filter((r) => r.sessionRemaining !== null).map((r) => r.sessionRemaining);
    pool.sessionRemaining = sessions.length ? mean(sessions) : null;
    pool.forecast = pool.weight * pool.remaining;
  }
  pool.state = held || (known.length && !viable.length) ? 'exhausted'
    : !known.length ? 'unknown'
    // Mean across viable seats: one hot seat should not block a multi-seat pool.
    : pool.sessionRemaining !== null && pool.sessionRemaining < 10 ? 'throttled'
    : pool.remaining < 10 && pool.headroom < 0 ? 'reserve'
    : pool.headroom < -10 ? 'behind' : 'ok';
  if (lab === 'claude') pool.fable = fableGate(viable, pool);
  return pool;
}

// Fable usage is a percentage of Fable's own cap; 80% of it is 40% of the whole week.
function fableGate(viable, pool) {
  const windows = viable.map((r) => r.fable).filter(Boolean);
  const used = windows.length ? mean(windows.map((w) => w.used)) : null;
  const elapsed = windows.length ? mean(windows.map((w) => w.elapsed)) : 0;
  const open = pool.state !== 'exhausted' && pool.state !== 'throttled';
  return { used, elapsed,
    autoOk: used !== null && used < Math.min(80, 100 * elapsed + 20) && (pool.remaining ?? 0) >= 20 && open,
    councilOk: (used === null || used < 95) && open };
}

/** @param {any[]} accounts @param {{ now?: number, holds?: Record<string, string> }} [opts] */
export function pacePools(accounts, { now = Date.now(), holds = {} } = {}) {
  return Object.fromEntries(LABS.map((lab) => [lab,
    pacePool(lab, accounts.filter((a) => a.driver === DRIVERS[lab]), { now, holdUntil: holds[lab] ?? null })]));
}

// Best first: headroom decides unless within 3 points, then weight x remaining.
export function compare(a, b) {
  if (Math.abs(a.headroom - b.headroom) > 3) return b.headroom - a.headroom;
  const share = (p) => (WEIGHTS[p.lab] ?? 0) * (p.remaining ?? 0);
  return share(b) - share(a);
}
export const rank = (pools) => [...pools].sort(compare);
