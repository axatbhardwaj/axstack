// binding.mjs
import { readFile } from "node:fs/promises";
import * as nodePath3 from "node:path";
import { readPublishedAntigravity } from "../allocation/agy-usage.mjs";
import { classificationTarget } from "../allocation/classification.mjs";
import {
  activeHolds, CacheDamage, cohortsFor, defaultCachePath, fromCache,
  mergeCache, readCacheState, reconcileDriverPool, restorableCache
} from "../allocation/quota-cache.mjs";
import {
  identity, LAB_OF, pacePools
} from "../allocation/quota-pace.mjs";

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
  const rawCache = readCacheState(cachePath).cache;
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
    const result = await readBinding(...args).catch((error) =>
      unknown(error instanceof CacheDamage
        ? error.message
        : "report binding evidence is unreadable"));
    console.log(JSON.stringify(result));
    if (result.status === "unknown") process.exitCode = 2;
  }
}
