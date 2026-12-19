// watch-backstops.mjs
var NAME = "axstack-watch-backstops";
var VERSION = 2;
var IDENTITY = NAME + "@" + VERSION;
var COALESCE_MS = 5000;
var CHECK_MS = 300000;
var intervals = { watch: 3600000, writer: CHECK_MS, recovery: CHECK_MS, autopilot: 3600000 };
var states = ["active", "parked", "user-stopped", "complete"];
var nativeStates = [
  "idle",
  "completed",
  "running",
  "starting",
  "waiting",
  "queued",
  "preparing",
  "interrupted",
  "failed",
  "cancelled",
  "rolled_back"
];
var validId = (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9:._%@+-]{0,255}$/.test(id) && !id.includes("..");
var workspacePath = (path) => typeof path === "string" && /^\/(?:[A-Za-z0-9._@+-]+\/)*[A-Za-z0-9._@+-]+$/.test(path) && !path.split("/").some((part) => part === "." || part === "..");
var digest = /^[0-9a-f]{64}$/;
async function fileName(id) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(id));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
var label = (value) => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,159}$/.test(value);
var timestamp = (value) => typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value) ? Date.parse(value) : NaN;
function validModel(model) {
  return label(model?.instanceId) && label(model.model) && Array.isArray(model.options) && model.options.every((option) => label(option?.id) && (typeof option.value === "boolean" || label(option.value))) && new Set(model.options.map(({ id }) => id)).size === model.options.length;
}
function sameBinding(expected, observed) {
  return expected?.projectId === observed?.projectId && expected?.runtimeMode === observed?.runtimeMode && validModel(expected?.model) && validModel(observed?.model) && expected.model.instanceId === observed.model.instanceId && expected.model.model === observed.model.model && expected.model.options.length === observed.model.options.length && expected.model.options.every(({ id, value }) => observed.model.options.some((item) => item.id === id && item.value === value));
}
function ownerReceipt(input, ownerId, now) {
  if (input?.ownerId !== ownerId || !states.includes(input.state) || !Number.isFinite(timestamp(input.capturedAt)) || timestamp(input.capturedAt) > now || !label(input.binding?.projectId) || !label(input.binding.runtimeMode) || !validModel(input.binding.model) || !input.timers || !Object.keys(intervals).every((timer) => input.timers[timer] === null || Number.isFinite(timestamp(input.timers[timer]))) || !validChildren(input.children, ownerId) || !validPrs(input.prs))
    return null;
  const dueAt = {};
  for (const timer of Object.keys(intervals)) {
    if (input.timers[timer] !== null)
      dueAt[timer] = timestamp(input.timers[timer]);
  }
  return {
    state: input.state,
    binding: input.binding,
    dueAt,
    children: (input.children ?? []).slice().sort(),
    prs: input.prs ?? null
  };
}
function validChildren(children, ownerId) {
  return children === undefined || Array.isArray(children) && children.length <= 8 && children.every((id) => validId(id) && id !== ownerId) && new Set(children).size === children.length;
}
function validPrs(prs) {
  return prs === undefined || typeof prs?.repo === "string" && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(prs.repo) && Array.isArray(prs.numbers) && prs.numbers.length >= 1 && prs.numbers.length <= 20 && prs.numbers.every((number) => Number.isSafeInteger(number) && number > 0) && new Set(prs.numbers).size === prs.numbers.length && workspacePath(prs.watermark);
}
function childInput(ownerId, childId, projection, view, host, environmentId) {
  const thread = projection?.thread;
  if (thread?.id !== childId || thread.lineage?.parentThreadId !== ownerId || thread.archivedAt !== null || thread.deletedAt !== null)
    return null;
  const own = (Array.isArray(projection.runs) ? projection.runs : []).filter((run) => run?.threadId === childId);
  if (!own.length || own.some(({ id, ordinal }) => !validId(id) || !Number.isSafeInteger(ordinal) || ordinal < 1) || new Set(own.map(({ ordinal }) => ordinal)).size !== own.length)
    return null;
  const latestRun = own.reduce((latest, item) => item.ordinal > latest.ordinal ? item : latest);
  if (view?.thread?.threadId !== childId || view.thread.latestRunId !== latestRun.id || !Array.isArray(projection.messages))
    return null;
  const workspace = thread.worktreePath;
  if (workspace != null && !workspacePath(workspace))
    return null;
  const reply = projection.messages.findLast((message) => message?.threadId === childId && message.role === "assistant" && message.runId === latestRun.id);
  const statusLine = typeof reply?.text === "string" ? reply.text.split(`
`).findLast((line) => line.startsWith("axstack-status/1 ")) ?? null : null;
  return {
    threadId: childId,
    runId: latestRun.id,
    statusLine,
    host,
    link: `t3-thread://v2/${environmentId}/${childId}`,
    state: nativeStates.includes(view.thread.status) ? view.thread.status : null,
    ...workspace != null && { workspace }
  };
}
function serverTexts(messages, threadId) {
  if (!Array.isArray(messages))
    return null;
  return messages.filter((message) => message?.threadId === threadId && message.createdBy === "system" && message.creationSource === "server" && typeof message.text === "string").map(({ text }) => text);
}
function foldKeys(prior, target, texts, owner = false) {
  const next = {
    screens: { ...prior?.screens },
    cards: prior?.cards ?? null,
    bounced: { ...prior?.bounced }
  };
  for (const text of texts ?? []) {
    const [header, slot, ...keys] = text.split(`
`);
    const prefix = `AXSTACK-WAKE ${IDENTITY} run `;
    const sender = /^Owner (\S+) slot [1-9][0-9]*$/.exec(slot)?.[1];
    if (!header.startsWith(prefix) || !validId(header.slice(prefix.length)) || !validId(sender) || owner && sender !== target)
      continue;
    for (const key of keys) {
      const [kind, child, hash, value, holdTag, fingerprint, extra] = key.split(" ");
      if (owner && kind === "Screen" && validId(child) && digest.test(hash) && value === undefined) {
        next.screens[child] = hash;
      } else if (owner && kind === "Card" && digest.test(child) && hash === undefined) {
        next.cards = child;
      } else if (kind === "Child" && child === target && hash === "run" && validId(value) && holdTag === "hold" && digest.test(fingerprint) && extra === undefined) {
        next.bounced[child] = `${value} ${fingerprint}`;
      }
    }
  }
  return next;
}
function ownerState(ownerId, binding, view, projection, ending = false) {
  const thread = view?.thread;
  if (thread?.threadId !== ownerId)
    return { hold: "native owner evidence is missing or mismatched" };
  if (thread.archived === true)
    return { hold: "owner is archived" };
  if (!ending && (thread.snoozed === true || thread.pendingRequestCount > 0))
    return { hold: "owner is protected or awaiting user input" };
  if (thread.archived !== false || typeof thread.snoozed !== "boolean" || !Number.isSafeInteger(thread.pendingRequestCount) || thread.pendingRequestCount < 0) {
    return { hold: "native owner state is unknown" };
  }
  const observed = projection?.thread;
  const model = observed?.modelSelection;
  if (observed?.id !== ownerId || observed.archivedAt !== null || observed.deletedAt !== null || thread.projectId !== observed.projectId || thread.model !== model?.model || thread.providerInstanceId !== model?.instanceId || thread.runtimeMode !== observed.runtimeMode || !sameBinding(binding, {
    projectId: observed.projectId,
    model: { ...model, options: model?.options === undefined ? [] : model.options },
    runtimeMode: observed.runtimeMode
  }))
    return { hold: "effective owner binding is unknown or mismatched" };
  const runsKnown = Array.isArray(projection.runs);
  if (!ending && runsKnown && projection.runs.some((run) => run?.status === "queued" && run.queueHeld === true)) {
    return { hold: "owner is protected by a held queue" };
  }
  const statusKnown = nativeStates.includes(thread.status);
  const gaps = [];
  if (!statusKnown)
    gaps.push("native owner status is unknown");
  if (!runsKnown)
    gaps.push("native owner run coverage is unavailable");
  return { status: statusKnown ? thread.status : "unknown", gaps };
}
function timerPlan(receipt, consumed, now) {
  if (receipt.state !== "active")
    return { stop: receipt.state };
  const deadlines = Object.entries(receipt.dueAt).map(([timer, at]) => [timer, Math.max(at, (consumed[timer] ?? -Infinity) + intervals[timer])]);
  if (!deadlines.length)
    return { stop: "no-timers" };
  const due = deadlines.filter(([, at]) => at <= now);
  if (!due.length)
    return { waitMs: Math.min(CHECK_MS, Math.min(...deadlines.map(([, at]) => at)) - now) };
  const handled = due.map(([timer, at]) => [timer, at + Math.floor((now - at) / intervals[timer]) * intervals[timer]]);
  return {
    due: handled.map(([timer]) => timer),
    consumed: { ...consumed, ...Object.fromEntries(handled) },
    since: Math.min(...handled.map(([, at]) => at)) - COALESCE_MS
  };
}
function activity(messages, ownerId, since, now) {
  if (!Array.isArray(messages) || messages.some((message) => !message || typeof message.id !== "string" || !Number.isFinite(timestamp(message.createdAt)))) {
    return { decision: "wake", activity: "unknown", gap: "native PR message coverage is unavailable" };
  }
  const native = messages.find((message) => message.threadId === ownerId && message.createdBy === "agent" && message.creationSource === "server" && message.id.startsWith("message:pr-watch:") && message.notification?.source?.kind === "monitor" && message.notification.source.pullRequest && timestamp(message.createdAt) >= since && timestamp(message.createdAt) <= now);
  return native ? { decision: "native", activity: "pass", eventId: native.id } : { decision: "wake", activity: "fail" };
}

