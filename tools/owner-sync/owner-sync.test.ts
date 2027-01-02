import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { loadOwners } from "./common";
import type { prepare } from "./prepare";
import type { PublishReport } from "./publish";

const cli = resolve(import.meta.dir, "../cli.ts");
const pilots = loadOwners();
const temporary: string[] = [];
const current = (slug: string) => "---\nwhen: Resume " + slug + "\n---\n\n## Scope\n\nInitial handoff.\n";
const put = (path: string, text: string) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};
const json = (path: string, value: unknown) => put(path, JSON.stringify(value));

afterEach(() => {
  for (const root of temporary.splice(0)) rmSync(root, { force: true, recursive: true });
});

const mockSource = [
  "#!/usr/bin/env bun",
  'import { readFileSync } from "node:fs";',
  'import { basename } from "node:path";',
  'const [tool, ...args] = process.argv.slice(1);',
  'const fixture = JSON.parse(readFileSync(process.env.OWNER_SYNC_TEST_STATE, "utf8"));',
  'const fail = () => process.exit(23);',
  'let data;',
  'if (basename(tool) === "t3" && args[0] === "thread" && args[1] === "show" && args[3] === "--json" && args[4] === "--messages") {',
  '  const id = args[2];',
  '  if (!Object.hasOwn(fixture.threads, id)) fail();',
  '  data = { thread: { threadId: id, link: "https://app.t3.codes/threads/" + fixture.environment + "/" + id,',
  '      activeRunId: fixture.activeRun ?? null },',
  '    messages: fixture.threads[id].slice(-Number(args[5])), error: null };',
  '} else if (basename(tool) !== "gh") fail();',
  'else if (args[0] === "api" && args[1] === "graphql") {',
  '  const ids = JSON.parse(args[3].match(/nodes\\(ids:(\\[[^\\]]+\\])\\)/)[1]);',
  '  data = { data: { nodes: ids.map(id => fixture.assigned.find(row => row.id === id)) } };',
  '} else if (args[0] === "api") {',
  '  const [, org, name, resource, reference] = args[1].split("/");',
  '  const repo = org + "/" + name;',
  '  if (fixture.broken === repo) fail();',
  '  if (resource === "issues" || resource === "pulls") data = fixture.tracker[repo + "/" + resource + "/" + reference];',
  '  else if (resource === "commits?per_page=1") data = [fixture.commits[repo][0]];',
  '  else if (resource === "commits") data = fixture.commits[repo].find(commit => commit.sha === reference);',
  '  else fail();',
  '} else if (args[0] === "pr" && args[1] === "list") {',
  '  const repo = args[args.indexOf("--repo") + 1];',
  '  const state = args[args.indexOf("--state") + 1];',
  '  data = fixture.prs[repo].filter(pr => pr.state.toLowerCase() === state);',
  '} else if (args[0] === "search" && args[1] === "prs" && args[3] === "@me" && args.includes("--draft=false")) {',
  '  data = fixture.assigned.map(({ id }) => ({ id }));',
  '} else fail();',
  'if (data === undefined) fail();',
  'console.log(JSON.stringify(data));',
].join("\n") + "\n";

type Message = {
  role: "user" | "assistant";
  runId: string;
  text: string;
  createdBy?: string;
  creationSource?: string;
};

