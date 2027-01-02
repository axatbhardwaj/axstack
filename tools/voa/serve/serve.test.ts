import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readQuota } from "../../quota.mjs";
import { readDashboard, t3Environments } from "./data.ts";
import { createLiveLoader, summarizeWorkflows } from "./live.ts";
import { renderMarkdown } from "./markdown.ts";
import { serve } from "./server.ts";
import { resolveThreadUrl } from "../web/threads.js";

const minute = 60_000;
const email = "first.last@example.test";
const otherEmail = "Case+alerts@sub.example.test";
const urlWithEmail = "https://example.test/issue?assignee=first.last%40example.test";
const cleanLink = "https://example.test/issues/AX-7?a=1&b=2";
const hubId = "e7396ed4-18a6-4e8b-9dfa-efc00fb38932";
const ioId = "84d5d408-3cc1-4d32-8cea-51fde55203dc";
const thread = "mcp:launch:synthetic";
const rawThread = `t3-thread://v2/${hubId}/${thread}`;
const csp = "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'";
const noEmail = (body: string) => {
  expect(body).not.toMatch(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/);
  expect(body).not.toContain("first.last%40");
};
const writeJson = (path: string, value: unknown) => writeFile(path, JSON.stringify(value));

let dir: string;
let url: URL;
let server: ReturnType<typeof serve>;
let paths: Parameters<typeof serve>[0];
let snapshot: Record<string, unknown>;
let week: Record<string, unknown>;
let sweep: Record<string, unknown>;
let runMarker: string;
let quotaForFixture: typeof readQuota;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "voa-serve-"));
  const captains = join(dir, "context/modules/captains");
  const yonkos = join(dir, "context/modules/yonkos");
  const voaDir = join(dir, "voa");
  await Promise.all([mkdir(captains, { recursive: true }), mkdir(yonkos, { recursive: true }), mkdir(voaDir)]);
  runMarker = join(dir, "workflow-attempts");
  paths = {
    host: "127.0.0.1", port: 0, voaDir, contextDir: join(dir, "context"),
    watermarks: join(dir, "watermarks.json"), t3Bin: join(dir, "t3-fixture"),
  };
  const at = Date.now();
  const updatedAt = new Date(at).toISOString();
  const workflow = (name: string, status: string, extra = {}) => ({
    workflow: name, status, title: otherEmail, startedAt: updatedAt, updatedAt,
    ...extra,
  });
  const fixtures = [
    workflow("axstack-voa-refresh", "paused", { pauses: 2, detail: `Paused for ${email}. Bearer gha-example-secret` }),
    workflow("axstack-context-sync", "completed", { endedAt: updatedAt, result: `ignored ${email}` }),
    workflow("axstack-voa-cycle", "waiting", { resumesAt: updatedAt }),
    workflow("axstack-owner-sync", "running"),
    workflow(otherEmail, "stopped", { detail: `Stopped by ${otherEmail}`, endedAt: updatedAt }),
    workflow("background-skipped", "skipped"),
    workflow("background-cancelled", "cancelled"),
  ];
  snapshot = {
    at,
    notes: [otherEmail],
    gaps: [`Calendar gap by ${email}`],
    feeds: {
      Blockers: [{ title: `Blocker for ${email}`, detail: otherEmail, rank: 0, at, url: cleanLink, unknown: "private-payload" }],
      Production: [{ title: "Rollout", detail: email, rank: 1, at, url: urlWithEmail }],
      Calendar: [{ title: "Planning", detail: email, at, until: at + minute }],
      Teams: [{ title: email, detail: otherEmail, at }],
      Linear: [{ title: otherEmail, detail: email, at }],
      Notion: [{ title: email, detail: otherEmail, at }],
      [email]: [{ title: "private-payload" }],
    },
    slices: [{
      id: otherEmail, title: "Refreshed slice " + email, project: otherEmail, baseline: 1,
      checkpoints: [{
        id: email, issue: "AX-7", title: otherEmail, owner: email, status: otherEmail, area: email,
        done: false, url: urlWithEmail, thread: { environmentId: hubId, threadId: thread },
        children: [{ id: otherEmail, title: email, owner: otherEmail, done: true, children: [] }],
      }],
    }],
  };
  week = {
    at, week: 2, plan: `Plan of ${email}`, start: "2027-01-02", end: "2027-01-08", cycle: otherEmail, url: cleanLink,
    goals: [{ title: email, id: otherEmail, owner: email, projects: otherEmail, review: true,
      dependencies: [email], steps: [otherEmail], tickets: [{ id: otherEmail, title: email, owner: email, status: otherEmail, done: true }],
    }],
    blockers: [{ id: otherEmail, title: email, owner: otherEmail, since: at - 9 * 60 * minute, by: [email], affected: [otherEmail] }],
    assessments: [{ model: "Neon", note: otherEmail, ids: [email] }], seats: ["Neon", "Terra", "Haiku", otherEmail],
    gaps: [otherEmail], tracks: { [email]: "private-payload" }, states: "private-payload",
  };
  sweep = {
    version: 1, at, stamp: email,
    feeds: { Teams: [{ title: email, detail: otherEmail, url: urlWithEmail }] }, gaps: [email],
  };
  const settingsPath = join(dir, "settings.json");
  quotaForFixture = (options) => readQuota({ ...options, settingsPath });
  await Promise.all([
    writeJson(join(voaDir, "snapshot.json"), snapshot), writeJson(join(voaDir, "week.json"), week),
    writeJson(join(voaDir, "sweep.json"), sweep),
    writeJson(join(voaDir, "work.json"), { title: "raw-work-copy" }),
    writeJson(settingsPath, { credential: "private-payload" }),
    writeJson(paths.watermarks, { axstack: { since: "2099-01-02", nested: [otherEmail, "private-payload"] } }),
    writeFile(join(captains, "axstack.md"), [
      "---", "when: private-payload", "---", "", "# Platform " + email, "[Primary]( " + rawThread + " )",
      "[Open thread](" + rawThread + ")", "## Blockers & holds",
      `- **HOLD (${email}):** Wait for ${otherEmail} [decision](${cleanLink})`,
      "<script>alert(1)</script>", "[unsafe](javascript:alert(1))", "[unsafe](data:text/html,test)",
      `[URL with address](${urlWithEmail})`, `  \`${email}\``,
      ...Array(496).fill("A note."),
    ].join("\n") + "\n"),
    writeFile(join(yonkos, "synthetic.md"), Array(300).fill("# Delivery lead").join("\n") + "\n"),
    writeFile(paths.t3Bin, `#!/bin/sh
[ "$#" -eq 3 ] && [ "$1" = workflow ] && [ "$2" = list ] && [ "$3" = --json ] || exit 1
printf '.' >> '${runMarker}'
cat <<'WORKFLOW_FIXTURE'
${JSON.stringify(fixtures)}
WORKFLOW_FIXTURE
`, { mode: 0o700 }),
  ]);
  server = serve(paths, quotaForFixture);
  url = new URL(`http://127.0.0.1:${server.port}`);
});

