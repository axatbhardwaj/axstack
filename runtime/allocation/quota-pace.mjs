// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-pace.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Pure pacing: subscription windows -> per-lab pool state. No I/O, clock passed in.
import { seriesFields } from './quota-series.mjs';
import { instantOf } from './lib/instant.mjs';

export const LABS = ['claude', 'openai', 'google'];
export const DRIVERS = { claude: 'claudeAgent', openai: 'codex', google: 'antigravity' };
export const LAB_OF = { claudeAgent: 'claude', codex: 'openai', antigravity: 'google' };
export const isGoogleId = (id) => typeof id === 'string' && /^(gemini-|neon)/i.test(id);
// Weights only break near-ties and forecast status; they never enter quotaPressure.
export const WEIGHTS = { claude: 0.58, openai: 0.21, google: 0.21 };

// Freshness limits per driver: 90s for CLIProxyAPI hub seats, 390s for T3 native Antigravity cache.
export const FRESH_TTL = 90_000;
export const AGY_FRESH_TTL = 390_000;
export const STALE_TTL = 6 * 3600_000;
export const freshTtlFor = (driver) => (driver === 'antigravity' ? AGY_FRESH_TTL : FRESH_TTL);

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
const invalidReviewResets = new WeakSet();
const reviewDeadlines = new WeakMap();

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
  const normalized = { id, kind, label: id, ...(typeof w.usedPercent === 'number' ? { usedPercent: w.usedPercent } : {}),
    ...(Number.isFinite(reset) ? { resetsAt: new Date(reset).toISOString() } : {}),
    ...(typeof w.windowDurationMins === 'number' ? { windowDurationMins: w.windowDurationMins } : {}) };
  if (invalidReviewResets.has(w) || (w.resetsAt != null && !instantOf(w.resetsAt))) invalidReviewResets.add(normalized);
  return normalized;
}

// Remnant-guarded weekly pace: steady weekly burn is 100 / spanHours (= 1.00x) with a 0.10 * spanHours floor.
// An untimed window (missing, malformed, expired or out-of-span resetsAt) anchors at mid-week (remaining / 50).
function pace(w, now) {
  if (!percent(w?.usedPercent) || !(w.windowDurationMins > 0) || !Number.isFinite(w.windowDurationMins)) return null;
  const span = w.windowDurationMins * 60000;
  const spanHours = w.windowDurationMins / 60;
  const reset = typeof w.resetsAt === 'string' ? Date.parse(w.resetsAt) : Number.NaN;
  const timed = Number.isFinite(reset) && reset > now && reset - now <= span;
  const elapsed = timed ? Math.min(1, Math.max(0, 1 - (reset - now) / span)) : 0;
  const used = w.usedPercent;
  const remaining = 100 - used;
  const quotaPressure = timed
    ? (remaining / Math.max((reset - now) / 3_600_000, 0.1 * spanHours)) / (100 / spanHours)
    : remaining / 50;
  return { used, remaining, elapsed, timed, quotaPressure, reset, span };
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
  const opusOpen = opus.every((w) => w.used < 100);
  return {
    quotaPressure: weekly[0].quotaPressure,
    remaining: weekly[0].remaining,
    sessionRemaining: session[0]?.remaining ?? null,
    viable: applicable.every((w) => w.used < 99) && opusOpen,
    workViable: applicable.every((w) => w.used < 100) && opusOpen,
    timed: weekly[0].timed,
    weeklyResetAt: weekly[0].timed ? new Date(weekly[0].reset).toISOString() : null,
    weeklyStartMs: weekly[0].timed ? weekly[0].reset - weekly[0].span : null,
    expiredResetMs: weekly[0].reset <= now ? weekly[0].reset : null,
    stale: account.stale === true,
    fable: fable && { used: fable.used, elapsed: fable.elapsed },
  };
}

export const usable = (account, now) => !paceAccount(account, now).unavailable;
export const identity = (a) => `${a.driver}:${a.workspaceId ?? a.email ?? a.id}`;
export const BLOCK_RANK = { exhausted: 3, throttled: 2, reserve: 1 };