function fixture() {
  const root = mkdtempSync(join(realpathSync(tmpdir()), "axstack-owner-sync-"));
  temporary.push(root);
  const home = join(root, "home");
  const bin = join(root, "bin");
  const remote = join(root, "context.git");
  const seed = join(root, "checkout");
  const scratch = join(root, "scratch");
  const watermarks = join(root, "watermarks.json");
  const state = join(root, "sources.json");
  const progress = join(home, pilots[1]!.progressFile!.slice(2));
  const [week, snapshot] = pilots[2]!.voaFiles!.map(file => join(home, file.slice(2))) as [string, string];

  mkdirSync(home);
  const env = {
    PATH: bin + ":" + process.env.PATH,
    HOME: home,
    GIT_CONFIG_GLOBAL: join(root, "gitconfig"),
    GIT_CONFIG_NOSYSTEM: "1",
    OWNER_SYNC_TEST_STATE: state,
  };
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync("git", args, { cwd, env, encoding: "utf8" });
    if (result.status !== 0) throw new Error("git " + args[0] + " failed: " + result.stderr);
    return result.stdout.trim();
  };
  git(root, "config", "--global", "user.name", "Owner Sync Test");
  git(root, "config", "--global", "user.email", "owner-sync@example.invalid");
  git(root, "init", "--bare", "--initial-branch=main", remote);
  git(root, "clone", remote, seed);
  put(join(seed, "core.md"), "# Test context\n");
  put(join(seed, "modules/project-owners.md"), current("projects") + pilots.slice(0, 2).map(owner =>
    "| [Owner](t3-thread://v2/" + owner.environmentId + "/" + owner.threadId + ") | [Handoff](" +
    owner.file.slice("modules/".length) + ") |").join("\n") + "\n");
  put(join(seed, "modules/defi-owners.md"), current("defi") + pilots.slice(2).map(owner =>
    "| [Owner](t3-thread://v2/" + owner.environmentId + "/" + owner.threadId + ") | [Handoff](" +
    owner.file.slice("modules/".length) + ") |").join("\n") + "\n");
  for (const owner of pilots) put(join(seed, owner.file), current(owner.slug));
  git(seed, "add", ".");
  git(seed, "commit", "-m", "docs: seed context");
  git(seed, "push", "origin", "main");

  for (const tool of ["gh", "t3"]) {
    put(join(bin, tool), mockSource);
    chmodSync(join(bin, tool), 0o700);
  }
  put(progress, "## Lane state\n- Pass checkpoint: 1\n- Last verified pass: 1\n- Pending writes: []\n" +
    "## Open holds\n- A hold\n## Watermarks\n- Tick 1\n## Last pass\n- Time 1\n");
  json(week, { at: "clock one", week: 1, tracks: [{ id: "track", stamp: 1 }] });
  json(snapshot, { at: "clock one", slices: { delivery: { stamp: 1, outcome: "clear" } }, gaps: [] });

  const contextRepo = "axatbhardwaj/axstack-context";
  const repositories = [...new Set(pilots.flatMap(owner => owner.repos ?? []))];
  const initialHead = "a".repeat(40);
  const head = { sha: initialHead, commit: { message: "docs: seed" }, parents: [] as { sha: string }[] };
  const threads: Record<string, Message[]> = Object.fromEntries(pilots.filter(owner => !owner.skipThread).map(owner =>
    [owner.threadId, [
      { role: "user", runId: "initial", text: "Check the handoff" },
      { role: "assistant", runId: "initial", text: "Open blockers documented" },
    ]]));
  const assignedPR = {
    id: "PR_assigned", repository: { nameWithOwner: "defi-com/mobile" }, number: 12, state: "OPEN",
    isDraft: false, headRefOid: initialHead, reviewDecision: null as string | null,
  };
  const gh = {
    environment: pilots[0]!.environmentId,
    broken: "",
    activeRun: null as string | null,
    commits: Object.fromEntries(repositories.map(repo => [repo, [head]])),
    prs: Object.fromEntries(repositories.map(repo => [repo, [] as Record<string, unknown>[]])),
    assigned: [assignedPR],
    tracker: {} as Record<string, unknown>,
    threads,
  };
  const save = () => json(state, gh);
  save();

  const args = ["--repo-url", remote, "--repo-dir", scratch, "--watermarks", watermarks];
  const invoke = <T>(command: string, flags: string[], input?: unknown) => {
    const result = spawnSync(process.execPath, [cli, "owner-sync", command, ...flags], {
      env, encoding: "utf8", input: input === undefined ? undefined : JSON.stringify(input),
    });
    try {
      return { result: JSON.parse(result.stdout) as T, status: result.status };
    } catch (error) {
      throw new Error("owner-sync " + command + " returned non-JSON: " + result.stderr, { cause: error });
    }
  };
  const prepare = () => {
    const { result, status } = invoke<ReturnType<typeof import("./prepare").prepare>>("prepare", args);
    expect(status).toBe(0);
    return result;
  };
  const publish = (prepared: ReturnType<typeof prepare>, results: unknown[], noSign = true) =>
    invoke<PublishReport>("publish", [...args, ...(noSign ? ["--no-sign"] : [])], { prepared, results });

  return { root, remote, seed, scratch, watermarks, progress, week, snapshot, gh, save,
    contextRepo, initialHead, git, prepare, publish, invoke, env };
}

