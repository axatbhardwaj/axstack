// binding.mjs
import { readFile } from "node:fs/promises";
import * as nodePath3 from "node:path";

// agy-usage.js
import * as fs from "node:fs";
import * as nodePath from "node:path";

// quota-pace.js
var LABS = ["claude", "openai", "google"];
var DRIVERS = { claude: "claudeAgent", openai: "codex", google: "antigravity" };
var LAB_OF = { claudeAgent: "claude", codex: "openai", antigravity: "google" };
var WEIGHTS = { claude: 0.58, openai: 0.21, google: 0.21 };
var FRESH_TTL = 9e4;
var AGY_FRESH_TTL = 39e4;
var STALE_TTL = 6 * 36e5;
var freshTtlFor = (driver) => driver === "antigravity" ? AGY_FRESH_TTL : FRESH_TTL;
var WEEKLY_ONLY = { claudeAgent: "verified Claude weekly-only response", codex: "verified Codex weekly-only response" };
var KINDS = ["session", "weekly", "monthly"];
var IDS = [
  "five_hour",
  "seven_day",
  "seven_day_fable",
  "seven_day_opus",
  "seven_day_other",
  "primary",
  "secondary",
  "gemini_weekly",
  "gemini_5h",
  ...KINDS,
  "other"
];
var mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
var percent = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
var plain = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var isScoped = (w) => String(w.id ?? "").startsWith("seven_day_");
var isFable = (w) => w.id === "seven_day_fable" || /fable/i.test(w.label ?? "");
var isOpus = (w) => isScoped(w) && /opus/i.test(`${w.id} ${w.label ?? ""}`);
function windowId(w, kind) {
  const id = String(w.id ?? "");
  if (IDS.includes(id)) return id;
  if (!id.startsWith("seven_day_")) return kind;
  const text = `${id} ${w.label ?? ""}`;
  return /fable/i.test(text) ? "seven_day_fable" : /opus/i.test(text) ? "seven_day_opus" : "seven_day_other";
}
function normalizeWindow(w) {
  if (!plain(w)) return null;
  const kind = KINDS.includes(w.kind) ? w.kind : "other";
  const id = windowId(w, kind);
  const reset = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : Number.NaN;
  return {
    id,
    kind,
    label: id,
    ...typeof w.usedPercent === "number" ? { usedPercent: w.usedPercent } : {},
    ...Number.isFinite(reset) ? { resetsAt: new Date(reset).toISOString() } : {},
    ...typeof w.windowDurationMins === "number" ? { windowDurationMins: w.windowDurationMins } : {}
  };
}
function pace(w, now) {
  if (!percent(w?.usedPercent) || !(w.windowDurationMins > 0) || !Number.isFinite(w.windowDurationMins)) return null;
  const span = w.windowDurationMins * 6e4;
  const spanHours = w.windowDurationMins / 60;
  const reset = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : Number.NaN;
  const timed = Number.isFinite(reset) && reset > now && reset - now <= span;
  const elapsed = timed ? Math.min(1, Math.max(0, 1 - (reset - now) / span)) : 0;
  const used = w.usedPercent;
  const remaining = 100 - used;
  const quotaPressure = timed ? remaining / Math.max((reset - now) / 36e5, 0.1 * spanHours) / (100 / spanHours) : remaining / 50;
  return { used, remaining, elapsed, timed, quotaPressure };
}
function paceAccount(account, now) {
  const u = account?.usageLimits;
  if (!u || u.unavailable || !Array.isArray(u.windows) || !u.windows.every(plain)) return { unavailable: true };
  const weeklyRaw = u.windows.filter((w) => w?.kind === "weekly" && !isScoped(w));
  const sessionRaw = u.windows.filter((w) => w?.kind === "session");
  const weekly = weeklyRaw.map((w) => pace(w, now));
  const session = sessionRaw.map((w) => pace(w, now));
  if (weekly.length !== 1 || session.length > 1 || [...weekly, ...session].includes(null)) return { unavailable: true };
  const corroboration = WEEKLY_ONLY[account.driver];
  if (corroboration && !session.length && u.notApplicable?.session !== corroboration) return { unavailable: true };
  const applicable = [weekly[0], ...session];
  const opus = u.windows.filter(isOpus).map((w) => pace(w, now));
  if (opus.includes(null)) return { unavailable: true };
  const fableRaw = u.windows.find(isFable);
  const fable = fableRaw ? pace(fableRaw, now) : null;
  return {
    quotaPressure: weekly[0].quotaPressure,
    remaining: weekly[0].remaining,
    sessionRemaining: session[0]?.remaining ?? null,
    viable: applicable.every((w) => w.used < 99) && opus.every((w) => w.used < 100),
    timed: weekly[0].timed,
    stale: account.stale === true,
    fable: fable && { used: fable.used, elapsed: fable.elapsed }
  };
}
var usable = (account, now) => !paceAccount(account, now).unavailable;
var identity = (a) => `${a.driver}:${a.workspaceId ?? a.email ?? a.id}`;
var BLOCK_RANK = { exhausted: 3, throttled: 2, reserve: 1 };
var atLeast = (value, threshold) => value >= threshold - 1e-9;
var expiredReset = (w, now) => typeof w?.resetsAt === "string" && Number.isFinite(Date.parse(w.resetsAt)) && Date.parse(w.resetsAt) <= now;
function activeSeatBlockRank(account, now) {
  const paced = paceAccount(account, now);
  if (paced.unavailable) return 0;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === "weekly" && !isScoped(w));
  const session = windows.find((w) => w?.kind === "session") ?? null;
  const opus = windows.filter(isOpus);
  const exhausted = weekly.usedPercent >= 99 && !expiredReset(weekly, now) || session && session.usedPercent >= 99 && !expiredReset(session, now) || opus.some((w) => w.usedPercent >= 100 && !expiredReset(w, now));
  if (exhausted) return BLOCK_RANK.exhausted;
  if (session && !atLeast(100 - session.usedPercent, 10) && !expiredReset(session, now)) return BLOCK_RANK.throttled;
  if (!atLeast(100 - weekly.usedPercent, 10) && !expiredReset(weekly, now)) return BLOCK_RANK.reserve;
  return 0;
}
function poolBasis(lab, accounts, { now = Date.now(), inventory = null } = {}) {
  const driver = DRIVERS[lab];
  const seen = /* @__PURE__ */ new Set();
  let duplicates = 0;
  const unique = accounts.filter((a) => {
    const key = identity(a);
    if (seen.has(key)) {
      duplicates++;
      return false;
    }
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
    const checkedMs = typeof checkedAt === "string" ? Date.parse(checkedAt) : Number.NaN;
    const age2 = now - checkedMs;
    const attemptOk = account.attempt?.ok === true;
    const fresh = Number.isFinite(checkedMs) && age2 >= 0 && age2 <= ttl;
    if (!paced.unavailable && !account.stale && attemptOk && !inventoryFailed && fresh) {
      healthy.push({ account, paced, checkedMs });
    } else {
      degraded.push({ account, checkedMs });
    }
  }
  const viable = healthy.filter((h) => h.paced.viable);
  const oldestCheckedAt = healthy.length ? new Date(Math.min(...healthy.map((h) => h.checkedMs))).toISOString() : null;
  return { driver, unique, duplicates, healthy, viable, degraded, inventoryFailed, oldestCheckedAt };
}
var unreset = (w, now) => typeof w?.resetsAt === "string" && Number.isFinite(Date.parse(w.resetsAt)) && Date.parse(w.resetsAt) > now;
function toHistoricalEntry(account, now) {
  const checkedAt = account?.usageLimits?.checkedAt ?? account?.checkedAt;
  const checkedMs = typeof checkedAt === "string" ? Date.parse(checkedAt) : Number.NaN;
  if (!Number.isFinite(checkedMs) || now - checkedMs < 0 || now - checkedMs > STALE_TTL) return null;
  const paced = paceAccount(account, checkedMs);
  if (paced.unavailable) return null;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === "weekly" && !isScoped(w));
  const session = windows.find((w) => w?.kind === "session") ?? null;
  const opus = windows.filter(isOpus);
  return { paced, weekly, session, opus, checkedMs };
}
var seatExhaustionUnexpired = (h, decisionNow) => h.weekly.usedPercent >= 99 && unreset(h.weekly, decisionNow) || h.session && h.session.usedPercent >= 99 && unreset(h.session, decisionNow) || h.opus.some((w) => w.usedPercent >= 100 && unreset(w, decisionNow));
function historicalSeatBlockRank(account, now, decisionNow = now) {
  const h = toHistoricalEntry(account, now);
  if (!h) return 0;
  if (!h.paced.viable && seatExhaustionUnexpired(h, decisionNow)) return BLOCK_RANK.exhausted;
  if (h.session && !atLeast(h.paced.sessionRemaining, 10) && unreset(h.session, decisionNow)) return BLOCK_RANK.throttled;
  if (!atLeast(h.paced.remaining, 10) && unreset(h.weekly, decisionNow)) return BLOCK_RANK.reserve;
  return 0;
}
function historicalBlockState(degraded, now, cohort = void 0, decisionNow = now) {
  const usableHist = [];
  for (const { account } of degraded) {
    const entry = toHistoricalEntry(account, now);
    if (entry) usableHist.push(entry);
  }
  if (!usableHist.length) return { stale: false, state: null };
  const seatExhausted = (h) => seatExhaustionUnexpired(h, decisionNow);
  if (usableHist.length === degraded.length && usableHist.every((h) => !h.paced.viable && seatExhausted(h))) {
    return { stale: true, state: "exhausted" };
  }
  let hist;
  if (cohort === null) {
    return { stale: true, state: null };
  }
  if (cohort !== void 0) {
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
    return { stale: true, state: "exhausted" };
  }
  const basis = histViable.length ? histViable : hist;
  const allSessions = basis.filter((h) => h.session);
  if (allSessions.length && !atLeast(mean(allSessions.map((h) => h.paced.sessionRemaining)), 10) && allSessions.every((h) => unreset(h.session, decisionNow))) {
    return { stale: true, state: "throttled" };
  }
  if (!atLeast(mean(basis.map((h) => h.paced.remaining)), 10) && basis.every((h) => unreset(h.weekly, decisionNow))) {
    return { stale: true, state: "reserve" };
  }
  return { stale: true, state: null };
}
function pacePool(lab, accounts, { now = Date.now(), decisionNow = now, holdUntil = null, inventory = null, cohort = void 0, readingClock = false } = {}) {
  const basis = poolBasis(lab, accounts, { now, inventory });
  const knownCount = basis.healthy.length;
  const viableCount = basis.viable.length;
  const degradedCount = basis.degraded.length;
  const held = typeof holdUntil === "string" && Date.parse(holdUntil) > decisionNow;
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
    ...readingClock ? { oldestCheckedAt: basis.oldestCheckedAt } : {}
  };
  if (viableCount) {
    pool.quotaPressure = mean(basis.viable.map((h) => h.paced.quotaPressure));
    pool.remaining = mean(basis.viable.map((h) => h.paced.remaining));
    const sessions = basis.viable.filter((h) => h.paced.sessionRemaining !== null).map((h) => h.paced.sessionRemaining);
    pool.sessionRemaining = sessions.length ? mean(sessions) : null;
    pool.forecast = pool.weight * pool.remaining;
  }
  let historicalState = null;
  if (!knownCount && degradedCount) {
    const hist = historicalBlockState(basis.degraded, now, cohort, decisionNow);
    pool.stale = hist.stale;
    historicalState = hist.state;
  }
  if (held) {
    pool.state = "exhausted";
  } else if (knownCount && !viableCount) {
    pool.state = "exhausted";
  } else if (!knownCount && historicalState === "exhausted") {
    pool.state = "exhausted";
    pool.historicalBlock = true;
  } else if (knownCount && pool.sessionRemaining !== null && !atLeast(pool.sessionRemaining, 10)) {
    pool.state = "throttled";
  } else if (!knownCount && historicalState === "throttled") {
    pool.state = "throttled";
    pool.historicalBlock = true;
  } else if (knownCount && !atLeast(pool.remaining, 10)) {
    pool.state = "reserve";
  } else if (!knownCount && historicalState === "reserve") {
    pool.state = "reserve";
    pool.historicalBlock = true;
  } else if (!knownCount) {
    pool.state = "unknown";
  } else if (!atLeast(pool.quotaPressure, 0.8)) {
    pool.state = "behind";
  } else {
    pool.state = "ok";
  }
  if (lab === "claude") pool.fable = fableGate(basis.viable.map((h) => h.paced), pool);
  return pool;
}
function fableGate(viable, pool) {
  const windows = viable.map((r) => r.fable).filter(Boolean);
  const used = windows.length ? mean(windows.map((w) => w.used)) : null;
  const elapsed = windows.length ? mean(windows.map((w) => w.elapsed)) : 0;
  const open = pool.state !== "exhausted" && pool.state !== "throttled";
  return {
    used,
    elapsed,
    autoOk: used !== null && used < Math.min(80, 100 * elapsed + 20) && atLeast(pool.remaining ?? 0, 20) && open,
    councilOk: (used === null || used < 95) && open
  };
}
function pacePools(accounts, { now = Date.now(), decisionNow = now, holds = {}, inventory = null, cohorts = void 0, readingClock = false } = {}) {
  return Object.fromEntries(LABS.map((lab) => [
    lab,
    pacePool(lab, accounts.filter((a) => a.driver === DRIVERS[lab]), {
      now,
      decisionNow,
      holdUntil: holds[lab] ?? null,
      inventory,
      cohort: cohorts ? cohorts[DRIVERS[lab]] ?? null : void 0,
      readingClock
    })
  ]));
}

