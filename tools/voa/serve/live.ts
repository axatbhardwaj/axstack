import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readQuota } from "../../quota.mjs";
import { record } from "./data.ts";
import { redact } from "./markdown.ts";

const exec = promisify(execFile);
const timeoutMs = 10_000;
const ttlMs = 15_000;
const coreWorkflows = {
  "axstack-context-sync": 15,
  "axstack-voa-refresh": 45,
  "axstack-voa-cycle": 240,
  "axstack-owner-sync": 240,
} as const;
const statuses = new Set(["completed", "running", "waiting", "paused", "cancelled", "stopped", "skipped"]);
const iso = (value: unknown) => {
  const ms = typeof value === "string" ? Date.parse(value) : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

function workflowRun(value: unknown) {
  const row = record(value);
  if (!row || typeof row.workflow !== "string" || typeof row.status !== "string" || !statuses.has(row.status)) return null;
  const startedAt = iso(row.startedAt);
  const updatedAt = iso(row.updatedAt);
  const endedAt = iso(row.endedAt);
  const unhealthy = row.status === "paused" || row.status === "stopped";
  return {
    workflow: redact(row.workflow), title: redact(row.title),
    status: row.status, unhealthy, startedAt, updatedAt, endedAt, resumesAt: iso(row.resumesAt),
    pauses: Number.isSafeInteger(row.pauses) && Number(row.pauses) >= 0 ? Number(row.pauses) : null,
    detail: unhealthy ? redact(row.detail).split(/\r?\n/, 1)[0]!.slice(0, 360) : "",
  };
}

export function summarizeWorkflows(value: unknown, now = Date.now()) {
  if (!Array.isArray(value)) throw new Error("Invalid workflow list");
  const runs = value.map(workflowRun).filter((run) => run !== null);
  if (value.length && !runs.length) throw new Error("Invalid workflow list");
  const time = (at: string | null) => at ? Date.parse(at) : -Infinity;
  runs.sort((a, b) => time(b.startedAt ?? b.updatedAt) - time(a.startedAt ?? a.updatedAt));

  const core = Object.entries(coreWorkflows).map(([workflow, limitMinutes]) => {
    const history = runs.filter((run) => run.workflow === workflow);
    const lastCompletedAt = history.filter((run) => run.status === "completed")
      .map((run) => run.endedAt ?? run.updatedAt ?? run.startedAt)
      .sort((a, b) => time(b) - time(a))[0] ?? null;
    return {
      workflow, latest: history[0] ?? null, lastCompletedAt, limitMinutes,
      missingRecentCompletion: !lastCompletedAt || time(lastCompletedAt) < now - limitMinutes * 60_000,
    };
  });

  return { core, attention: runs.filter((run) => run.unhealthy) };
}

async function workflows(t3Bin: string) {
  try {
    const { stdout } = await exec(t3Bin, ["workflow", "list", "--json"], {
      timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, error: null, ...summarizeWorkflows(JSON.parse(stdout)) };
  } catch {
    return { ok: false, error: "Workflow status unavailable.", core: [], attention: [] };
  }
}

async function quota(read = readQuota) {
  const error = "Quota status unavailable.";
  try {
    const result = await read({ signal: AbortSignal.timeout(timeoutMs) });
    const ok = Object.values(result.pools).some((pool) => pool.status !== "unavailable");
    return { ok, error: ok ? null : error, checkedAt: result.checkedAt, pools: result.pools };
  } catch {
    return { ok: false, error, checkedAt: null, pools: null };
  }
}

export function createLiveLoader(t3Bin: string, read = readQuota) {
  async function load() {
    const [quotaStatus, workflowStatus] = await Promise.all([quota(read), workflows(t3Bin)]);
    return {
      ok: quotaStatus.ok && workflowStatus.ok,
      checkedAt: Date.now(),
      quota: quotaStatus, workflows: workflowStatus,
    };
  }
  let cached: Awaited<ReturnType<typeof load>> | undefined;
  let inFlight: ReturnType<typeof load> | undefined;
  return () => {
    if (cached && Date.now() - cached.checkedAt < ttlMs) return Promise.resolve(cached);
    return inFlight ??= load().then((result) => cached = result).finally(() => { inFlight = undefined; });
  };
}