const keep = (slug: string) => ({ slug, unchanged: true, summary: "Checked", resolvedHolds: [], markdown: "" });
const edit = (slug: string, markdown = current(slug) + "\nA verified update.\n") =>
  ({ ...keep(slug), unchanged: false, markdown });
const subset = (prepared: ReturnType<typeof prepare>, ...slugs: string[]) =>
  ({ ...prepared, changed: prepared.changed.filter(owner => slugs.includes(owner.slug)) });
const watermarks = (path: string) => Object.keys(JSON.parse(readFileSync(path, "utf8"))).sort();

test("unchanged results settle all six owners and ignore self commits, timestamp ticks and quiet turns", () => {
  const f = fixture();
  const first = f.prepare();
  expect(first.errors).toEqual([]);
  expect(first.changed.map(({ slug }) => slug)).toEqual(pilots.map(({ slug }) => slug));
  const initialCommit = f.git(f.remote, "rev-parse", "main");
  const { result, status } = f.publish(first, first.changed.map(({ slug }) => keep(slug)));
  expect(status).toBe(0);
  expect(result).toEqual({ updated: [], unchanged: pilots.map(({ slug }) => slug),
    warnings: [], rejected: [], errors: [], commit: null });
  expect(f.git(f.remote, "rev-parse", "main")).toBe(initialCommit);
  expect(f.prepare().changed).toEqual([]);

  f.gh.commits[f.contextRepo]!.unshift({ sha: "b".repeat(40), commit: { message: "chore(owners): sync axstack\n\nBody" },
    parents: [{ sha: f.initialHead }] });
  put(f.progress, "## Lane state\n- Pass checkpoint: 2\n- Last verified pass: 2\n- Pending writes: []\n" +
    "## Open holds\n- A hold\n## Watermarks\n- Tick 2\n## Last pass\n- Time 2\n");
  json(f.week, { week: 1, tracks: [{ stamp: 2, id: "track" }], at: "clock two" });
  json(f.snapshot, { gaps: [], slices: { delivery: { outcome: "clear", stamp: 2 } }, at: "clock two" });
  const delivery = pilots[2]!.threadId;
  f.gh.threads[delivery] = Array.from({ length: 5 }, (_, n) => [
    { role: "user" as const, runId: "quiet-" + n, text: "Run the scheduled check", createdBy: "agent", creationSource: "mcp" },
    { role: "assistant" as const, runId: "quiet-" + n, text: "No meaningful changes." },
  ]).flat();
  f.gh.threads[delivery].push({ role: "assistant", runId: "running", text: "An active draft" });
  f.gh.activeRun = "running";
  f.save();
  const idle = f.prepare();
  expect(idle.errors).toEqual([]);
  expect(idle.changed).toEqual([]);
  expect(idle.skipped).toEqual(pilots.map(({ slug }) => slug));
  expect(watermarks(f.watermarks)).toHaveLength(6);
}, 30_000);