// Inclusive thresholds compare with a tolerance, so that float drift never moves an edge.
export const atLeast = (value, threshold) => value >= threshold - 1e-9;
export const leads = (challenger, reference, gap) => challenger - reference >= gap * Math.max(1, reference) - 1e-9;
export const inBand = (candidate, leader, band) => leader - candidate <= band * Math.max(1, leader) + 1e-9;

export function seatBlockRank(account, now) {
  const paced = paceAccount(account, now);
  if (paced.unavailable) return 0;
  if (!paced.viable) return BLOCK_RANK.exhausted;
  if (paced.sessionRemaining !== null && !atLeast(paced.sessionRemaining, 10)) return BLOCK_RANK.throttled;
  if (!atLeast(paced.remaining, 10)) return BLOCK_RANK.reserve;
  return 0;
}

const expiredReset = (w, now) => typeof w?.resetsAt === 'string' && Number.isFinite(Date.parse(w.resetsAt))
  && Date.parse(w.resetsAt) <= now;

// Fresh seat block rank, excluding any window whose explicit reset timestamp has already passed.
export function activeSeatBlockRank(account, now, exhaustedAt = 99) {
  const paced = paceAccount(account, now);
  if (paced.unavailable) return 0;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === 'weekly' && !isScoped(w));
  const session = windows.find((w) => w?.kind === 'session') ?? null;
  const opus = windows.filter(isOpus);
  const exhausted = (weekly.usedPercent >= exhaustedAt && !expiredReset(weekly, now))
    || (session && session.usedPercent >= exhaustedAt && !expiredReset(session, now))
    || opus.some((w) => w.usedPercent >= 100 && !expiredReset(w, now));
  if (exhausted) return BLOCK_RANK.exhausted;
  if (session && !atLeast(100 - session.usedPercent, 10) && !expiredReset(session, now)) return BLOCK_RANK.throttled;
  if (!atLeast(100 - weekly.usedPercent, 10) && !expiredReset(weekly, now)) return BLOCK_RANK.reserve;
  return 0;
}

/**
 * Unified Healthy Seat Basis per pool: deduplicate by identity (first wins) and admit only usable,
 * verified (`attempt.ok`), non-stale seats within the driver's fresh TTL.
 * @param {string} lab @param {any[]} accounts @param {{ now?: number, inventory?: Record<string, any> | null }} [opts]
 */
export function poolBasis(lab, accounts, { now = Date.now(), inventory = null } = {}) {
  const driver = DRIVERS[lab];
  const seen = new Set();
  let duplicates = 0;
  const unique = accounts.filter((a) => {
    const key = identity(a);
    if (seen.has(key)) { duplicates++; return false; }
    seen.add(key);
    return true;
  });
  const inventoryFailed = inventory?.[driver]?.ok === false;
  const ttl = freshTtlFor(driver);
  const healthy = [];
  const degraded = [];
  for (const account of unique) {
    const paced = paceAccount(account, now);
    const checkedAt = account?.usageLimits?.checkedAt;
    const checkedMs = typeof checkedAt === 'string' ? Date.parse(checkedAt) : Number.NaN;
    const age = now - checkedMs;
    const attemptOk = account.attempt?.ok === true;
    const fresh = Number.isFinite(checkedMs) && age >= 0 && age <= ttl;
    if (!paced.unavailable && !account.stale && attemptOk && !inventoryFailed && fresh) {
      healthy.push({ account, paced, checkedMs });
    } else {
      degraded.push({ account, checkedMs });
    }
  }
  const viable = healthy.filter((h) => h.paced.viable);
  const oldestCheckedAt = healthy.length
    ? new Date(Math.min(...healthy.map((h) => h.checkedMs))).toISOString()
    : null;
  const remaining = viable.length ? mean(viable.map((h) => h.paced.remaining)) : null;
  return { driver, unique, duplicates, healthy, viable, degraded, inventoryFailed, oldestCheckedAt, remaining };
}

