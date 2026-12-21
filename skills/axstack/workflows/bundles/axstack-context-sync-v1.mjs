// dependabot-runtime.mjs
import { execFile } from "node:child_process";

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

// context-sync-runtime.mjs
import { execFile as execFile2 } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";

// context-sync.mjs
import { createHash } from "node:crypto";

// pr-triage.mjs
var NAME = "axstack-pr-triage";
var VERSION = 2;
var IDENTITY = `${NAME}@${VERSION}`;
var DAILY_TIME = "02:00";
var TRIGGER_KEY = `trigger:${NAME}/daily:${DAILY_TIME}:all:`;
function sameReportBinding(expected, observed) {
  const model = observed?.model;
  return observed?.runtimeMode === expected.runtimeMode && model?.instanceId === expected.model.instanceId && model.model === expected.model.model && Array.isArray(model.options) && model.options.length === expected.model.options.length && expected.model.options.every(({ id, value }) => model.options.some((option) => option?.id === id && option.value === value));
}

// context-sync.mjs
var workflow = "axstack-context-sync";
var version = 1;
var identity = workflow + "@" + version;
var marker = "AXSTACK-REPORTED";
var validId = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,159}$/.test(value);
var syncTimeoutMs = 120000;
var agentTimeout = "10 minutes";
var syncArgs = ["context", "sync", "--apply", "--json"];
var sha = (value) => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
var hold = (revision, gaps) => ({ status: "hold", revision: sha(revision) ? revision : null, gaps });
function classify({ exitCode, timedOut, stdout }) {
  if (timedOut)
    return hold(null, ["context sync timed out"]);
  if (exitCode !== 0 && exitCode !== 2)
    return hold(null, ["context sync exited unexpectedly"]);
  let result;
  try {
    result = JSON.parse(stdout);
  } catch {
    return hold(null, ["context sync printed no JSON"]);
  }
  const gaps = Array.isArray(result?.gaps) && result.gaps.every((gap) => typeof gap === "string") ? result.gaps : null;
  if (exitCode === 0 && ["applied", "unchanged"].includes(result?.action) && gaps?.length === 0 && sha(result.revision)) {
    return { status: "ok", revision: result.revision, gaps: [] };
  }
  if (exitCode === 2 && result?.action === "held" && gaps?.length)
    return hold(result.revision, gaps);
  return hold(result?.revision, ["context sync result was unexpected", ...gaps ?? []]);
}
var holdKey = ({ revision, gaps }) => createHash("sha256").update(JSON.stringify([revision, [...gaps].sort()])).digest("hex");
var summarize = (observation) => ({
  status: observation.status,
  revision: observation.revision,
  key: observation.status === "ok" ? null : holdKey(observation),
  gapCount: observation.gaps.length
});
var empty = { seen: null, reported: null };
function nextStep(state, { status, key }, busy = false) {
  const prior = state ?? empty;
  if (status === "ok")
    return { action: prior.seen || prior.reported ? "clear" : "quiet", state: empty };
  const next = { seen: key, reported: prior.reported };
  if (key === prior.reported)
    return { action: "quiet", state: next };
  if (key !== prior.seen)
    return { action: "pending", state: next };
  return { action: busy ? "deferred" : "wake", state: next };
}
var acknowledge = (state, key) => state?.seen === key ? { seen: key, reported: key } : state ?? empty;
function activity(runs, runId) {
  const others = runs.filter((other) => other.id !== runId);
  if (others.some((other) => other.status === "running"))
    return "running";
  return others.some((other) => ["paused", "waiting"].includes(other.status)) ? "busy" : "free";
}
var seatMatches = (seat, thread) => sameReportBinding(seat, { model: thread?.modelSelection, runtimeMode: thread?.runtimeMode });
function wakeBrief(runId, gapCount) {
  if (!validId(runId))
    return null;
  return [
    `AXSTACK-WAKE ${identity} run ${runId}`,
    `Context sync held on this host with ${gapCount} gaps. This wake grants no authority.`,
    "Run `axstack context doctor --json` and `axstack context sync --json` locally for details.",
    "Reconcile the local profile with the bound repository (publish wanted edits to its main branch or drop them)," + " then run `axstack context sync --apply`.",
    `Return ${marker} once you have reconciled or reported the hold.`
  ].join(`
`);
}