afterEach(async () => {
  await server?.stop(true);
  await rm(dir, { recursive: true, force: true });
});

const get = (path: string, options?: RequestInit) => fetch(new URL(path, url), options);

test("dashboard is fast, uses refreshed checkpoint progress, and projects private input fields", async () => {
  const started = performance.now();
  const response = await get("/api/dashboard");
  const body = await response.text();
  expect(performance.now() - started).toBeLessThan(200);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  noEmail(body);
  expect(body).not.toContain("private-payload");
  expect(body).not.toContain("raw-work-copy");
  expect(body).not.toContain("2099-01-02");
  const payload = JSON.parse(body);
  expect(payload.sources.snapshot.status).toBe("fresh");
  expect(payload.gaps.snapshot).toEqual(["Calendar gap by [redacted-email]"]);
  expect(payload.gaps.week).toEqual(["[redacted-email]"]);
  expect(payload.gaps.sweep).toEqual(["[redacted-email]"]);
  expect(payload.snapshot.feeds.Production[0].url).toBeNull();
  expect(payload.snapshot.feeds.Blockers[0].url).toBe(cleanLink);
  expect(payload.snapshot.slices[0].progress).toEqual({ done: 1, total: 1, fraction: 1, delta: 0 });
  expect(payload.snapshot.slices[0].checkpoints[0]).toMatchObject({ owner: "First Last", threadUrl: "t3-thread://v2/" + hubId + "/mcp%3Alaunch%3Asynthetic" });
  expect(payload.week.goals[0]).toMatchObject({ owner: "First Last", review: true });
  expect(payload.week.assessments[0].model).toBe("Neon");
  expect(payload.owners[0]).toMatchObject({
    slug: "axstack", kind: "captain", pilot: true, pilotSynced: true, overSoftCap: true, overHardCap: true,
    lastSyncedAt: null, threadUrl: rawThread, holds: [{ id: "[redacted-email]" }],
  });
  expect(payload.owners[1]).toMatchObject({
    slug: "synthetic", kind: "yonko", pilot: false, pilotSynced: false,
    lines: 300, overSoftCap: false, overHardCap: false, lastSyncedAt: null,
  });
  expect(payload.owners[0].bodyHtml).toContain("&lt;script&gt;");
  expect(payload.owners[0].bodyHtml).not.toMatch(/<script|href="(?:javascript|data):/);
  expect(Object.values(payload.t3Environments).map(({ host }) => host)).toEqual(["axat-vps", "io", "iobook", "iobox", "iosatellite"]);
  expect(await (await get("/app.js")).text()).toContain("Last synced ");
  expect(await (await get("/app.js")).text()).toContain('"Unknown"');
});

test("strict thresholds, malformed files, and missing files keep freshness honest", async () => {
  const now = Date.now();
  const sources = [
    ["snapshot", snapshot, 45], ["week", week, 240], ["sweep", sweep, 135],
  ] as const;
  const writeAges = (extra: number) => Promise.all(sources.map(([name, data, minutes]) =>
    writeJson(join(paths.voaDir, name + ".json"), { ...data, at: now - minutes * minute - extra })));
  await writeAges(0);
  expect(Object.values((await readDashboard(paths, now)).sources).map(({ status }) => status)).toEqual(["fresh", "fresh", "fresh"]);
  await writeAges(1);
  const stale = await readDashboard(paths, now);
  expect(Object.values(stale.sources).map(({ status }) => status)).toEqual(["stale", "stale", "stale"]);
  expect(stale.gaps.sweep).toEqual(["[redacted-email]"]);
  await writeFile(join(paths.voaDir, "snapshot.json"), "{bad");
  await writeJson(join(paths.voaDir, "week.json"), { at: now, goals: 7, gaps: [email] });
  await rm(join(paths.voaDir, "sweep.json"));
  const response = await get("/api/dashboard");
  expect(response.status).toBe(200);
  const payload = await response.json();
  expect(payload.snapshot).toBeNull();
  expect(payload.sweep).toBeNull();
  expect(payload.sources.snapshot.status).toBe("invalid");
  expect(payload.sources.week.status).toBe("invalid");
  expect(payload.sources.sweep.status).toBe("missing");
  expect(payload.gaps.week).toEqual(["[redacted-email]"]);
});

test("live API calls the real CLI interface and reports paused, stopped, and missing completions", async () => {
  const response = await get("/api/live");
  const text = await response.text();
  noEmail(text);
  expect(text).not.toContain("gha-example-secret");
  expect(text).not.toContain("private-payload");
  expect(text).not.toContain("ignored");
  const payload = JSON.parse(text);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(payload.ok).toBe(false);
  expect(payload.quota.error).toBe("Quota status unavailable.");
  expect(payload.workflows.ok).toBe(true);
  expect(payload.workflows.attention.map((run: { status: string }) => run.status)).toEqual(["paused", "stopped"]);
  expect(payload.workflows.attention[0]).toMatchObject({
    status: "paused", pauses: 2, unhealthy: true, detail: "Paused for [redacted-email]. [redacted-credential]",
  });
  expect(payload.workflows.attention[0].updatedAt).toMatch(/^\d{4}-/);
  expect(payload.workflows.attention[1].endedAt).toMatch(/^\d{4}-/);
  expect(payload.workflows.core.map(({ latest }: { latest: { status: string } }) => latest.status))
    .toEqual(["completed", "paused", "waiting", "running"]);
  expect(payload.workflows.core.map(({ missingRecentCompletion }: { missingRecentCompletion: boolean }) => missingRecentCompletion))
    .toEqual([false, true, true, true]);
  expect(await readFile(runMarker, "utf8")).toBe(".");
});

test("skipped and cancelled runs are retained as statuses and an old completion stays degraded", () => {
  const now = Date.now();
  const old = new Date(now - 46 * minute).toISOString();
  const current = new Date(now).toISOString();
  const { core } = summarizeWorkflows([
    { workflow: "axstack-voa-refresh", status: "completed", startedAt: old, endedAt: old },
    { workflow: "axstack-voa-refresh", status: "skipped", startedAt: current },
    { workflow: "axstack-voa-cycle", status: "cancelled", startedAt: current },
  ], now);
  expect(core[1]).toMatchObject({ latest: { status: "skipped" }, lastCompletedAt: old, missingRecentCompletion: true });
  expect(core[2]!.latest?.status).toBe("cancelled");
});

test("live queries deduplicate without blocking the dashboard and refresh after the 15 second TTL", async () => {
  let release!: () => void;
  let start!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  const wait = new Promise<void>((resolve) => { release = resolve; });
  let checks = 0;
  await server.stop(true);
  server = serve(paths, async (options) => {
    checks++;
    start();
    await wait;
    return quotaForFixture(options);
  });
  url.port = String(server.port);
  const pending = get("/api/live");
  await started;
  const concurrent = get("/api/live");
  try {
    expect((await get("/api/dashboard", { signal: AbortSignal.timeout(600) })).status).toBe(200);
  } finally {
    release();
  }
  const [first, second] = await Promise.all([pending, concurrent]);
  const payload = await first.text();
  expect(await second.text()).toBe(payload);
  expect(await (await get("/api/live")).text()).toBe(payload);
  expect(checks).toBe(1);

  const live = createLiveLoader(paths.t3Bin, quotaForFixture);
  const cached = await live();
  const realNow = Date.now;
  try {
    Date.now = () => cached.checkedAt + 14_999;
    expect(await live()).toBe(cached);
    Date.now = () => cached.checkedAt + 15_000;
    expect(await live()).not.toBe(cached);
  } finally {
    Date.now = realNow;
  }
});

test("live failures use fixed messages even when the subprocess and quota throw private errors", async () => {
  await server.stop(true);
  await writeFile(paths.t3Bin, `#!/bin/sh\necho '${email}' >&2\nexit 4\n`);
  server = serve(paths, async () => { throw new Error(email); });
  url.port = String(server.port);
  const text = await (await get("/api/live")).text();
  noEmail(text);
  const result = JSON.parse(text);
  expect(result).toMatchObject({
    ok: false, quota: { ok: false, error: "Quota status unavailable." },
    workflows: { ok: false, error: "Workflow status unavailable." },
  });
});

function withHost(host: string) {
  return new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
    const req = request(new URL("/api/dashboard", url), { headers: { Host: host }, agent: false }, (res) => {
      res.resume();
      resolve(res);
    });
    req.on("error", reject);
    req.end();
  });
}