// Require an explicit, finite, unexpired reset timestamp before preserving any historical block.
const unreset = (w, now) => typeof w?.resetsAt === 'string' && Number.isFinite(Date.parse(w.resetsAt)) && Date.parse(w.resetsAt) > now;

function toHistoricalEntry(account, now) {
  const checkedAt = account?.usageLimits?.checkedAt ?? account?.checkedAt;
  const checkedMs = typeof checkedAt === 'string' ? Date.parse(checkedAt) : Number.NaN;
  if (!Number.isFinite(checkedMs) || now - checkedMs < 0 || now - checkedMs > STALE_TTL) return null;
  const paced = paceAccount(account, checkedMs);
  if (paced.unavailable) return null;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === 'weekly' && !isScoped(w));
  const session = windows.find((w) => w?.kind === 'session') ?? null;
  const opus = windows.filter(isOpus);
  return { paced, weekly, session, opus, checkedMs };
}

const seatExhaustionUnexpired = (h, decisionNow) => (
  (h.weekly.usedPercent >= 99 && unreset(h.weekly, decisionNow))
  || (h.session && h.session.usedPercent >= 99 && unreset(h.session, decisionNow))
  || h.opus.some((w) => w.usedPercent >= 100 && unreset(w, decisionNow))
);

// Historical seat block rank requiring explicit unexpired reset timestamps (`resetsAt > decisionNow`).
export function historicalSeatBlockRank(account, now, decisionNow = now) {
  const h = toHistoricalEntry(account, now);
  if (!h) return 0;
  if (!h.paced.viable && seatExhaustionUnexpired(h, decisionNow)) return BLOCK_RANK.exhausted;
  if (h.session && !atLeast(h.paced.sessionRemaining, 10) && unreset(h.session, decisionNow)) return BLOCK_RANK.throttled;
  if (!atLeast(h.paced.remaining, 10) && unreset(h.weekly, decisionNow)) return BLOCK_RANK.reserve;
  return 0;
}

// Evaluate last-good readings on the exact cohort first, then preserve a block only while its reset is unexpired.
function historicalBlockState(degraded, now, cohort = undefined, decisionNow = now) {
  const usableHist = [];
  for (const { account } of degraded) {
    const entry = toHistoricalEntry(account, now);
    if (entry) usableHist.push(entry);
  }
  if (!usableHist.length) return { stale: false, state: null };

  const seatExhausted = (h) => seatExhaustionUnexpired(h, decisionNow);
  if (usableHist.length === degraded.length && usableHist.every((h) => !h.paced.viable && seatExhausted(h))) {
    return { stale: true, state: 'exhausted' };
  }

  let hist;
  if (cohort === null) {
    return { stale: true, state: null };
  }
  if (cohort !== undefined) {
    if (!Array.isArray(cohort) || !cohort.length) return { stale: true, state: null };
    hist = [];
    for (const account of cohort) {
      const entry = toHistoricalEntry(account, now);
      if (!entry) return { stale: true, state: null };
      hist.push(entry);
    }
  } else {
    const uniqueCheckedMs = new Set(usableHist.map((h) => h.checkedMs));
    if (uniqueCheckedMs.size !== 1) return { stale: true, state: null };
    hist = usableHist;
  }

  const histViable = hist.filter((h) => h.paced.viable);
  if (!histViable.length && hist.every(seatExhausted)) {
    return { stale: true, state: 'exhausted' };
  }
  const basis = histViable.length ? histViable : hist;
  const allSessions = basis.filter((h) => h.session);
  if (allSessions.length && !atLeast(mean(allSessions.map((h) => h.paced.sessionRemaining)), 10)
      && allSessions.every((h) => unreset(h.session, decisionNow))) {
    return { stale: true, state: 'throttled' };
  }
  if (!atLeast(mean(basis.map((h) => h.paced.remaining)), 10)
      && basis.every((h) => unreset(h.weekly, decisionNow))) {
    return { stale: true, state: 'reserve' };
  }
  return { stale: true, state: null };
}