// agy-usage.js
var INSTANCE_ID = /^[a-zA-Z0-9_-]+$/;
var UNAVAILABLE = Object.freeze({ accounts: [], error: "antigravity usage unavailable" });
var plain2 = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var percent2 = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
var canonicalIso = (v) => {
  if (typeof v !== "string") return Number.NaN;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v ? ms : Number.NaN;
};
function verifyRegularFile(filePath) {
  const raw = nodePath.isAbsolute(filePath) ? filePath : `${process.cwd()}/${filePath}`;
  for (const candidate2 of [raw, nodePath.resolve(raw)]) {
    const parts = candidate2.split("/").filter(Boolean);
    let at = "";
    for (let i = 0; i < parts.length; i++) {
      at += `/${parts[i]}`;
      const info = fs.lstatSync(at);
      if (i < parts.length - 1 ? !info.isDirectory() : !info.isFile()) return null;
    }
  }
  return nodePath.resolve(raw);
}
function readPublishedAntigravity(t3BaseDir, instanceId, now = Date.now()) {
  try {
    if (typeof t3BaseDir !== "string" || !t3BaseDir || typeof instanceId !== "string" || !INSTANCE_ID.test(instanceId) || !Number.isFinite(now)) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const target = verifyRegularFile(`${t3BaseDir}/caches/${instanceId}.json`);
    if (!target) return { ...UNAVAILABLE, accounts: [] };
    const data = JSON.parse(fs.readFileSync(target, "utf8"));
    if (!plain2(data)) return { ...UNAVAILABLE, accounts: [] };
    if (data.driver !== void 0 && data.driver !== "antigravity") return { ...UNAVAILABLE, accounts: [] };
    if (data.instanceId !== void 0 && data.instanceId !== instanceId) return { ...UNAVAILABLE, accounts: [] };
    const u = data.usageLimits;
    if (!plain2(u) || u.unavailable || !Array.isArray(u.windows) || !u.windows.every(plain2)) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const checkedMs = canonicalIso(u.checkedAt);
    const age2 = now - checkedMs;
    if (!Number.isFinite(checkedMs) || age2 < 0 || age2 > AGY_FRESH_TTL) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const kept = u.windows.filter((w) => !(typeof w.id === "string" && w.id.startsWith("3p-")));
    const weeklyIds = ["gemini-weekly", "gemini_weekly"];
    const sessionIds = ["gemini-5h", "gemini_5h"];
    if (kept.some((w) => weeklyIds.includes(w.id) && w.kind !== "weekly" || sessionIds.includes(w.id) && w.kind !== "session")) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const weeklies = kept.filter((w) => w.kind === "weekly" && weeklyIds.includes(w.id));
    const sessions = kept.filter((w) => w.kind === "session" && sessionIds.includes(w.id));
    if (weeklies.length !== 1 || sessions.length > 1) return { ...UNAVAILABLE, accounts: [] };
    const [weekly] = weeklies;
    if (weekly.windowDurationMins !== 10080 || !percent2(weekly.usedPercent)) return { ...UNAVAILABLE, accounts: [] };
    const readings = [normalizeWindow({ ...weekly, id: "gemini_weekly", kind: "weekly", windowDurationMins: 10080 })];
    if (sessions.length === 1) {
      const [session] = sessions;
      if (session.windowDurationMins !== 300 || !percent2(session.usedPercent)) return { ...UNAVAILABLE, accounts: [] };
      readings.push(normalizeWindow({ ...session, id: "gemini_5h", kind: "session", windowDurationMins: 300 }));
    }
    return {
      accounts: [{
        id: instanceId,
        driver: "antigravity",
        attempt: { at: new Date(now).toISOString(), ok: true },
        usageLimits: { checkedAt: u.checkedAt, windows: readings }
      }]
    };
  } catch {
    return { ...UNAVAILABLE, accounts: [] };
  }
}

