// context-sync-runtime.mjs
import { execFile } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";

// binding.mjs
function bindingMatches(expected, actual) {
  return typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected) && expected === actual;
}

// context-sync.mjs
import { createHash } from "node:crypto";
var workflow = "axstack-context-sync";
var version = 1;
var identity = workflow + "@" + version;
var syncTimeoutMs = 120000;
var syncArgs = ["context", "sync", "--apply", "--json"];
var pauseMessage = "context sync held twice with the same gaps; run axstack context doctor --json and" + " axstack context sync --json on this host, reconcile, then resume or cancel this run";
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
function nextStep(seen, { status, key }) {
  if (status === "ok")
    return { action: seen ? "clear" : "quiet", seen: null };
  return { action: key === seen ? "pause" : "seen", seen: key };
}
var activity = (runs, runId) => runs.some((other) => other.id !== runId && ["running", "waiting", "paused"].includes(other.status));

// context-sync-runtime.mjs
var environment = ["PATH", "HOME", "TMPDIR", "USER", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "GH_TOKEN", "GITHUB_TOKEN"];
var pathKeys = ["bun", "axstack"];
var json = (bytes) => {
  try {
    return JSON.parse(bytes);
  } catch {
    return null;
  }
};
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
    return bindingMatches(record.bindingDigest, digest) && pathKeys.every((key) => absolute(config?.[key])) ? config : null;
  } catch {
    return null;
  }
}
function runSync({ bun, axstack }, exec = execFile) {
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

// entries/axstack-context-sync.mjs
var { every, step, store } = T3;
var base = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/\/$/, "");

class Hold extends Error {
}
var seenHold = () => store.entry(workflow + ":seen-hold", Schema.NullOr(Schema.String));
var axstack_context_sync_default = T3.workflow(workflow, {
  version,
  payload: T3.Tick,
  returns: Schema.Json,
  triggers: [every("5 minutes")],
  resumeAfter: []
}, (_tick, { id: runId }) => Effect.gen(function* () {
  const busy = yield* step("read-active-runs", { returns: Schema.Boolean }, Effect.gen(function* () {
    return activity(yield* T3.runs({ workflow }), runId);
  }));
  if (busy)
    return { decision: "skipped" };
  return yield* step("sync", { returns: Schema.Json }, Effect.gen(function* () {
    const summary = yield* Effect.tryPromise({
      try: async () => {
        const binding = await syncBinding(base);
        if (!binding)
          throw new Hold("private binding is missing, invalid, or changed");
        return summarize(classify(await runSync(binding)));
      },
      catch: (error) => error instanceof Hold ? error : new Hold("context sync evidence is unavailable")
    });
    const action = yield* store.transaction(Effect.gen(function* () {
      const entry = seenHold();
      const stored = yield* entry.get;
      const prior = Option.isSome(stored) ? stored.value : null;
      const next = nextStep(prior, summary);
      if (next.seen !== prior)
        yield* entry.set(next.seen);
      return next.action;
    }));
    if (action === "pause")
      return yield* Effect.fail(new Hold(pauseMessage));
    const decision = summary.status === "ok" ? "ok" : "seen";
    return { decision, revision: summary.revision, key: summary.key, gapCount: summary.gapCount };
  }));
}));
export {
  axstack_context_sync_default as default
};
