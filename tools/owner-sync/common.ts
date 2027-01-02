import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, rmdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import embeddedOwners from "./owners.json";

export type Owner = {
  slug: string;
  kind: "captain" | "yonko";
  file: string;
  environmentId: string;
  threadId: string;
  repos?: string[];
  ignoreCommitPrefix?: string;
  ignoreCommitRepo?: string;
  progressFile?: string;
  voaFiles?: string[];
  assignedPullRequests?: boolean;
  skipThread?: boolean;
};

export type PullRequest = {
  repository: string;
  number: number;
  state: "OPEN" | "MERGED";
  isDraft: boolean;
  headRefOid: string;
  reviewDecision: string;
};

export type FileSnapshot = Record<string, string>;

export type Watermark = {
  fingerprint: string;
  heads: Record<string, string>;
  pullRequests: PullRequest[];
  files: Record<string, FileSnapshot | string>;
  thread: string[];
};

export type Options = {
  repoUrl: string;
  repoDir: string;
  watermarks: string;
  owners: Owner[];
};

export const gitSha = (value: unknown) => typeof value === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export const repoName = /^[\w.-]+\/[\w.-]+$/;
const slugPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const environmentPattern = /^[a-z0-9-]+$/i;
export const threadIdPattern = /^[a-z0-9:_%.-]+$/i;

export function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function canonical(value: unknown): string {
  return JSON.stringify(value, (_, entry) => isRecord(entry)
    ? Object.fromEntries(Object.keys(entry).sort().map(key => [key, entry[key]]))
    : entry);
}

export const digest = (text: string) => createHash("sha256").update(text).digest("hex");

export function command(args: string[], label: string, cwd?: string): string {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: "0" } as NodeJS.ProcessEnv;
  if (args[0] === "git") {
    // Bind Git commands to the scratch worktree even when invoked from a Git hook.
    for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR", "GIT_INDEX_FILE",
      "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"]) {
      delete env[key];
    }
  }
  const result = spawnSync(args[0]!, args.slice(1), {
    cwd,
    encoding: "utf8",
    timeout: 45_000,
    maxBuffer: 8 * 1024 * 1024,
    env,
  });
  assert(result.status === 0 && !result.error,
    label + " failed" + (result.status === null ? "" : " (exit " + result.status + ")"));
  return result.stdout;
}

export function commandJson(args: string[], label: string): unknown {
  const result = command(args, label);
  try {
    return JSON.parse(result);
  } catch {
    throw new Error(label + " returned invalid JSON");
  }
}

export function loadOwners(path?: string): Owner[] {
  const rows: unknown = path ? JSON.parse(readFileSync(localPath(path), "utf8")) : embeddedOwners;
  assert(Array.isArray(rows) && rows.length, "Provide a non-empty owner registry");
  const slugs = new Set<string>();
  for (const owner of rows) {
    assert(isRecord(owner) && typeof owner.slug === "string" && slugPattern.test(owner.slug) &&
      (owner.kind === "captain" || owner.kind === "yonko") &&
      owner.file === "modules/" + owner.kind + "s/" + owner.slug + ".md" &&
      typeof owner.environmentId === "string" && environmentPattern.test(owner.environmentId) &&
      typeof owner.threadId === "string" && threadIdPattern.test(owner.threadId) && !owner.threadId.startsWith("-") &&
      !slugs.has(owner.slug), "Invalid or duplicate owner registry entry");
    const repos = owner.repos ?? [];
    assert(Array.isArray(repos) && repos.every(repo => typeof repo === "string" && repoName.test(repo)) &&
      (owner.ignoreCommitPrefix === undefined ||
        (typeof owner.ignoreCommitPrefix === "string" && owner.ignoreCommitPrefix.length > 0)) &&
      (owner.ignoreCommitRepo === undefined ||
        (owner.ignoreCommitPrefix && typeof owner.ignoreCommitRepo === "string" && repos.includes(owner.ignoreCommitRepo))) &&
      (owner.progressFile === undefined || (typeof owner.progressFile === "string" && owner.progressFile.length > 0)) &&
      (owner.voaFiles === undefined || (Array.isArray(owner.voaFiles) &&
        owner.voaFiles.every(file => typeof file === "string" && file.length > 0))) &&
      (owner.assignedPullRequests === undefined || typeof owner.assignedPullRequests === "boolean") &&
      (owner.skipThread === undefined || typeof owner.skipThread === "boolean"), "Invalid sources for " + owner.slug);
    slugs.add(owner.slug);
  }
  return rows as Owner[];
}