function assignAverages(pool, viable, remaining) {
  pool.quotaPressure = mean(viable.map((h) => h.paced.quotaPressure));
  pool.remaining = remaining;
  const sessions = viable.filter((h) => h.paced.sessionRemaining !== null).map((h) => h.paced.sessionRemaining);
  pool.sessionRemaining = sessions.length ? mean(sessions) : null;
  pool.forecast = pool.weight * pool.remaining;
}

function pacePoolFromBasis(
  lab,
  basis,
  { now, decisionNow = now, holdUntil = null, cohort = undefined, readingClock = false, outlook },
) {
  const knownCount = basis.healthy.length;
  const viableCount = basis.viable.length;
  const degradedCount = basis.degraded.length;
  const held = typeof holdUntil === 'string' && Date.parse(holdUntil) > decisionNow;
  /** @type {any} */
  const pool = {
    lab,
    driver: basis.driver,
    weight: WEIGHTS[lab],
    knownAccounts: knownCount,
    viableAccounts: viableCount,
    degradedAccounts: degradedCount,
    partial: knownCount > 0 && degradedCount > 0,
    degraded: degradedCount > 0 || basis.inventoryFailed,
    duplicates: basis.duplicates,
    hold: held ? holdUntil : null,
    stale: false,
    quotaPressure: null,
    remaining: null,
    sessionRemaining: null,
    forecast: null,
    fable: null,
    ...(readingClock ? { oldestCheckedAt: basis.oldestCheckedAt } : {}),
  };
  if (viableCount) {
    assignAverages(pool, basis.viable, basis.remaining);
  }
  let historicalState = null;
  if (!knownCount && degradedCount) {
    const hist = historicalBlockState(basis.degraded, now, cohort, decisionNow);
    pool.stale = hist.stale;
    historicalState = hist.state;
  }
  if (held) {
    pool.state = 'exhausted';
  } else if (knownCount && !viableCount) {
    pool.state = 'exhausted';
  } else if (!knownCount && historicalState === 'exhausted') {
    pool.state = 'exhausted';
    pool.historicalBlock = true;
  } else if (knownCount && pool.sessionRemaining !== null && !atLeast(pool.sessionRemaining, 10)) {
    pool.state = 'throttled';
  } else if (!knownCount && historicalState === 'throttled') {
    pool.state = 'throttled';
    pool.historicalBlock = true;
  } else if (knownCount && !atLeast(pool.remaining, 10)) {
    pool.state = 'reserve';
  } else if (!knownCount && historicalState === 'reserve') {
    pool.state = 'reserve';
    pool.historicalBlock = true;
  } else if (!knownCount) {
    pool.state = 'unknown';
  } else if (!atLeast(pool.quotaPressure, 0.8)) {
    pool.state = 'behind';
  } else {
    pool.state = 'ok';
  }
  if (lab === 'claude') pool.fable = fableGate(basis.viable.map((h) => h.paced), pool);
  if (outlook) Object.assign(pool, seriesFields(pool, basis, outlook));
  return pool;
}

/** @param {string} lab @param {any[]} accounts @param {{ now?: number, decisionNow?: number, holdUntil?: string | null, inventory?: Record<string, any> | null, cohort?: any[] | null, readingClock?: boolean, outlook?: any }} [opts] */
export function pacePool(lab, accounts, { now = Date.now(), ...opts } = {}) {
  return pacePoolFromBasis(lab, poolBasis(lab, accounts, { now, inventory: opts.inventory }), { now, ...opts });
}

