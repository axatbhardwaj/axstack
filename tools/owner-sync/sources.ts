import { readFileSync } from "node:fs";
import {
  assert, canonical, commandJson, digest, gitSha, isRecord, localPath, repoName,
  type Owner, type PullRequest,
} from "./common";

const fields = "number,state,isDraft,headRefOid,reviewDecision";
const limit = 1000;
const voaKeys = ["week", "cycle", "blockers", "tracks", "slices", "gaps"];

function rows(value: unknown, source: string): unknown[] {
  assert(Array.isArray(value) && value.length < limit, "Incomplete response from " + source);
  return value;
}

function tuple(repository: string, value: unknown): PullRequest {
  assert(isRecord(value) && Number.isSafeInteger(value.number) && (value.number as number) > 0 &&
    (value.state === "OPEN" || value.state === "MERGED") && typeof value.isDraft === "boolean" &&
    typeof value.headRefOid === "string" && gitSha(value.headRefOid) &&
    (typeof value.reviewDecision === "string" || value.reviewDecision === null),
  "Invalid GitHub PR tuple for " + repository);
  return {
    repository, number: value.number as number, state: value.state, isDraft: value.isDraft,
    headRefOid: value.headRefOid, reviewDecision: value.reviewDecision ?? "",
  };
}

function head(repo: string, ignorePrefix?: string): string {
  const first = commandJson(["gh", "api", "repos/" + repo + "/commits?per_page=1"], repo + " default branch");
  assert(Array.isArray(first) && first.length === 1, "Missing default branch head for " + repo);
  let commit: unknown = first[0];
  const visited = new Set<string>();
  for (;;) {
    assert(isRecord(commit) && typeof commit.sha === "string" && gitSha(commit.sha) &&
      isRecord(commit.commit) && typeof commit.commit.message === "string" && !visited.has(commit.sha),
    "Invalid default branch history for " + repo);
    if (!ignorePrefix || !commit.commit.message.startsWith(ignorePrefix)) return commit.sha;
    visited.add(commit.sha);
    const parent: unknown = Array.isArray(commit.parents) ? commit.parents[0] : null;
    assert(isRecord(parent) && gitSha(parent.sha), "No non-sync commit on the default branch of " + repo);
    commit = commandJson(["gh", "api", "repos/" + repo + "/commits/" + parent.sha], repo + " parent commit");
    assert(isRecord(commit) && commit.sha === parent.sha, "Unexpected parent commit for " + repo);
  }
}

function repoPullRequests(repo: string, since: string): PullRequest[] {
  const list = (state: string, jsonFields: string, search: string[] = []) => rows(
    commandJson(["gh", "pr", "list", "--repo", repo, "--state", state, "--limit", String(limit),
      "--json", jsonFields, ...search], repo + " " + state + " PRs"), repo + " " + state + " PRs");
  const open = list("open", fields).map(row => tuple(repo, row));
  const merged = list("merged", fields + ",mergedAt", ["--search", "merged:>=" + since]);
  const cutoff = Date.parse(since);
  for (const row of merged) {
    assert(isRecord(row) && typeof row.mergedAt === "string" && Number.isFinite(Date.parse(row.mergedAt)),
      "Invalid merge time for " + repo);
    if (Date.parse(row.mergedAt) >= cutoff) open.push(tuple(repo, row));
  }
  return open;
}