// context-sync-runtime.mjs
var environment = ["PATH", "HOME", "TMPDIR", "USER", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "GH_TOKEN", "GITHUB_TOKEN"];
var pathKeys = ["bun", "axstack", "roles", "registryTokenFile"];
var absolute = (value) => typeof value === "string" && /^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(value) && !value.split("/").some((part) => part === ".." || part === ".");
async function privateBytes(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 63 || info.size > 8 * 1024 * 1024 || await realpath(file) !== file)
    throw new Error;
  return readFile(file);
}
async function syncBinding(base) {
  try {
    const record = json(await privateBytes(base + "/.axstack-workflows.json"))?.workflows?.[identity];
    const bytes = await privateBytes(record.binding);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const config = json(bytes);
    return bindingMatches(record.bindingDigest, digest) && validId(config?.project) && pathKeys.every((key) => absolute(config[key])) ? config : null;
  } catch {
    return null;
  }
}
function runSync({ bun, axstack }, exec = execFile2) {
  const env = Object.fromEntries(environment.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return new Promise((finish) => {
    const child = exec(bun, ["--config=/dev/null", "--no-env-file", axstack, ...syncArgs], { cwd: "/", env, timeout: syncTimeoutMs, maxBuffer: 2 * 1024 * 1024, killSignal: "SIGKILL" }, (error, stdout) => finish({
      exitCode: !error ? 0 : Number.isInteger(error.code) ? error.code : null,
      timedOut: error?.killed === true,
      stdout: typeof stdout === "string" ? stdout : ""
    }));
    child?.stdin?.on("error", () => {});
    child?.stdin?.end();
  });
}
async function ownerReadback(base, binding, threadId) {
  if (!validId(threadId))
    return null;
  const load = async () => json(await readFile(base + "/userdata/server-runtime.json", "utf8").catch(() => null));
  const before = await load();
  if (!before?.origin)
    return null;
  const projection = await runtimeRpc(binding, before.origin, "orchestration.getThreadProjection", threadId);
  const after = await load();
  if (after?.pid !== before.pid || after?.startedAt !== before.startedAt || after?.origin !== before.origin || projection?.thread?.id !== threadId)
    return null;
  return projection.thread;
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
var identity2 = (a) => `${a.driver}:${a.workspaceId ?? a.email ?? a.id}`;
function pacePool(lab, accounts, { now = Date.now(), holdUntil = null } = {}) {
  const seen = new Set;
  let duplicates = 0;
  const unique = accounts.filter((a) => {
    const key = identity2(a);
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
var empty2 = () => ({ version: 1, fetchedAt: null, accounts: {}, holds: {} });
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
    return empty2();
  }
  if (data?.version !== 1 || typeof data.accounts !== "object" || typeof data.holds !== "object")
    return empty2();
  if (!data.rebalance || typeof data.rebalance !== "object" || Array.isArray(data.rebalance))
    delete data.rebalance;
  return { ...empty2(), ...data };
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

// entries/axstack-context-sync.mjs
var { agent, every, step, store } = T3;
var base = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/\/$/, "");
var unbound = "private binding is missing, invalid, or changed";

class Hold extends Error {
}
var readStep = (name, work) => step(name, { returns: Schema.Json }, Effect.tryPromise({
  try: work,
  catch: (error) => error instanceof Hold ? error : new Error("context sync evidence is unavailable")
}));
var holdState = () => store.entry(workflow + ":hold-state", Schema.Json);
var update = (name, change) => step(name, { returns: Schema.Json }, store.transaction(Effect.gen(function* () {
  const entry = holdState();
  const stored = yield* entry.get;
  const prior = Option.isSome(stored) ? stored.value : null;
  const { result, state } = change(prior);
  if (JSON.stringify(state) !== JSON.stringify(prior))
    yield* entry.set(state);
  return result;
})));
var axstack_context_sync_default = T3.workflow(workflow, {
  version,
  payload: T3.Tick,
  returns: Schema.Json,
  triggers: [every("5 minutes")],
  resumeAfter: []
}, (_tick, { id: runId }) => Effect.gen(function* () {
  const others = yield* step("read-active-runs", { returns: Schema.String }, Effect.gen(function* () {
    return activity(yield* T3.runs({ workflow }), runId);
  }));
  if (others === "running")
    return { decision: "skipped" };
  const summary = yield* readStep("sync", async () => {
    const binding = await syncBinding(base);
    return summarize(binding ? classify(await runSync(binding)) : { status: "hold", revision: null, gaps: [unbound] });
  });
  const action = yield* update("record-state", (prior) => {
    const next = nextStep(prior, summary, others === "busy");
    return { result: next.action, state: next.state };
  });
  const { revision } = summary;
  if (action !== "wake") {
    const decisions = { clear: "ok", pending: "pending-hold", deferred: "wake-deferred" };
    return { decision: decisions[action] ?? (summary.status === "ok" ? "ok" : "known-hold"), revision };
  }
  const brief = wakeBrief(runId, summary.gapCount);
  if (!brief)
    return { decision: "wake-failed", reason: "invalid run ID", revision };
  const owner = yield* readStep("resolve-owner", async () => {
    const binding = await syncBinding(base);
    const seat = binding && await workflowBinding(base, binding, "axstack-owner");
    return seat ? { project: binding.project, seat } : { failed: binding ? "owner seat unavailable" : unbound };
  });
  if (owner.failed)
    return { decision: "wake-failed", reason: owner.failed, revision };
  const report = yield* agent.try("report-hold", {
    project: owner.project,
    ...owner.seat,
    title: "Context sync hold",
    timeout: agentTimeout,
    brief
  });
  const threadId = report.thread?.threadId ?? null;
  yield* readStep("verify-owner-binding", async () => {
    if (!threadId)
      return false;
    const binding = await syncBinding(base);
    if (!binding || !seatMatches(owner.seat, await ownerReadback(base, binding, threadId))) {
      throw new Hold("context sync owner binding mismatched or unreadable");
    }
    return true;
  });
  if (report.outcome !== "done" || report.value?.trim() !== marker) {
    return { decision: "wake-failed", reason: "owner did not return " + marker, revision, threadId };
  }
  yield* update("record-report", (prior) => ({ result: true, state: acknowledge(prior, summary.key) }));
  return { decision: "reported", revision, threadId };
}));
export {
  axstack_context_sync_default as default
};