// quota-cache.js
import * as fs2 from "node:fs";
import * as nodePath2 from "node:path";
var MAX_FUTURE_SKEW_MS = 5 * 6e4;
var ALL_DRIVERS = Object.values(DRIVERS);
var HUB_DRIVERS = ["claudeAgent", "codex"];
var iso = (ms) => new Date(ms).toISOString();
var empty = () => ({ version: 1, fetchedAt: null, accounts: {}, inventory: {}, holds: {} });
var plainObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var canonical = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && iso(Date.parse(v)) === v;
function sanitizeHistoryOnRead(raw) {
  if (!plainObj(raw)) return void 0;
  const out = {};
  for (const d of HUB_DRIVERS) {
    const h = raw[d];
    if (!plainObj(h)) continue;
    const next = {};
    if (canonical(h.listedAt)) next.listedAt = h.listedAt;
    if (canonical(h.measuredAt)) next.measuredAt = h.measuredAt;
    for (const field of ["goodAt", "absentAt"]) {
      if (!plainObj(h[field])) continue;
      const map = {};
      for (const [k, v] of Object.entries(h[field])) {
        if (typeof k === "string" && k && canonical(v)) map[k] = v;
      }
      if (Object.keys(map).length) next[field] = map;
    }
    if (Object.keys(next).length) out[d] = next;
  }
  return Object.keys(out).length ? out : void 0;
}
function defaultCachePath(env = process.env) {
  return `${env.XDG_CACHE_HOME ?? `${env.HOME}/.cache`}/axstack/quota.json`;
}
function refuseLink(path) {
  try {
    if (fs2.lstatSync(path).isSymbolicLink()) throw Error(`quota cache symlink refused: ${path}`);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
function refuseLinks(path) {
  const raw = nodePath2.isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  for (const full of [raw, nodePath2.resolve(path)]) {
    let at = "";
    for (const part of full.split("/").filter(Boolean)) {
      at = `${at}/${part}`;
      refuseLink(at);
    }
  }
}
function readCacheState(path) {
  refuseLinks(path);
  let raw;
  try {
    raw = fs2.readFileSync(path, "utf8");
  } catch (error) {
    return {
      ok: false,
      missing: error?.code === "ENOENT",
      ioError: error?.code !== "ENOENT",
      error: error?.message || "quota cache unreadable",
      cache: empty()
    };
  }
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return { ok: false, missing: false, ioError: false, error: "quota cache invalid", cache: empty() };
  }
  if (!plainObj(data) || data.version !== 1) {
    return { ok: false, missing: false, ioError: false, error: "quota cache invalid", cache: empty() };
  }
  const hasValidHolds = plainObj(data.holds);
  const hasValidAccounts = plainObj(data.accounts);
  const hasValidRebalance = plainObj(data.rebalance);
  if (!hasValidHolds || !hasValidAccounts) {
    const recovered = empty();
    if (hasValidHolds) recovered.holds = data.holds;
    if (hasValidRebalance) recovered.rebalance = data.rebalance;
    return { ok: false, missing: false, ioError: false, error: "quota cache invalid", cache: recovered };
  }
  if (!hasValidRebalance) delete data.rebalance;
  if (data.cohorts !== void 0 && !plainObj(data.cohorts)) {
    delete data.cohorts;
  }
  if (data.history !== void 0) {
    const cleanHistory = sanitizeHistoryOnRead(data.history);
    if (cleanHistory) data.history = cleanHistory;
    else delete data.history;
  }
  if (!plainObj(data.inventory)) data.inventory = {};
  return { ok: true, missing: false, ioError: false, error: null, cache: { ...empty(), ...data } };
}
var age = (entry, now) => now - Date.parse(entry?.checkedAt);
var within = (entry, now) => age(entry, now) >= 0 && age(entry, now) <= STALE_TTL;
var validAt = (ts, now) => canonical(ts) && now - Date.parse(ts) >= 0 && now - Date.parse(ts) <= STALE_TTL;
var validStamp = (record, now) => record !== null && typeof record === "object" && !Array.isArray(record) && typeof record.ok === "boolean" && validAt(record.at, now);
var validPersistedAt = (ts, now) => canonical(ts) && now - Date.parse(ts) <= STALE_TTL && Date.parse(ts) - now <= MAX_FUTURE_SKEW_MS;
var persistedStamp = (record, now) => record !== null && typeof record === "object" && !Array.isArray(record) && typeof record.ok === "boolean" && validPersistedAt(record.at, now);
var restorableWithWindows = (e, now) => canonical(e?.checkedAt) && e.checkedAt === e.usageLimits?.checkedAt && within(e, now);
var persistedWithWindows = (e, now) => canonical(e?.checkedAt) && e.checkedAt === e.usageLimits?.checkedAt && validPersistedAt(e.checkedAt, now);
var isVerifiedPersisted = (cache, entry, now) => Boolean(
  entry && persistedWithWindows(entry, now) && (entry.verified === true || persistedStamp(entry.attempt, now) && entry.attempt.ok === true && persistedStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true)
);
var isPersistedHealthy = (cache, entry, now) => {
  if (!entry || !persistedWithWindows(entry, now)) return false;
  const healthyNow = within(entry, now) && age(entry, now) <= freshTtlFor(entry.driver) && validStamp(entry.attempt, now) && entry.attempt.ok === true && validStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true;
  if (healthyNow) return true;
  const checkedMs = Date.parse(entry.checkedAt);
  return checkedMs > now && persistedStamp(entry.attempt, now) && entry.attempt.ok === true && persistedStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true;
};
function persistedBlockRank(cache, entry, now) {
  if (!entry || !persistedWithWindows(entry, now)) return 0;
  if (isPersistedHealthy(cache, entry, now)) return activeSeatBlockRank(entry, now);
  return historicalSeatBlockRank(entry, Math.max(now, Date.parse(entry.checkedAt)), now);
}
function windowBlock(w, at, nonExhaustedRank, requireReset) {
  if (!w || typeof w.usedPercent !== "number") return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  const resetMs = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : Number.NaN;
  const hasReset = Number.isFinite(resetMs);
  if (hasReset ? resetMs <= at : requireReset) return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  const rank2 = w.usedPercent >= 99 ? BLOCK_RANK.exhausted : !atLeast(100 - w.usedPercent, 10) ? nonExhaustedRank : 0;
  if (!rank2) return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  return { rank: rank2, resetsAt: hasReset ? resetMs : Number.NEGATIVE_INFINITY };
}
function windowBlocks(account, at, requireReset = false) {
  const none = {
    weekly: { rank: 0, resetsAt: Number.NEGATIVE_INFINITY },
    session: { rank: 0, resetsAt: Number.NEGATIVE_INFINITY }
  };
  if (!account || paceAccount(account, at).unavailable) return none;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === "weekly" && !String(w.id ?? "").startsWith("seven_day_"));
  const session = windows.find((w) => w?.kind === "session") ?? null;
  return {
    weekly: windowBlock(weekly, at, BLOCK_RANK.reserve, requireReset),
    session: windowBlock(session, at, BLOCK_RANK.throttled, requireReset)
  };
}
function hasUncoveredBlock(prev, entry, at, prevRequireReset = false) {
  const p = windowBlocks(prev, at, prevRequireReset);
  const e = windowBlocks(entry, at, false);
  const uncovered = (pb, eb) => pb.rank > 0 && !(eb.rank >= pb.rank && eb.resetsAt >= pb.resetsAt);
  return uncovered(p.weekly, e.weekly) || uncovered(p.session, e.session);
}
var withVerified = (cache, entry, now) => entry.verified !== true && isVerifiedPersisted(cache, entry, now) ? { ...entry, verified: true } : entry;
function shrinkBlockedCohort(prevCohort, prevAccounts, nextAccounts, driver, now) {
  if (!cohortMembersIntact(prevCohort, prevAccounts, driver, now, persistedWithWindows)) return null;
  if (!prevCohort.members.every(({ key }) => {
    const prevEntry = prevAccounts[key];
    return historicalSeatBlockRank(prevEntry, Math.max(now, Date.parse(prevEntry.checkedAt)), now) > 0;
  })) return null;
  const remaining = prevCohort.members.filter(({ key, checkedAt }) => {
    if (!Object.hasOwn(nextAccounts, key)) return false;
    const entry = nextAccounts[key];
    return Boolean(entry && entry.driver === driver && persistedWithWindows(entry, now) && entry.checkedAt === checkedAt);
  });
  return remaining.length ? { at: prevCohort.at, members: remaining } : null;
}
var hasFailedAttempt = (e, now) => ALL_DRIVERS.includes(e?.driver) && validStamp(e?.attempt, now) && e.attempt.ok === false;
var hasPersistedFailedAttempt = (e, now) => ALL_DRIVERS.includes(e?.driver) && persistedStamp(e?.attempt, now) && e.attempt.ok === false;
var demoteFailed = (e) => ({ driver: e.driver, attempt: { at: e.attempt.at, ok: false } });
function validCohortEntry(c, now, checkTime) {
  if (!c || typeof c !== "object" || Array.isArray(c)) return false;
  if (!checkTime(c.at, now) || !Array.isArray(c.members) || !c.members.length) return false;
  const seen = /* @__PURE__ */ new Set();
  for (const m of c.members) {
    if (!m || typeof m !== "object" || Array.isArray(m)) return false;
    if (typeof m.key !== "string" || !m.key || seen.has(m.key)) return false;
    if (!checkTime(m.checkedAt, now)) return false;
    seen.add(m.key);
  }
  return true;
}
function cohortMembersIntact(cohort, accounts, driver, now, checkEntry) {
  if (!cohort || !accounts) return false;
  return cohort.members.every(({ key, checkedAt }) => {
    if (!Object.hasOwn(accounts, key)) return false;
    const entry = accounts[key];
    return Boolean(entry && entry.driver === driver && checkEntry(entry, now) && entry.checkedAt === checkedAt);
  });
}
function legacyCohort(cache, driver, now, isValid = restorableWithWindows) {
  if (!cache || cache.cohorts !== void 0) return null;
  const entries = Object.entries(cache.accounts ?? {}).filter(([, e]) => e?.driver === driver && isValid(e, now));
  if (!entries.length) return null;
  if (new Set(entries.map(([, e]) => e.checkedAt)).size !== 1) return null;
  return {
    at: entries[0][1].checkedAt,
    members: entries.map(([key, e]) => ({ key, checkedAt: e.checkedAt }))
  };
}
function mergeInventory(target, driver, candidate2, now) {
  if (!ALL_DRIVERS.includes(driver) || !validStamp(candidate2, now)) return;
  const prev = target[driver];
  if (prev && Date.parse(prev.at) > Date.parse(candidate2.at)) return;
  target[driver] = { at: candidate2.at, ok: candidate2.ok };
}
function sanitize(a, now) {
  const u = a.usageLimits;
  const at = Date.parse(u.checkedAt);
  if (!Number.isFinite(at) || at > now) return null;
  const checkedAt = iso(at);
  const verified = u.notApplicable?.session === WEEKLY_ONLY[a.driver] ? { notApplicable: { session: WEEKLY_ONLY[a.driver] } } : {};
  return { driver: a.driver, checkedAt, usageLimits: { checkedAt, windows: u.windows.map(normalizeWindow), ...verified } };
}
function sanitizeHistoryMap(map, now) {
  if (!plainObj(map)) return {};
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof k === "string" && k && validPersistedAt(v, now)) out[k] = v;
  }
  return out;
}
function sanitizeDriverHistory(raw, now) {
  if (!plainObj(raw)) return { listedAt: void 0, measuredAt: void 0, goodAt: {}, absentAt: {} };
  return {
    listedAt: validPersistedAt(raw.listedAt, now) ? raw.listedAt : void 0,
    measuredAt: validPersistedAt(raw.measuredAt, now) ? raw.measuredAt : void 0,
    goodAt: sanitizeHistoryMap(raw.goodAt, now),
    absentAt: sanitizeHistoryMap(raw.absentAt, now)
  };
}
function mergeHubDriver({
  cache,
  driver,
  now,
  isRefreshed,
  incoming,
  invUpdate,
  prevAccounts,
  prevCohort,
  prevHist,
  inventory
}) {
  const nextAccounts = { ...prevAccounts };
  let nextListedAt = prevHist.listedAt;
  let nextMeasuredAt = prevHist.measuredAt;
  const nextGoodAt = { ...prevHist.goodAt };
  const nextAbsentAt = { ...prevHist.absentAt };
  let nextCohort = prevCohort;
  let wroteVerified = false;
  const prevListedMs = nextListedAt ? Date.parse(nextListedAt) : Number.NEGATIVE_INFINITY;
  const prevMeasuredMs = nextMeasuredAt ? Date.parse(nextMeasuredAt) : cache?.cohorts !== void 0 && prevCohort ? Date.parse(prevCohort.at) : Number.NEGATIVE_INFINITY;
  const incomingValid = incoming.filter((item) => item.entry);
  const successfulKeys = new Set(
    incomingValid.length ? poolBasis(
      LAB_OF[driver],
      incomingValid.map(({ key, entry }) => ({
        id: key,
        driver,
        attempt: { at: iso(now), ok: true },
        usageLimits: entry.usageLimits
      })),
      { now, inventory: { [driver]: { at: iso(now), ok: true } } }
    ).healthy.map((h) => h.account.id) : []
  );
  const successful = incomingValid.filter((item) => successfulKeys.has(item.key));
  const listedKeys = new Set(incoming.map((item) => item.key));
  const retroInvalidatedKeys = /* @__PURE__ */ new Set();
  if (isRefreshed) {
    if (now >= prevListedMs) {
      nextListedAt = iso(now);
      for (const [key, entry] of Object.entries(nextAccounts)) {
        if (listedKeys.has(key)) continue;
        const seatStampMs = Math.max(
          persistedStamp(entry.attempt, now) ? Date.parse(entry.attempt.at) : Number.NEGATIVE_INFINITY,
          isVerifiedPersisted(cache, entry, now) ? Date.parse(entry.checkedAt) : Number.NEGATIVE_INFINITY,
          validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Number.NEGATIVE_INFINITY
        );
        if (!(seatStampMs > now)) delete nextAccounts[key];
      }
      if (Number.isFinite(prevListedMs) && prevListedMs < now) {
        for (const key of listedKeys) {
          if (Object.hasOwn(prevAccounts, key)) continue;
          const prevAbsMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
          if (prevListedMs > prevAbsMs) nextAbsentAt[key] = iso(prevListedMs);
        }
      }
    } else {
      for (const [key, entry] of Object.entries(nextAccounts)) {
        if (listedKeys.has(key)) continue;
        const prevAbsMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
        if (now > prevAbsMs) nextAbsentAt[key] = iso(now);
        const absMs = Date.parse(nextAbsentAt[key]);
        if (persistedWithWindows(entry, now)) {
          const winMs = validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Date.parse(entry.checkedAt);
          if (winMs <= absMs) {
            retroInvalidatedKeys.add(key);
            delete nextGoodAt[key];
            if (hasPersistedFailedAttempt(entry, now)) nextAccounts[key] = demoteFailed(entry);
            else delete nextAccounts[key];
          }
        }
      }
    }
  }
  if (isRefreshed) mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
  if (invUpdate) mergeInventory(inventory, driver, invUpdate, now);
  for (const { key, ok, entry } of incoming) {
    if (prevListedMs > now && !Object.hasOwn(nextAccounts, key)) continue;
    const absMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
    if (now <= absMs) continue;
    const prev = nextAccounts[key];
    const prevAttemptMs = persistedStamp(prev?.attempt, now) ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY;
    const prevHasWindows = Boolean(prev && persistedWithWindows(prev, now));
    if (entry && successfulKeys.has(key)) {
      let prevGoodMs = validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Number.NEGATIVE_INFINITY;
      if (prevGoodMs === Number.NEGATIVE_INFINITY && prev && isVerifiedPersisted(cache, prev, now)) {
        prevGoodMs = Math.max(
          Date.parse(prev.checkedAt),
          persistedStamp(prev.attempt, now) && prev.attempt.ok === true ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY
        );
      }
      if (now >= prevGoodMs) {
        const attempt = prevAttemptMs > now && prev?.attempt?.ok === false ? prev.attempt : { at: iso(now), ok: true };
        nextAccounts[key] = { ...entry, verified: true, attempt };
        nextGoodAt[key] = iso(now);
        wroteVerified = true;
        if (!isRefreshed && !invUpdate && !inventory[driver]) {
          mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
        }
      }
    } else if (!ok) {
      if (prevAttemptMs > now) continue;
      if (prevHasWindows) {
        const keepVerified = prev.verified === true || isVerifiedPersisted(cache, prev, now);
        nextAccounts[key] = {
          driver: prev.driver,
          checkedAt: prev.checkedAt,
          usageLimits: prev.usageLimits,
          ...keepVerified ? { verified: true } : {},
          attempt: { at: iso(now), ok: false }
        };
      } else {
        nextAccounts[key] = { driver, attempt: { at: iso(now), ok: false } };
      }
    }
  }
  let cohortReplaced = false;
  if (successful.length > 0 && (prevListedMs > now ? now > prevMeasuredMs : now >= prevMeasuredMs)) {
    cohortReplaced = true;
    nextMeasuredAt = iso(now);
    const surviving = successful.filter(({ key, entry }) => {
      const saved = nextAccounts[key];
      return Boolean(
        saved && persistedWithWindows(saved, now) && saved.checkedAt === entry.checkedAt && nextGoodAt[key] === iso(now)
      );
    });
    if (surviving.length === successful.length) {
      nextCohort = {
        at: iso(now),
        members: successful.map(({ key, entry }) => ({ key, checkedAt: entry.checkedAt }))
      };
    } else {
      const evalAt = Math.max(now, prevListedMs);
      const allBlocked = successful.every(({ entry }) => historicalSeatBlockRank(entry, evalAt, evalAt) > 0);
      nextCohort = allBlocked && surviving.length > 0 ? { at: iso(now), members: surviving.map(({ key, entry }) => ({ key, checkedAt: entry.checkedAt })) } : void 0;
    }
  }
  if (!cohortReplaced && nextCohort) {
    if (nextCohort.members.some((m) => retroInvalidatedKeys.has(m.key)) || !cohortMembersIntact(nextCohort, nextAccounts, driver, now, persistedWithWindows)) {
      const evalAt = Math.max(now, prevListedMs);
      nextCohort = isRefreshed ? shrinkBlockedCohort(nextCohort, cache.accounts ?? {}, nextAccounts, driver, evalAt) ?? void 0 : void 0;
    }
  }
  const finalGoodAt = {};
  const finalAbsentAt = {};
  for (const [key, entry] of Object.entries(nextAccounts)) {
    if (persistedWithWindows(entry, now) && validPersistedAt(nextGoodAt[key], now)) {
      finalGoodAt[key] = nextGoodAt[key];
    }
    if (validPersistedAt(nextAbsentAt[key], now)) {
      finalAbsentAt[key] = nextAbsentAt[key];
    }
  }
  const nextHistory = {};
  if (validPersistedAt(nextListedAt, now)) nextHistory.listedAt = nextListedAt;
  if (validPersistedAt(nextMeasuredAt, now)) nextHistory.measuredAt = nextMeasuredAt;
  if (Object.keys(finalGoodAt).length) nextHistory.goodAt = finalGoodAt;
  if (Object.keys(finalAbsentAt).length) nextHistory.absentAt = finalAbsentAt;
  return {
    accounts: nextAccounts,
    cohort: nextCohort,
    history: Object.keys(nextHistory).length ? nextHistory : void 0,
    wroteVerified
  };
}
function mergeAntigravityDriver({
  cache,
  now,
  isRefreshed,
  incoming,
  invUpdate,
  prevAccounts,
  prevCohort,
  inventory
}) {
  const driver = "antigravity";
  const nextAccounts = { ...prevAccounts };
  let nextCohort = prevCohort;
  let wroteVerified = false;
  const prevInv = cache?.inventory?.[driver];
  const prevInvAt = persistedStamp(prevInv, now) ? Date.parse(prevInv.at) : Number.NEGATIVE_INFINITY;
  const listedKeys = new Set(incoming.map((item) => item.key));
  if (isRefreshed) {
    for (const [key, entry] of Object.entries(nextAccounts)) {
      if (listedKeys.has(key)) continue;
      const entryAt = Math.max(
        persistedStamp(entry.attempt, now) ? Date.parse(entry.attempt.at) : Number.NEGATIVE_INFINITY,
        isVerifiedPersisted(cache, entry, now) ? Date.parse(entry.checkedAt) : Number.NEGATIVE_INFINITY
      );
      if (!(entryAt > now || prevInvAt > now)) delete nextAccounts[key];
    }
  }
  if (isRefreshed) mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
  if (invUpdate) mergeInventory(inventory, driver, invUpdate, now);
  const acceptedMembers = [];
  for (const { key, ok, entry } of incoming) {
    const prev = nextAccounts[key];
    const prevHasWindows = Boolean(prev && persistedWithWindows(prev, now));
    const prevVerified = Boolean(prev && isVerifiedPersisted(cache, prev, now));
    const prevCheckedMs = prevVerified ? Date.parse(prev.checkedAt) : Number.NEGATIVE_INFINITY;
    const prevAttemptMs = persistedStamp(prev?.attempt, now) ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY;
    if (entry) {
      const pubMs = Date.parse(entry.checkedAt);
      const fresh = now - pubMs >= 0 && now - pubMs <= AGY_FRESH_TTL;
      const accept = (attempt) => {
        nextAccounts[key] = { ...entry, verified: true, attempt };
        wroteVerified = true;
        if (fresh) acceptedMembers.push({ key, checkedAt: entry.checkedAt });
        if (!isRefreshed && !invUpdate && !inventory[driver]) {
          mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
        }
      };
      const prevRequireReset = !isPersistedHealthy(cache, prev, now);
      if (!prevVerified || pubMs > prevCheckedMs) {
        const attempt = prevAttemptMs > now ? prev.attempt : { at: iso(now), ok: true };
        accept(attempt);
      } else if (prevCheckedMs > pubMs && hasUncoveredBlock(prev, entry, now, prevRequireReset)) {
      } else if (prevInvAt > now || prevAttemptMs > now) {
        const evalAt = Math.max(now, prevCheckedMs);
        if (!hasUncoveredBlock(prev, entry, evalAt, prevRequireReset) && hasUncoveredBlock(entry, prev, evalAt, false)) {
          const attempt = prevAttemptMs > now && prev?.attempt?.ok === false ? prev.attempt : { at: iso(now), ok: true };
          accept(attempt);
        }
      } else {
        accept({ at: iso(now), ok: true });
      }
    } else if (!ok) {
      if (prevAttemptMs > now) continue;
      if (prevHasWindows) {
        const keepVerified = prev.verified === true || prevVerified;
        nextAccounts[key] = {
          driver,
          checkedAt: prev.checkedAt,
          usageLimits: prev.usageLimits,
          ...keepVerified ? { verified: true } : {},
          attempt: { at: iso(now), ok: false }
        };
      } else {
        nextAccounts[key] = { driver, attempt: { at: iso(now), ok: false } };
      }
    }
  }
  if (acceptedMembers.length > 0) {
    nextCohort = { at: iso(now), members: acceptedMembers };
  } else if (nextCohort && !cohortMembersIntact(nextCohort, nextAccounts, driver, now, persistedWithWindows)) {
    nextCohort = isRefreshed ? shrinkBlockedCohort(nextCohort, cache.accounts ?? {}, nextAccounts, driver, now) ?? void 0 : void 0;
  }
  return { accounts: nextAccounts, cohort: nextCohort, wroteVerified };
}
function mergeCache(cache, accounts, now, { refreshed = [], inventoryUpdate = {}, keyOf } = {}) {
  if (typeof keyOf !== "function") throw Error("mergeCache requires keyOf");
  const prevByDriver = Object.fromEntries(ALL_DRIVERS.map((d) => [d, {}]));
  for (const [key, e] of Object.entries(cache?.accounts ?? {})) {
    if (!ALL_DRIVERS.includes(e?.driver)) continue;
    const hasWin = persistedWithWindows(e, now);
    const hasFail = hasPersistedFailedAttempt(e, now);
    if (!hasWin && !hasFail) continue;
    prevByDriver[e.driver][key] = hasWin ? withVerified(cache, e, now) : demoteFailed(e);
  }
  const inventory = Object.fromEntries(
    Object.entries(cache?.inventory ?? {}).filter(([d, v]) => ALL_DRIVERS.includes(d) && persistedStamp(v, now))
  );
  const prevCohorts = {};
  if (cache?.cohorts === void 0) {
    for (const d of ALL_DRIVERS) {
      const legacy = legacyCohort(cache, d, now, restorableWithWindows);
      if (legacy) prevCohorts[d] = legacy;
    }
  } else if (plainObj(cache.cohorts)) {
    for (const [d, c] of Object.entries(cache.cohorts)) {
      if (ALL_DRIVERS.includes(d) && validCohortEntry(c, now, validPersistedAt)) {
        prevCohorts[d] = { at: c.at, members: c.members.map(({ key, checkedAt }) => ({ key, checkedAt })) };
      }
    }
  }
  const incomingByDriver = Object.fromEntries(ALL_DRIVERS.map((d) => [d, []]));
  const seen = /* @__PURE__ */ new Set();
  for (const a of accounts ?? []) {
    if (!ALL_DRIVERS.includes(a?.driver)) continue;
    const key = keyOf(a);
    if (seen.has(key)) continue;
    seen.add(key);
    const ok = !a.stale && usable(a, now) && a.attempt?.ok !== false;
    const entry = ok ? sanitize(a, now) : null;
    incomingByDriver[a.driver].push({ key, ok, entry });
  }
  const nextAccounts = {};
  const nextCohorts = {};
  const nextHistory = {};
  let wroteVerified = false;
  for (const driver of HUB_DRIVERS) {
    const res = mergeHubDriver({
      cache,
      driver,
      now,
      isRefreshed: refreshed.includes(driver),
      incoming: incomingByDriver[driver],
      invUpdate: inventoryUpdate[driver],
      prevAccounts: prevByDriver[driver],
      prevCohort: prevCohorts[driver],
      prevHist: sanitizeDriverHistory(cache?.history?.[driver], now),
      inventory
    });
    Object.assign(nextAccounts, res.accounts);
    if (res.cohort) nextCohorts[driver] = res.cohort;
    if (res.history) nextHistory[driver] = res.history;
    if (res.wroteVerified) wroteVerified = true;
  }
  const agyRes = mergeAntigravityDriver({
    cache,
    now,
    isRefreshed: refreshed.includes("antigravity"),
    incoming: incomingByDriver.antigravity,
    invUpdate: inventoryUpdate.antigravity,
    prevAccounts: prevByDriver.antigravity,
    prevCohort: prevCohorts.antigravity,
    inventory
  });
  Object.assign(nextAccounts, agyRes.accounts);
  if (agyRes.cohort) nextCohorts.antigravity = agyRes.cohort;
  if (agyRes.wroteVerified) wroteVerified = true;
  const prevFetchedValid = validPersistedAt(cache?.fetchedAt, now);
  const prevFetchedMs = prevFetchedValid ? Date.parse(cache.fetchedAt) : Number.NEGATIVE_INFINITY;
  const fetchedAt = refreshed.length > 0 || wroteVerified ? prevFetchedMs > now ? cache.fetchedAt : iso(now) : prevFetchedValid ? cache.fetchedAt : null;
  return {
    version: 1,
    fetchedAt,
    accounts: nextAccounts,
    inventory,
    cohorts: nextCohorts,
    ...Object.keys(nextHistory).length ? { history: nextHistory } : {},
    holds: activeHolds(cache ?? {}, now),
    ...cache?.rebalance ? { rebalance: cache.rebalance } : {}
  };
}
function restoredAttempt(cache, entry, now) {
  const hasAtt = validStamp(entry?.attempt, now);
  const inv = cache?.inventory?.[entry.driver];
  const hasInv = validStamp(inv, now);
  const ok = hasAtt && hasInv && entry.attempt.ok === true && inv.ok === true;
  return { at: hasAtt ? entry.attempt.at : null, ok };
}
var restore = (base, entry, now, attempt) => ({
  ...base,
  attempt,
  usageLimits: entry.usageLimits,
  ...age(entry, now) > freshTtlFor(entry.driver) ? { stale: true } : {}
});
function fromCache(cache, now, drivers = null) {
  const out = [];
  for (const [key, e] of Object.entries(cache.accounts ?? {})) {
    if (drivers && !drivers.includes(e?.driver)) continue;
    if (restorableWithWindows(e, now)) {
      out.push(restore({ id: key, driver: e.driver }, e, now, restoredAttempt(cache, e, now)));
    } else if (hasFailedAttempt(e, now)) {
      out.push({
        id: key,
        driver: e.driver,
        attempt: { at: e.attempt.at, ok: false },
        usageLimits: { windows: [], unavailable: { reason: "probeFailed" } }
      });
    }
  }
  return out;
}
function restorableCache(cache, now) {
  const accounts = {};
  for (const [key, e] of Object.entries(cache.accounts ?? {})) {
    if (restorableWithWindows(e, now)) accounts[key] = e;
    else if (hasFailedAttempt(e, now)) accounts[key] = demoteFailed(e);
  }
  const inventory = Object.fromEntries(
    Object.entries(cache.inventory ?? {}).filter(([d, v]) => ALL_DRIVERS.includes(d) && validStamp(v, now))
  );
  const out = { ...cache, accounts, inventory };
  if (cache.cohorts !== void 0) {
    const cohorts = {};
    if (cache.cohorts && typeof cache.cohorts === "object" && !Array.isArray(cache.cohorts)) {
      for (const [d, c] of Object.entries(cache.cohorts)) {
        if (ALL_DRIVERS.includes(d) && validCohortEntry(c, now, validAt) && cohortMembersIntact(c, accounts, d, now, restorableWithWindows)) {
          cohorts[d] = c;
        }
      }
    }
    out.cohorts = cohorts;
  }
  return out;
}
function cohortFor(cache, driver, now) {
  if (!cache || typeof cache !== "object") return void 0;
  let cohort;
  if (cache.cohorts === void 0) {
    cohort = legacyCohort(cache, driver, now, restorableWithWindows);
  } else {
    if (!cache.cohorts || typeof cache.cohorts !== "object" || Array.isArray(cache.cohorts)) return null;
    cohort = cache.cohorts[driver];
    if (!validCohortEntry(cohort, now, validAt)) return null;
  }
  if (!cohort || !cohortMembersIntact(cohort, cache.accounts, driver, now, restorableWithWindows)) return null;
  return cohort.members.map(({ key }) => {
    const entry = cache.accounts[key];
    return {
      id: key,
      driver: entry.driver,
      checkedAt: entry.checkedAt,
      usageLimits: entry.usageLimits
    };
  });
}
function cohortsFor(cache, now) {
  if (!cache || typeof cache !== "object") return void 0;
  return Object.fromEntries(ALL_DRIVERS.map((d) => [d, cohortFor(cache, d, now)]));
}
function supersededClock(merged, localAccounts, driver, now, { live = false, keyOf } = {}) {
  if (!merged || typeof merged !== "object" || !ALL_DRIVERS.includes(driver)) return null;
  let maxMs = Number.NEGATIVE_INFINITY;
  const bump = (ts) => {
    if (validPersistedAt(ts, now)) maxMs = Math.max(maxMs, Date.parse(ts));
  };
  if (persistedStamp(merged.inventory?.[driver], now)) bump(merged.inventory[driver].at);
  if (validCohortEntry(merged.cohorts?.[driver], now, validPersistedAt)) bump(merged.cohorts[driver].at);
  const hist = merged.history?.[driver];
  if (plainObj(hist)) {
    bump(hist.listedAt);
    bump(hist.measuredAt);
    if (plainObj(hist.goodAt)) for (const ts of Object.values(hist.goodAt)) bump(ts);
    if (plainObj(hist.absentAt)) for (const ts of Object.values(hist.absentAt)) bump(ts);
  }
  for (const e of Object.values(merged.accounts ?? {})) {
    if (e?.driver !== driver) continue;
    if (persistedStamp(e.attempt, now)) bump(e.attempt.at);
    if (isVerifiedPersisted(merged, e, now)) bump(e.checkedAt);
  }
  const newerStamp = maxMs > now;
  let newerLiveReading = false;
  if (live && Array.isArray(localAccounts)) {
    if (typeof keyOf !== "function") throw Error("supersededClock requires keyOf for live reconciliation");
    for (const a of localAccounts) {
      if (a?.driver !== driver || a.attempt?.ok === false || !usable(a, now)) continue;
      const localMs = Date.parse(a.usageLimits?.checkedAt);
      if (!Number.isFinite(localMs)) continue;
      const k = keyOf(a);
      if (!Object.hasOwn(merged.accounts ?? {}, k)) continue;
      const e = merged.accounts[k];
      if (e?.driver === driver && isVerifiedPersisted(merged, e, now) && Date.parse(e.checkedAt) > localMs && (activeSeatBlockRank(a, now) < persistedBlockRank(merged, e, now) || hasUncoveredBlock(e, a, now, !isPersistedHealthy(merged, e, now)))) {
        newerLiveReading = true;
        break;
      }
    }
  }
  return newerStamp || newerLiveReading ? Math.max(now, maxMs) : null;
}
function reconcileDriverPool(driver, localPool, authoritative, localAccounts, now, holdUntil = null, { live = false, readingClock = false, keyOf } = {}) {
  const clock = supersededClock(authoritative, localAccounts, driver, now, { live, keyOf });
  if (clock === null) return { pool: localPool, superseded: false };
  const lab = LAB_OF[driver];
  const cleanDisk = restorableCache(authoritative, clock);
  const diskRows = fromCache(cleanDisk, clock, [driver]);
  const diskPool = pacePool(lab, diskRows, {
    now: clock,
    decisionNow: now,
    holdUntil,
    inventory: cleanDisk.inventory,
    cohort: cohortFor(cleanDisk, driver, clock),
    readingClock
  });
  const diskRank = BLOCK_RANK[diskPool.state] ?? 0;
  const localRank = BLOCK_RANK[localPool.state] ?? 0;
  if (clock <= now) {
    if (localRank >= diskRank) return { pool: localPool, superseded: false };
    return { pool: diskPool, superseded: true };
  }
  const diskInventoryFailed = cleanDisk.inventory?.[driver]?.ok === false;
  const projInventory = diskInventoryFailed ? { [driver]: { at: iso(now), ok: false } } : cleanDisk.inventory?.[driver]?.ok === true ? { [driver]: { at: iso(now), ok: true } } : {};
  const ownHealthyByKey = /* @__PURE__ */ new Map();
  if (localPool.knownAccounts > 0) {
    const driverLocal = Array.isArray(localAccounts) ? localAccounts.filter((a) => a?.driver === driver) : [];
    if (driverLocal.length > 0) {
      if (typeof keyOf === "function") {
        const localBasis = poolBasis(lab, driverLocal, { now, inventory: { [driver]: { at: iso(now), ok: true } } });
        for (const { account } of localBasis.healthy) ownHealthyByKey.set(keyOf(account), account);
      }
    } else {
      const cleanNow = restorableCache(authoritative, now);
      const cacheBasis = poolBasis(lab, fromCache(cleanNow, now, [driver]), { now, inventory: cleanNow.inventory });
      for (const { account } of cacheBasis.healthy) ownHealthyByKey.set(account.id, account);
    }
  }
  const projectedAccounts = diskRows.map((r) => {
    const localRow = ownHealthyByKey.get(r.id);
    if (!diskInventoryFailed && r.attempt?.ok === true && localRow != null && activeSeatBlockRank(r, now) <= activeSeatBlockRank(localRow, now)) {
      return { id: r.id, driver, attempt: { at: iso(now), ok: true }, usageLimits: localRow.usageLimits };
    }
    const keepUsage = Boolean(r.usageLimits?.windows?.length) && Date.parse(r.usageLimits.checkedAt) <= now;
    return {
      id: r.id,
      driver,
      attempt: { at: iso(now), ok: false },
      usageLimits: keepUsage ? r.usageLimits : { windows: [], unavailable: { reason: "probeFailed" } }
    };
  });
  const projected = pacePool(lab, projectedAccounts, {
    now,
    decisionNow: now,
    holdUntil,
    inventory: projInventory,
    cohort: cohortFor(cleanDisk, driver, now),
    readingClock
  });
  const duplicates = localPool.duplicates ?? 0;
  const sanitizeFable = (pool) => {
    if (lab !== "claude" || !pool.fable) return pool;
    if (pool.knownAccounts === 0) {
      const gate = fableGate([], pool);
      return { ...pool, fable: { ...gate, councilOk: gate.councilOk && diskPool.fable?.councilOk !== false } };
    }
    if (diskPool.fable?.councilOk === false) {
      return { ...pool, fable: { ...pool.fable, autoOk: false, councilOk: false } };
    }
    return pool;
  };
  const collapseBlock = (state) => {
    const degradedRoster = diskRows.map((d) => ({
      id: d.id,
      driver,
      attempt: { at: iso(now), ok: false },
      usageLimits: { windows: [], unavailable: { reason: "probeFailed" } }
    }));
    const base = pacePool(lab, degradedRoster, { now, decisionNow: now, holdUntil, inventory: projInventory, readingClock });
    return {
      pool: sanitizeFable({ ...base, state, stale: true, degraded: true, historicalBlock: true, duplicates }),
      superseded: false
    };
  };
  const projectedRank = BLOCK_RANK[projected.state] ?? 0;
  const localLiveRank = localPool.historicalBlock === true ? 0 : localRank;
  const diskLiveRank = diskPool.historicalBlock === true ? 0 : diskRank;
  if (!projected.hold) {
    if (diskRank > projectedRank) return collapseBlock(diskPool.state);
    if (diskInventoryFailed && localLiveRank > Math.max(diskRank, projectedRank) && ownHealthyByKey.size > 0) {
      const diskById = new Map(diskRows.map((r) => [r.id, r]));
      const corroborated = [...ownHealthyByKey.entries()].every(([k, localRow]) => {
        const r = diskById.get(k);
        if (!r) return false;
        const diskMs = Date.parse(r.usageLimits?.checkedAt);
        const localMs = Date.parse(localRow.usageLimits?.checkedAt);
        return !(diskMs > localMs && activeSeatBlockRank(r, now) === 0);
      });
      if (corroborated) return collapseBlock(localPool.state);
    }
    if (projectedRank > 0 && projected.historicalBlock !== true) {
      const agreed = !diskInventoryFailed && projectedRank === localLiveRank && projectedRank === diskLiveRank && projected.knownAccounts === localPool.knownAccounts && projected.degradedAccounts === localPool.degradedAccounts;
      if (!agreed) return collapseBlock(projected.state);
    }
  }
  const out = { ...projected, duplicates };
  if (out.knownAccounts === 0) {
    out.stale = out.stale || diskPool.stale;
    out.degraded = true;
  }
  return { pool: sanitizeFable(out), superseded: false };
}
function activeHolds(cache, now) {
  return Object.fromEntries(Object.entries(cache.holds ?? {}).filter(([k, v]) => LABS.includes(k) && Date.parse(v) > now));
}

