// dependabot-runtime.mjs
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";

// ../scripts/t3-workflow-read.js
var t3_workflow_read_default = `import { lstatSync } from 'node:fs';

const LOOPBACK = new Set(['127.0.0.1', '[::1]', 'localhost']);
const READ_METHODS = new Set(['workflows.subscribe', 'server.getConfig', 'orchestration.getThreadProjection']);

export async function readWorkflowRpc(origin, tokenPath, tag, payload) {
  if (!READ_METHODS.has(tag) || typeof tokenPath !== 'string' || !tokenPath.startsWith('/')) return null;
  try {
    const url = new URL('/ws?orchestrationProtocol=2', origin);
    if (!LOOPBACK.has(url.hostname) || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    const file = lstatSync(tokenPath);
    if (!file.isFile() || file.uid !== process.getuid() || (file.mode & 0o077) || file.size > 8192) return null;
    const token = (await Bun.file(tokenPath).text()).trim();
    if (!token) return null;
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    return await firstReply(url, token, tag, payload);
  } catch {
    return null;
  }
}

function firstReply(url, token, tag, payload) {
  return new Promise((resolve) => {
    // @ts-expect-error Bun supports bearer headers on WebSocket connections.
    const socket = new WebSocket(url, { headers: { Authorization: \`Bearer \${token}\` } });
    const timer = setTimeout(() => finish(null), 5000);
    function finish(value) {
      clearTimeout(timer);
      resolve(value);
      socket.close();
    }
    socket.addEventListener('open', () => socket.send(JSON.stringify({ _tag: 'Request', id: '1', tag, payload, headers: [] })));
    socket.addEventListener('error', () => finish(null));
    socket.addEventListener('close', () => finish(null));
    socket.addEventListener('message', ({ data }) => {
      try {
        const frame = JSON.parse(data);
        if (frame._tag === 'Defect') return finish(null);
        if (frame.requestId !== '1') return;
        if (frame._tag === 'Chunk') finish(frame.values[0] ?? null);
        if (frame._tag === 'Exit') finish(frame.exit?._tag === 'Success' ? frame.exit.value : null);
      } catch {
        finish(null);
      }
    });
  });
}
`;

// binding.mjs
function bindingMatches(expected, actual) {
  return typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected) && expected === actual;
}

