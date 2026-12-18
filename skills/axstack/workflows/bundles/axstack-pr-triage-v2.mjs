// entries/axstack-pr-triage.mjs
import { execFile } from "node:child_process";
import { lstat, readFile } from "node:fs/promises";

// ../references/pr-triage-nightly.md
var pr_triage_nightly_default = `# Nightly PR-triage prompt

## Native schedule fallback

Follow [Provider bindings](t3-runtime.md#preflight-and-binding) and [setup](automations.md#nightly-pr-triage-setup).
At pass start, read the prior pass thread with \`t3_thread_read\` for guarded verification or hold/report before replacing its identity. Record own pass threadId in the activation record and read back the save.

Read the durable activation record for the repository set.
Resolve the user with \`gh api user --jq .login\` through the collector.
Read all open PRs authored by the user in every repository in the recorded set, including all pages.
Set \`AXSTACK_SKILL_DIR\` to the installed skill directory and shell arguments to the recorded repositories.

\`\`\`bash
bun --no-env-file "\${AXSTACK_SKILL_DIR}/references/pr-triage-collect.js" "$@"
\`\`\`

Use the compact JSON with the report instructions below. Keep partial rows on exit 2.

At pass end, an unbound pass calls \`t3_thread_organize\` with \`action: settle\` on its own thread only, only when it owns no PR watch, has zero unsettled descendants, has no pending receipt and is not held, wedged or a stalled owner.
Follow [Finite-session teardown](automations.md#finite-session-teardown) for deferred self-settle and next-pass verification. This applies to quiet, skipped and empty passes too.

## Report instructions

Run a fresh read-only nightly PR-triage pass. Read-only applies to the forge.
Report each PR's CI, reviews, mergeable state, and unresolved threads in your own T3 thread.
For an incomplete forge field, report \`UNKNOWN\`.
Mark coverage gaps or an unavailable collector \`UNKNOWN\`, naming each affected repository.
Flag stale PRs after 7 days of inactivity.
Report the top three PRs to act on, or fewer if available, with observed reasons and evidence links.
Never declare a PR merge-ready.
Never merge, post comments, change labels, push, send user messages, dispatch
work, or launch threads.
`;

// binding.mjs
function bindingMatches(expected, actual) {
  return typeof expected === "string" && /^[a-f0-9]{64}$/.test(expected) && expected === actual;
}

// pr-triage.mjs
var NAME = "axstack-pr-triage";
var VERSION = 2;
var IDENTITY = `${NAME}@${VERSION}`;
var DAILY_TIME = "02:00";
var TRIGGER_KEY = `trigger:${NAME}/daily:${DAILY_TIME}:all:`;
function slotOwner(scheduledAt, runs, now) {
  const due = Date.parse(scheduledAt);
  if (!Number.isFinite(due) || scheduledAt !== new Date(due).toISOString() || due > now || now - due > 600000)
    return null;
  const active = runs.filter(({ status }) => ["running", "waiting", "paused"].includes(status));
  const run = active[0];
  if (active.length !== 1 || run.status !== "running" || run.key !== TRIGGER_KEY + scheduledAt || !/^[a-f0-9]{32}$/.test(run.id))
    return null;
  return run.id;
}
function triageFacts(repos, report) {
  const rows = Array.isArray(report?.repositories) ? report.repositories : [];
  const repositories = repos.map((repo) => {
    const matches = rows.filter((candidate) => candidate?.repo === repo);
    const row = matches[0];
    return matches.length === 1 && Array.isArray(row.prs) && ["pass", "unknown"].includes(row.coverage?.status) ? row : { repo, coverage: { status: "unknown", reason: "collector observation unavailable" }, prs: [] };
  });
  const partial = typeof report?.login !== "string" || !/^[A-Za-z0-9-]+$/.test(report.login) || report.login === "UNKNOWN" || rows.length !== repos.length || repositories.some(({ repo, coverage, prs }) => coverage.status !== "pass" || prs.some((pr) => !completePr(repo, pr)) || new Set(prs.map((pr) => pr.number)).size !== prs.length);
  return {
    decision: partial ? "partial" : repositories.some(({ prs }) => prs.length) ? "normal" : "quiet",
    facts: { login: report?.login ?? "UNKNOWN", repositories }
  };
}
function completePr(repo, pr) {
  return Number.isSafeInteger(pr?.number) && pr.number > 0 && pr.url === `https://github.com/${repo}/pull/${pr.number}` && typeof pr.head === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(pr.head) && ["ERROR", "EXPECTED", "FAILURE", "PENDING", "SUCCESS", "NONE"].includes(pr.ci) && ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED", "NO_DECISION"].includes(pr.reviews) && ["MERGEABLE", "CONFLICTING"].includes(pr.mergeable) && Number.isSafeInteger(pr.unresolvedThreads) && pr.unresolvedThreads >= 0 && typeof pr.updatedAt === "string" && Number.isFinite(Date.parse(pr.updatedAt)) && typeof pr.draft === "boolean" && typeof pr.stale === "boolean";
}
function completeReport(facts, text) {
  let report;
  try {
    report = JSON.parse(text);
  } catch {
    return false;
  }
  if (report?.status !== "complete" || Object.keys(report).length !== 2 || !Array.isArray(report.ranked))
    return false;
  const remaining = new Map(facts.repositories.flatMap(({ prs }) => prs.map((pr) => [pr.url, pr])));
  const fields = ["ci", "reviews", "mergeable", "unresolvedThreads", "stale"];
  for (const row of report.ranked) {
    const pr = remaining.get(row?.url);
    if (!pr || Object.keys(row).length !== fields.length + 2 || !fields.includes(row.reason) || !fields.every((field) => row[field] === pr[field]))
      return false;
    remaining.delete(row.url);
  }
  return remaining.size === 0;
}
function sameReportBinding(expected, observed) {
  const model = observed?.model;
  return observed?.runtimeMode === expected.runtimeMode && model?.instanceId === expected.model.instanceId && model.model === expected.model.model && Array.isArray(model.options) && model.options.length === expected.model.options.length && expected.model.options.every(({ id, value }) => model.options.some((option) => option?.id === id && option.value === value));
}