// quota-pick.js
var MODELS = {
  neon: ["google", "antigravity", "gemini-4-neon", "thought_level"],
  astra: ["openai", "codex", "gpt-6.3-astra", "reasoningEffort"],
  opus: ["claude", "claudeAgent", "claude-opus-5-6", "effort"],
  fable: ["claude", "claudeAgent", "claude-fable-5-2", "effort"],
  // SCOPES limits these models to named roles or Council proposal seats.
  sol: ["openai", "codex", "gpt-6.2-sol", "reasoningEffort"],
  haiku: ["claude", "claudeAgent", "claude-haiku-5-5", "effort"],
  sonnet: ["claude", "claudeAgent", "claude-sonnet-5-6", "effort"],
  terra: ["openai", "codex", "gpt-6.1-terra", "reasoningEffort"],
  helium: ["google", "antigravity", "gemini-helium", "thought_level"],
  hydrogen: ["google", "antigravity", "gemini-4-hydrogen", "thought_level"]
};
var DISCOVERY_SCOPES = ["proposal:scout", "proposal:research", "proposal:budget-research", "race-author"];
var SCOPES = {
  sol: ["axstack-author", "proposal:research", "swarm:synthesize"],
  haiku: ["axstack-sweeper", "proposal:scout", "proposal:budget-research", "swarm:scout"],
  sonnet: ["proposal:research", "swarm:synthesize"],
  terra: ["proposal:scout", "proposal:budget-research", "swarm:scout"],
  helium: [...DISCOVERY_SCOPES, "classification", "swarm:scout"],
  hydrogen: DISCOVERY_SCOPES
};
var SCOPED_EFFORTS = {
  sol: { "axstack-author": ["high"], "proposal:research": ["medium"], "swarm:synthesize": ["high"] },
  sonnet: { "proposal:research": ["medium"], "swarm:synthesize": ["high"] },
  neon: { "axstack-author": ["high"], "race-author": ["medium"], "swarm:synthesize": ["high"] },
  hydrogen: { "race-author": ["medium"] }
};
var JUDGES = { claude: "fable", openai: "astra", google: "neon" };
var MODEL_IDS = Object.fromEntries(Object.entries(MODELS).map(([key, [, , slug]]) => [key, slug]));
var KEY_BY_MODEL = Object.fromEntries(Object.entries(MODELS).map(([key, [, , slug]]) => [slug, key]));
var BLOCKED = /* @__PURE__ */ new Set(["exhausted", "throttled", "reserve"]);
function measuredPool(pool) {
  return ["ok", "behind"].includes(pool?.state) && Number.isFinite(pool.quotaPressure);
}
var REVIEWER_KEYS = ["neon", "astra", "opus"];
var REVIEWER_MODELS = Object.freeze(
  [.../* @__PURE__ */ new Set([...REVIEWER_KEYS, JUDGES.claude])].map((key) => MODELS[key][2])
);
var LAB_PATTERNS = [
  ["openai", /^gpt-\d+(\.\d+)*-(astra|sol|luna|terra)$/],
  ["claude", /^claude-(fable|opus|sonnet|haiku)-\d+(-\d+)*$/],
  // Google has pinned models only, so that any other Google ID fails closed.
  ["google", new RegExp(`^(${MODELS.neon[2]}|${MODELS.helium[2]}|${MODELS.hydrogen[2]})$`)]
];
function assertAllowed(target, scope = void 0) {
  const options = target?.options;
  const entries = options && typeof options === "object" && !Array.isArray(options) ? Object.entries(options) : [];
  const value = entries[0]?.[1];
  const family = /^claude-sonnet-/.test(target?.model) ? "sonnet" : /^gpt-[\d.]+-sol$/.test(target?.model) ? "sol" : KEY_BY_MODEL[target?.model];
  if (/^(?:gpt-[\d.]+-)?luna$/i.test(target?.model)) throw Error("retired scouting model");
  if (scope?.startsWith("swarm:")) {
    const pinned = KEY_BY_MODEL[target?.model];
    if (!pinned || !(SCOPES[pinned]?.includes(scope) || (pinned === "neon" && scope === "swarm:synthesize"))
        || entries[0]?.[0] !== MODELS[pinned][3]) throw Error("invalid Swarm binding");
  }
  if (/^gemini-/i.test(target?.model) && !family) throw Error("unknown Gemini model");
  if (scope === "classification" && (!["helium", "neon"].includes(family) || entries[0]?.[0] !== "thought_level" || value !== "medium")) throw Error("invalid classification binding");
  if (SCOPES[family] && !SCOPES[family].includes(scope)) {
    throw Error(`${target.model} targets are limited to ${SCOPES[family].join(", ")}`);
  }
  if (family === "helium" && entries[0]?.[0] !== "thought_level") throw Error("Helium requires thought_level");
  const allowed = family === "terra" || family === "helium" || /^claude-haiku-/.test(target?.model) ? ["medium"] : ["medium", "high"];
  if (entries.length !== 1 || !allowed.includes(value)) throw Error(`banned effort ${value} for ${target?.model}`);
  const scoped = SCOPED_EFFORTS[family]?.[scope];
  if (scoped && !scoped.includes(value)) throw Error(`${target.model} effort in ${scope} is limited to ${scoped.join(", ")}`);
  return target;
}
function modelSpec(key) {
  if (typeof key !== "string" || !Object.hasOwn(MODELS, key)) return null;
  const [lab, provider, model, option] = MODELS[key];
  return { lab, provider, model, option };
}
function bindPinned({ key, effort, scope, pools = {}, settings = void 0, catalogs = null }) {
  if (!modelSpec(key)) return { action: "held", reason: "policy" };
  const ctx = { role: scope, pools, settings, catalogs, excluded: [] };
  let c;
  try {
    c = candidate(ctx, key, effort, scope);
  } catch {
    return { action: "held", reason: "policy" };
  }
  if (!c) return { action: "held", reason: ctx.excluded[0]?.reason.startsWith("catalog") ? "catalog" : "instance" };
  return { action: "pick", ...c };
}
function instanceFor(settings, driver) {
  if (!settings) return { id: driver };
  const ids = Object.entries(settings.providerInstances ?? {}).filter(([, p]) => p?.enabled === true && p.driver === driver);
  if (ids.length !== 1) return { reason: ids.length ? `ambiguous enabled ${driver} instances` : `no enabled ${driver} instance` };
  return { id: ids[0][0] };
}
function catalogReason(catalogs, id, driver, model, option, value) {
  if (!Array.isArray(catalogs)) return null;
  const c = catalogs.find((x) => x?.instanceId === id);
  if (!c || c.driver !== driver) return `catalog missing for ${id}`;
  if (c.enabled !== true || c.installed !== true || c.status !== "ready") return `catalog ${id} not ready`;
  const m = c.models?.find((x) => x.slug === model);
  if (!m) return `catalog lacks ${model}`;
  const ok = m.capabilities?.optionDescriptors?.some((o) => o.id === option && o.options?.some((v) => v.id === value));
  return ok ? null : `catalog lacks ${option}=${value}`;
}
function candidate(ctx, key, value, scope = ctx.role) {
  const [lab, driver, model, option] = MODELS[key];
  const instance = instanceFor(ctx.settings, driver);
  const reason = instance.reason ?? catalogReason(ctx.catalogs, instance.id, driver, model, option, value);
  if (reason) {
    ctx.excluded.push({ lab, model, reason });
    return null;
  }
  const pool = { state: "unknown", quotaPressure: null, remaining: null, ...ctx.pools?.[lab], lab };
  if (ctx.rebalance && !BLOCKED.has(pool.state) && !measuredPool(ctx.pools?.[lab])) {
    ctx.excluded.push({ lab, model, reason: "pool unknown" });
    return null;
  }
  const target = assertAllowed({ providerInstanceId: instance.id, model, options: { [option]: value } }, scope);
  return {
    lab,
    model,
    pool,
    target,
    modelSelection: { provider: driver, instanceId: instance.id, model, options: { ...target.options } }
  };
}
var RETIRED_PINS = { "claude-opus-5-5": MODELS.opus[2] };