test("Host allowlist rejects substituted hosts and ports before serving data", async () => {
  const accepted = ["localhost", "axat-vps.tail140c22.ts.net", "[::1]", "127.0.0.1"];
  for (const host of accepted) expect((await withHost(host + ":" + url.port)).statusCode).toBe(200);
  for (const host of ["localhost", "localhost:1", "localhost.invalid:" + url.port, "unknown.test:" + url.port]) {
    const denied = await withHost(host);
    expect(denied.statusCode).toBe(403);
    expect(denied.headers["content-security-policy"]).toBe(csp);
    expect(denied.headers["cache-control"]).toBe("no-store");
  }
});

test("read-only methods and all success or error responses carry the required headers", async () => {
  for (const [path, status, method] of [
    ["/api/dashboard", 405, "POST"], ["/api/dashboard", 405, "PUT"], ["/api/dashboard", 405, "DELETE"],
    ["/api/dashboard", 405, "OPTIONS"], ["/api/health", 200, "HEAD"], ["/api/not-found", 404, "GET"],
    ["/", 200, "GET"], ["/missing.css", 404, "GET"], ["/", 200, "HEAD"],
  ] as const) {
    const response = await get(path, { method });
    expect(response.status).toBe(status);
    expect(response.headers.get("content-security-policy")).toBe(csp);
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    if (path.startsWith("/api/")) expect(response.headers.get("cache-control")).toBe("no-store");
    if (status === 405) expect(response.headers.get("allow")).toBe("GET, HEAD");
    if (method === "HEAD") expect(await response.text()).toBe("");
  }
  expect(await (await get("/api/health")).json()).toEqual({ ok: true });
});