test("prepare exposes specific changes and isolates a broken source", () => {
  const f = fixture();
  const first = f.prepare();
  expect(f.publish(first, first.changed.map(({ slug }) => keep(slug))).status).toBe(0);
  f.gh.broken = "defi-com/bindings";
  f.gh.assigned[0]!.reviewDecision = "APPROVED";
  const message = "Decided to unblock delivery once the release notes land.";
  f.gh.threads[pilots[2]!.threadId]!.push(
    { role: "user", runId: "new", text: "What changed?" },
    { role: "assistant", runId: "new", text: message },
  );
  f.gh.prs["defi-com/interfaces"] = [
    { number: 12, state: "OPEN", isDraft: false, headRefOid: f.initialHead, reviewDecision: "APPROVED" },
    { number: 2, state: "MERGED", isDraft: false, headRefOid: f.initialHead, reviewDecision: "", mergedAt: new Date().toISOString() },
    { number: 1, state: "MERGED", isDraft: false, headRefOid: f.initialHead, reviewDecision: "", mergedAt: "2001-01-01T00:00:00Z" },
  ];
  f.save();
  const changed = f.prepare();
  expect(changed.errors).toEqual([{ slug: "defi-wallet-core", type: "sourceError", error: expect.stringContaining("defi-com/bindings") }]);
  expect(changed.changed.map(({ slug }) => slug)).toEqual(["review-manager", "defi-delivery", "defi-architecture"]);
  expect(changed.changed[0]!.delta.pullRequests[0]).toMatchObject({
    before: { number: 12, reviewDecision: "" }, after: { number: 12, reviewDecision: "APPROVED" },
  });
  expect(changed.changed[1]!.delta.messages.map(item => item.excerpt)).toEqual(["What changed?", message]);
  expect(changed.changed[2]!.candidateWatermark.pullRequests.map(pr => pr.number)).toEqual([2, 12]);
  expect(f.prepare()).toMatchObject({ changed: changed.changed, errors: changed.errors });
}, 30_000);

test("validate enforces line limits, exact front matter, the full profile and path confinement", () => {
  const f = fixture();
  const file = join(f.seed, pilots[0]!.file);
  const prior = join(f.root, "prior.md");
  put(prior, current("axstack"));
  const validate = (...flags: string[]) => f.invoke<{ valid: boolean; warnings: string[]; errors: string[] }>(
    "validate", ["--file", file, "--prior", prior, "--repo", f.seed, ...flags]);
  for (const count of [300, 350, 501]) {
    const lines = current("axstack").trimEnd().split("\n").length;
    put(file, current("axstack") + "Body\n".repeat(count - lines));
    const { result, status } = validate();
    expect(status).toBe(count === 501 ? 1 : 0);
    expect(result.valid).toBe(count <= 500);
    expect(result.warnings).toHaveLength(count === 350 ? 1 : 0);
  }
  put(file, current("axstack").replace("when: ", "when:  "));
  expect(validate().result.errors).toContain("The exact when: front matter must be preserved");
  put(file, current("axstack").replace("when: ", "unknown: "));
  expect(validate().result.errors).toContain("Invalid owner module front matter or empty body");
  put(file, current("axstack"));
  put(join(f.seed, "modules/unrelated.md"), "---\nwhen: Unclosed\n");
  expect(validate().result.errors[0]).toContain("Invalid context profile");
  rmSync(file);
  symlinkSync(prior, file);
  expect(validate().result.errors[0]).toContain("Symlink");
  expect(f.invoke("validate", ["--file", dirname(file) + "/../captains/" + basename(file)]).status).toBe(1);
  const invalidPath = join(dirname(file), "invalid_name.md");
  put(invalidPath, current("axstack"));
  expect(f.invoke("validate", ["--file", invalidPath]).status).toBe(1);
});