// entries/axstack-pr-triage.mjs
var runtimeFile = decodeURIComponent(new URL("../userdata/server-runtime.json", import.meta.url).pathname);
var manifestFile = new URL("../.axstack-workflows.json", import.meta.url);
var reportHeading = `
## Report instructions
`;
var guidance = pr_triage_nightly_default.split(reportHeading)[1];
var decisionSchema = Schema.Json;
var claimSchema = Schema.Struct({ scheduledAt: Schema.String, runId: Schema.String });
var repoName = /^(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
var absolute = (path) => typeof path === "string" && path.startsWith("/");
var forgeEnvironment = ["XDG_CONFIG_HOME", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN"];

class Hold extends Error {
}
var holdOnFailure = (tryRead) => Effect.tryPromise({
  try: tryRead,
  catch: (error) => error instanceof Hold ? error : new Error("nightly triage evidence is unavailable")
});
async function privateBytes(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.uid !== process.getuid() || info.mode & 63)
    throw new Error;
  return readFile(path);
}
async function readBinding() {
  try {
    const record = JSON.parse(await privateBytes(manifestFile)).workflows[IDENTITY];
    if (!absolute(record.binding))
      return null;
    const bytes = await privateBytes(record.binding);
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    const digest = Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
    if (!bindingMatches(record.bindingDigest, digest))
      return null;
    const binding = JSON.parse(bytes);
    const { bun, skillsDirectory, project, registryTokenFile, repositories } = binding;
    if (![bun, skillsDirectory, registryTokenFile].every(absolute) || typeof project !== "string" || !/^[A-Za-z0-9_-]+$/.test(project) || !Array.isArray(repositories) || repositories.length === 0 || !repositories.every((repo) => typeof repo === "string" && repoName.test(repo)) || new Set(repositories.map((repo) => repo.toLowerCase())).size !== repositories.length)
      return null;
    return binding;
  } catch {
    return null;
  }
}
function factCommand(bun, script, args, timeout, extraEnvironment = []) {
  const names = ["PATH", "HOME", "TMPDIR", ...extraEnvironment];
  const env = Object.fromEntries(names.filter((name) => process.env[name] !== undefined).map((name) => [name, process.env[name]]));
  return new Promise((resolve) => {
    execFile(bun, ["--no-env-file", script, ...args], { cwd: "/", env, timeout, maxBuffer: 2 * 1024 * 1024, killSignal: "SIGKILL" }, (error, stdout) => {
      try {
        resolve(!error || error.code === 2 ? JSON.parse(stdout) : null);
      } catch {
        resolve(null);
      }
    }).stdin?.end();
  });
}
function reportBinding({ bun, skillsDirectory, registryTokenFile }, threadId) {
  return factCommand(bun, `${skillsDirectory}/scripts/pr-triage-binding.js`, [runtimeFile, registryTokenFile, `${skillsDirectory}/roles.json`, ...threadId ? [threadId] : []], 8000, ["XDG_CACHE_HOME"]);
}
async function collect() {
  const binding = await readBinding();
  if (!binding)
    throw new Hold("private binding is missing, invalid, or changed");
  if (!guidance)
    throw new Hold("shared report instructions unavailable");
  const { bun, skillsDirectory, project, repositories } = binding;
  const observation = await factCommand(bun, `${skillsDirectory}/references/pr-triage-collect.js`, repositories, 1e5, forgeEnvironment);
  const collected = triageFacts(repositories, observation);
  if (collected.decision === "partial")
    return collected;
  const seat = await reportBinding(binding);
  if (seat?.status !== "pass" || !seat.binding)
    throw new Hold(seat?.reason ?? "report agent binding helper is unavailable");
  return { ...collected, project, seat: seat.binding };
}
var axstack_pr_triage_default = T3.workflow(NAME, {
  version: VERSION,
  payload: T3.Tick,
  returns: decisionSchema,
  triggers: [T3.daily(DAILY_TIME)],
  resumeAfter: []
}, ({ scheduledAt }) => Effect.gen(function* () {
  const runId = yield* T3.step("claim-slot", { returns: decisionSchema }, Effect.gen(function* () {
    const id = slotOwner(scheduledAt, yield* T3.runs({ workflow: NAME }), Date.now());
    if (!id)
      return null;
    const claim = T3.store.entry(`${IDENTITY}:latest-slot`, claimSchema);
    return yield* T3.store.transaction(Effect.gen(function* () {
      const previous = yield* claim.get;
      if (Option.isSome(previous) && previous.value.scheduledAt >= scheduledAt) {
        return previous.value.scheduledAt === scheduledAt && previous.value.runId === id ? id : null;
      }
      yield* claim.set({ scheduledAt, runId: id });
      return id;
    }));
  }));
  if (!runId)
    return yield* T3.stop("nightly slot unavailable, stale, or already claimed");
  const { decision, facts, project, seat } = yield* T3.step("collect-facts", { returns: decisionSchema }, holdOnFailure(collect));
  if (decision === "partial") {
    return yield* T3.step("verify-coverage", { returns: decisionSchema }, holdOnFailure(async () => {
      throw new Hold(`Partial coverage requires verification. See collect-facts for ${facts.repositories.map(({ repo }) => repo).join(", ")}`);
    }));
  }
  const report = yield* T3.agent.try("write-report", {
    project,
    ...seat,
    title: "Nightly PR triage",
    timeout: "10 minutes",
    brief: `AXSTACK-WAKE ${IDENTITY} run ${runId}

Use only the provided facts and write the report as your final reply. Use no tools.
Return only JSON {"status":"complete","ranked":[{"url":"...","ci":"...","reviews":"...","mergeable":"...","unresolvedThreads":0,"stale":false,"reason":"ci"}]}.
Rank every PR once in priority order. The first three are the top choices. Copy each fact exactly and name the decisive field (ci, reviews, mergeable, unresolvedThreads or stale) as reason. Use [] for a quiet night. Return {"status":"uncertain"} for any ambiguity or missing coverage.

${guidance}

Collected JSON data:
${JSON.stringify(facts)}`
  });
  return yield* T3.step("verify-report-binding", { returns: decisionSchema }, holdOnFailure(async () => {
    const threadId = report.thread?.threadId;
    if (!threadId)
      throw new Hold("report agent did not start");
    const binding = await readBinding();
    if (!binding)
      throw new Hold("private binding changed before report verification");
    const observed = await reportBinding(binding, threadId);
    if (observed?.status !== "pass")
      throw new Hold(observed?.reason ?? "report agent binding helper is unavailable");
    if (!sameReportBinding(seat, observed.binding))
      throw new Hold("effective report agent binding mismatched");
    if (report.outcome !== "done" || typeof report.value !== "string" || !report.value.trim())
      throw new Hold("report agent did not return a report");
    if (!completeReport(facts, report.value))
      throw new Hold("report classification requires verification");
    return { decision, scheduledAt, threadId, binding: "pass" };
  }));
}));
export {
  axstack_pr_triage_default as default
};