// classification.js
function classificationTarget({ pools, settings, catalogs }) {
  const pool = pools.google;
  if (!settings || !Array.isArray(catalogs) || !measuredPool(pool) || pool.stale || pool.partial || pool.degraded) return null;
  const google = catalogs.filter((catalog) => catalog.driver === "antigravity" && catalog.enabled === true && catalog.status === "ready");
  if (google.length !== 1) return null;
  for (const key of ["helium", "neon"]) {
    const matches = google[0].models?.filter((model) => model.slug === modelSpec(key).model) ?? [];
    const levels = matches[0]?.capabilities?.optionDescriptors?.filter((option) => option.id === "thought_level");
    if (matches.length > 1 || levels?.length > 1) return null;
    const seat = bindPinned({ key, effort: "medium", scope: "classification", pools, settings, catalogs });
    if (seat.action === "pick") return seat.target;
    if (seat.reason !== "catalog") break;
  }
  return null;
}

// binding.mjs
var readJson = (path) => readFile(path, "utf8").then(JSON.parse).catch(() => null);
var ID = /^[A-Za-z0-9:_-]{1,160}$/;
var HUB_DRIVERS2 = ["claudeAgent", "codex"];
var iso2 = (ms) => new Date(ms).toISOString();
var observed = (binding) => ({ status: "pass", binding });
var unknown = (reason) => ({ status: "unknown", reason });
function baseDirFromRuntime(runtimeFile) {
  if (typeof runtimeFile !== "string" || !runtimeFile) return null;
  const dir = nodePath3.dirname(runtimeFile);
  return nodePath3.basename(dir) === "userdata" ? nodePath3.dirname(dir) : dir;
}
async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function agyKeyResolver(providers) {
  const map = /* @__PURE__ */ new Map();
  if (Array.isArray(providers)) {
    for (const p of providers) {
      if (p?.driver !== "antigravity" || typeof p.instanceId !== "string" || !p.instanceId) continue;
      const id = identity({ driver: "antigravity", id: p.instanceId });
      if (!map.has(id)) map.set(id, await sha256Hex(id));
    }
  }
  return (a) => {
    const key = map.get(identity(a));
    if (!key) throw Error(`missing precomputed account key for ${identity(a)}`);
    return key;
  };
}
function workflowInputs(snapshot, providers, role, cachePath, t3BaseDir = void 0, keyOf = void 0) {
  if (!["axstack-owner", "axstack-sweeper"].includes(role) || snapshot?.version !== 1 || !Array.isArray(snapshot.roles) || !Array.isArray(providers)) return null;
  const matches = snapshot.roles.filter((r) => r?.id === role);
  const seat = matches[0];
  const effort = role === "axstack-owner" ? "high" : "medium";
  if (matches.length !== 1 || seat.modeId !== "full-access" || seat.thinkingOptionId !== effort || seat.provider !== "antigravity" || seat.model !== "gemini-4-neon") return null;
  const ids = /* @__PURE__ */ new Set();
  const catalogs = [];
  for (const p of providers) {
    if (!p?.instanceId || ids.has(p.instanceId)) return null;
    ids.add(p.instanceId);
    if (!p.enabled || !p.installed || !["available", "ready"].includes(p.status) || p.availability === "unavailable" || p.supportedRuntimeModes && !p.supportedRuntimeModes.includes("full-access") || !Array.isArray(p.models)) continue;
    catalogs.push({ ...p, status: "ready" });
  }
  const providerInstances = Object.fromEntries(providers.map((p) => [p.instanceId, p]));
  const now = Date.now();
  const cacheState = readCacheState(cachePath);
  if (!cacheState.ok && !cacheState.missing) return null;
  const rawCache = cacheState.cache;
  const cache = restorableCache(rawCache, now);
  const holds = activeHolds(cache, now);
  const inventory = { ...cache.inventory ?? {} };
  let accounts;
  let agyLocalAccounts = [];
  if (typeof t3BaseDir === "string" && t3BaseDir) {
    const hubAccounts = fromCache(cache, now, HUB_DRIVERS2);
    const enabledAgy = providers.filter((p) => p?.enabled === true && p.driver === "antigravity");
    const readyAgy = catalogs.filter((p) => p.driver === "antigravity");
    if (enabledAgy.length === 1 && readyAgy.length === 1) {
      const probe = readPublishedAntigravity(t3BaseDir, readyAgy[0].instanceId, now);
      if (!probe.error && probe.accounts.length) {
        inventory.antigravity = { at: iso2(now), ok: true };
        agyLocalAccounts = probe.accounts;
        accounts = [...hubAccounts, ...probe.accounts];
      } else {
        inventory.antigravity = { at: iso2(now), ok: false };
        accounts = [...hubAccounts, ...fromCache(cache, now, ["antigravity"])];
      }
    } else {
      inventory.antigravity = { at: iso2(now), ok: false };
      accounts = [...hubAccounts, ...fromCache(cache, now, ["antigravity"])];
    }
  } else {
    accounts = fromCache(cache, now);
  }
  const pools = pacePools(accounts, { now, holds, inventory, cohorts: cohortsFor(cache, now) });
  for (const driver of HUB_DRIVERS2) {
    const lab = LAB_OF[driver];
    pools[lab] = reconcileDriverPool(
      driver,
      pools[lab],
      rawCache,
      [],
      now,
      holds[lab] ?? null,
      { live: false }
    ).pool;
  }
  if (typeof t3BaseDir === "string" && t3BaseDir) {
    const agyAuthoritative = typeof keyOf === "function" ? mergeCache(rawCache, agyLocalAccounts, now, {
      refreshed: agyLocalAccounts.length ? ["antigravity"] : [],
      inventoryUpdate: { antigravity: inventory.antigravity },
      keyOf
    }) : rawCache;
    pools.google = reconcileDriverPool(
      "antigravity",
      pools.google,
      agyAuthoritative,
      agyLocalAccounts,
      now,
      holds.google ?? null,
      { live: true, keyOf }
    ).pool;
  } else {
    pools.google = reconcileDriverPool(
      "antigravity",
      pools.google,
      rawCache,
      [],
      now,
      holds.google ?? null,
      { live: false }
    ).pool;
  }
  return { cache, now, request: { role, current: seat.model, pools, settings: { providerInstances }, catalogs } };
}
function bindingFor({ providerInstanceId, model, options }) {
  return { model: {
    instanceId: providerInstanceId,
    model,
    options: Object.entries(options).map(([id, value]) => ({ id, value }))
  }, runtimeMode: "full-access" };
}
async function readBinding(runtimeFile, registryTokenFile, rolesFile, threadId = void 0) {
  const { readWorkflowRpc } = await import(new URL("./read.mjs", import.meta.url).href);
  const runtime = await readJson(runtimeFile);
  if (typeof runtime?.origin !== "string") return unknown("local T3 runtime metadata is unreadable");
  const { origin } = runtime;
  if (threadId) {
    if (!ID.test(threadId)) return unknown("report thread ID is invalid");
    const projection = await readWorkflowRpc(origin, registryTokenFile, "orchestration.getThreadProjection", { threadId });
    const thread = projection?.thread;
    if (thread?.id !== threadId || !thread.modelSelection || typeof thread.runtimeMode !== "string") {
      return unknown("effective report thread binding is unreadable");
    }
    return observed({ model: thread.modelSelection, runtimeMode: thread.runtimeMode });
  }
  const [roles, config] = await Promise.all([
    readJson(rolesFile),
    readWorkflowRpc(origin, registryTokenFile, "server.getConfig", {})
  ]);
  if (!roles) return unknown("installed role snapshot is unreadable");
  const t3BaseDir = baseDirFromRuntime(runtimeFile);
  const keyOf = t3BaseDir ? await agyKeyResolver(config?.providers) : void 0;
  const inputs = workflowInputs(roles, config?.providers, "axstack-sweeper", defaultCachePath(), t3BaseDir, keyOf);
  const target = inputs && classificationTarget(inputs.request);
  const seat = target && bindingFor(target);
  return seat ? observed(seat) : unknown("report catalog or Google quota requires verification");
}
if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === "--help") {
    console.log(`Usage: node binding.mjs RUNTIME_JSON REGISTRY_TOKEN_FILE ROLES_JSON [THREAD_ID]
Read local T3 runtime metadata, a private read-scoped token, installed roles, T3's published Antigravity cache and quota cache.
With THREAD_ID, read the effective thread binding instead of resolving the report seat.
Queries loopback T3 and writes only the binding observation to stdout.
Exit 0 for an observed binding, 2 for incomplete evidence, 1 for invalid arguments.`);
  } else if (![3, 4].includes(args.length) || !args.slice(0, 3).every((path) => path.startsWith("/"))) {
    console.error("Expected three absolute file paths and an optional thread ID. See --help.");
    process.exitCode = 1;
  } else {
    const result = await readBinding(args[0], args[1], args[2], args[3]).catch(() => unknown("report binding evidence is unreadable"));
    console.log(JSON.stringify(result));
    if (result.status === "unknown") process.exitCode = 2;
  }
}