export function localPath(path: string): string {
  assert(!path.split(sep).includes(".."), "Path traversal is not allowed");
  return resolve(path.startsWith("~/") ? join(homedir(), path.slice(2)) : path);
}

function statIfPresent(path: string) {
  try {
    return lstatSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// Check every path component because resolving only the leaf can follow a directory symlink.
export function unlinkedPath(path: string) {
  const absolute = localPath(path);
  for (let cursor = absolute; cursor !== dirname(cursor); cursor = dirname(cursor)) {
    assert(!statIfPresent(cursor)?.isSymbolicLink(), "Symlink is not allowed at " + cursor);
  }
  return absolute;
}

export function regularFile(path: string): string {
  const absolute = unlinkedPath(path);
  assert(lstatSync(absolute).isFile(), "Expected a regular file at " + absolute);
  return absolute;
}

export function options(flags: Record<string, string | undefined>): Options {
  const state = join(homedir(), ".local/state/axstack");
  const repoDir = localPath(flags["repo-dir"] ?? join(state, "owner-sync-repo"));
  const watermarks = localPath(flags.watermarks ?? join(state, "owner-sync-watermarks.json"));
  const fromRepo = relative(repoDir, watermarks);
  assert(fromRepo.startsWith(".." + sep) || isAbsolute(fromRepo), "Keep watermarks outside the scratch clone");
  const configuredUrl = flags["repo-url"] ?? "git@github.com:axatbhardwaj/axstack-context.git";
  const repoUrl = /^(?:[\w+.-]+:\/\/|[^/]+:)/.test(configuredUrl) ? configuredUrl : localPath(configuredUrl);
  return { repoUrl, repoDir, watermarks, owners: loadOwners(flags.owners) };
}

export const git = (repo: string, args: string[]) => command(["git", ...args], "git " + args[0], repo);

export function reset(repo: string) {
  git(repo, ["reset", "--hard", "refs/remotes/origin/main"]);
  git(repo, ["clean", "-fd"]);
}

export function refresh(repo: string) {
  git(repo, ["fetch", "origin", "main"]);
  reset(repo);
}

function liveProcess(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

function withClaim<T>(path: string, operation: () => T): T {
  unlinkedPath(path);
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const claim = join(path, process.pid + "-" + randomUUID());
  mkdirSync(claim, { mode: 0o700 });
  try {
    // Announce before looking for another writer. Dead claims cannot block a fresh invocation.
    for (const name of readdirSync(path)) {
      if (join(path, name) === claim) continue;
      const match = /^([1-9]\d*)-[a-f0-9-]+$/.exec(name);
      assert(match && !liveProcess(Number(match[1])), "Another owner-sync operation is using " + path);
      try {
        rmdirSync(join(path, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    return operation();
  } finally {
    rmdirSync(claim);
  }
}

export function withScratch<T>(options: Options, operation: (repo: string) => T): T {
  return withClaim(options.repoDir + ".claims", () =>
    withClaim(options.watermarks + ".claims", () => operation(scratch(options))));
}

function scratch({ repoDir, repoUrl }: Options): string {
  unlinkedPath(repoDir);
  const marker = join(repoDir, ".git", "axstack-owner-sync");
  if (!statIfPresent(repoDir) || (lstatSync(repoDir).isDirectory() && !readdirSync(repoDir).length)) {
    mkdirSync(dirname(repoDir), { recursive: true, mode: 0o700 });
    command(["git", "clone", "--branch", "main", "--single-branch", "--", repoUrl, repoDir], "git clone");
    writeFileSync(marker, "axstack-owner-sync\n", { mode: 0o600, flag: "wx" });
  }
  assert(statIfPresent(marker) && readFileSync(regularFile(marker), "utf8") === "axstack-owner-sync\n",
    "The repository directory must be an owner-sync scratch clone");
  assert(git(repoDir, ["rev-parse", "--show-toplevel"]).trim() === repoDir &&
    git(repoDir, ["remote", "get-url", "--all", "origin"]).trim() === repoUrl &&
    git(repoDir, ["remote", "get-url", "--push", "--all", "origin"]).trim() === repoUrl,
  "The scratch clone's worktree or origin does not match the configured repository");
  try {
    refresh(repoDir);
  } catch (error) {
    reset(repoDir);
    throw error;
  }
  return repoDir;
}

export function readOwner(repo: string, owner: Owner) {
  return readFileSync(regularFile(join(repo, owner.file)), "utf8");
}

export function blobSha(repo: string, owner: Owner) {
  return git(repo, ["rev-parse", "refs/remotes/origin/main:" + owner.file]).trim();
}

export function ownerDirectory(repo: string): string[] {
  return ["modules/defi-owners.md", "modules/project-owners.md"].flatMap(file => {
    const path = join(repo, file);
    return statIfPresent(path) ? readFileSync(regularFile(path), "utf8").split(/\r?\n/) : [];
  });
}

export function checkOwner(owner: Owner, directory: string[]) {
  const handoff = "](" + owner.file.slice("modules/".length) + ")";
  const link = "](t3-thread://v2/" + owner.environmentId + "/" + owner.threadId + ")";
  const rows = directory.filter(line => line.startsWith("|") && line.includes(handoff));
  assert(rows.length === 1 && rows[0]!.includes(link), "Owner directory binding differs for " + owner.slug);
}

export function isWatermark(value: unknown): value is Watermark {
  if (!isRecord(value)) return false;
  const { fingerprint, ...sources } = value;
  const { heads, pullRequests, files, thread } = sources;
  return isRecord(heads) && Object.values(heads).every(gitSha) &&
    Array.isArray(pullRequests) && pullRequests.every(pr =>
      isRecord(pr) && typeof pr.repository === "string" && repoName.test(pr.repository) &&
      Number.isSafeInteger(pr.number) && (pr.number as number) > 0 &&
      (pr.state === "OPEN" || pr.state === "MERGED") && typeof pr.isDraft === "boolean" &&
      gitSha(pr.headRefOid) && typeof pr.reviewDecision === "string") &&
    isRecord(files) && Object.values(files).every(file =>
      typeof file === "string" ? /^[a-f0-9]{64}$/.test(file)
        : isRecord(file) && Object.values(file).every(entry => typeof entry === "string")) &&
    Array.isArray(thread) && thread.length <= 10 && thread.every(id => typeof id === "string" && id.length > 0) &&
    Object.keys(sources).length === 4 && fingerprint === digest(canonical(sources));
}

export function readWatermarks(path: string): Map<string, Watermark> {
  unlinkedPath(path);
  if (!statIfPresent(path)) return new Map();
  const raw: unknown = JSON.parse(readFileSync(regularFile(path), "utf8"));
  assert(isRecord(raw), "Invalid owner watermarks");
  const entries = new Map<string, Watermark>();
  for (const [slug, value] of Object.entries(raw)) {
    assert(slugPattern.test(slug) && isWatermark(value), "Invalid watermark for " + slug);
    entries.set(slug, value);
  }
  return entries;
}

export function saveWatermarks(path: string, entries: Map<string, Watermark>) {
  unlinkedPath(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(Object.fromEntries(entries), null, 2) + "\n", { flag: "wx", mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}