test("Markdown escapes text, drops unsafe schemes and preserves safe formatted links", () => {
  const html = renderMarkdown([
    "# Heading", '- **bold** <img src=x onerror="alert(1)"> & \x27quoted\x27',
    "[script](javascript:alert(1)) [data](data:text/html,sample)", "<script>document.cookie</script>",
    "[https](" + cleanLink + ")", "[http](http://example.test/)", "[thread](" + rawThread + ")",
    "\x60\x60\x60js", "alert('<script>');", "\x60\x60\x60", email,
  ].join("\n"));
  expect(html).toContain("<strong>bold</strong>");
  expect(html).toContain("&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &#39;quoted&#39;");
  expect(html).toContain('<a href="https://example.test/issues/AX-7?a=1&amp;b=2">https</a>');
  expect(html).toContain('<a href="http://example.test/">http</a>');
  expect(html).toContain('<a href="' + rawThread + '">thread</a>');
  expect(html).toContain("<pre><code>alert(&#39;&lt;script&gt;&#39;);</code></pre>");
  expect(html).not.toMatch(/<(?:img|script)|href="(?:data|javascript):/i);
  noEmail(html);
});

test("all T3 presets produce exact direct and linked web routes", () => {
  const hubs = { "axat-vps": hubId, io: ioId };
  const env = t3Environments;
  for (const [targetId, target] of Object.entries(env)) {
    const raw = `t3-thread://v2/${targetId}/${thread}`;
    const encoded = encodeURIComponent(thread);
    expect(resolveThreadUrl(raw, env, "direct")).toBe(`${target.base}/${targetId}/${encoded}`);
    for (const [preset, hubId] of Object.entries(hubs)) {
      const base = env[hubId as keyof typeof env].base;
      const expected = hubId === targetId ? `${base}/${targetId}/${encoded}`
        : `${base}/linked/${hubId}/${targetId}/${encoded}?connect=true`;
      expect(resolveThreadUrl(raw, env, preset)).toBe(expected);
      expect(resolveThreadUrl(raw.replace(thread, encoded), env, preset)).toBe(expected);
    }
  }
  expect(resolveThreadUrl(rawThread, env)).toBe(`${env[hubId].base}/${hubId}/mcp%3Alaunch%3Asynthetic`);
  expect(resolveThreadUrl("t3-thread://v2/unknown/abc", env)).toBeNull();
  expect(resolveThreadUrl(`t3-thread://v2/${hubId}/%2e%2e`, env)).toBeNull();
});

test("embedded PWA serves valid manifest, PNG dimensions, SVG and a network-only worker", async () => {
  const index = await (await get("/")).text();
  expect(index).toContain('<script type="module" src="/app.js"></script>');
  expect(index).not.toMatch(/<style|style=|<script(?![^>]+src=)/i);
  const manifestResponse = await get("/manifest.webmanifest");
  expect(manifestResponse.headers.get("content-type")).toBe("application/manifest+json");
  const manifest = await manifestResponse.json();
  expect(manifest).toMatchObject({ name: "VOA · Axstack", short_name: "VOA", start_url: "/", scope: "/", display: "standalone" });
  for (const icon of manifest.icons) {
    const response = await get(icon.src);
    expect(response.headers.get("content-type")).toBe(icon.type);
    expect(response.status).toBe(200);
    if (icon.type === "image/png") {
      const png = Buffer.from(await response.arrayBuffer());
      const size = Number(icon.sizes.split("x")[0]);
      expect(png.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");
      expect(png.readUInt32BE(16)).toBe(size);
      expect(png.readUInt32BE(20)).toBe(size);
      expect(png.length).toBeGreaterThan(100);
    } else expect(await response.text()).toContain("<svg");
  }
  const worker = await get("/sw.js");
  expect(worker.headers.get("content-type")).toMatch(/^text\/javascript/);
  expect(await worker.text()).toMatch(/fetch\(event\.request, \{ cache: "no-store" \}\)/);
});