function assignedPullRequests(): PullRequest[] {
  const ids = new Set<string>();
  for (const qualifier of ["--review-requested", "--involves"]) {
    const source = "assigned PR search " + qualifier;
    const matches = rows(commandJson(["gh", "search", "prs", qualifier, "@me", "--state", "open", "--draft=false",
      "--owner", "axatbhardwaj", "--owner", "defi-com", "--limit", String(limit), "--json", "id"], source), source);
    for (const match of matches) {
      assert(isRecord(match) && typeof match.id === "string" && match.id.length > 0, "Invalid " + source + " result");
      ids.add(match.id);
    }
  }

  // Search returns node IDs but lacks the head and review decision. Fetch them in batches.
  const nodeIds = [...ids];
  const assigned: PullRequest[] = [];
  for (let offset = 0; offset < nodeIds.length; offset += 50) {
    const batch = nodeIds.slice(offset, offset + 50);
    const query = "query { nodes(ids:" + JSON.stringify(batch) + ") { id ... on PullRequest " +
      "{ number state isDraft headRefOid reviewDecision repository { nameWithOwner } } } }";
    const reply = commandJson(["gh", "api", "graphql", "-f", "query=" + query], "assigned PR details");
    assert(isRecord(reply) && !reply.errors && isRecord(reply.data) && Array.isArray(reply.data.nodes) &&
      reply.data.nodes.length === batch.length, "Incomplete assigned PR details");
    for (const [index, node] of reply.data.nodes.entries()) {
      assert(isRecord(node) && node.id === batch[index] && isRecord(node.repository) &&
        typeof node.repository.nameWithOwner === "string" && repoName.test(node.repository.nameWithOwner),
      "Missing assigned PR details");
      // A search hit can close or become a draft before GraphQL reads it.
      if (node.state === "CLOSED" || node.state === "MERGED" || node.isDraft === true) continue;
      assigned.push(tuple(node.repository.nameWithOwner, node));
    }
  }
  return assigned;
}

export const prKey = (pr: PullRequest) => pr.repository + "#" + pr.number;

export function gitHubSources(owner: Owner, now: number) {
  const since = new Date(now - 48 * 60 * 60 * 1000).toISOString();
  const heads: Record<string, string> = {};
  const prs = new Map<string, PullRequest>();
  for (const repo of owner.repos ?? []) {
    const ignoredPrefix = !owner.ignoreCommitRepo || owner.ignoreCommitRepo === repo ? owner.ignoreCommitPrefix : undefined;
    heads[repo] = head(repo, ignoredPrefix);
    for (const pr of repoPullRequests(repo, since)) prs.set(prKey(pr), pr);
  }
  if (owner.assignedPullRequests) {
    for (const pr of assignedPullRequests()) prs.set(prKey(pr), pr);
  }
  const pullRequests = [...prs.values()].sort((a, b) => a.repository.localeCompare(b.repository) || a.number - b.number);
  return { heads, pullRequests };
}

function progress(text: string): string {
  const sections = new Map<string, string[]>();
  let section: string[] | undefined;
  let rotating = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^#{1,2}\s/.test(line)) {
      section = undefined;
      rotating = false;
      const title = line.trim();
      if (title === "## Lane state" || title === "## Open holds") {
        assert(!sections.has(title), "Duplicate " + title + " in Review Manager progress");
        section = [];
        sections.set(title, section);
      }
    } else if (section) {
      if (/^\s*[-*+]\s/.test(line) || line === "") {
        rotating = /^\s*[-*+]\s+(?:\*\*)?(?:Pass checkpoint|Last verified pass)\b/i.test(line);
      }
      if (!rotating) section.push(line);
    }
  }
  assert(sections.size === 2, "Review Manager progress is missing its lane state or open holds");
  return ["## Open holds", "## Lane state"].map(title => title + "\n" + sections.get(title)!.join("\n").trim()).join("\n\n");
}

function voa(text: string): string {
  const parsed: unknown = JSON.parse(text);
  assert(isRecord(parsed), "Invalid VOA state");
  const meaningful = Object.fromEntries(voaKeys.filter(key => Object.hasOwn(parsed, key)).map(key => [key, parsed[key]]));
  assert(Object.keys(meaningful).length, "Missing meaningful fields in VOA state");
  return canonical(JSON.parse(JSON.stringify(meaningful,
    (key, value) => key === "at" || key === "stamp" ? undefined : value)));
}

export function fileSources(owner: Owner) {
  const sources: [string, (text: string) => string][] = (owner.voaFiles ?? []).map(path => [path, voa]);
  if (owner.progressFile) sources.unshift([owner.progressFile, progress]);
  return sources.map(([path, select]) => {
    try {
      const body = select(readFileSync(localPath(path), "utf8"));
      return { path, hash: digest(body), excerpt: body.slice(0, 1700) };
    } catch (error) {
      const detail = error instanceof SyntaxError ? "Invalid JSON" : error instanceof Error ? error.message : String(error);
      throw new Error("Cannot read meaningful state from " + path + ": " + detail, { cause: error });
    }
  });
}