// A family reduction needs proof from every seat, including those omitted from the work averages.
function familyQuotaEvidence(basis, workPool, hasViableSeats, { now, decisionNow = now, workBlocked }) {
  if (now !== decisionNow || workPool.hold) return null;
  if (!basis.healthy.length || basis.degraded.length || basis.duplicates || basis.inventoryFailed) return null;

  const ids = new Set();
  const ttl = freshTtlFor(basis.driver);
  let validUntil = Date.parse(basis.oldestCheckedAt) + ttl;
  for (const { account, paced } of basis.healthy) {
    const { id, usageLimits } = account;
    const stableId = account.workspaceId ?? account.email ?? id;
    if (typeof id !== 'string' || !id.trim() || typeof stableId !== 'string' || !stableId.trim()
      || ids.has(id) || workBlocked?.has(id)) return null;
    ids.add(id);
    if (paced.sessionRemaining !== null && usageLimits.notApplicable?.session != null) return null;

    for (const window of usageLimits.windows) {
      if (!percent(window.usedPercent) || !Number.isFinite(window.windowDurationMins) || window.windowDurationMins <= 0) return null;
      const scoped = isScoped(window);
      const fable = isFable(window);
      if ((scoped && window.kind !== 'weekly') || (fable && !scoped)) return null;
      const familyWindow = !scoped && (window.kind === 'weekly' || window.kind === 'session');
      if (!familyWindow && (window.usedPercent === 100 || (fable && !fableAllowanceOpen(window.usedPercent)))) {
        return null;
      }
      if (window.resetsAt != null) {
        const reset = Date.parse(window.resetsAt);
        if (!Number.isFinite(reset)) return null;
        validUntil = Math.min(validUntil, reset);
      }
    }
  }
  if (validUntil <= now) return null;

  let remaining;
  let bindingWindow;
  if (hasViableSeats) {
    const sessionBinds = (workPool.sessionRemaining ?? Infinity) < workPool.remaining;
    remaining = sessionBinds ? workPool.sessionRemaining : workPool.remaining;
    bindingWindow = sessionBinds ? 'session' : 'weekly';
  } else {
    if (!basis.healthy.every(({ paced }) => paced.remaining === 0 || paced.sessionRemaining === 0)) return null;
    remaining = 0;
    if (basis.healthy.every(({ paced }) => paced.remaining === 0)) bindingWindow = 'weekly';
    else if (basis.healthy.every(({ paced }) => paced.sessionRemaining === 0)) bindingWindow = 'session';
    else bindingWindow = 'mixed';
  }
  return { remaining, bindingWindow, oldestCheckedAt: basis.oldestCheckedAt, validUntil: new Date(validUntil).toISOString() };
}

// Ordinary reviewers use general and Opus windows. Only a genuine future reset limits assignment.
export function reviewDeadlineForBasis({ driver, healthy, oldestCheckedAt }, now) {
  let deadline = Date.parse(oldestCheckedAt) + freshTtlFor(driver);
  for (const { account } of healthy) {
    for (const window of account.usageLimits.windows) {
      if (window.kind !== 'session' && (window.kind !== 'weekly' || (isScoped(window) && !isOpus(window)))) continue;
      if (invalidReviewResets.has(window) || (window.resetsAt != null && !instantOf(window.resetsAt))) return NaN;
      const reset = Date.parse(window.resetsAt);
      if (reset > now) deadline = Math.min(deadline, reset);
    }
  }
  return deadline;
}

export const pooledReviewDeadline = pool => reviewDeadlines.get(pool) ?? NaN;
export const carryReviewDeadline = (pool, from) => reviewDeadlines.set(pool, pooledReviewDeadline(from));