// dependabot-runtime.mjs
var baseEnvironment = ["PATH", "HOME", "TMPDIR"];
var forgeEnvironment = ["XDG_CONFIG_HOME", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN"];
function run(program, args, { cwd, input, forge = false } = {}) {
  const names = forge ? [...baseEnvironment, ...forgeEnvironment] : baseEnvironment;
  const env = Object.fromEntries(names.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return new Promise((resolve) => {
    const child = execFile(program, args, { cwd, env, timeout: 30000, maxBuffer: 8 * 1024 * 1024, killSignal: "SIGKILL" }, (error, stdout) => resolve(error ? null : stdout));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
var json = (bytes) => {
  try {
    return JSON.parse(bytes);
  } catch {
    return null;
  }
};
var rpcScript = t3_workflow_read_default + `
const [origin, tokenPath, method, threadId] = Bun.argv.slice(1);
console.log(JSON.stringify(await readWorkflowRpc(origin, tokenPath, method, threadId ? { threadId } : {})));
`;
async function runtimeRpc(binding, origin, method, threadId) {
  if (typeof origin !== "string")
    return null;
  return json(await run(binding.bun, [
    "--no-env-file",
    "-e",
    rpcScript,
    origin,
    binding.registryTokenFile,
    method,
    ...threadId ? [threadId] : []
  ]));
}
var identifier = /^[A-Za-z0-9_-]+$/;
var validId = (value) => typeof value === "string" && identifier.test(value);
async function driverReadback(base, binding, expected, worktree, threadId, { exclusive = false } = {}) {
  if (typeof threadId !== "string" || !/^[A-Za-z0-9:_-]{1,160}$/.test(threadId))
    return null;
  const loadRuntime = async () => json(await readFile(base + "/userdata/server-runtime.json", "utf8").catch(() => null));
  const state = await loadRuntime();
  if (!state?.origin || !state.pid || !state.startedAt)
    return null;
  const [view, projection] = await Promise.all([
    run(binding.t3, ["thread", "show", "--base-dir", base, threadId, "--messages", "12", "--json"]),
    runtimeRpc(binding, state.origin, "orchestration.getThreadProjection", threadId)
  ]);
  const observed = json(view);
  const thread = observed?.thread;
  const observedRuntime = await loadRuntime();
  if (observedRuntime?.pid !== state.pid || observedRuntime.startedAt !== state.startedAt || observedRuntime.origin !== state.origin || projection?.thread?.id !== threadId || projection.thread.runtimeMode !== expected.runtimeMode)
    return null;
  const model = projection.thread.modelSelection;
  const desired = expected.model;
  if (thread?.threadId !== threadId || thread.status !== "completed" || thread.archived !== false || thread.pinned !== false || thread.createdBy !== "system" || thread.creationSource !== "server" || thread.worktreePath !== worktree || thread.providerInstanceId !== desired.instanceId || thread.model !== desired.model || thread.runtimeMode !== expected.runtimeMode || model?.instanceId !== desired.instanceId || model.model !== desired.model || !Array.isArray(model.options) || model.options.length !== desired.options.length || !desired.options.every((option) => model.options.some((item) => item.id === option.id && item.value === option.value)))
    return null;
  if (exclusive) {
    const threads = json(await run(binding.t3, ["thread", "list", "--base-dir", base, "--project", binding.project, "--json"]));
    if (!Array.isArray(threads))
      return null;
    const attached = threads.filter((item) => item?.worktreePath === worktree);
    if (attached.length !== 1 || attached[0].threadId !== threadId)
      return null;
  }
  return observed;
}

// role-binding.mjs
import { readFile as readFile2 } from "node:fs/promises";

// ../scripts/agy-usage.js
import * as fs from "node:fs";
import * as nodePath from "node:path";

// ../scripts/quota-pace.js
var LABS = ["claude", "openai", "google"];
var DRIVERS = { claude: "claudeAgent", openai: "codex", google: "antigravity" };
var LAB_OF = { claudeAgent: "claude", codex: "openai", antigravity: "google" };
var WEIGHTS = { claude: 0.58, openai: 0.21, google: 0.21 };
var FRESH_TTL = 90000;
var AGY_FRESH_TTL = 390000;
var STALE_TTL = 6 * 3600000;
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
  if (IDS.includes(id))
    return id;
  if (!id.startsWith("seven_day_"))
    return kind;
  const text = `${id} ${w.label ?? ""}`;
  return /fable/i.test(text) ? "seven_day_fable" : /opus/i.test(text) ? "seven_day_opus" : "seven_day_other";
}
function normalizeWindow(w) {
  if (!plain(w))
    return null;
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
  if (!percent(w?.usedPercent) || !(w.windowDurationMins > 0) || !Number.isFinite(w.windowDurationMins))
    return null;
  const span = w.windowDurationMins * 60000;
  const spanHours = w.windowDurationMins / 60;
  const reset = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : Number.NaN;
  const timed = Number.isFinite(reset) && reset > now && reset - now <= span;
  const elapsed = timed ? Math.min(1, Math.max(0, 1 - (reset - now) / span)) : 0;
  const used = w.usedPercent;
  const remaining = 100 - used;
  const quotaPressure = timed ? remaining / Math.max((reset - now) / 3600000, 0.1 * spanHours) / (100 / spanHours) : remaining / 50;
  return { used, remaining, elapsed, timed, quotaPressure };
}
function paceAccount(account, now) {
  const u = account?.usageLimits;
  if (!u || u.unavailable || !Array.isArray(u.windows) || !u.windows.every(plain))
    return { unavailable: true };
  const weeklyRaw = u.windows.filter((w) => w?.kind === "weekly" && !isScoped(w));
  const sessionRaw = u.windows.filter((w) => w?.kind === "session");
  const weekly = weeklyRaw.map((w) => pace(w, now));
  const session = sessionRaw.map((w) => pace(w, now));
  if (weekly.length !== 1 || session.length > 1 || [...weekly, ...session].includes(null))
    return { unavailable: true };
  const corroboration = WEEKLY_ONLY[account.driver];
  if (corroboration && !session.length && u.notApplicable?.session !== corroboration)
    return { unavailable: true };
  const applicable = [weekly[0], ...session];
  const opus = u.windows.filter(isOpus).map((w) => pace(w, now));
  if (opus.includes(null))
    return { unavailable: true };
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
var atLeast = (value, threshold) => value >= threshold - 0.000000001;
var leads = (challenger, reference, gap) => challenger - reference >= gap * Math.max(1, reference) - 0.000000001;
var inBand = (candidate, leader, band) => leader - candidate <= band * Math.max(1, leader) + 0.000000001;
var expiredReset = (w, now) => typeof w?.resetsAt === "string" && Number.isFinite(Date.parse(w.resetsAt)) && Date.parse(w.resetsAt) <= now;
function activeSeatBlockRank(account, now) {
  const paced = paceAccount(account, now);
  if (paced.unavailable)
    return 0;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === "weekly" && !isScoped(w));
  const session = windows.find((w) => w?.kind === "session") ?? null;
  const opus = windows.filter(isOpus);
  const exhausted = weekly.usedPercent >= 99 && !expiredReset(weekly, now) || session && session.usedPercent >= 99 && !expiredReset(session, now) || opus.some((w) => w.usedPercent >= 100 && !expiredReset(w, now));
  if (exhausted)
    return BLOCK_RANK.exhausted;
  if (session && !atLeast(100 - session.usedPercent, 10) && !expiredReset(session, now))
    return BLOCK_RANK.throttled;
  if (!atLeast(100 - weekly.usedPercent, 10) && !expiredReset(weekly, now))
    return BLOCK_RANK.reserve;
  return 0;
}
function poolBasis(lab, accounts, { now = Date.now(), inventory = null } = {}) {
  const driver = DRIVERS[lab];
  const seen = new Set;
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
  const oldestCheckedAt = healthy.length ? new Date(Math.min(...healthy.map((h) => h.checkedMs))).toISOString() : null;
  return { driver, unique, duplicates, healthy, viable, degraded, inventoryFailed, oldestCheckedAt };
}
var unreset = (w, now) => typeof w?.resetsAt === "string" && Number.isFinite(Date.parse(w.resetsAt)) && Date.parse(w.resetsAt) > now;
function toHistoricalEntry(account, now) {
  const checkedAt = account?.usageLimits?.checkedAt ?? account?.checkedAt;
  const checkedMs = typeof checkedAt === "string" ? Date.parse(checkedAt) : Number.NaN;
  if (!Number.isFinite(checkedMs) || now - checkedMs < 0 || now - checkedMs > STALE_TTL)
    return null;
  const paced = paceAccount(account, checkedMs);
  if (paced.unavailable)
    return null;
  const windows = account.usageLimits.windows;
  const weekly = windows.find((w) => w?.kind === "weekly" && !isScoped(w));
  const session = windows.find((w) => w?.kind === "session") ?? null;
  const opus = windows.filter(isOpus);
  return { paced, weekly, session, opus, checkedMs };
}
var seatExhaustionUnexpired = (h, decisionNow) => h.weekly.usedPercent >= 99 && unreset(h.weekly, decisionNow) || h.session && h.session.usedPercent >= 99 && unreset(h.session, decisionNow) || h.opus.some((w) => w.usedPercent >= 100 && unreset(w, decisionNow));
function historicalSeatBlockRank(account, now, decisionNow = now) {
  const h = toHistoricalEntry(account, now);
  if (!h)
    return 0;
  if (!h.paced.viable && seatExhaustionUnexpired(h, decisionNow))
    return BLOCK_RANK.exhausted;
  if (h.session && !atLeast(h.paced.sessionRemaining, 10) && unreset(h.session, decisionNow))
    return BLOCK_RANK.throttled;
  if (!atLeast(h.paced.remaining, 10) && unreset(h.weekly, decisionNow))
    return BLOCK_RANK.reserve;
  return 0;
}
function historicalBlockState(degraded, now, cohort = undefined, decisionNow = now) {
  const usableHist = [];
  for (const { account } of degraded) {
    const entry = toHistoricalEntry(account, now);
    if (entry)
      usableHist.push(entry);
  }
  if (!usableHist.length)
    return { stale: false, state: null };
  const seatExhausted = (h) => seatExhaustionUnexpired(h, decisionNow);
  if (usableHist.length === degraded.length && usableHist.every((h) => !h.paced.viable && seatExhausted(h))) {
    return { stale: true, state: "exhausted" };
  }
  let hist;
  if (cohort === null) {
    return { stale: true, state: null };
  }
  if (cohort !== undefined) {
    if (!Array.isArray(cohort) || !cohort.length)
      return { stale: true, state: null };
    hist = [];
    for (const account of cohort) {
      const entry = toHistoricalEntry(account, now);
      if (!entry)
        return { stale: true, state: null };
      hist.push(entry);
    }
  } else {
    const uniqueCheckedMs = new Set(usableHist.map((h) => h.checkedMs));
    if (uniqueCheckedMs.size !== 1)
      return { stale: true, state: null };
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
function pacePool(lab, accounts, { now = Date.now(), decisionNow = now, holdUntil = null, inventory = null, cohort = undefined, readingClock = false } = {}) {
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
  if (lab === "claude")
    pool.fable = fableGate(basis.viable.map((h) => h.paced), pool);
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
function pacePools(accounts, { now = Date.now(), decisionNow = now, holds = {}, inventory = null, cohorts = undefined, readingClock = false } = {}) {
  return Object.fromEntries(LABS.map((lab) => [
    lab,
    pacePool(lab, accounts.filter((a) => a.driver === DRIVERS[lab]), {
      now,
      decisionNow,
      holdUntil: holds[lab] ?? null,
      inventory,
      cohort: cohorts ? cohorts[DRIVERS[lab]] ?? null : undefined,
      readingClock
    })
  ]));
}
var share = (p) => (WEIGHTS[p.lab] ?? 0) * (p.remaining ?? 0);
function leader(pools, prefer) {
  const measured = pools.filter((p) => Number.isFinite(p?.quotaPressure));
  if (!measured.length) {
    return [...pools].sort((a, b) => Number(b.lab === prefer) - Number(a.lab === prefer) || LABS.indexOf(a.lab) - LABS.indexOf(b.lab))[0];
  }
  const top = Math.max(...measured.map((p) => p.quotaPressure));
  return measured.filter((p) => inBand(p.quotaPressure, top, 0.06)).sort((a, b) => Number(b.lab === prefer) - Number(a.lab === prefer) || share(b) - share(a) || LABS.indexOf(a.lab) - LABS.indexOf(b.lab))[0];
}
function rank(pools, prefer = null) {
  const left = [...pools];
  const out = [];
  while (left.length)
    out.push(...left.splice(left.indexOf(leader(left, prefer)), 1));
  return out;
}

// ../scripts/agy-usage.js
var INSTANCE_ID = /^[a-zA-Z0-9_-]+$/;
var UNAVAILABLE = Object.freeze({ accounts: [], error: "antigravity usage unavailable" });
var plain2 = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var percent2 = (v) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= 100;
var canonicalIso = (v) => {
  if (typeof v !== "string")
    return Number.NaN;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v ? ms : Number.NaN;
};
function verifyRegularFile(filePath) {
  const raw = nodePath.isAbsolute(filePath) ? filePath : `${process.cwd()}/${filePath}`;
  for (const candidate of [raw, nodePath.resolve(raw)]) {
    const parts = candidate.split("/").filter(Boolean);
    let at = "";
    for (let i = 0;i < parts.length; i++) {
      at += `/${parts[i]}`;
      const info = fs.lstatSync(at);
      if (i < parts.length - 1 ? !info.isDirectory() : !info.isFile())
        return null;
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
    if (!target)
      return { ...UNAVAILABLE, accounts: [] };
    const data = JSON.parse(fs.readFileSync(target, "utf8"));
    if (!plain2(data))
      return { ...UNAVAILABLE, accounts: [] };
    if (data.driver !== undefined && data.driver !== "antigravity")
      return { ...UNAVAILABLE, accounts: [] };
    if (data.instanceId !== undefined && data.instanceId !== instanceId)
      return { ...UNAVAILABLE, accounts: [] };
    const u = data.usageLimits;
    if (!plain2(u) || u.unavailable || !Array.isArray(u.windows) || !u.windows.every(plain2)) {
      return { ...UNAVAILABLE, accounts: [] };
    }
    const checkedMs = canonicalIso(u.checkedAt);
    const age = now - checkedMs;
    if (!Number.isFinite(checkedMs) || age < 0 || age > AGY_FRESH_TTL) {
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
    if (weeklies.length !== 1 || sessions.length > 1)
      return { ...UNAVAILABLE, accounts: [] };
    const [weekly] = weeklies;
    if (weekly.windowDurationMins !== 10080 || !percent2(weekly.usedPercent))
      return { ...UNAVAILABLE, accounts: [] };
    const readings = [normalizeWindow({ ...weekly, id: "gemini_weekly", kind: "weekly", windowDurationMins: 10080 })];
    if (sessions.length === 1) {
      const [session] = sessions;
      if (session.windowDurationMins !== 300 || !percent2(session.usedPercent))
        return { ...UNAVAILABLE, accounts: [] };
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

// ../scripts/quota-cache.js
import * as fs2 from "node:fs";
import * as nodePath2 from "node:path";
var MAX_FUTURE_SKEW_MS = 5 * 60000;
var ALL_DRIVERS = Object.values(DRIVERS);
var HUB_DRIVERS = ["claudeAgent", "codex"];
var iso = (ms) => new Date(ms).toISOString();
var empty = () => ({ version: 1, fetchedAt: null, accounts: {}, inventory: {}, holds: {} });
var plainObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
var canonical = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && iso(Date.parse(v)) === v;
function sanitizeHistoryOnRead(raw) {
  if (!plainObj(raw))
    return;
  const out = {};
  for (const d of HUB_DRIVERS) {
    const h = raw[d];
    if (!plainObj(h))
      continue;
    const next = {};
    if (canonical(h.listedAt))
      next.listedAt = h.listedAt;
    if (canonical(h.measuredAt))
      next.measuredAt = h.measuredAt;
    for (const field of ["goodAt", "absentAt"]) {
      if (!plainObj(h[field]))
        continue;
      const map = {};
      for (const [k, v] of Object.entries(h[field])) {
        if (typeof k === "string" && k && canonical(v))
          map[k] = v;
      }
      if (Object.keys(map).length)
        next[field] = map;
    }
    if (Object.keys(next).length)
      out[d] = next;
  }
  return Object.keys(out).length ? out : undefined;
}
function defaultCachePath(env = process.env) {
  return `${env.XDG_CACHE_HOME ?? `${env.HOME}/.cache`}/axstack/quota.json`;
}
function refuseLink(path) {
  try {
    if (fs2.lstatSync(path).isSymbolicLink())
      throw Error(`quota cache symlink refused: ${path}`);
  } catch (error) {
    if (error.code !== "ENOENT")
      throw error;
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
    if (hasValidHolds)
      recovered.holds = data.holds;
    if (hasValidRebalance)
      recovered.rebalance = data.rebalance;
    return { ok: false, missing: false, ioError: false, error: "quota cache invalid", cache: recovered };
  }
  if (!hasValidRebalance)
    delete data.rebalance;
  if (data.cohorts !== undefined && !plainObj(data.cohorts)) {
    delete data.cohorts;
  }
  if (data.history !== undefined) {
    const cleanHistory = sanitizeHistoryOnRead(data.history);
    if (cleanHistory)
      data.history = cleanHistory;
    else
      delete data.history;
  }
  if (!plainObj(data.inventory))
    data.inventory = {};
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
var isVerifiedPersisted = (cache, entry, now) => Boolean(entry && persistedWithWindows(entry, now) && (entry.verified === true || persistedStamp(entry.attempt, now) && entry.attempt.ok === true && persistedStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true));
var isPersistedHealthy = (cache, entry, now) => {
  if (!entry || !persistedWithWindows(entry, now))
    return false;
  const healthyNow = within(entry, now) && age(entry, now) <= freshTtlFor(entry.driver) && validStamp(entry.attempt, now) && entry.attempt.ok === true && validStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true;
  if (healthyNow)
    return true;
  const checkedMs = Date.parse(entry.checkedAt);
  return checkedMs > now && persistedStamp(entry.attempt, now) && entry.attempt.ok === true && persistedStamp(cache?.inventory?.[entry.driver], now) && cache.inventory[entry.driver].ok === true;
};
function persistedBlockRank(cache, entry, now) {
  if (!entry || !persistedWithWindows(entry, now))
    return 0;
  if (isPersistedHealthy(cache, entry, now))
    return activeSeatBlockRank(entry, now);
  return historicalSeatBlockRank(entry, Math.max(now, Date.parse(entry.checkedAt)), now);
}
function windowBlock(w, at, nonExhaustedRank, requireReset) {
  if (!w || typeof w.usedPercent !== "number")
    return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  const resetMs = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : Number.NaN;
  const hasReset = Number.isFinite(resetMs);
  if (hasReset ? resetMs <= at : requireReset)
    return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  const rank2 = w.usedPercent >= 99 ? BLOCK_RANK.exhausted : !atLeast(100 - w.usedPercent, 10) ? nonExhaustedRank : 0;
  if (!rank2)
    return { rank: 0, resetsAt: Number.NEGATIVE_INFINITY };
  return { rank: rank2, resetsAt: hasReset ? resetMs : Number.NEGATIVE_INFINITY };
}
function windowBlocks(account, at, requireReset = false) {
  const none = {
    weekly: { rank: 0, resetsAt: Number.NEGATIVE_INFINITY },
    session: { rank: 0, resetsAt: Number.NEGATIVE_INFINITY }
  };
  if (!account || paceAccount(account, at).unavailable)
    return none;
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
  if (!cohortMembersIntact(prevCohort, prevAccounts, driver, now, persistedWithWindows))
    return null;
  if (!prevCohort.members.every(({ key }) => {
    const prevEntry = prevAccounts[key];
    return historicalSeatBlockRank(prevEntry, Math.max(now, Date.parse(prevEntry.checkedAt)), now) > 0;
  }))
    return null;
  const remaining = prevCohort.members.filter(({ key, checkedAt }) => {
    if (!Object.hasOwn(nextAccounts, key))
      return false;
    const entry = nextAccounts[key];
    return Boolean(entry && entry.driver === driver && persistedWithWindows(entry, now) && entry.checkedAt === checkedAt);
  });
  return remaining.length ? { at: prevCohort.at, members: remaining } : null;
}
var hasFailedAttempt = (e, now) => ALL_DRIVERS.includes(e?.driver) && validStamp(e?.attempt, now) && e.attempt.ok === false;
var hasPersistedFailedAttempt = (e, now) => ALL_DRIVERS.includes(e?.driver) && persistedStamp(e?.attempt, now) && e.attempt.ok === false;
var demoteFailed = (e) => ({ driver: e.driver, attempt: { at: e.attempt.at, ok: false } });
function validCohortEntry(c, now, checkTime) {
  if (!c || typeof c !== "object" || Array.isArray(c))
    return false;
  if (!checkTime(c.at, now) || !Array.isArray(c.members) || !c.members.length)
    return false;
  const seen = new Set;
  for (const m of c.members) {
    if (!m || typeof m !== "object" || Array.isArray(m))
      return false;
    if (typeof m.key !== "string" || !m.key || seen.has(m.key))
      return false;
    if (!checkTime(m.checkedAt, now))
      return false;
    seen.add(m.key);
  }
  return true;
}
function cohortMembersIntact(cohort, accounts, driver, now, checkEntry) {
  if (!cohort || !accounts)
    return false;
  return cohort.members.every(({ key, checkedAt }) => {
    if (!Object.hasOwn(accounts, key))
      return false;
    const entry = accounts[key];
    return Boolean(entry && entry.driver === driver && checkEntry(entry, now) && entry.checkedAt === checkedAt);
  });
}
function legacyCohort(cache, driver, now, isValid = restorableWithWindows) {
  if (!cache || cache.cohorts !== undefined)
    return null;
  const entries = Object.entries(cache.accounts ?? {}).filter(([, e]) => e?.driver === driver && isValid(e, now));
  if (!entries.length)
    return null;
  if (new Set(entries.map(([, e]) => e.checkedAt)).size !== 1)
    return null;
  return {
    at: entries[0][1].checkedAt,
    members: entries.map(([key, e]) => ({ key, checkedAt: e.checkedAt }))
  };
}
function mergeInventory(target, driver, candidate, now) {
  if (!ALL_DRIVERS.includes(driver) || !validStamp(candidate, now))
    return;
  const prev = target[driver];
  if (prev && Date.parse(prev.at) > Date.parse(candidate.at))
    return;
  target[driver] = { at: candidate.at, ok: candidate.ok };
}
function sanitize(a, now) {
  const u = a.usageLimits;
  const at = Date.parse(u.checkedAt);
  if (!Number.isFinite(at) || at > now)
    return null;
  const checkedAt = iso(at);
  const verified = u.notApplicable?.session === WEEKLY_ONLY[a.driver] ? { notApplicable: { session: WEEKLY_ONLY[a.driver] } } : {};
  return { driver: a.driver, checkedAt, usageLimits: { checkedAt, windows: u.windows.map(normalizeWindow), ...verified } };
}
function sanitizeHistoryMap(map, now) {
  if (!plainObj(map))
    return {};
  const out = {};
  for (const [k, v] of Object.entries(map)) {
    if (typeof k === "string" && k && validPersistedAt(v, now))
      out[k] = v;
  }
  return out;
}
function sanitizeDriverHistory(raw, now) {
  if (!plainObj(raw))
    return { listedAt: undefined, measuredAt: undefined, goodAt: {}, absentAt: {} };
  return {
    listedAt: validPersistedAt(raw.listedAt, now) ? raw.listedAt : undefined,
    measuredAt: validPersistedAt(raw.measuredAt, now) ? raw.measuredAt : undefined,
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
  const prevMeasuredMs = nextMeasuredAt ? Date.parse(nextMeasuredAt) : cache?.cohorts !== undefined && prevCohort ? Date.parse(prevCohort.at) : Number.NEGATIVE_INFINITY;
  const incomingValid = incoming.filter((item) => item.entry);
  const successfulKeys = new Set(incomingValid.length ? poolBasis(LAB_OF[driver], incomingValid.map(({ key, entry }) => ({
    id: key,
    driver,
    attempt: { at: iso(now), ok: true },
    usageLimits: entry.usageLimits
  })), { now, inventory: { [driver]: { at: iso(now), ok: true } } }).healthy.map((h) => h.account.id) : []);
  const successful = incomingValid.filter((item) => successfulKeys.has(item.key));
  const listedKeys = new Set(incoming.map((item) => item.key));
  const retroInvalidatedKeys = new Set;
  if (isRefreshed) {
    if (now >= prevListedMs) {
      nextListedAt = iso(now);
      for (const [key, entry] of Object.entries(nextAccounts)) {
        if (listedKeys.has(key))
          continue;
        const seatStampMs = Math.max(persistedStamp(entry.attempt, now) ? Date.parse(entry.attempt.at) : Number.NEGATIVE_INFINITY, isVerifiedPersisted(cache, entry, now) ? Date.parse(entry.checkedAt) : Number.NEGATIVE_INFINITY, validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Number.NEGATIVE_INFINITY);
        if (!(seatStampMs > now))
          delete nextAccounts[key];
      }
      if (Number.isFinite(prevListedMs) && prevListedMs < now) {
        for (const key of listedKeys) {
          if (Object.hasOwn(prevAccounts, key))
            continue;
          const prevAbsMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
          if (prevListedMs > prevAbsMs)
            nextAbsentAt[key] = iso(prevListedMs);
        }
      }
    } else {
      for (const [key, entry] of Object.entries(nextAccounts)) {
        if (listedKeys.has(key))
          continue;
        const prevAbsMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
        if (now > prevAbsMs)
          nextAbsentAt[key] = iso(now);
        const absMs = Date.parse(nextAbsentAt[key]);
        if (persistedWithWindows(entry, now)) {
          const winMs = validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Date.parse(entry.checkedAt);
          if (winMs <= absMs) {
            retroInvalidatedKeys.add(key);
            delete nextGoodAt[key];
            if (hasPersistedFailedAttempt(entry, now))
              nextAccounts[key] = demoteFailed(entry);
            else
              delete nextAccounts[key];
          }
        }
      }
    }
  }
  if (isRefreshed)
    mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
  if (invUpdate)
    mergeInventory(inventory, driver, invUpdate, now);
  for (const { key, ok, entry } of incoming) {
    if (prevListedMs > now && !Object.hasOwn(nextAccounts, key))
      continue;
    const absMs = validPersistedAt(nextAbsentAt[key], now) ? Date.parse(nextAbsentAt[key]) : Number.NEGATIVE_INFINITY;
    if (now <= absMs)
      continue;
    const prev = nextAccounts[key];
    const prevAttemptMs = persistedStamp(prev?.attempt, now) ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY;
    const prevHasWindows = Boolean(prev && persistedWithWindows(prev, now));
    if (entry && successfulKeys.has(key)) {
      let prevGoodMs = validPersistedAt(nextGoodAt[key], now) ? Date.parse(nextGoodAt[key]) : Number.NEGATIVE_INFINITY;
      if (prevGoodMs === Number.NEGATIVE_INFINITY && prev && isVerifiedPersisted(cache, prev, now)) {
        prevGoodMs = Math.max(Date.parse(prev.checkedAt), persistedStamp(prev.attempt, now) && prev.attempt.ok === true ? Date.parse(prev.attempt.at) : Number.NEGATIVE_INFINITY);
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
      if (prevAttemptMs > now)
        continue;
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
      return Boolean(saved && persistedWithWindows(saved, now) && saved.checkedAt === entry.checkedAt && nextGoodAt[key] === iso(now));
    });
    if (surviving.length === successful.length) {
      nextCohort = {
        at: iso(now),
        members: successful.map(({ key, entry }) => ({ key, checkedAt: entry.checkedAt }))
      };
    } else {
      const evalAt = Math.max(now, prevListedMs);
      const allBlocked = successful.every(({ entry }) => historicalSeatBlockRank(entry, evalAt, evalAt) > 0);
      nextCohort = allBlocked && surviving.length > 0 ? { at: iso(now), members: surviving.map(({ key, entry }) => ({ key, checkedAt: entry.checkedAt })) } : undefined;
    }
  }
  if (!cohortReplaced && nextCohort) {
    if (nextCohort.members.some((m) => retroInvalidatedKeys.has(m.key)) || !cohortMembersIntact(nextCohort, nextAccounts, driver, now, persistedWithWindows)) {
      const evalAt = Math.max(now, prevListedMs);
      nextCohort = isRefreshed ? shrinkBlockedCohort(nextCohort, cache.accounts ?? {}, nextAccounts, driver, evalAt) ?? undefined : undefined;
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
  if (validPersistedAt(nextListedAt, now))
    nextHistory.listedAt = nextListedAt;
  if (validPersistedAt(nextMeasuredAt, now))
    nextHistory.measuredAt = nextMeasuredAt;
  if (Object.keys(finalGoodAt).length)
    nextHistory.goodAt = finalGoodAt;
  if (Object.keys(finalAbsentAt).length)
    nextHistory.absentAt = finalAbsentAt;
  return {
    accounts: nextAccounts,
    cohort: nextCohort,
    history: Object.keys(nextHistory).length ? nextHistory : undefined,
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
      if (listedKeys.has(key))
        continue;
      const entryAt = Math.max(persistedStamp(entry.attempt, now) ? Date.parse(entry.attempt.at) : Number.NEGATIVE_INFINITY, isVerifiedPersisted(cache, entry, now) ? Date.parse(entry.checkedAt) : Number.NEGATIVE_INFINITY);
      if (!(entryAt > now || prevInvAt > now))
        delete nextAccounts[key];
    }
  }
  if (isRefreshed)
    mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
  if (invUpdate)
    mergeInventory(inventory, driver, invUpdate, now);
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
        if (fresh)
          acceptedMembers.push({ key, checkedAt: entry.checkedAt });
        if (!isRefreshed && !invUpdate && !inventory[driver]) {
          mergeInventory(inventory, driver, { at: iso(now), ok: true }, now);
        }
      };
      const prevRequireReset = !isPersistedHealthy(cache, prev, now);
      if (!prevVerified || pubMs > prevCheckedMs) {
        const attempt = prevAttemptMs > now ? prev.attempt : { at: iso(now), ok: true };
        accept(attempt);
      } else if (prevCheckedMs > pubMs && hasUncoveredBlock(prev, entry, now, prevRequireReset)) {} else if (prevInvAt > now || prevAttemptMs > now) {
        const evalAt = Math.max(now, prevCheckedMs);
        if (!hasUncoveredBlock(prev, entry, evalAt, prevRequireReset) && hasUncoveredBlock(entry, prev, evalAt, false)) {
          const attempt = prevAttemptMs > now && prev?.attempt?.ok === false ? prev.attempt : { at: iso(now), ok: true };
          accept(attempt);
        }
      } else {
        accept({ at: iso(now), ok: true });
      }
    } else if (!ok) {
      if (prevAttemptMs > now)
        continue;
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
    nextCohort = isRefreshed ? shrinkBlockedCohort(nextCohort, cache.accounts ?? {}, nextAccounts, driver, now) ?? undefined : undefined;
  }
  return { accounts: nextAccounts, cohort: nextCohort, wroteVerified };
}
function mergeCache(cache, accounts, now, { refreshed = [], inventoryUpdate = {}, keyOf } = {}) {
  if (typeof keyOf !== "function")
    throw Error("mergeCache requires keyOf");
  const prevByDriver = Object.fromEntries(ALL_DRIVERS.map((d) => [d, {}]));
  for (const [key, e] of Object.entries(cache?.accounts ?? {})) {
    if (!ALL_DRIVERS.includes(e?.driver))
      continue;
    const hasWin = persistedWithWindows(e, now);
    const hasFail = hasPersistedFailedAttempt(e, now);
    if (!hasWin && !hasFail)
      continue;
    prevByDriver[e.driver][key] = hasWin ? withVerified(cache, e, now) : demoteFailed(e);
  }
  const inventory = Object.fromEntries(Object.entries(cache?.inventory ?? {}).filter(([d, v]) => ALL_DRIVERS.includes(d) && persistedStamp(v, now)));
  const prevCohorts = {};
  if (cache?.cohorts === undefined) {
    for (const d of ALL_DRIVERS) {
      const legacy = legacyCohort(cache, d, now, restorableWithWindows);
      if (legacy)
        prevCohorts[d] = legacy;
    }
  } else if (plainObj(cache.cohorts)) {
    for (const [d, c] of Object.entries(cache.cohorts)) {
      if (ALL_DRIVERS.includes(d) && validCohortEntry(c, now, validPersistedAt)) {
        prevCohorts[d] = { at: c.at, members: c.members.map(({ key, checkedAt }) => ({ key, checkedAt })) };
      }
    }
  }
  const incomingByDriver = Object.fromEntries(ALL_DRIVERS.map((d) => [d, []]));
  const seen = new Set;
  for (const a of accounts ?? []) {
    if (!ALL_DRIVERS.includes(a?.driver))
      continue;
    const key = keyOf(a);
    if (seen.has(key))
      continue;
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
    if (res.cohort)
      nextCohorts[driver] = res.cohort;
    if (res.history)
      nextHistory[driver] = res.history;
    if (res.wroteVerified)
      wroteVerified = true;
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
  if (agyRes.cohort)
    nextCohorts.antigravity = agyRes.cohort;
  if (agyRes.wroteVerified)
    wroteVerified = true;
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
    if (drivers && !drivers.includes(e?.driver))
      continue;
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
    if (restorableWithWindows(e, now))
      accounts[key] = e;
    else if (hasFailedAttempt(e, now))
      accounts[key] = demoteFailed(e);
  }
  const inventory = Object.fromEntries(Object.entries(cache.inventory ?? {}).filter(([d, v]) => ALL_DRIVERS.includes(d) && validStamp(v, now)));
  const out = { ...cache, accounts, inventory };
  if (cache.cohorts !== undefined) {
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
  if (!cache || typeof cache !== "object")
    return;
  let cohort;
  if (cache.cohorts === undefined) {
    cohort = legacyCohort(cache, driver, now, restorableWithWindows);
  } else {
    if (!cache.cohorts || typeof cache.cohorts !== "object" || Array.isArray(cache.cohorts))
      return null;
    cohort = cache.cohorts[driver];
    if (!validCohortEntry(cohort, now, validAt))
      return null;
  }
  if (!cohort || !cohortMembersIntact(cohort, cache.accounts, driver, now, restorableWithWindows))
    return null;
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
  if (!cache || typeof cache !== "object")
    return;
  return Object.fromEntries(ALL_DRIVERS.map((d) => [d, cohortFor(cache, d, now)]));
}
function supersededClock(merged, localAccounts, driver, now, { live = false, keyOf } = {}) {
  if (!merged || typeof merged !== "object" || !ALL_DRIVERS.includes(driver))
    return null;
  let maxMs = Number.NEGATIVE_INFINITY;
  const bump = (ts) => {
    if (validPersistedAt(ts, now))
      maxMs = Math.max(maxMs, Date.parse(ts));
  };
  if (persistedStamp(merged.inventory?.[driver], now))
    bump(merged.inventory[driver].at);
  if (validCohortEntry(merged.cohorts?.[driver], now, validPersistedAt))
    bump(merged.cohorts[driver].at);
  const hist = merged.history?.[driver];
  if (plainObj(hist)) {
    bump(hist.listedAt);
    bump(hist.measuredAt);
    if (plainObj(hist.goodAt))
      for (const ts of Object.values(hist.goodAt))
        bump(ts);
    if (plainObj(hist.absentAt))
      for (const ts of Object.values(hist.absentAt))
        bump(ts);
  }
  for (const e of Object.values(merged.accounts ?? {})) {
    if (e?.driver !== driver)
      continue;
    if (persistedStamp(e.attempt, now))
      bump(e.attempt.at);
    if (isVerifiedPersisted(merged, e, now))
      bump(e.checkedAt);
  }
  const newerStamp = maxMs > now;
  let newerLiveReading = false;
  if (live && Array.isArray(localAccounts)) {
    if (typeof keyOf !== "function")
      throw Error("supersededClock requires keyOf for live reconciliation");
    for (const a of localAccounts) {
      if (a?.driver !== driver || a.attempt?.ok === false || !usable(a, now))
        continue;
      const localMs = Date.parse(a.usageLimits?.checkedAt);
      if (!Number.isFinite(localMs))
        continue;
      const k = keyOf(a);
      if (!Object.hasOwn(merged.accounts ?? {}, k))
        continue;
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
  if (clock === null)
    return { pool: localPool, superseded: false };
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
    if (localRank >= diskRank)
      return { pool: localPool, superseded: false };
    return { pool: diskPool, superseded: true };
  }
  const diskInventoryFailed = cleanDisk.inventory?.[driver]?.ok === false;
  const projInventory = diskInventoryFailed ? { [driver]: { at: iso(now), ok: false } } : cleanDisk.inventory?.[driver]?.ok === true ? { [driver]: { at: iso(now), ok: true } } : {};
  const ownHealthyByKey = new Map;
  if (localPool.knownAccounts > 0) {
    const driverLocal = Array.isArray(localAccounts) ? localAccounts.filter((a) => a?.driver === driver) : [];
    if (driverLocal.length > 0) {
      if (typeof keyOf === "function") {
        const localBasis = poolBasis(lab, driverLocal, { now, inventory: { [driver]: { at: iso(now), ok: true } } });
        for (const { account } of localBasis.healthy)
          ownHealthyByKey.set(keyOf(account), account);
      }
    } else {
      const cleanNow = restorableCache(authoritative, now);
      const cacheBasis = poolBasis(lab, fromCache(cleanNow, now, [driver]), { now, inventory: cleanNow.inventory });
      for (const { account } of cacheBasis.healthy)
        ownHealthyByKey.set(account.id, account);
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
    if (lab !== "claude" || !pool.fable)
      return pool;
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
    if (diskRank > projectedRank)
      return collapseBlock(diskPool.state);
    if (diskInventoryFailed && localLiveRank > Math.max(diskRank, projectedRank) && ownHealthyByKey.size > 0) {
      const diskById = new Map(diskRows.map((r) => [r.id, r]));
      const corroborated = [...ownHealthyByKey.entries()].every(([k, localRow]) => {
        const r = diskById.get(k);
        if (!r)
          return false;
        const diskMs = Date.parse(r.usageLimits?.checkedAt);
        const localMs = Date.parse(localRow.usageLimits?.checkedAt);
        return !(diskMs > localMs && activeSeatBlockRank(r, now) === 0);
      });
      if (corroborated)
        return collapseBlock(localPool.state);
    }
    if (projectedRank > 0 && projected.historicalBlock !== true) {
      const agreed = !diskInventoryFailed && projectedRank === localLiveRank && projectedRank === diskLiveRank && projected.knownAccounts === localPool.knownAccounts && projected.degradedAccounts === localPool.degradedAccounts;
      if (!agreed)
        return collapseBlock(projected.state);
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

// ../scripts/quota-pick.js
var MODELS = {
  neon: ["google", "antigravity", "gemini-4-neon", "thought_level"],
  astra: ["openai", "codex", "gpt-6.3-astra", "reasoningEffort"],
  opus: ["claude", "claudeAgent", "claude-opus-5-6", "effort"],
  fable: ["claude", "claudeAgent", "claude-fable-5-2", "effort"],
  sol: ["openai", "codex", "gpt-6.2-sol", "reasoningEffort"],
  haiku: ["claude", "claudeAgent", "claude-haiku-5-5", "effort"],
  sonnet: ["claude", "claudeAgent", "claude-sonnet-5-6", "effort"],
  luna: ["openai", "codex", "gpt-6-luna", "reasoningEffort"],
  terra: ["openai", "codex", "gpt-6.1-terra", "reasoningEffort"],
  helium: ["google", "antigravity", "gemini-helium", "thought_level"],
  hydrogen: ["google", "antigravity", "gemini-4-hydrogen", "thought_level"]
};
var DISCOVERY_SCOPES = ["proposal:scout", "proposal:research", "proposal:budget-research", "race-author"];
var SCOPES = {
  sol: ["axstack-author", "proposal:research"],
  haiku: ["axstack-sweeper", "proposal:scout", "proposal:budget-research"],
  sonnet: ["proposal:research"],
  luna: ["proposal:scout"],
  terra: ["proposal:budget-research"],
  helium: [...DISCOVERY_SCOPES, "classification"],
  hydrogen: DISCOVERY_SCOPES
};
var SCOPED_EFFORTS = {
  sol: { "axstack-author": ["high"], "proposal:research": ["medium"] },
  neon: { "axstack-author": ["high"], "race-author": ["medium"] },
  hydrogen: { "race-author": ["medium"] }
};
var MAINTENANCE_TOKENS = 80000;
var COUNCIL_PHASES = {
  scout: { effort: "medium", seats: { claude: "haiku", openai: "luna", google: "helium" } },
  research: { effort: "medium", seats: { claude: "sonnet", openai: "sol", google: "helium" } },
  "budget-research": { effort: "medium", seats: { claude: "haiku", openai: "terra", google: "helium" } },
  alignment: { effort: "high", seats: { claude: "opus", openai: "astra", google: "neon" } },
  spec: { effort: "high", seats: { claude: "fable", openai: "astra", google: "neon" } },
  tickets: { effort: "high", seats: { claude: "opus", openai: "astra", google: "neon" } },
  recovery: { effort: "high", seats: { claude: "fable", openai: "astra", google: "neon" } }
};
var PHASES = ["scout", "research", "alignment", "spec", "tickets", "recovery"];
var JUDGES = { claude: "fable", openai: "astra", google: "neon" };
var MODEL_IDS = Object.fromEntries(Object.entries(MODELS).map(([key, [, , slug]]) => [key, slug]));
var KEY_BY_MODEL = Object.fromEntries(Object.entries(MODELS).map(([key, [, , slug]]) => [slug, key]));
var BLOCKED = new Set(["exhausted", "throttled", "reserve"]);
var KEY_OF = { claude: "opus", google: "neon", openai: "astra" };
function measuredPool(pool) {
  return ["ok", "behind"].includes(pool?.state) && Number.isFinite(pool.quotaPressure);
}
var REVIEWER_KEYS = ["neon", "astra", "opus"];
var REVIEWER_MODELS = Object.freeze([...new Set([...REVIEWER_KEYS, JUDGES.claude])].map((key) => MODELS[key][2]));
var ROLES = [
  "axstack-owner",
  "axstack-driver",
  "axstack-author",
  "axstack-reviewer",
  "axstack-scout",
  "axstack-verifier",
  "axstack-sweeper",
  "axstack-council"
];
var PREFER = {
  "axstack-owner": { "": ["claude"] },
  "axstack-driver": { "": ["openai"], performance: ["google"], investigation: ["google"] },
  "axstack-author": { "": ["openai"], complex: ["openai"], performance: ["google"], investigation: ["google"] },
  "axstack-reviewer": { "": ["openai", "google"], peer: ["google"] },
  "axstack-sweeper": { maintenance: ["claude"] }
};
var PURPOSES = ["performance", "investigation", "peer", "complex", "maintenance"];
function preferredLab(role, purpose, banned = new Set) {
  if (purpose === "planning")
    throw Error("purpose planning uses --council for three blind proposals");
  if (purpose !== undefined && !PURPOSES.includes(purpose))
    throw Error(`invalid purpose ${purpose}`);
  const labs = PREFER[role]?.[purpose ?? ""];
  if (purpose !== undefined && !labs)
    throw Error(`purpose ${purpose} does not apply to ${role}`);
  return labs?.find((lab) => !banned.has(lab)) ?? null;
}
var LAB_PATTERNS = [
  ["openai", /^gpt-\d+(\.\d+)*-(astra|sol|luna|terra)$/],
  ["claude", /^claude-(fable|opus|sonnet|haiku)-\d+(-\d+)*$/],
  ["google", new RegExp(`^(${MODELS.neon[2]}|${MODELS.helium[2]}|${MODELS.hydrogen[2]})$`)]
];
function labOf(value) {
  if (LABS.includes(value))
    return value;
  const lab = typeof value === "string" ? LAB_PATTERNS.find(([, id]) => id.test(value))?.[0] : null;
  if (!lab)
    throw Error(`invalid lab ${value}`);
  return lab;
}
function provenanceGap(o) {
  const review = o.role === "axstack-reviewer" && o.purpose !== "peer";
  return review && !o.authorLabs?.length ? "missing --author-lab" : null;
}
function checkRequest(o) {
  if (!ROLES.includes(o.role))
    throw Error(`unknown role ${o.role}`);
  preferredLab(o.role, o.purpose);
  for (const lab of [...o.authorLabs ?? [], ...o.exclude ?? []])
    labOf(lab);
  if (o.lab != null && !LABS.includes(o.lab))
    throw Error(`invalid lab ${o.lab}`);
  if (o.purpose === "complex" && o.lab != null && o.lab !== "openai") {
    throw Error(`purpose complex pins Astra medium and conflicts with --lab ${o.lab}`);
  }
  if (o.purpose === "maintenance" && !(Number.isSafeInteger(o.tokens) && o.tokens >= 0)) {
    throw Error("purpose maintenance requires --tokens");
  }
  councilPhase(o);
}
function councilPhase(o) {
  const panel = o.role === "axstack-council" || o.role === "axstack-scout";
  if (!panel) {
    if (o.phase !== undefined || o.budget)
      throw Error("--phase and --budget require --council");
    return null;
  }
  for (const [flag, value] of [
    ["--lab", o.lab],
    ["--mode", o.mode],
    ["--current", o.current],
    ["--author-lab", o.authorLabs],
    ["--exclude", o.exclude]
  ]) {
    if (Array.isArray(value) ? value.length : value != null)
      throw Error(`${flag} does not apply to a Council panel`);
  }
  if (o.budget !== undefined && typeof o.budget !== "boolean")
    throw Error("Council budget must be a boolean");
  const phase = o.phase ?? (o.role === "axstack-scout" ? "scout" : "spec");
  if (!PHASES.includes(phase))
    throw Error(`invalid phase ${phase}`);
  if (o.role === "axstack-scout" && phase !== "scout")
    throw Error("axstack-scout takes only --phase scout");
  if (o.budget && phase !== "research")
    throw Error("--budget applies only to --phase research");
  const key = o.budget ? "budget-research" : phase;
  if (Object.values(COUNCIL_PHASES[key].seats).includes("haiku") && !(Number.isSafeInteger(o.tokens) && o.tokens >= 0)) {
    throw Error(`--phase ${phase}${o.budget ? " --budget" : ""} requires --tokens for its Haiku proposal`);
  }
  return key;
}
function assertAllowed(target, scope = undefined) {
  const options = target?.options;
  const entries = options && typeof options === "object" && !Array.isArray(options) ? Object.entries(options) : [];
  const value = entries[0]?.[1];
  const family = /^claude-sonnet-/.test(target?.model) ? "sonnet" : /^gpt-[\d.]+-sol$/.test(target?.model) ? "sol" : KEY_BY_MODEL[target?.model];
  if (/^gemini-/i.test(target?.model) && !family)
    throw Error("unknown Gemini model");
  if (scope === "classification" && (!["helium", "neon"].includes(family) || entries[0]?.[0] !== "thought_level" || value !== "medium"))
    throw Error("invalid classification binding");
  if (SCOPES[family] && !SCOPES[family].includes(scope)) {
    throw Error(`${target.model} targets are limited to ${SCOPES[family].join(", ")}`);
  }
  if (family === "helium" && entries[0]?.[0] !== "thought_level")
    throw Error("Helium requires thought_level");
  const allowed = family === "helium" || /^claude-haiku-/.test(target?.model) ? ["medium"] : ["medium", "high"];
  if (entries.length !== 1 || !allowed.includes(value))
    throw Error(`banned effort ${value} for ${target?.model}`);
  const scoped = SCOPED_EFFORTS[family]?.[scope];
  if (scoped && !scoped.includes(value))
    throw Error(`${target.model} effort in ${scope} is limited to ${scoped.join(", ")}`);
  return target;
}
function instanceFor(settings, driver) {
  if (!settings)
    return { id: driver };
  const ids = Object.entries(settings.providerInstances ?? {}).filter(([, p]) => p?.enabled === true && p.driver === driver);
  if (ids.length !== 1)
    return { reason: ids.length ? `ambiguous enabled ${driver} instances` : `no enabled ${driver} instance` };
  return { id: ids[0][0] };
}
function catalogReason(catalogs, id, driver, model, option, value) {
  if (!Array.isArray(catalogs))
    return null;
  const c = catalogs.find((x) => x?.instanceId === id);
  if (!c || c.driver !== driver)
    return `catalog missing for ${id}`;
  if (c.enabled !== true || c.installed !== true || c.status !== "ready")
    return `catalog ${id} not ready`;
  const m = c.models?.find((x) => x.slug === model);
  if (!m)
    return `catalog lacks ${model}`;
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
function usable2(ctx, cands) {
  return cands.filter((c) => {
    if (c && BLOCKED.has(c.pool.state))
      ctx.excluded.push({ lab: c.lab, model: c.model, reason: `pool ${c.pool.state}` });
    return c && !BLOCKED.has(c.pool.state);
  });
}
var trusted = (c) => measuredPool(c.pool) && !c.pool.stale;
function best(ctx, cands, prefer = null) {
  const eligible = ctx.rebalance === "emergency" ? cands.filter((c) => c.pool.state === "ok") : cands;
  const measured = eligible.filter((c) => measuredPool(c.pool));
  const poolSet = measured.length ? measured : eligible;
  const own = poolSet.find((c) => c.lab === prefer);
  const yields = own && !trusted(own) && poolSet.some((c) => c !== own && trusted(c));
  const pools = poolSet.map((c) => c.pool);
  const leadingPool = rank(pools, yields ? null : prefer)[0];
  ctx.why = leadingPool && leadingPool !== rank(pools)[0] ? `preference: ${leadingPool.lab} inside 0.06x band` : "pacing: best paced pool";
  return poolSet.find((c) => c.pool === leadingPool) ?? null;
}
function firstHealthy(ctx, cands) {
  const open = usable2(ctx, cands);
  const healthy = open.find((c) => c.pool.state === "ok") ?? open.find((c) => c.pool.state === "unknown");
  if (!healthy)
    return best(ctx, open);
  ctx.why = "preference: first healthy in the fixed chain";
  return healthy;
}
function pinned(ctx, cands, why = "pin: required binding") {
  ctx.why = why;
  return usable2(ctx, cands)[0] ?? null;
}
var RETIRED_PINS = { "claude-opus-5-5": MODELS.opus[2] };
function ownerPick(ctx, current, prefer, opusEffort) {
  const cands = usable2(ctx, [candidate(ctx, "neon", "high"), candidate(ctx, "astra", "high"), candidate(ctx, "opus", opusEffort)]);
  const live = cands.filter((c) => {
    if (!measuredPool(c.pool))
      return true;
    if (atLeast(c.pool.quotaPressure, 0.6))
      return true;
    ctx.excluded.push({ lab: c.lab, model: c.model, reason: "quotaPressure below 0.60x" });
    return false;
  });
  const incumbent = RETIRED_PINS[current] ?? current;
  const kept = live.find((c) => c.model === incumbent);
  const ahead = kept ? live.filter((c) => measuredPool(c.pool) && (measuredPool(kept.pool) ? leads(c.pool.quotaPressure, kept.pool.quotaPressure, 0.2) : atLeast(c.pool.quotaPressure, 1.2))) : live;
  if (kept && !ahead.length) {
    ctx.why = "incumbent: no challenger leads by 0.20x";
    return kept;
  }
  return best(ctx, ahead, prefer);
}
function choose(role, ctx, o) {
  const high = (keys) => keys.map((k) => candidate(ctx, k, "high"));
  const prefer = preferredLab(role, o.purpose, ctx.banned);
  const opusEffort = o.security || o.scheduled ? "high" : "medium";
  const paced = (cands) => o.lab ? pinned(ctx, cands, `pin: --lab ${o.lab}`) : best(ctx, usable2(ctx, cands), prefer);
  switch (role) {
    case "axstack-owner":
      return ownerPick(ctx, o.current, prefer, opusEffort);
    case "axstack-driver":
      return paced((o.lab ? [KEY_OF[o.lab]] : ["astra", "opus", "neon"]).map((key) => candidate(ctx, key, key === "opus" ? opusEffort : "high")));
    case "axstack-author": {
      if (o.purpose === "complex")
        return pinned(ctx, [candidate(ctx, "astra", "medium")]);
      const keys = o.purpose === undefined ? { ...KEY_OF, openai: "sol" } : KEY_OF;
      return paced(high(o.lab ? [keys[o.lab]] : [keys.openai, "opus", "neon"]));
    }
    case "axstack-reviewer":
      for (const k of REVIEWER_KEYS) {
        if (ctx.banned.has(MODELS[k][0]))
          ctx.excluded.push({ lab: MODELS[k][0], model: MODELS[k][2], reason: "author or excluded lab" });
      }
      return best(ctx, usable2(ctx, high(REVIEWER_KEYS.filter((k) => !ctx.banned.has(MODELS[k][0])))), prefer);
    case "axstack-verifier":
      return pinned(ctx, [candidate(ctx, "astra", o.mode === "video" ? "high" : "medium")]);
    case "axstack-sweeper":
      if (o.purpose === "maintenance") {
        if (o.tokens > MAINTENANCE_TOKENS) {
          ctx.reason = "maintenance sweep above 80k tokens";
          return null;
        }
        return pinned(ctx, [candidate(ctx, "haiku", "medium")]);
      }
      return firstHealthy(ctx, ["neon", "opus", "astra"].map((k) => candidate(ctx, k, "medium")));
    default:
      throw Error(`unknown role ${role}`);
  }
}
function councilSeat(ctx, lab, key, effort, scope) {
  if (key !== "fable")
    return usable2(ctx, [candidate(ctx, key, effort, scope)])[0];
  const gate = ctx.pools?.claude?.fable?.councilOk !== false;
  const before = ctx.excluded.length;
  if (!gate)
    ctx.excluded.push({ lab, model: MODELS.fable[2], reason: "Fable council gate closed" });
  const fable = gate && usable2(ctx, [candidate(ctx, "fable", "high", scope)])[0];
  if (fable)
    return fable;
  const opus = usable2(ctx, [candidate(ctx, "opus", "high", scope)])[0];
  return opus && { ...opus, fallback: { from: MODELS.fable[2], reason: ctx.excluded[before]?.reason ?? "Fable unavailable" } };
}
function council(ctx, key, base, tokens) {
  const { effort, seats } = COUNCIL_PHASES[key];
  if (Object.values(seats).includes("haiku") && tokens > MAINTENANCE_TOKENS) {
    return { ...base, action: "held", reason: "Haiku proposal above 80k tokens" };
  }
  const bound = (kind, table, value, scope) => LABS.map((lab) => {
    const c = councilSeat(ctx, lab, table[lab], value, scope);
    if (!c)
      return { missing: `${kind} ${lab}` };
    return { lab, model: c.model, target: c.target, modelSelection: c.modelSelection, ...c.fallback ? { fallback: c.fallback } : {} };
  });
  const proposals = bound("proposal", seats, effort, `proposal:${key}`);
  const judges = bound("judge", JUDGES, "high", "judge");
  const missing = [...proposals, ...judges].filter((s) => s.missing).map((s) => s.missing);
  if (missing.length)
    return { ...base, action: "held", reason: `incomplete council: missing ${missing.join(", ")}` };
  return { ...base, action: "pick", reason: "pin: phase proposals and fresh judges", effort, proposals, judges };
}
function pick(o) {
  checkRequest(o);
  const gap = provenanceGap(o);
  if (gap)
    return { role: o.role, ...o.purpose === undefined ? {} : { purpose: o.purpose }, action: "held", reason: gap, excluded: [] };
  const banned = new Set(o.role === "axstack-reviewer" ? [...o.authorLabs ?? [], ...o.exclude ?? []].map(labOf) : []);
  const ctx = {
    role: o.role,
    rebalance: o.rebalance,
    pools: o.pools ?? {},
    settings: o.settings,
    catalogs: o.catalogs ?? null,
    excluded: [],
    banned,
    reason: null,
    why: null
  };
  const degraded = Object.values(ctx.pools).filter((p) => p?.degraded || p?.partial || p?.stale).map((p) => p.lab);
  const base = {
    role: o.role,
    ...o.purpose === undefined ? {} : { purpose: o.purpose },
    pools: ctx.pools,
    excluded: ctx.excluded,
    degraded
  };
  const key = councilPhase(o);
  if (key) {
    return council(ctx, key, { ...base, phase: key === "budget-research" ? "research" : key, budget: key === "budget-research" }, o.tokens);
  }
  const chosen = choose(o.role, ctx, o);
  if (!chosen)
    return { ...base, action: "held", reason: ctx.reason ?? `no eligible target for ${o.role}` };
  return { ...base, action: "pick", reason: ctx.why, lab: chosen.lab, target: chosen.target, modelSelection: chosen.modelSelection };
}

// ../scripts/pr-triage-binding.js
var HUB_DRIVERS2 = ["claudeAgent", "codex"];
var iso2 = (ms) => new Date(ms).toISOString();
async function sha256Hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
async function agyKeyResolver(providers) {
  const map = new Map;
  if (Array.isArray(providers)) {
    for (const p of providers) {
      if (p?.driver !== "antigravity" || typeof p.instanceId !== "string" || !p.instanceId)
        continue;
      const id = identity({ driver: "antigravity", id: p.instanceId });
      if (!map.has(id))
        map.set(id, await sha256Hex(id));
    }
  }
  return (a) => {
    const key = map.get(identity(a));
    if (!key)
      throw Error(`missing precomputed account key for ${identity(a)}`);
    return key;
  };
}
function workflowInputs(snapshot, providers, role, cachePath, t3BaseDir = undefined, keyOf = undefined) {
  if (!["axstack-owner", "axstack-sweeper"].includes(role) || snapshot?.version !== 1 || !Array.isArray(snapshot.roles) || !Array.isArray(providers))
    return null;
  const matches = snapshot.roles.filter((r) => r?.id === role);
  const seat = matches[0];
  const effort = role === "axstack-owner" ? "high" : "medium";
  if (matches.length !== 1 || seat.modeId !== "full-access" || seat.thinkingOptionId !== effort || seat.provider !== "antigravity" || seat.model !== "gemini-4-neon")
    return null;
  const ids = new Set;
  const catalogs = [];
  for (const p of providers) {
    if (!p?.instanceId || ids.has(p.instanceId))
      return null;
    ids.add(p.instanceId);
    if (!p.enabled || !p.installed || !["available", "ready"].includes(p.status) || p.availability === "unavailable" || p.supportsTextGeneration === false || p.supportedRuntimeModes && !p.supportedRuntimeModes.includes("full-access") || !Array.isArray(p.models))
      continue;
    catalogs.push({ ...p, status: "ready", models: p.models.filter((m) => m?.supportsTextGeneration !== false) });
  }
  const providerInstances = Object.fromEntries(providers.map((p) => [p.instanceId, p]));
  const now = Date.now();
  const cacheState = readCacheState(cachePath);
  if (!cacheState.ok && !cacheState.missing)
    return null;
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
    pools[lab] = reconcileDriverPool(driver, pools[lab], rawCache, [], now, holds[lab] ?? null, { live: false }).pool;
  }
  if (typeof t3BaseDir === "string" && t3BaseDir) {
    const agyAuthoritative = typeof keyOf === "function" ? mergeCache(rawCache, agyLocalAccounts, now, {
      refreshed: agyLocalAccounts.length ? ["antigravity"] : [],
      inventoryUpdate: { antigravity: inventory.antigravity },
      keyOf
    }) : rawCache;
    pools.google = reconcileDriverPool("antigravity", pools.google, agyAuthoritative, agyLocalAccounts, now, holds.google ?? null, { live: true, keyOf }).pool;
  } else {
    pools.google = reconcileDriverPool("antigravity", pools.google, rawCache, [], now, holds.google ?? null, { live: false }).pool;
  }
  return { cache, now, request: { role, current: seat.model, pools, settings: { providerInstances }, catalogs } };
}
async function resolveWorkflowSeat(snapshot, providers, role, cachePath = defaultCachePath(), t3BaseDir = undefined) {
  const keyOf = typeof t3BaseDir === "string" && t3BaseDir ? await agyKeyResolver(providers) : undefined;
  const inputs = workflowInputs(snapshot, providers, role, cachePath, t3BaseDir, keyOf);
  if (!inputs)
    return null;
  const result = pick({ ...inputs.request, scheduled: true });
  return result.action === "pick" && "target" in result ? bindingFor(result.target) : null;
}
function bindingFor({ providerInstanceId, model, options }) {
  return { model: {
    instanceId: providerInstanceId,
    model,
    options: Object.entries(options).map(([id, value]) => ({ id, value }))
  }, runtimeMode: "full-access" };
}
if (false) {}

// role-binding.mjs
async function workflowBinding(base, binding, role, cachePath = undefined) {
  try {
    const [roles, state] = await Promise.all([
      readFile2(binding.roles, "utf8"),
      readFile2(base + "/userdata/server-runtime.json", "utf8")
    ]);
    const { origin: runtimeOrigin, pid, startedAt } = json(state);
    const apiConfig = await runtimeRpc(binding, runtimeOrigin, "server.getConfig");
    const after = json(await readFile2(base + "/userdata/server-runtime.json", "utf8"));
    if (after?.pid !== pid || after?.startedAt !== startedAt || after?.origin !== runtimeOrigin)
      return null;
    return await resolveWorkflowSeat(json(roles), apiConfig?.providers, role, cachePath, base);
  } catch {
    return null;
  }
}

// release-reinstall-claims.mjs
var records = (host, release) => [
  T3.store.entry("release-reinstall:host:" + host, Schema.Json),
  T3.store.entry("release-reinstall:release:" + release + ":" + host, Schema.Json)
];
var matches = (entry, runId, release) => entry?.run === runId && entry.release === release;
function acquire(host, release, runId) {
  const [lease, operation] = records(host, release);
  return T3.store.transaction(Effect.gen(function* () {
    const owner = Option.getOrElse(yield* lease.get, () => null);
    const prior = Option.getOrElse(yield* operation.get, () => null);
    if (owner !== null) {
      if (!matches(owner, runId, release))
        return "claimed";
      if (!matches(prior, runId, release) || prior.phase !== owner.phase || !["reading", "writing"].includes(owner.phase))
        return "claim-unknown";
      return owner.phase;
    }
    if (matches(prior, runId, release) && prior.phase === "failed")
      return "failed";
    if (prior !== null && !["done", "failed"].includes(prior.phase))
      return "claim-unknown";
    const record = { release, run: runId, phase: "reading" };
    yield* operation.set(record);
    yield* lease.set(record);
    return record.phase;
  }));
}
function finish(host, release, runId, from, phase) {
  const [lease, operation] = records(host, release);
  return T3.store.transaction(Effect.gen(function* () {
    const owner = Option.getOrElse(yield* lease.get, () => null);
    const prior = Option.getOrElse(yield* operation.get, () => null);
    if (!matches(owner, runId, release) || !matches(prior, runId, release) || prior.phase !== from || owner.phase !== from)
      return false;
    const record = { release, run: runId, phase };
    yield* lease.set(phase === "writing" ? record : null);
    yield* operation.set(phase === "clear" ? null : record);
    return true;
  }));
}
function firstPause(runId, round) {
  const seen = T3.store.entry("release-reinstall:pause:" + runId + ":" + round, Schema.Boolean);
  return T3.store.transaction(Effect.gen(function* () {
    if (Option.isSome(yield* seen.get))
      return false;
    yield* seen.set(true);
    return true;
  }));
}

// release-reinstall-runtime.mjs
import { execFile as execFile2 } from "node:child_process";
import { lstat as lstat2, readFile as readFile3, realpath as realpath2 } from "node:fs/promises";
import { hostname } from "node:os";

// release-reinstall-host.sh
var release_reinstall_host_default = `set -u
set -o pipefail
export LC_ALL=C npm_config_registry=https://registry.npmjs.org
action=$1
host=$2
version=\${3:-}
global_bun=\${4:-}
data=$HOME/.local/share/axstack
cli=$HOME/.local/bin/axstack
global_cli=$HOME/.bun/bin/axstack
global_pkg=$HOME/.bun/install/global/node_modules/axstack

emit() { printf 'AXSTACK %s\\n' "$*"; }
hold() { emit "hold $1"; exit 0; }

stable_version() {
  [[ $1 =~ ^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$ ]]
}

stable_version "$version" || hold unknown
package_dir=$data/releases/$version/package

global_command() {
  "$bun" --no-env-file -e '
    import { realpathSync, statSync } from "node:fs";
    const root = realpathSync(Bun.argv[1]);
    const entry = (await Bun.file(root + "/package.json").json()).bin?.axstack;
    if (typeof entry !== "string" || entry.split("/").some(part =>
      !/^[a-zA-Z0-9._-]+$/.test(part) || part === "." || part === "..")) process.exit(1);
    const path = root + "/" + entry;
    if (realpathSync(path) !== path || !statSync(path).isFile()) process.exit(1);
    console.log(path);
  ' "$global_pkg" 2>/dev/null
}

package_version() {
  "$bun" --no-env-file -e '
    try {
      const manifest = await Bun.file(Bun.argv[1]).json();
      if (manifest.name !== "axstack" || typeof manifest.version !== "string") process.exit(1);
      console.log(manifest.version);
    } catch (error) {
      if (error.code === "ENOENT") console.log("absent");
      else process.exit(1);
    }
  ' "$1/package.json"
}

timer() {
  local active_status=0 enabled_status=0
  active=$(systemctl --user is-active "$1.timer" 2>/dev/null) || active_status=$?
  enabled=$(systemctl --user is-enabled "$1.timer" 2>/dev/null) || enabled_status=$?
  [[ $active != active || $active_status == 0 ]] || return 1
  [[ $enabled != enabled || $enabled_status == 0 ]] || return 1
  case "$active" in active|inactive|failed|activating|deactivating) ;; *) return 1 ;; esac
  case "$enabled" in enabled|disabled|enabled-runtime|static|masked|masked-runtime|indirect|linked|linked-runtime|not-found) ;; *) return 1 ;; esac
  printf '%s %s' "$active" "$enabled"
}

skills() {
  [[ -r $package_dir/bin/axstack.js && -s $package_dir/skills/axstack-implement/SKILL.md ]] || return 1
  "$bun" --no-env-file -e '
    import { lstatSync, readFileSync, readdirSync } from "node:fs";
    const [, pkg, ...roots] = Bun.argv;
    const source = pkg + "/skills";
    function bytes(path) {
      if (!lstatSync(path).isFile()) process.exit(1);
      return readFileSync(path);
    }
    function compare(dir, copies) {
      for (const root of [dir, ...copies]) {
        if (!lstatSync(root).isDirectory()) process.exit(1);
      }
      for (const name of readdirSync(dir)) {
        const path = dir + "/" + name;
        if (path === source + "/axstack/workflows") continue;
        const targets = copies.map(root => root + "/" + name);
        if (lstatSync(path).isDirectory()) {
          compare(path, targets);
        } else {
          const expected = bytes(path);
          for (const target of targets) if (!expected.equals(bytes(target))) process.exit(1);
        }
      }
    }
    compare(source, roots);
    // Match installedRoleBytes without executing code from the retained release.
    const { version, roles } = JSON.parse(bytes(pkg + "/profiles/presets/mixed.json"));
    if (version !== 1 || !Array.isArray(roles) || !roles.length) process.exit(1);
    const expected = Buffer.from(JSON.stringify({ version, preset: "mixed", roles }, null, 2) + "\\n");
    for (const root of roots) if (!expected.equals(bytes(root + "/axstack/roles.json"))) process.exit(1);
  ' "$package_dir" "$HOME/.claude/skills" "$HOME/.agents/skills" \\
    "$HOME/.config/opencode/skills" "$HOME/.gemini/config/skills" 2>/dev/null
}

observe() {
  installed=absent
  global=n/a
  if [[ $host == axat-vps ]]; then
    global=$(package_version "$global_pkg") || return 1
    if [[ $global != absent ]]; then
      stable_version "$global" || return 1
      global_entry=$(global_command) || return 1
    fi
    if [[ -L $cli ]]; then
      [[ $global != absent && $cli -ef $global_entry && $global_cli -ef $global_entry ]] || return 1
    fi
  fi
  if [[ -e $cli || -L $cli ]]; then
    installed=$("$cli" --version 2>/dev/null) || return 1
    [[ $installed == 'axstack '* ]] || return 1
    installed=\${installed#axstack }
    stable_version "$installed" || return 1
    current=$(package_version "$data/releases/$installed/package") || return 1
    [[ $current == "$installed" ]] || return 1
  fi
  packaged=$(package_version "$package_dir") || return 1
  [[ $packaged == absent || $packaged == "$version" ]] || return 1
  default_sync=$(timer axstack-default-sync) || return 1
  single_server=$(timer axstack-single-server) || return 1
  drop_in=unknown
  if paths=$(systemctl --user show --property=DropInPaths --value axstack-default-sync.service 2>/dev/null); then
    drop_in=absent
    [[ -z $paths ]] || drop_in=present
  fi
  package_skills=absent
  if skills; then package_skills=present; fi
}

ready() {
  [[ $installed == "$version" && $packaged == "$version" && $package_skills == present &&
     $default_sync == 'active enabled' && $single_server == 'active enabled' &&
     ( $global == n/a || ( $global == "$version" && $cli -ef $global_entry && $global_cli -ef $global_entry ) ) ]]
}

receipt() {
  emit "$1 $installed $packaged $package_skills $default_sync $single_server $drop_in $global"
}

stage_vps() (
  local release_dir=\${package_dir%/package} want got
  rm -rf -- "$release_dir" && mkdir -p -- "$release_dir" && cd -- "$release_dir" || return 1
  npm pack -q "axstack@$version" || return $?
  want=$(npm view "axstack@$version" dist.integrity) || return $?
  got=$(openssl dgst -sha512 -binary "axstack-$version.tgz" | base64 -w0) || return $?
  [[ $want == "sha512-$got" ]] || return 1
  tar -xzf "axstack-$version.tgz" || return $?
)

install_release() {
  local harness
  local -a installer=("$cli")
  if [[ $host == axat-vps ]]; then
    stage_vps || return $?
    # The shadow Claude settings are symlinked on this host.
    installer=(env -u CLAUDE_CONFIG_DIR "$global_bun" "$package_dir/bin/axstack.js")
    for harness in claude codex; do
      "\${installer[@]}" install --preset mixed --harness "$harness" --yes || return $?
    done
  else
    printf '%s\\n' "$reinstall" | bash -s -- "$version" || return $?
  fi
  for harness in opencode antigravity; do
    "\${installer[@]}" install --preset mixed --harness "$harness" --no-claude-settings --yes || return $?
  done
  if [[ $host == axat-vps ]]; then
    "$global_bun" add -g "axstack@$version" || return $?
    global_entry=$(global_command) || return 1
    [[ -x $global_cli && $global_cli -ef $global_entry ]] || return 1
    ln -sfnT -- "$global_cli" "$cli"
  fi
}

# Lock the existing state directory across the final read, the write and
# the receipt. A disconnected SSH client does not release this host lock
# while its remote installer is still running.
bun=$global_bun
if [[ $host != axat-vps ]]; then
  bun=/usr/bin/bun
  [[ -x $bun ]] || bun=$(command -v bun) || hold unknown
fi
[[ -x $bun ]] || hold unknown
[[ -d $data && ! -L $data && -d $HOME/.local/bin && -x $HOME/.local/bin ]] || hold unknown
exec 9<"$data" || hold unknown
flock -n -E 75 9
case $? in 0) ;; 75) hold busy ;; *) hold unknown ;; esac
observe || hold unknown
for existing in "$installed" "$global"; do
  if stable_version "$existing" && [[ $existing != "$version" &&
      $(printf '%s\\n%s\\n' "$version" "$existing" | sort -V | tail -n 1) == "$existing" ]]; then
    hold newer
  fi
done
if ready; then receipt 'done'; exit 0; fi
[[ $default_sync == 'active enabled' && $single_server == 'active enabled' ]] || hold timer
if [[ $action == probe ]]; then emit pending; exit 0; fi
[[ $action == apply && -n \${reinstall:-} && -w $data && -w $HOME/.local/bin &&
   ( ! -L $cli || $host == axat-vps ) && ! -L $data/releases && ! -L $data/releases/$version ]] || hold unknown
status=0
install_release >/dev/null 2>&1 || status=$?
observe || hold readback
if ((status != 0)); then emit "failure install $status"; exit 0; fi
if ready; then receipt 'done'; else receipt mismatch; fi
`;

// release-reinstall-runtime.mjs
var NAME = "axstack-release-reinstall";
var VERSION = 16;
var IDENTITY = NAME + "@" + VERSION;
var routes = { io: "xzat@io", iobook: "iobook", iobox: "xzat@iobox", iosatellite: "xzat@iosatellite", "axat-vps": "local" };
var hosts = Object.keys(routes);
var privatePaths = ["reinstallScript", "globalBun", "project", "bun", "t3", "roles", "registryTokenFile"];
var abs = (path) => typeof path === "string" && path.startsWith("/");
var versionPattern = "v(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})";
var stable = new RegExp("^" + versionPattern + "$");
var validVersion = (value) => typeof value === "string" && stable.test(value);
var tarballOrigin = "https://registry.npmjs.org";
var names = ["PATH", "HOME", "TMPDIR", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"];
async function bytes(path, privateFile) {
  const info = await lstat2(path);
  const mask = privateFile ? 63 : 18;
  if (!info.isFile() || info.mode & mask || info.uid !== process.getuid() || info.size > 65536 || path !== await realpath2(path))
    throw new Error("unavailable binding data");
  return readFile3(path);
}
async function matches2(want, data) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return bindingMatches(want, Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(""));
}
var json2 = (input) => {
  try {
    return JSON.parse(input);
  } catch {
    return null;
  }
};
async function readBinding(base) {
  try {
    const record = json2(await bytes(base + "/.axstack-workflows.json", true))?.workflows?.[IDENTITY];
    if (!abs(record?.binding))
      return null;
    const data = await bytes(record.binding, true);
    if (!await matches2(record.bindingDigest, data))
      return null;
    const binding = json2(data);
    if (!binding || privatePaths.some((key) => !abs(binding[key])) || !/^\/[a-zA-Z0-9._/-]+$/.test(binding.globalBun) || !binding.hosts || Object.keys(binding.hosts).length !== hosts.length || hosts.some((id) => binding.hosts[id] !== routes[id]) || typeof binding.localHostname !== "string" || !/^[a-zA-Z0-9-]+$/.test(binding.localHostname) || !Number.isInteger(binding.pollSeconds) || binding.pollSeconds < 0 || binding.pollSeconds > 60)
      return null;
    if (binding.localHostname !== hostname().split(".")[0])
      return { wrongHost: true };
    const script = await bytes(binding.reinstallScript, false);
    if (!script.length || !await matches2(binding.reinstallDigest, script))
      return null;
    return { ...binding, script: script.toString("utf8") };
  } catch {
    return null;
  }
}
function command(program, args, { input, timeout = 15000 } = {}) {
  const env = Object.fromEntries(names.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return new Promise((finishCommand) => {
    const child = execFile2(program, args, { env, cwd: "/", timeout, killSignal: "SIGKILL", maxBuffer: 256 * 1024 }, (error, stdout) => finishCommand(error ? { code: error.code } : { code: 0, stdout }));
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
async function npmView(spec, field) {
  const { stdout } = await command("npm", ["view", spec, field, "--json", "--prefer-online", "--registry", tarballOrigin]);
  return json2(stdout);
}
async function latest(version) {
  const found = await npmView("axstack@latest", "version");
  if (typeof found !== "string" || !validVersion("v" + found))
    return "registry latest is unknown";
  const toNumber = (v) => v.slice(1).split(".").map(Number);
  const a = toNumber("v" + found);
  const b = toNumber(version);
  const diff = a.map((part, index) => part - b[index]).find((part) => part !== 0);
  if (diff > 0)
    return "release is older than npm latest";
  if (diff < 0)
    return "release is ahead of npm latest";
  return null;
}
async function tarball(version) {
  const release = version.slice(1);
  const expected = tarballOrigin + "/axstack/-/axstack-" + release + ".tgz";
  const dist = await npmView("axstack@" + release, "dist");
  if (dist?.tarball !== expected || typeof dist.integrity !== "string" || !/^sha512-[A-Za-z0-9+/]{86}==$/.test(dist.integrity))
    return { error: "npm tarball metadata is unknown" };
  const { code, stdout } = await command("curl", [
    "--disable",
    "--silent",
    "--fail",
    "--proto",
    "=https",
    "--max-time",
    "10",
    "--range",
    "0-0",
    "--output",
    "/dev/null",
    "--write-out",
    "%{http_code}",
    expected
  ]);
  return { available: code === 0 && ["200", "206"].includes(stdout.trim()) };
}
var quoted = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
var sshOptions = [
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=10",
  "-o",
  "StrictHostKeyChecking=yes",
  "-o",
  "ClearAllForwardings=yes",
  "-T"
];
function result(stdout, release, host, action) {
  const fields = stdout.trim().split(" ");
  const [prefix, kind, ...data] = fields;
  if (prefix !== "AXSTACK" || /[\n\r]/.test(stdout.trim()))
    return null;
  if (kind === "hold" && data.length === 1 && ["unknown", "busy", "newer", "readback", "timer"].includes(data[0])) {
    return { state: data[0] };
  }
  if (kind === "pending" && !data.length && action === "probe")
    return { state: "pending" };
  if (kind === "failure" && data.length === 2 && data[0] === "install" && /^[1-9][0-9]{0,2}$/.test(data[1]) && action === "apply")
    return { state: "install-failed", exitCode: Number(data[1]) };
  if (kind === "mismatch" && data.length === 9 && action === "apply")
    return { state: "verify-mismatch" };
  if (kind !== "done" || data.length !== 9)
    return null;
  const [installed, packaged, packageSkills, defaultActive, defaultEnabled, singleActive, singleEnabled, dropIn, global] = data;
  const version = "v" + installed;
  const packageVersion = "v" + packaged;
  if (version !== release || packageVersion !== release || packageSkills !== "present" || defaultActive !== "active" || defaultEnabled !== "enabled" || singleActive !== "active" || singleEnabled !== "enabled" || !["present", "absent", "unknown"].includes(dropIn) || global !== (host === "axat-vps" ? installed : "n/a"))
    return null;
  return { state: "done", receipt: {
    version,
    packageVersion,
    packageSkills,
    dropIn,
    defaultSync: { active: defaultActive, enabled: defaultEnabled },
    singleServer: { active: singleActive, enabled: singleEnabled },
    ...host === "axat-vps" ? { bunGlobal: "v" + global } : {}
  } };
}
async function hostRead(config, host, version, action) {
  const route = config.hosts[host];
  const local = route === "local";
  const args = ["-s", "--", action, host, version.slice(1), ...local ? [config.globalBun] : []];
  const input = action === "apply" ? "reinstall=" + quoted(config.script) + `
` + release_reinstall_host_default : release_reinstall_host_default;
  const { code, stdout } = local ? await command("bash", args, { input, timeout: 300000 }) : await command("ssh", [...sshOptions, route, "bash " + args.join(" ")], { input, timeout: 300000 });
  if (code !== 0)
    return { state: code === 255 ? "unreachable" : "unknown-transport" };
  return result(stdout, version, host, action) ?? { state: "unknown-transport" };
}

// entries/axstack-release-reinstall.mjs
var { agent, sleep, step, workflow } = T3;
var base = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/\/$/, "");
var hold = (reason) => Effect.fail(new Error(reason));
var observe = (name, effect) => step(name, { returns: Schema.Json }, effect);
var reason = {
  unknown: "host evidence unknown",
  "unknown-transport": "host evidence unknown",
  unreachable: "host unreachable",
  busy: "host installer is busy",
  timer: "required timer inactive or disabled",
  newer: "installed release is newer",
  claimed: "host already claimed",
  "claim-unknown": "host claim evidence is unknown",
  "install-failed": "install exited nonzero",
  "verify-mismatch": "verification mismatch",
  readback: "prior write needs readback",
  binding: "private binding is missing, invalid, or changed"
};
function installHost(host, version, runId, round) {
  return observe("host-" + host + "-" + round, Effect.gen(function* () {
    const config = yield* Effect.promise(() => readBinding(base));
    if (!config || config.wrongHost)
      return { state: "binding" };
    let phase = yield* acquire(host, version, runId);
    if (phase === "claimed" || phase === "claim-unknown")
      return { state: phase };
    const close = (status, outcome) => Effect.gen(function* () {
      return (yield* finish(host, version, runId, phase, status)) ? outcome : { state: "claim-unknown" };
    });
    const before = yield* Effect.promise(() => hostRead(config, host, version, "probe"));
    if (phase === "failed")
      return before.state === "done" ? before : { state: "readback" };
    if (before.state === "done")
      return yield* close("done", before);
    if (phase === "writing")
      return { state: "readback" };
    if (before.state !== "pending")
      return yield* close("clear", before);
    const stale = yield* Effect.promise(() => latest(version));
    if (stale)
      return yield* close("clear", { state: "registry", detail: stale });
    const current = yield* Effect.promise(() => readBinding(base));
    if (!current || current.wrongHost)
      return yield* close("clear", { state: "binding" });
    if (!(yield* finish(host, version, runId, "reading", "writing")))
      return { state: "claim-unknown" };
    phase = "writing";
    const applied = yield* Effect.promise(() => hostRead(current, host, version, "apply"));
    if (applied.state === "done")
      return yield* close("done", applied);
    if (["install-failed", "verify-mismatch"].includes(applied.state))
      return yield* close("failed", applied);
    if (["busy", "newer", "unknown", "timer"].includes(applied.state))
      return yield* close("clear", applied);
    const after = yield* Effect.promise(() => hostRead(current, host, version, "probe"));
    return after.state === "done" ? yield* close("done", after) : { state: "readback" };
  }));
}
function preflight(version, round) {
  return Effect.gen(function* () {
    const seconds = yield* observe("preflight-" + round, Effect.gen(function* () {
      const config = yield* Effect.promise(() => readBinding(base));
      if (!config)
        return yield* hold(reason.binding);
      if (config.wrongHost)
        return yield* hold("local execution host does not match the private binding");
      const stale = yield* Effect.promise(() => latest(version));
      if (stale)
        return yield* hold(stale);
      return config.pollSeconds;
    }));
    for (let attempt = 1;attempt <= 6; attempt++) {
      const available = yield* observe("tarball-" + round + "-" + attempt, Effect.gen(function* () {
        const found = yield* Effect.promise(() => tarball(version));
        if (found.error)
          return yield* hold(found.error);
        if (!found.available && attempt === 6)
          return yield* hold("npm tarball not fetchable");
        return found.available;
      }));
      if (available)
        return;
      if (seconds)
        yield* sleep("tarball-wait-" + round + "-" + attempt, seconds + " seconds");
    }
  });
}
function reportFailure(runId, round) {
  return Effect.gen(function* () {
    const expected = yield* observe("failure-agent-seat-" + round, Effect.promise(async () => {
      const config = await readBinding(base);
      if (!config || config.wrongHost)
        return null;
      const seat = await workflowBinding(base, config, "axstack-sweeper");
      return seat && { project: config.project, ...seat };
    }));
    if (!expected)
      return "failure agent binding unknown";
    const brief = `AXSTACK-WAKE ${IDENTITY} run ${runId}

Read this T3 workflow run and report the release reinstall failure in this thread. The release driver owns recovery and hold clearance.`;
    const reported = yield* agent.try("report-failure-" + round, {
      ...expected,
      title: "Axstack release reinstall failure",
      brief,
      timeout: "10 minutes"
    });
    return yield* observe("failure-agent-readback-" + round, Effect.promise(async () => {
      const config = await readBinding(base);
      const thread = reported.thread?.threadId;
      if (!config || config.wrongHost || reported.outcome !== "done" || !thread)
        return "failure agent evidence unknown";
      const view = await driverReadback(base, config, expected, null, thread);
      if (!view?.messages?.some((message) => message.role === "system" && message.text === brief)) {
        return "failure agent binding or transcript mismatched";
      }
      return null;
    }));
  });
}
var axstack_release_reinstall_default = workflow(NAME, {
  version: VERSION,
  payload: Schema.Struct({ version: Schema.String }),
  returns: Schema.Json,
  resumeAfter: []
}, ({ version }, { id }) => Effect.gen(function* () {
  if (!validVersion(version) || !validId(id)) {
    return yield* observe("invalid-release", hold("invalid release payload or run ID"));
  }
  const receipts = {};
  for (let round = 1;; round++) {
    yield* preflight(version, round);
    const outstanding = {};
    let failure = false;
    for (const host of hosts) {
      if (receipts[host])
        continue;
      const observation = yield* installHost(host, version, id, round);
      if (observation.state === "done") {
        receipts[host] = observation.receipt;
      } else {
        outstanding[host] = observation.detail ?? reason[observation.state];
        if (["install-failed", "verify-mismatch"].includes(observation.state))
          failure = true;
      }
    }
    const pending = Object.keys(outstanding);
    if (!pending.length) {
      return yield* observe("complete-" + round, Effect.gen(function* () {
        const stale = yield* Effect.promise(() => latest(version));
        if (stale)
          return yield* hold(stale);
        return { version, hosts: receipts };
      }));
    }
    const agentIssue = failure ? yield* reportFailure(id, round) : null;
    yield* observe("outstanding-" + round, Effect.gen(function* () {
      if (yield* firstPause(id, round)) {
        const details = pending.map((host) => host + "=" + outstanding[host]).join(", ");
        return yield* hold("outstanding hosts: " + pending.join(", ") + " (" + details + ")" + (agentIssue ? ". " + agentIssue : ""));
      }
      return true;
    }));
  }
}));
export {
  axstack_release_reinstall_default as default
};
