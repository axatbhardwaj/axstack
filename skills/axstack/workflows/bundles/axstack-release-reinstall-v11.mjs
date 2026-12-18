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

// ../scripts/quota-cache.js
import * as fs from "node:fs";
import * as nodePath from "node:path";

// ../scripts/quota-pace.js
var LABS = ["claude", "openai", "google"];
var DRIVERS = { claude: "claudeAgent", openai: "codex", google: "antigravity" };
var WEIGHTS = { claude: 0.58, openai: 0.21, google: 0.21 };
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
function pace(w, now) {
  if (!percent(w?.usedPercent) || !(w.windowDurationMins > 0) || !Number.isFinite(w.windowDurationMins))
    return null;
  const span = w.windowDurationMins * 60000;
  const reset = typeof w.resetsAt === "string" ? Date.parse(w.resetsAt) : Number.NaN;
  const timed = Number.isFinite(reset) && reset > now && reset - now <= span;
  const elapsed = timed ? Math.min(1, Math.max(0, 1 - (reset - now) / span)) : 0;
  const used = w.usedPercent;
  return { used, remaining: 100 - used, elapsed, timed, headroom: timed ? 100 * elapsed - used : 100 - used - 50 };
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
    headroom: Math.min(...applicable.map((w) => w.headroom)),
    remaining: Math.min(...applicable.map((w) => w.remaining)),
    sessionRemaining: session[0]?.remaining ?? null,
    viable: applicable.every((w) => w.used < 99) && opus.every((w) => w.used < 100),
    timed: applicable.every((w) => w.timed),
    stale: account.stale === true,
    fable: fable && { used: fable.used, elapsed: fable.elapsed }
  };
}
var identity = (a) => `${a.driver}:${a.workspaceId ?? a.email ?? a.id}`;
function pacePool(lab, accounts, { now = Date.now(), holdUntil = null } = {}) {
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
  const rows = unique.map((a) => paceAccount(a, now));
  const known = rows.filter((r) => !r.unavailable);
  const viable = known.filter((r) => r.viable);
  const held = typeof holdUntil === "string" && Date.parse(holdUntil) > now;
  const pool = {
    lab,
    driver: DRIVERS[lab],
    weight: WEIGHTS[lab],
    knownAccounts: known.length,
    viableAccounts: viable.length,
    degradedAccounts: rows.length - known.length,
    partial: known.length > 0 && known.length < rows.length,
    duplicates,
    hold: held ? holdUntil : null,
    stale: false,
    headroom: 0,
    remaining: null,
    sessionRemaining: null,
    forecast: null,
    fable: null
  };
  if (known.length) {
    const contributing = viable.length ? viable : known;
    pool.stale = contributing.some((r) => r.stale);
    pool.remaining = mean(known.map((r) => r.remaining));
    pool.headroom = mean(contributing.map((r) => r.headroom)) - (pool.stale ? 5 : 0);
    const sessions = viable.filter((r) => r.sessionRemaining !== null).map((r) => r.sessionRemaining);
    pool.sessionRemaining = sessions.length ? mean(sessions) : null;
    pool.forecast = pool.weight * pool.remaining;
  }
  pool.state = held || known.length && !viable.length ? "exhausted" : !known.length ? "unknown" : pool.sessionRemaining !== null && pool.sessionRemaining < 10 ? "throttled" : pool.remaining < 10 && pool.headroom < 0 ? "reserve" : pool.headroom < -10 ? "behind" : "ok";
  if (lab === "claude")
    pool.fable = fableGate(viable, pool);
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
    autoOk: used !== null && used < Math.min(80, 100 * elapsed + 20) && (pool.remaining ?? 0) >= 20 && open,
    councilOk: (used === null || used < 95) && open
  };
}
function pacePools(accounts, { now = Date.now(), holds = {} } = {}) {
  return Object.fromEntries(LABS.map((lab) => [
    lab,
    pacePool(lab, accounts.filter((a) => a.driver === DRIVERS[lab]), { now, holdUntil: holds[lab] ?? null })
  ]));
}
var atLeast = (value, threshold) => value >= threshold - 0.000000001;
var share = (p) => (WEIGHTS[p.lab] ?? 0) * (p.remaining ?? 0);
function leader(pools, prefer) {
  const top = Math.max(...pools.map((p) => p.headroom));
  return pools.filter((p) => atLeast(p.headroom, top - 3)).sort((a, b) => Number(b.lab === prefer) - Number(a.lab === prefer) || share(b) - share(a) || LABS.indexOf(a.lab) - LABS.indexOf(b.lab))[0];
}
function rank(pools, prefer = null) {
  const left = [...pools];
  const out = [];
  while (left.length)
    out.push(...left.splice(left.indexOf(leader(left, prefer)), 1));
  return out;
}