test("validate requires exact hold lines or verified hold-specific clearance", () => {
  const f = fixture();
  const file = join(f.seed, pilots[0]!.file);
  const prior = join(f.root, "prior.md");
  const markdown = current("axstack");
  const hold = "- **HOLD (release):** Pending https://github.com/axatbhardwaj/axstack/pull/42\n";
  const validate = (holdId?: string, evidence?: string) => f.invoke<{ valid: boolean; errors: string[] }>("validate", [
    "--file", file, "--prior", prior, ...(holdId ? ["--resolved-holds", JSON.stringify([{ holdId, evidence }])] : []),
  ]);
  put(prior, markdown + hold);
  put(file, markdown + hold.replace("Pending", "Optional"));
  expect(validate().result.errors[0]).toContain("HOLD (release)");
  put(file, markdown);
  expect(validate("release", "Looks good").status).toBe(1);
  const url = "https://github.com/axatbhardwaj/axstack/pull/42";
  f.gh.tracker["axatbhardwaj/axstack/pulls/42"] = { state: "closed", merged: false };
  f.save();
  expect(validate("release", url).status).toBe(1);
  f.gh.tracker["axatbhardwaj/axstack/pulls/42"] = { state: "closed", merged: true };
  f.save();
  expect(validate("release", url).result.valid).toBe(true);

  put(prior, markdown + "- **HOLD (consent):** Axat must consent after " + url + "\n");
  expect(validate("consent", url).status).toBe(1);
  const owner = pilots[0]!;
  const reference = "t3-thread://v2/" + owner.environmentId + "/" + owner.threadId + "#run=human:1";
  f.gh.threads[owner.threadId]!.push({ role: "user", runId: "human:1", text: "I clear HOLD (consent).", createdBy: "agent" });
  f.save();
  expect(validate("consent", reference).status).toBe(1);
  const direct = f.gh.threads[owner.threadId]!.at(-1)!;
  direct.createdBy = "user";
  direct.text = "This was suggested, but I have not approved it:\nI clear HOLD (consent).";
  f.save();
  expect(validate("consent", reference).status).toBe(1);
  direct.text = "I clear HOLD (consent).";
  f.save();
  expect(validate("consent", reference).result.valid).toBe(true);
});

test("publish creates one SSH-signed commit for multiple owners and advances only their watermarks", () => {
  const f = fixture();
  const prv = join(f.root, "test-signing-key");
  const keygen = spawnSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-f", prv], { env: f.env, encoding: "utf8" });
  expect(keygen.status).toBe(0);
  const signers = join(f.root, "allowed-signers");
  put(signers, "owner-sync@example.invalid " + readFileSync(prv + ".pub", "utf8"));
  f.git(f.root, "config", "--global", "user.signingkey", prv);
  f.git(f.root, "config", "--global", "gpg.format", "ssh");
  f.git(f.root, "config", "--global", "gpg.ssh.allowedSignersFile", signers);

  const first = subset(f.prepare(), "axstack", "defi-delivery", "defi-middleware");
  const { result, status } = f.publish(first, [edit("axstack"), edit("defi-delivery"), keep("defi-middleware")], false);
  expect(status).toBe(0);
  expect(result).toMatchObject({ updated: ["axstack", "defi-delivery"], unchanged: ["defi-middleware"], errors: [], rejected: [] });
  expect(f.git(f.remote, "rev-parse", "main")).toBe(result.commit!);
  expect(f.git(f.remote, "rev-list", "--count", "main")).toBe("2");
  expect(f.git(f.remote, "cat-file", "commit", "main")).toContain("-----BEGIN SSH SIGNATURE-----");
  f.git(f.remote, "verify-commit", "main");
  expect(f.git(f.remote, "show", "main:" + pilots[0]!.file)).toContain("A verified update.");
  expect(watermarks(f.watermarks)).toEqual(["axstack", "defi-delivery", "defi-middleware"]);
  expect(f.git(f.scratch, "status", "--porcelain")).toBe("");
}, 30_000);

test("a stale handoff is rejected without replacing the concurrent manual edit", () => {
  const f = fixture();
  const prepared = subset(f.prepare(), "axstack", "defi-architecture");
  put(join(f.seed, pilots[0]!.file), current("axstack") + "\nManual edit.\n");
  f.git(f.seed, "commit", "-am", "docs: update handoff manually");
  f.git(f.seed, "push", "origin", "main");
  const { result, status } = f.publish(prepared, [edit("axstack"), keep("defi-architecture")]);
  expect(status).toBe(1);
  expect(result.rejected).toEqual([{ slug: "axstack", error: expect.stringContaining("Stale baseBlobSha") }]);
  expect(result.commit).toBeNull();
  expect(f.git(f.remote, "show", "main:" + pilots[0]!.file)).toContain("Manual edit.");
  expect(watermarks(f.watermarks)).toEqual(["defi-architecture"]);
}, 30_000);

