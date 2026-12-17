// Pure pacing: subscription windows -> per-lab pool state. No I/O, clock passed in.
export const LABS = ['claude', 'openai', 'google'];
export const DRIVERS = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
export const LAB_OF = { claudeAgent: 'claude', codex: 'openai', antigravity: 'google' };
export const isGoogleId = (id) => typeof id === 'string' && /^(gemini-|neon)/i.test(id);
// Weights only break near-ties and forecast status; they never enter headroom.
export const WEIGHTS = { claude: 0.58, openai: 0.21, google: 0.21 };

// Hub seats without a 5h window need the hub's verified weekly-only corroboration.
export const WEEKLY_ONLY = { claudeAgent: 'verified Claude weekly-only response', codex: 'verified Codex weekly-only response' };
const KINDS = ['session', 'weekly', 'monthly'];
const IDS = ['five_hour', 'seven_day', 'seven_day_fable', 'seven_day_opus', 'seven_day_other', 'primary', 'secondary',
  'gemini_weekly', 'gemini_5h', ...KINDS, 'other'];

const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
const percent = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
const plain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isScoped = (w) => String(w.id ?? '').startsWith('seven_day_');
const isFable = (w) => w.id === 'seven_day_fable' || /fable/i.test(w.label ?? '');
const isOpus = (w) => isScoped(w) && /opus/i.test(`${w.id} ${w.label ?? ''}`);

function windowId(w, kind) {
  const id = String(w.id ?? '');
  if (IDS.includes(id)) return id;
  if (!id.startsWith('seven_day_')) return kind;
  const text = `${id} ${w.label ?? ''}`;
  return /fable/i.test(text) ? 'seven_day_fable' : /opus/i.test(text) ? 'seven_day_opus' : 'seven_day_other';
}

// Fixed id and label tokens and typed metrics only, so that no upstream string is persisted or echoed.
export function normalizeWindow(w) {
  if (!plain(w)) return null;
  const kind = KINDS.includes(w.kind) ? w.kind : 'other';
  const id = windowId(w, kind);
  const reset = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : Number.NaN;
  return { id, kind, label: id, ...(typeof w.usedPercent === 'number' ? { usedPercent: w.usedPercent } : {}),
    ...(Number.isFinite(reset) ? { resetsAt: new Date(reset).toISOString() } : {}),
    ...(typeof w.windowDurationMins === 'number' ? { windowDurationMins: w.windowDurationMins } : {}) };
}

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
  if (!u || u.unavailable || !Array.isArray(u.windows) || !u.windows.every(plain)) return { unavailable: true };
  const weeklyRaw = u.windows.filter((w) => w?.kind === 'weekly' && !isScoped(w));
  const sessionRaw = u.windows.filter((w) => w?.kind === 'session');
  const weekly = weeklyRaw.map((w) => pace(w, now));
  const session = sessionRaw.map((w) => pace(w, now));
  if (weekly.length !== 1 || session.length > 1 || [...weekly, ...session].includes(null)) return { unavailable: true };
  const corroboration = WEEKLY_ONLY[account.driver];
  if (corroboration && !session.length && u.notApplicable?.session !== corroboration) return { unavailable: true };
  const applicable = [weekly[0], ...session];
  const opus = u.windows.filter(isOpus).map((w) => pace(w, now));
  // A malformed Opus window is no evidence, so that it never replaces cached exhaustion.
  if (opus.includes(null)) return { unavailable: true };
  const fableRaw = u.windows.find(isFable);
  const fable = fableRaw ? pace(fableRaw, now) : null;
  return {
    headroom: Math.min(...applicable.map((w) => w.headroom)),
    remaining: Math.min(...applicable.map((w) => w.remaining)),
    sessionRemaining: session[0]?.remaining ?? null,
    viable: applicable.every((w) => w.used < 99) && opus.every((w) => w.used < 100),
    timed: applicable.every((w) => w.timed),
    stale: account.stale === true,
    fable: fable && { used: fable.used, elapsed: fable.elapsed },
  };
}

export const usable = (account, now) => !paceAccount(account, now).unavailable;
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

// Inclusive point thresholds compare with a tolerance, so that float drift never moves an edge.
export const atLeast = (value, threshold) => value >= threshold - 1e-9;

const share = (p) => (WEIGHTS[p.lab] ?? 0) * (p.remaining ?? 0);
// Only pools within 3 points of the top headroom compete; one total order then decides, so that ranking stays transitive.
function leader(pools, prefer) {
  const top = Math.max(...pools.map((p) => p.headroom));
  return pools.filter((p) => atLeast(p.headroom, top - 3)).sort((a, b) => Number(b.lab === prefer) - Number(a.lab === prefer)
    || share(b) - share(a) || LABS.indexOf(a.lab) - LABS.indexOf(b.lab))[0];
}

/** Best first. @param {any[]} pools @param {string | null} [prefer] lab that wins inside the 3-point band */
export function rank(pools, prefer = null) {
  const left = [...pools];
  const out = [];
  while (left.length) out.push(...left.splice(left.indexOf(leader(left, prefer)), 1));
  return out;
}