// ../scripts/quota-cache.js
var FRESH_TTL = 90000;
var STALE_TTL = 6 * 3600000;
var empty = () => ({ version: 1, fetchedAt: null, accounts: {}, holds: {} });
function defaultCachePath(env = process.env) {
  return `${env.XDG_CACHE_HOME ?? `${env.HOME}/.cache`}/axstack/quota.json`;
}
function refuseLink(path) {
  try {
    if (fs.lstatSync(path).isSymbolicLink())
      throw Error(`quota cache symlink refused: ${path}`);
  } catch (error) {
    if (error.code !== "ENOENT")
      throw error;
  }
}
function refuseLinks(path) {
  const raw = nodePath.isAbsolute(path) ? path : `${process.cwd()}/${path}`;
  for (const full of [raw, nodePath.resolve(path)]) {
    let at = "";
    for (const part of full.split("/").filter(Boolean)) {
      at = `${at}/${part}`;
      refuseLink(at);
    }
  }
}
function readCache(path) {
  refuseLinks(path);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(path, "utf8"));
  } catch {
    return empty();
  }
  if (data?.version !== 1 || typeof data.accounts !== "object" || typeof data.holds !== "object")
    return empty();
  if (!data.rebalance || typeof data.rebalance !== "object" || Array.isArray(data.rebalance))
    delete data.rebalance;
  return { ...empty(), ...data };
}
var age = (entry, now) => now - Date.parse(entry?.checkedAt);
var within = (entry, now) => age(entry, now) >= 0 && age(entry, now) <= STALE_TTL;
var restore = (base, entry, now) => ({
  ...base,
  usageLimits: entry.usageLimits,
  ...age(entry, now) > FRESH_TTL ? { stale: true } : {}
});
function fromCache(cache, now, drivers = null) {
  return Object.entries(cache.accounts ?? {}).filter(([, e]) => within(e, now) && (!drivers || drivers.includes(e.driver))).map(([key, e]) => restore({ id: key, driver: e.driver }, e, now));
}
function activeHolds(cache, now) {
  return Object.fromEntries(Object.entries(cache.holds ?? {}).filter(([k, v]) => LABS.includes(k) && Date.parse(v) > now));
}