test("a push race retries only the owner whose base still matches", () => {
  const f = fixture();
  const prepared = subset(f.prepare(), "axstack", "defi-delivery");
  put(join(f.seed, pilots[0]!.file), current("axstack") + "\nConcurrent manual edit.\n");
  f.git(f.seed, "commit", "-am", "docs: update Axstack independently");
  const hook = join(f.scratch, ".git/hooks/pre-push");
  put(hook, "#!/bin/sh\nset -eu\nif [ ! -e " + f.root + "/raced ]; then\n" +
    "  touch " + f.root + "/raced\n  git -C " + f.seed + " push origin main\nfi\n");
  chmodSync(hook, 0o700);
  const { result } = f.publish(prepared, [edit("axstack"), edit("defi-delivery")]);
  expect(result).toMatchObject({ updated: ["defi-delivery"], errors: [],
    rejected: [{ slug: "axstack", error: expect.stringContaining("Stale baseBlobSha") }] });
  expect(f.git(f.remote, "rev-parse", "main")).toBe(result.commit!);
  expect(f.git(f.remote, "rev-list", "--count", "main")).toBe("3");
  expect(f.git(f.remote, "cat-file", "commit", "main")).not.toContain("gpgsig");
  expect(f.git(f.remote, "show", "main:" + pilots[0]!.file)).toContain("Concurrent manual edit.");
  expect(f.git(f.remote, "show", "main:" + pilots[2]!.file)).toContain("A verified update.");
  expect(watermarks(f.watermarks)).toEqual(["defi-delivery"]);
}, 30_000);

test("two failed pushes restore the scratch clone and do not acknowledge edited owners", () => {
  const f = fixture();
  const prepared = subset(f.prepare(), "axstack", "defi-architecture");
  const hook = join(f.remote, "hooks/pre-receive");
  const attempts = join(f.root, "push-attempts");
  put(hook, "#!/bin/sh\nprintf '%s\\n' rejected >> " + attempts + "\nexit 1\n");
  chmodSync(hook, 0o700);
  const { result, status } = f.publish(prepared, [edit("axstack"), keep("defi-architecture")]);
  expect(status).toBe(1);
  expect(result).toMatchObject({ updated: [], unchanged: ["defi-architecture"], commit: null,
    errors: [{ error: expect.stringContaining("after one retry") }] });
  expect(readFileSync(attempts, "utf8")).toBe("rejected\nrejected\n");
  expect(f.git(f.scratch, "rev-parse", "HEAD")).toBe(f.git(f.remote, "rev-parse", "main"));
  expect(f.git(f.scratch, "status", "--porcelain")).toBe("");
  expect(watermarks(f.watermarks)).toEqual(["defi-architecture"]);
  expect(f.prepare().changed.map(owner => owner.slug)).toContain("axstack");
}, 30_000);

test("publish rejects invalid edits and malformed unchanged results independently", () => {
  const f = fixture();
  const prepared = subset(f.prepare(), "axstack", "defi-architecture", "defi-middleware");
  const malformed = { slug: "defi-middleware", unchanged: true, summary: "Checked", resolvedHolds: [] };
  const { result, status } = f.publish(prepared, [
    edit("axstack", current("axstack").replace("when: ", "when:  ")),
    edit("defi-architecture"), malformed,
  ]);
  expect(status).toBe(1);
  expect(result).toMatchObject({ updated: ["defi-architecture"], unchanged: [], errors: [] });
  expect(result.rejected.sort((a, b) => a.slug.localeCompare(b.slug))).toEqual([
    { slug: "axstack", error: expect.stringContaining("when:") },
    { slug: "defi-middleware", error: "Invalid updater result schema" },
  ]);
  expect(f.git(f.remote, "diff-tree", "--no-commit-id", "--name-only", "-r", "main")).toBe(pilots[3]!.file);
  expect(watermarks(f.watermarks)).toEqual(["defi-architecture"]);
}, 30_000);