/** Apply both policies to the same verified readings and preserve historical and manual holds. */
export function pacePoolViews(lab, accounts, { now = Date.now(), ...opts } = {}) {
  const basis = poolBasis(lab, accounts, { now, inventory: opts.inventory });
  const pool = pacePoolFromBasis(lab, basis, { now, ...opts });
  const same = { pool, workPool: pool };
  if (!pool.knownAccounts || pool.hold) return { ...same, familyEvidence: null };

  const viable = basis.healthy.filter(({ account, paced }) => paced.workViable && !opts.workBlocked?.has(account.id));
  if (!viable.length) return { ...same, familyEvidence: familyQuotaEvidence(basis, pool, false, { now, ...opts }) };
  const workPool = { ...pool };
  const membershipChanged = viable.length !== pool.viableAccounts;
  if (membershipChanged) {
    workPool.viableAccounts = viable.length;
    assignAverages(workPool, viable, mean(viable.map(({ paced }) => paced.remaining)));
    if (opts.outlook) Object.assign(workPool, seriesFields(workPool, { ...basis, viable }, opts.outlook));
  }
  // Compare the family averages, since subscriptions can be tight in different windows.
  const tightest = Math.min(workPool.remaining, workPool.sessionRemaining ?? Infinity);
  if (!atLeast(tightest, 5)) workPool.state = 'emergency';
  else if (atLeast(10, tightest)) workPool.state = 'reserve';
  else workPool.state = atLeast(workPool.quotaPressure, 0.8) ? 'ok' : 'behind';
  if (lab === 'claude' && (membershipChanged || workPool.state !== pool.state)) {
    const gate = fableGate(viable.map(({ paced }) => paced), workPool);
    // Keep an allowance veto across membership changes. Use the work tier for the family quota gate.
    workPool.fable = { ...gate, autoOk: gate.autoOk && pool.fable.autoOk,
      councilOk: gate.councilOk && fableAllowanceOpen(pool.fable.used) };
  }
  const views = membershipChanged || workPool.state !== pool.state ? { pool, workPool } : same;
  reviewDeadlines.set(views.workPool, reviewDeadlineForBasis(basis, now));
  return { ...views, familyEvidence: familyQuotaEvidence(basis, views.workPool, true, { now, ...opts }) };
}

function fableAllowanceOpen(used) {
  return used === null || used < 95;
}

// Fable usage is a percentage of Fable's own cap; 80% of it is 40% of the whole week.
export function fableGate(viable, pool) {
  const windows = viable.map((r) => r.fable).filter(Boolean);
  const used = windows.length ? mean(windows.map((w) => w.used)) : null;
  const elapsed = windows.length ? mean(windows.map((w) => w.elapsed)) : 0;
  const councilOpen = !['exhausted', 'throttled', 'emergency'].includes(pool.state);
  const autoOpen = councilOpen && pool.state !== 'reserve';
  return { used, elapsed,
    autoOk: used !== null && used < Math.min(80, 100 * elapsed + 20) && atLeast(pool.remaining ?? 0, 20) && autoOpen,
    councilOk: fableAllowanceOpen(used) && councilOpen };
}

/** @param {any[]} accounts @param {{ now?: number, decisionNow?: number, holds?: Record<string, string>, inventory?: Record<string, any> | null, cohorts?: Record<string, any[] | null>, readingClock?: boolean, outlook?: any }} [opts] */
export function pacePools(
  accounts,
  { now = Date.now(), decisionNow = now, holds = {}, inventory = null, cohorts = undefined, readingClock = false, outlook } = {},
) {
  return Object.fromEntries(LABS.map((lab) => [lab,
    pacePool(lab, accounts.filter((a) => a.driver === DRIVERS[lab]), {
      now,
      decisionNow,
      holdUntil: holds[lab] ?? null,
      inventory,
      cohort: cohorts ? (cohorts[DRIVERS[lab]] ?? null) : undefined,
      readingClock,
      outlook,
    })]));
}

const share = (p) => (WEIGHTS[p.lab] ?? 0) * (p.remaining ?? 0);
// Measured pools always beat unknown pools. Within the 0.06x scaled band, one total order decides so ranking stays transitive.
function leader(pools, prefer) {
  const measured = pools.filter((p) => Number.isFinite(p?.quotaPressure));
  if (!measured.length) {
    return [...pools].sort((a, b) => Number(b.lab === prefer) - Number(a.lab === prefer)
      || LABS.indexOf(a.lab) - LABS.indexOf(b.lab))[0];
  }
  const top = Math.max(...measured.map((p) => p.quotaPressure));
  return measured.filter((p) => inBand(p.quotaPressure, top, 0.06))
    .sort((a, b) => Number(b.lab === prefer) - Number(a.lab === prefer)
      || share(b) - share(a) || LABS.indexOf(a.lab) - LABS.indexOf(b.lab))[0];
}

/** Best first. @param {any[]} pools @param {string | null} [prefer] lab that wins inside the 0.06x scaled band */
export function rank(pools, prefer = null) {
  const left = [...pools];
  const out = [];
  while (left.length) out.push(...left.splice(left.indexOf(leader(left, prefer)), 1));
  return out;
}