// ../scripts/quota-pick.js
var MODELS = {
  neon: ["google", "antigravity", "gemini-4-neon", "thought_level"],
  astra: ["openai", "codex", "gpt-6.3-astra", "reasoningEffort"],
  opus: ["claude", "claudeAgent", "claude-opus-5-5", "effort"],
  fable: ["claude", "claudeAgent", "claude-fable-5-2", "effort"],
  sol: ["openai", "codex", "gpt-6.2-sol", "reasoningEffort"],
  haiku: ["claude", "claudeAgent", "claude-haiku-5-5", "effort"],
  sonnet: ["claude", "claudeAgent", "claude-sonnet-5-5", "effort"],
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
var HEALTHY = new Set(["ok", "unknown"]);
var KEY_OF = { claude: "opus", google: "neon", openai: "astra" };
function measuredPool(pool) {
  return ["ok", "behind"].includes(pool?.state) && Number.isFinite(pool.headroom);
}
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
  const pool = { state: "unknown", headroom: 0, remaining: null, ...ctx.pools?.[lab], lab };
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
  const own = eligible.find((c) => c.lab === prefer);
  const yields = own && !trusted(own) && eligible.some((c) => c !== own && trusted(c));
  const pools = eligible.map((c) => c.pool);
  const leadingPool = rank(pools, yields ? null : prefer)[0];
  ctx.why = leadingPool && leadingPool !== rank(pools)[0] ? `preference: ${leadingPool.lab} inside the 3-point band` : "pacing: best paced pool";
  return eligible.find((c) => c.pool === leadingPool) ?? null;
}
function firstHealthy(ctx, cands) {
  const open = usable2(ctx, cands);
  const healthy = open.find((c) => HEALTHY.has(c.pool.state));
  if (!healthy)
    return best(ctx, open);
  ctx.why = "preference: first healthy in the fixed chain";
  return healthy;
}
function pinned(ctx, cands, why = "pin: required binding") {
  ctx.why = why;
  return usable2(ctx, cands)[0] ?? null;
}
function ownerPick(ctx, current, prefer, opusEffort) {
  const cands = usable2(ctx, [candidate(ctx, "neon", "high"), candidate(ctx, "astra", "high"), candidate(ctx, "opus", opusEffort)]);
  const live = cands.filter((c) => {
    if (atLeast(c.pool.headroom, -20))
      return true;
    ctx.excluded.push({ lab: c.lab, model: c.model, reason: "headroom below -20" });
    return false;
  });
  const kept = live.find((c) => c.model === current);
  const ahead = kept ? live.filter((c) => atLeast(c.pool.headroom - kept.pool.headroom, 10)) : live;
  if (kept && !ahead.length) {
    ctx.why = "incumbent: no challenger leads by 10 points";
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
      for (const k of ["neon", "astra", "opus"]) {
        if (ctx.banned.has(MODELS[k][0]))
          ctx.excluded.push({ lab: MODELS[k][0], model: MODELS[k][2], reason: "author or excluded lab" });
      }
      return best(ctx, usable2(ctx, high(["neon", "astra", "opus"].filter((k) => !ctx.banned.has(MODELS[k][0])))), prefer);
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
function workflowInputs(snapshot, providers, role, cachePath) {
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
  const providerInstances = Object.fromEntries(catalogs.map((p) => [p.instanceId, p]));
  const cache = readCache(cachePath);
  const now = Date.now();
  const pools = pacePools(fromCache(cache, now), { now, holds: activeHolds(cache, now) });
  return { cache, now, request: { role, current: seat.model, pools, settings: { providerInstances }, catalogs } };
}
function workflowSeat(snapshot, providers, role, cachePath = defaultCachePath()) {
  const inputs = workflowInputs(snapshot, providers, role, cachePath);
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
    return workflowSeat(json(roles), apiConfig?.providers, role, cachePath);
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
version=$3
global_bun=\${4:-}
data=$HOME/.local/share/axstack
cli=$HOME/.local/bin/axstack
global_cli=$HOME/.bun/bin/axstack
global_entry=$HOME/.bun/install/global/node_modules/axstack/bin/axstack.js
package_dir=$data/releases/$version/package

emit() { printf 'AXSTACK %s\\n' "$*"; }
hold() { emit "hold $1"; exit 0; }

stable_version() {
  [[ $1 =~ ^(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})\\.(0|[1-9][0-9]{0,8})$ ]]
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
  local marker skill harness
  [[ -r $package_dir/bin/axstack.js && -s $package_dir/skills/axstack-implement/SKILL.md ]] || return 1
  local -a markers=(axstack/references/t3-runtime.md)
  for skill in "$package_dir"/skills/axstack-* "$package_dir"/skills/voa; do
    markers+=("\${skill##*/}/SKILL.md")
  done
  local -a roots=("$HOME/.agents/skills" "$HOME/.claude/skills")
  if [[ $host == io || $host == axat-vps ]]; then roots+=("$HOME/.config/opencode/skills"); fi
  for marker in "\${markers[@]}"; do
    [[ -s $package_dir/skills/$marker ]] || return 1
    for harness in "\${roots[@]}"; do
      cmp -s "$package_dir/skills/$marker" "$harness/$marker" || return 1
    done
  done
}

observe() {
  installed=absent
  if [[ $host == axat-vps && -L $cli ]]; then
    [[ $cli -ef $global_entry && $global_cli -ef $global_entry ]] || return 1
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
  global=n/a
  if [[ $host == axat-vps ]]; then
    global=$(package_version "$HOME/.bun/install/global/node_modules/axstack") || return 1
    [[ $global == absent ]] || stable_version "$global" || return 1
  fi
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
  if [[ $host == axat-vps ]]; then
    stage_vps || return $?
    # The shadow Claude settings are symlinked on this host.
    env -u CLAUDE_CONFIG_DIR "$global_bun" "$package_dir/bin/axstack.js" install --preset mixed --harness claude --yes || return $?
    env -u CLAUDE_CONFIG_DIR "$global_bun" "$package_dir/bin/axstack.js" install --preset mixed --harness codex --yes || return $?
    env -u CLAUDE_CONFIG_DIR "$global_bun" "$package_dir/bin/axstack.js" install --preset mixed --harness opencode --no-claude-settings --yes || return $?
    "$global_bun" add -g "axstack@$version" || return $?
    # Both PATH entries must resolve to the one package-managed binary.
    [[ -x $global_cli && $global_cli -ef $global_entry ]] || return 1
    ln -sfnT -- "$global_cli" "$cli"
  else
    printf '%s\\n' "$reinstall" | bash -s -- "$version" || return $?
    if [[ $host == io ]]; then
      bash -lc '"$HOME/.local/bin/axstack" install --preset mixed --harness opencode --no-claude-settings --yes'
    fi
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
if [[ $action == refresh ]]; then
  ready || hold unknown
  [[ -n \${fixture_binding:-} && -n \${receipt_path:-} ]] || hold unknown
  "$cli" workflow refresh-conformance --binding "$fixture_binding" --out "$receipt_path" >/dev/null 2>&1 || hold conformance
  emit refreshed
  exit 0
fi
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
var VERSION = 11;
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
function validConformance(map) {
  return map === undefined || map && typeof map === "object" && !Array.isArray(map) && Object.entries(map).every(([host, value]) => hosts.includes(host) && abs(value?.binding) && abs(value.out) && value.binding !== value.out);
}
async function readBinding(base) {
  try {
    const record = json2(await bytes(base + "/.axstack-workflows.json", true))?.workflows?.[IDENTITY];
    if (!abs(record?.binding))
      return null;
    const data = await bytes(record.binding, true);
    if (!await matches2(record.bindingDigest, data))
      return null;
    const binding = json2(data);
    if (!binding || !validConformance(binding.conformance) || privatePaths.some((key) => !abs(binding[key])) || !/^\/[a-zA-Z0-9._/-]+$/.test(binding.globalBun) || !binding.hosts || Object.keys(binding.hosts).length !== hosts.length || hosts.some((id) => binding.hosts[id] !== routes[id]) || typeof binding.localHostname !== "string" || !/^[a-zA-Z0-9-]+$/.test(binding.localHostname) || !Number.isInteger(binding.pollSeconds) || binding.pollSeconds < 0 || binding.pollSeconds > 60)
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
  if (action === "refresh" && kind === "refreshed" && !data.length)
    return { state: "refreshed" };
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
  const fixtures = config.conformance?.[host];
  const input = action === "apply" ? "reinstall=" + quoted(config.script) + `
` + release_reinstall_host_default : action === "refresh" ? `fixture_binding=${quoted(fixtures.binding)}
receipt_path=${quoted(fixtures.out)}
${release_reinstall_host_default}` : release_reinstall_host_default;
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
      for (const host of hosts) {
        yield* observe("refresh-" + host, Effect.gen(function* () {
          const config = yield* Effect.promise(() => readBinding(base));
          if (!config || config.wrongHost)
            return yield* hold(reason.binding);
          if (!config.conformance?.[host])
            return "not requested";
          const observation = yield* Effect.promise(() => hostRead(config, host, version, "refresh"));
          if (observation.state !== "refreshed")
            return yield* hold(host + "=conformance refresh failed or unverified");
          return "refreshed";
        }));
      }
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