test("scheduled Delivery status replies stay quiet and requests for decisions reach the updater", () => {
  const f = fixture();
  const baseline = subset(f.prepare(), "defi-delivery");
  expect(f.publish(baseline, [keep("defi-delivery")]).status).toBe(0);
  const delivery = pilots[2]!.threadId;
  const scheduled = (runId: string, text: string): Message[] => [
    { role: "user", runId, text: "Run Delivery's scheduled check", createdBy: "agent", creationSource: "mcp" },
    { role: "assistant", runId, text },
  ];
  f.gh.threads[delivery] = [
    ...scheduled("1181", "No Defi changes at 09:34 IST."),
    ...scheduled("1187", "No Defi changes at 10:34 IST."),
    ...scheduled("1192", "No Defi changes at 12:04 IST, and [interfaces#179](https://github.com/defi-com/interfaces/pull/179) is still open."),
    ...scheduled("1214", "No Defi changes at 17:04 IST, and no new alerts on the private matter."),
  ];
  f.save();
  expect(f.prepare().skipped).toContain("defi-delivery");

  const decision = '**Please choose "payment option 1" or "payment option 2" today if you can, because the contract it affects may merge without your answer.**';
  const followUp = "No Defi changes at 10:34 IST.\nPlease approve the updated release order.";
  f.gh.threads[delivery].splice(4, 0, ...scheduled("1188", decision), ...scheduled("1189", followUp));
  f.save();
  const result = f.prepare().changed.find(owner => owner.slug === "defi-delivery")!;
  expect(result.delta.messages.map(message => message.excerpt)).toEqual([decision, followUp]);
}, 30_000);

test("file deltas show changed progress rows and the final VOA checkpoint beyond 100 KB", () => {
  const f = fixture();
  const lane = "## Lane state\n- Pending writes: []\n## Open holds\n";
  const old = "- HOLD-removed: A closed issue";
  const stable = Array.from({ length: 170 }, (_, i) => "- HOLD-existing-" + i + ": " + "x".repeat(610)).join("\n");
  const modified = "- HOLD-updated: Awaiting a decision";
  const added = "- HOLD-last: Request a release decision";
  put(f.progress, [lane.trimEnd(), old, modified, stable, ""].join("\n"));
  expect(readFileSync(f.progress).length).toBeGreaterThan(100_000);
  const checkpoint = Array.from({ length: 170 }, (_, i) => ({ id: "check-" + i, status: "Open", note: "x".repeat(610) }));
  json(f.snapshot, { slices: [{ id: "delivery", checkpoints: checkpoint }], gaps: [] });
  const baseline = subset(f.prepare(), "review-manager", "defi-delivery");
  expect(f.publish(baseline, [keep("review-manager"), keep("defi-delivery")]).status).toBe(0);

  const revised = "- HOLD-updated: Decision made, rollout still held";
  put(f.progress, [lane.trimEnd(), revised, stable, added, ""].join("\n"));
  checkpoint.at(-1)!.status = "Verified";
  json(f.snapshot, { slices: [{ id: "delivery", checkpoints: checkpoint }], gaps: [] });
  json(f.week, { week: 1, tracks: [{ id: "track", stamp: 1 }], cycle: "new cycle" });
  const changed = f.prepare().changed.filter(owner => owner.slug === "review-manager" || owner.slug === "defi-delivery");
  expect(changed.map(({ slug }) => slug)).toEqual(["review-manager", "defi-delivery"]);
  expect(changed[0]!.delta.files[0]).toMatchObject({
    changes: expect.arrayContaining([
      expect.objectContaining({ before: old }),
      expect.objectContaining({ before: modified, after: revised }),
      expect.objectContaining({ after: added }),
    ]),
  });
  const delivery = JSON.stringify(changed[1]!.delta.files);
  expect(delivery).toContain("Verified");
  expect(delivery).toContain("new cycle");
  expect(delivery).toContain("status");
  expect(delivery.length).toBeLessThan(3_000);
  expect(JSON.stringify(changed[0]!.delta.files).length).toBeLessThan(3_000);
}, 30_000);