// watch-backstops-runtime.mjs
import { execFile as execFile2 } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { hostname } from "node:os";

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
import { execFile } from "node:child_process";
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

// watch-backstops-runtime.mjs
var hosts = ["io", "iobook", "iobox", "iosatellite", "axat-vps"];
var paths = ["bun", "t3", "registryTokenFile", "ownersDirectory", "skillsDirectory", "stateDir"];
var safePath = (path) => typeof path === "string" && /^\/(?:[A-Za-z0-9._:-]+\/)*[A-Za-z0-9._:-]+$/.test(path) && !path.split("/").some((segment) => segment === "." || segment === "..");
async function privateFile(path) {
  if (!safePath(path))
    throw new Error;
  const info = await lstat(path);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 63 || info.size > 32768 || await realpath(path) !== path)
    throw new Error;
  return readFile(path);
}
async function control(base, ownerId) {
  let config;
  try {
    const record = json(await privateFile(base + "/.axstack-workflows.json"))?.workflows?.[IDENTITY];
    const bytes = await privateFile(record?.binding);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    if (!bindingMatches(record.bindingDigest, Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(""))) {
      throw new Error;
    }
    config = json(bytes);
    if (!paths.every((key) => safePath(config?.[key])))
      throw new Error;
  } catch {
    return { hold: "private binding is missing, invalid, or changed" };
  }
  if (!hosts.includes(config.host) || config.host !== hostname().split(".")[0]) {
    return { hold: "backstop is unavailable on this local host" };
  }
  const raw = await privateFile(config.ownersDirectory + "/" + await fileName(ownerId) + ".json").catch(() => null);
  const receipt = ownerReceipt(json(raw), ownerId, Date.now());
  return receipt ? { config, receipt } : { hold: "private owner receipt is missing or invalid" };
}
var projectionScript = t3_workflow_read_default + `
const [origin, file, threadId] = Bun.argv.slice(1);
console.log(JSON.stringify(await readWorkflowRpc(origin, file, 'orchestration.getThreadProjection', { threadId })));
`;
function command(base, config, words, args) {
  return run(config.t3, [...words, "--base-dir", base, ...args, "--json"], { cwd: "/" }).then(json);
}
function runtime(base) {
  return readFile(base + "/userdata/server-runtime.json", "utf8").catch(() => null).then(json);
}
async function readProjection(base, config, threadId) {
  const before = await runtime(base);
  if (typeof before?.origin !== "string" || !Number.isInteger(before.pid) || typeof before.startedAt !== "string")
    return null;
  const projection = json(await run(config.bun, [
    "--no-env-file",
    "-e",
    projectionScript,
    before.origin,
    config.registryTokenFile,
    threadId
  ], { cwd: "/" }));
  const after = await runtime(base);
  return after?.origin === before.origin && after.pid === before.pid && after.startedAt === before.startedAt && projection?.thread?.id === threadId ? projection : null;
}
async function observeOwner(base, config, ownerId, binding, ending) {
  const view = await command(base, config, ["thread", "show"], [ownerId, "--messages", "1"]);
  const projection = await readProjection(base, config, ownerId);
  return { ...ownerState(ownerId, binding, view, projection, ending), messages: projection?.messages };
}
async function childTexts(base, config, child) {
  const projection = await readProjection(base, config, child);
  return serverTexts(projection?.messages, child);
}
var forgeEnv = [
  "PATH",
  "HOME",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "GH_CONFIG_DIR",
  "GH_TOKEN",
  "GITHUB_TOKEN"
];
function helper(config, name, args, input) {
  const env = Object.fromEntries(forgeEnv.filter((key) => process.env[key] !== undefined).map((key) => [key, process.env[key]]));
  return new Promise((resolve) => {
    const child = execFile2(config.bun, ["--no-env-file", config.skillsDirectory + "/scripts/" + name, ...args, "--json"], {
      cwd: "/",
      env,
      timeout: 60000,
      maxBuffer: 8 * 1024 * 1024,
      killSignal: "SIGKILL"
    }, (error, stdout) => {
      const code = error ? error.code : 0;
      const report = json(stdout);
      resolve([0, 2].includes(code) && report?.grantsAuthority === false ? { code, report } : null);
    });
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}
async function relayFacts(base, config, ownerId, ids, acked) {
  const environment = (await readFile(base + "/userdata/environment-id", "utf8").catch(() => "")).trim();
  const children = [];
  const gaps = [];
  for (const id of ids) {
    const projection = await readProjection(base, config, id);
    const view = projection && await command(base, config, ["thread", "show"], [id, "--messages", "1"]);
    const child = validId(environment) && childInput(ownerId, id, projection, view, config.host, environment);
    if (!child) {
      gaps.push(`child ${id}: native lineage, run, workspace or projection unknown`);
      continue;
    }
    children.push(child);
    acked = foldKeys(acked, id, serverTexts(projection.messages, id));
  }
  if (!children.length)
    return { gaps, acked };
  const input = JSON.stringify({
    ownerId,
    stateDir: config.stateDir,
    children,
    now: new Date(Date.now()).toISOString(),
    acked: { screens: acked.screens }
  });
  const out = (await helper(config, "relay-facts.js", ["observe", "--input", "-"], input))?.report;
  if (out?.tool !== "relay-facts" || !Array.isArray(out.gaps)) {
    return { gaps: [...gaps, "relay facts are unknown"], acked };
  }
  gaps.push(...out.gaps);
  const { screens, bounced, cards, evidence } = out.payload;
  const card = !gaps.length && children.every(({ state }) => state) && out.next.cards !== acked.cards && cards.length ? out.next.cards : null;
  const runs = Object.fromEntries(children.map(({ threadId, runId }) => [threadId, runId]));
  return { gaps, acked, card, payload: {
    screens,
    cards: card ? cards : [],
    evidence: card ? evidence : [],
    bounced: bounced.flatMap((bounce) => {
      const observedRun = runs[bounce.child];
      return acked.bounced[bounce.child] === `${observedRun} ${bounce.hold}` ? [] : [{ ...bounce, run: observedRun }];
    })
  } };
}
async function prFilter(config, prs) {
  const checked = await helper(config, "pr-digest.js", [
    "wake",
    "--repo",
    prs.repo,
    "--prs",
    prs.numbers.join(","),
    "--watermark",
    prs.watermark
  ], "");
  return checked?.code === 0 && checked.report.decision === "skip" ? "skip" : "wake";
}
async function priorState(base, config, runId) {
  const { run: observed } = await command(base, config, ["workflow", "show"], [runId]) ?? {};
  if (observed?.runId !== runId || observed.workflow !== NAME || ![1, VERSION].includes(observed.version))
    return null;
  return observed.status;
}

// entries/axstack-watch-backstops.mjs
var base = decodeURIComponent(new URL("../", import.meta.url).pathname).replace(/\/$/, "");
var hold = (message) => Effect.fail(new Error(message));
var step = (name, work) => T3.step(name, { returns: Schema.Json }, work);
var terminal = ["cancelled", "completed", "stopped", "skipped"];
function readControl(ownerId, binding) {
  return Effect.gen(function* () {
    const observed = yield* Effect.promise(() => control(base, ownerId));
    if (observed.hold)
      return yield* hold(observed.hold);
    if (binding && !sameBinding(binding, observed.receipt.binding)) {
      return yield* hold("recorded owner binding changed during this backstop");
    }
    return observed;
  });
}
function readOwner(ownerId, config, binding, ending = false) {
  return Effect.gen(function* () {
    const observed = yield* Effect.promise(() => observeOwner(base, config, ownerId, binding, ending));
    if (observed.hold)
      return yield* hold(observed.hold);
    return observed;
  });
}
function acquire(ownerId, runId, lease) {
  return Effect.gen(function* () {
    const { config, receipt } = yield* readControl(ownerId);
    if (receipt.state !== "active")
      return { stop: receipt.state };
    yield* readOwner(ownerId, config, receipt.binding);
    const previous = yield* lease.get;
    if (Option.isSome(previous) && previous.value?.runId !== runId) {
      const previousId = previous.value?.runId;
      const status = validId(previousId) ? yield* Effect.promise(() => priorState(base, config, previousId)) : null;
      if (!status)
        return yield* hold("prior backstop state is unknown");
      if (!terminal.includes(status))
        return yield* hold("owner already has an active backstop");
    }
    return yield* T3.store.transaction(Effect.gen(function* () {
      const current = yield* lease.get;
      const currentId = Option.isSome(current) ? current.value?.runId : null;
      const priorId = Option.isSome(previous) ? previous.value?.runId : null;
      if (currentId !== priorId && currentId !== runId) {
        return yield* hold("owner already has an active backstop");
      }
      if (currentId !== runId)
        yield* lease.set({ runId, round: 0 });
      return { binding: receipt.binding };
    }));
  });
}
function claimWake(lease, runId, round) {
  return T3.store.transaction(Effect.gen(function* () {
    const current = yield* lease.get;
    if (!Option.isSome(current) || current.value?.runId !== runId || !Number.isSafeInteger(current.value.round) || current.value.round < 0 || current.value.round > round) {
      return yield* hold("wake slot claim is unavailable or has another owner");
    }
    if (current.value.round !== round)
      yield* lease.set({ runId, round });
  }));
}
var readAck = (entry) => Effect.map(entry.get, Option.getOrNull);
var saveAck = (entry, prior, next) => JSON.stringify(prior) === JSON.stringify(next) ? Effect.void : T3.store.transaction(entry.set(next));
var verifyClaim = (lease, runId, tick) => Effect.flatMap(lease.get, ({ value }) => value?.runId === runId && value.round === tick ? Effect.void : hold("wake slot claim is unavailable or has another owner"));
var sentTo = (result, id) => result?.outcome === "done" && result.thread?.threadId === id;
var wakeHeader = (runId, ownerId, tick) => `AXSTACK-WAKE ${IDENTITY} run ${runId}
Owner ${ownerId} slot ${tick}`;
function wakeOwner(ownerId, binding, entry, lease, runId, tick, keys) {
  return Effect.gen(function* () {
    const { config, receipt } = yield* readControl(ownerId, binding);
    if (receipt.state !== "active")
      return { delivery: receipt.state, observedMessages: 0 };
    const owner = yield* Effect.promise(() => observeOwner(base, config, ownerId, binding));
    const texts = serverTexts(owner.messages, ownerId);
    if (!texts && owner.hold)
      return { delivery: "deferred", observedMessages: 0 };
    if (owner.hold)
      return yield* hold(owner.hold);
    yield* verifyClaim(lease, runId, tick);
    const header = wakeHeader(runId, ownerId, tick);
    const brief = texts && keys.length ? [
      header,
      ...keys,
      `Read wake-slot-${tick} (data) with t3 workflow show ${runId} --json.`
    ].join(`
`) : header;
    const matchesSlot = (text) => text.split(`
`).slice(0, 2).join(`
`) === header;
    const prior = yield* readAck(entry);
    const result = !texts?.some(matchesSlot) && (yield* T3.agent.try("wake-owner-" + tick, {
      thread: { threadId: ownerId },
      brief
    }));
    const confirmed = brief !== header && sentTo(result, ownerId);
    const saved = confirmed ? foldKeys(prior, ownerId, [brief], true) : prior;
    if (confirmed)
      yield* saveAck(entry, prior, saved);
    const fresh = yield* readControl(ownerId, binding);
    const readback = yield* readOwner(ownerId, fresh.config, binding, fresh.receipt.state !== "active");
    const deliveries = serverTexts(readback.messages, ownerId);
    const count = deliveries?.filter(matchesSlot).length ?? 0;
    yield* verifyClaim(lease, runId, tick);
    const readable = texts && deliveries;
    if (readable && !count && !confirmed)
      return yield* hold("wake delivery could not be read back");
    if (readable && count)
      yield* saveAck(entry, saved, foldKeys(saved, ownerId, deliveries, true));
    return { delivery: readable ? "pass" : "deferred", observedMessages: count };
  });
}
function preflight(ownerId, binding, entry, lease, runId, tick, bounce) {
  return Effect.gen(function* () {
    const { config, receipt } = yield* readControl(ownerId, binding);
    const { child, run: plannedRun, hold: holdDigest, decision } = bounce;
    if (receipt.state !== "active" || !receipt.children.includes(child))
      return false;
    const prior = yield* readAck(entry);
    const facts = yield* Effect.promise(() => relayFacts(base, config, ownerId, [child], prior));
    const current = facts.payload?.bounced[0];
    yield* saveAck(entry, prior, facts.acked);
    if (facts.gaps.length || current?.run !== plannedRun || current.hold !== holdDigest || current.decision !== decision)
      return false;
    const fresh = yield* Effect.promise(() => control(base, ownerId));
    if (fresh.receipt?.state !== "active" || !sameBinding(binding, fresh.receipt.binding) || !fresh.receipt.children.includes(child))
      return false;
    const owner = yield* Effect.promise(() => observeOwner(base, fresh.config, ownerId, binding));
    const texts = serverTexts(owner.messages, ownerId);
    if (!texts)
      return "gap";
    if (owner.hold || owner.gaps.length)
      return false;
    const visible = foldKeys(null, ownerId, texts, true).screens[child];
    if (!visible || visible !== (facts.payload?.screens[0]?.fingerprint ?? facts.acked.screens[child]))
      return false;
    yield* verifyClaim(lease, runId, tick);
    return true;
  });
}
function wakeChild(ownerId, binding, entry, lease, runId, tick, bounce, stepId) {
  return Effect.gen(function* () {
    const ready = yield* step("recheck-child-" + stepId, preflight(ownerId, binding, entry, lease, runId, tick, bounce));
    if (ready !== true)
      return { sent: false, gap: ready === "gap" };
    const { child, run: plannedRun, hold: holdDigest } = bounce;
    const brief = `${wakeHeader(runId, ownerId, tick)}
Child ${child} run ${plannedRun} hold ${holdDigest}`;
    const result = yield* T3.agent.try("wake-child-" + stepId, {
      thread: { threadId: child },
      brief
    });
    if (!sentTo(result, child)) {
      const { config } = yield* readControl(ownerId, binding);
      const texts = yield* Effect.promise(() => childTexts(base, config, child));
      if (!texts?.includes(brief))
        return { sent: false };
    }
    const prior = yield* readAck(entry);
    yield* saveAck(entry, prior, foldKeys(prior, child, [brief]));
    return { sent: true };
  });
}
var axstack_watch_backstops_default = T3.workflow(NAME, {
  version: VERSION,
  payload: Schema.Struct({ ownerId: Schema.String, shadow: Schema.Boolean }),
  returns: Schema.Json,
  resumeAfter: []
}, ({ ownerId, shadow }, { id }) => Effect.gen(function* () {
  if (!validId(ownerId) || !validId(id) || typeof shadow !== "boolean") {
    return yield* step("identity", hold("invalid owner or run identity"));
  }
  const lease = T3.store.entry(NAME + ":" + (shadow ? "shadow:" : "live:") + ownerId, Schema.Json);
  const acked = T3.store.entry(NAME + ":acked:" + ownerId, Schema.Json);
  const { binding, stop } = yield* step("owner-lease", acquire(ownerId, id, lease));
  if (stop)
    return { decision: stop };
  let consumed = {};
  for (let tick = 1;; tick++) {
    const plan = yield* step("timer-plan-" + tick, Effect.gen(function* () {
      const { receipt } = yield* readControl(ownerId, binding);
      return timerPlan(receipt, consumed, Date.now());
    }));
    if (plan.stop)
      return { decision: plan.stop };
    if (plan.waitMs) {
      yield* T3.sleep("wait-timers-" + tick, Math.ceil(plan.waitMs / 1000) + " seconds");
      continue;
    }
    yield* T3.sleep("coalesce-native-" + tick, COALESCE_MS / 1000 + " seconds");
    const slot = yield* step("wake-slot-" + tick, Effect.gen(function* () {
      const { config, receipt } = yield* readControl(ownerId, binding);
      const now = Date.now();
      const current = timerPlan(receipt, consumed, now);
      if (!current.due)
        return current;
      const owner = yield* readOwner(ownerId, config, binding);
      const signal = activity(owner.messages, ownerId, current.since, Date.now());
      const texts = serverTexts(owner.messages, ownerId);
      const prior = yield* readAck(acked);
      const facts = texts && signal.activity !== "unknown" ? yield* Effect.promise(() => relayFacts(base, config, ownerId, receipt.children, foldKeys(prior, ownerId, texts, true))) : { gaps: [] };
      const gap = [signal.gap, ...owner.gaps, ...facts.gaps].filter(Boolean).join(", ");
      let decision = gap ? "wake" : signal.decision;
      let pr = {};
      if (decision === "wake" && !gap && receipt.prs && current.due.every((timer) => timer === "watch")) {
        const filter = yield* Effect.promise(() => prFilter(config, receipt.prs));
        if (filter === "skip")
          decision = "quiet";
        pr = { prFilter: filter };
      }
      const keys = facts.payload?.screens.map(({ child, fingerprint }) => `Screen ${child} ${fingerprint}`) ?? [];
      if (facts.card)
        keys.push("Card " + facts.card);
      if (!shadow) {
        if (decision === "wake" || keys.length || facts.payload?.bounced.length)
          yield* claimWake(lease, id, tick);
        if (facts.acked)
          yield* saveAck(acked, prior, facts.acked);
      }
      return {
        ...current,
        ...signal,
        decision,
        ownerStatus: owner.status,
        ...pr,
        keys,
        ...facts.payload && { payload: facts.payload },
        ...gap && { gap }
      };
    }));
    if (slot.stop)
      return { decision: slot.stop };
    if (!slot.due)
      continue;
    consumed = slot.consumed;
    if (shadow)
      continue;
    if (slot.decision === "wake" || slot.keys.length) {
      const delivery = yield* step("wake-readback-" + tick, wakeOwner(ownerId, binding, acked, lease, id, tick, slot.keys));
      if (delivery.delivery !== "pass")
        continue;
    }
    for (const [index, bounce] of (slot.payload?.bounced ?? []).entries()) {
      const stepId = tick + "-" + (index + 1);
      const child = yield* step("child-delivery-" + stepId, wakeChild(ownerId, binding, acked, lease, id, tick, bounce, stepId));
      if (child.gap)
        break;
    }
  }
}));
export {
  axstack_watch_backstops_default as default
};