test("a merged PR cannot clear the Middleware ownership and swap hold", () => {
  const f = fixture();
  const owner = pilots[5]!;
  const file = join(f.seed, owner.file);
  const prior = join(f.root, "prior.md");
  const holdId = "mw-pr804-ownership-and-swap";
  const tracker = "https://github.com/defi-com/mobile/pull/804";
  put(prior, current(owner.slug) +
    "- **HOLD (mw-pr804-ownership-and-swap):** Verify ownership and watch status before resuming [mobile PR 804](https://github.com/defi-com/mobile/pull/804), and preserve all active [swap adoption](https://linear.app/deficom/issue/DEF-4548) holds until explicitly cleared.\n");
  f.gh.tracker["defi-com/mobile/pulls/804"] = { state: "closed", merged: true };
  const thread = "t3-thread://v2/" + owner.environmentId + "/" + owner.threadId + "#run=human:1";
  f.gh.threads[owner.threadId]!.push({ role: "user", runId: "human:1", text: "I clear HOLD (" + holdId + ").", createdBy: "user" });
  f.save();
  const validate = (evidence: string) => f.invoke("validate", ["--file", file, "--prior", prior,
    "--resolved-holds", JSON.stringify([{ holdId, evidence }])]);
  expect(validate(tracker).status).toBe(1);
  expect(validate(thread).status).toBe(0);

  put(prior, current(owner.slug) + "- **HOLD (" + holdId + "):** Verify ownership and watch status before resuming " + tracker + ".\n");
  expect(validate(tracker).status).toBe(1);
});

test("human clearance accepts raw and URL-encoded MCP run references", () => {
  const f = fixture();
  const owner = pilots[0]!;
  const file = join(f.seed, owner.file);
  const prior = join(f.root, "prior.md");
  const holdId = "human-clearance";
  const runId = "run:thread:" + encodeURIComponent(owner.threadId) + ":ordinal:1473";
  expect(runId).toContain("mcp%3Alaunch%3A");
  put(prior, current(owner.slug) + "- **HOLD (" + holdId + "):** Axat must explicitly clear release.\n");
  f.gh.threads[owner.threadId]!.push({ role: "user", runId, text: "I clear HOLD (" + holdId + ").", createdBy: "user" });
  f.save();
  const link = "t3-thread://v2/" + owner.environmentId + "/" + owner.threadId + "#run=";
  for (const reference of [runId, encodeURIComponent(runId), decodeURIComponent(runId)]) {
    const { status } = f.invoke("validate", ["--file", file, "--prior", prior,
      "--resolved-holds", JSON.stringify([{ holdId, evidence: link + reference }])]);
    expect(status).toBe(0);
  }
});

test("standalone validation supports new handoffs while publish confines edits to the registry", () => {
  const f = fixture();
  const file = "modules/captains/haoshoku.md";
  put(join(f.seed, file), current("haoshoku"));
  expect(f.invoke("validate", ["--file", join(f.seed, file)]).status).toBe(0);
  const prepared = subset(f.prepare(), "axstack");
  prepared.changed[0] = { ...prepared.changed[0]!, slug: "haoshoku", file };
  const published = f.publish(prepared, [edit("haoshoku")]);
  expect(published.status).toBe(1);
  expect(published.result.rejected).toEqual([{ slug: "haoshoku", error: "Result has no valid prepared owner" }]);
  expect(published.result.updated).toEqual([]);
}, 30_000);

test("an acknowledged merged PR aging out is quiet, while a newly merged PR still wakes the owner", () => {
  const f = fixture();
  const repo = "defi-com/interfaces";
  const pr = { number: 73, state: "MERGED", isDraft: false, headRefOid: f.initialHead,
    reviewDecision: "", mergedAt: new Date(Date.now() - 47 * 3_600_000).toISOString() };
  f.gh.prs[repo] = [pr];
  f.save();
  const baseline = subset(f.prepare(), "defi-architecture");
  expect(baseline.changed[0]!.candidateWatermark.pullRequests).toMatchObject([{ number: 73 }]);
  expect(f.publish(baseline, [keep("defi-architecture")]).status).toBe(0);

  pr.mergedAt = new Date(Date.now() - 49 * 3_600_000).toISOString();
  f.save();
  expect(f.prepare().skipped).toContain("defi-architecture");
  f.gh.prs[repo]!.push({ ...pr, number: 74, mergedAt: new Date().toISOString() });
  f.save();
  const changed = f.prepare().changed.find(owner => owner.slug === "defi-architecture")!;
  expect(changed.delta.pullRequests).toMatchObject([{ before: null, after: { number: 74 } }]);
}, 30_000);
