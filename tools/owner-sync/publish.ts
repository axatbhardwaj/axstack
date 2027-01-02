import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseContextProfile } from "../context-sync/src/context-profile.js";
import {
  assert, blobSha, checkOwner, errorMessage, git, gitSha, isRecord, isWatermark, ownerDirectory,
  readOwner, readWatermarks, refresh, regularFile, reset, saveWatermarks, withScratch,
  type Options, type Owner, type Watermark,
} from "./common";
import { contextSources, parseResolvedHolds, validateCandidate, type ResolvedHold } from "./validate";

type Edit = {
  owner: Owner;
  base: string;
  watermark: Watermark;
  markdown: string;
  resolvedHolds: ResolvedHold[];
};

export type PublishReport = {
  updated: string[];
  unchanged: string[];
  warnings: { slug: string; warning: string }[];
  rejected: { slug: string; error: string }[];
  errors: { error: string; slug?: string }[];
  commit: string | null;
};

export function publishReport(): PublishReport {
  return { updated: [], unchanged: [], warnings: [], rejected: [], errors: [], commit: null };
}

function stageEdits(repo: string, edits: Edit[], report: PublishReport): Edit[] {
  const sources = contextSources(repo);
  const directory = ownerDirectory(repo);
  const accepted: Edit[] = [];
  for (const edit of edits) {
    const { owner, base, markdown, resolvedHolds } = edit;
    const { slug, file } = owner;
    try {
      checkOwner(owner, directory);
      assert(blobSha(repo, owner) === base, "Stale baseBlobSha for " + file);
      const prior = readOwner(repo, owner);
      assert(prior !== markdown, "Identical Markdown requires unchanged=true");
      const validation = validateCandidate(file, markdown, prior, resolvedHolds, sources);
      assert(validation.valid, validation.errors.join("; "));
      const path = regularFile(join(repo, file));
      writeFileSync(path, markdown);
      try {
        git(repo, ["diff", "--check", "--", file]);
      } catch {
        writeFileSync(path, prior);
        throw new Error("git diff --check rejected " + file);
      }
      sources.set(file, markdown);
      for (const warning of validation.warnings) report.warnings.push({ slug, warning });
    } catch (error) {
      report.rejected.push({ slug, error: errorMessage(error) });
      continue;
    }
    git(repo, ["add", "--", file]);
    assert(git(repo, ["show", ":" + file]) === markdown, "Staged content differs from the validated Markdown for " + file);
    accepted.push(edit);
  }
  if (accepted.length) {
    parseContextProfile(contextSources(repo));
    git(repo, ["diff", "--cached", "--check"]);
  }
  return accepted;
}

function commitEdits(repo: string, edits: Edit[], noSign: boolean): string {
  const subject = "chore(owners): sync " + edits.map(edit => edit.owner.slug).join(", ");
  git(repo, ["-c", "gpg.format=ssh", "commit", noSign ? "--no-gpg-sign" : "-S", "-m", subject]);
  return git(repo, ["rev-parse", "HEAD"]).trim();
}

function pushEdits(repo: string, edits: Edit[], noSign: boolean, report: PublishReport): Edit[] {
  try {
    let accepted = stageEdits(repo, edits, report);
    if (!accepted.length) return [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const commit = commitEdits(repo, accepted, noSign);
      try {
        git(repo, ["push", "origin", "HEAD:refs/heads/main"]);
        report.commit = commit;
        return accepted;
      } catch (error) {
        if (attempt === 1) {
          git(repo, ["fetch", "origin", "main"]);
          throw new Error("Owner handoffs could not be pushed after one retry", { cause: error });
        }
        refresh(repo);
        if (git(repo, ["rev-parse", "refs/remotes/origin/main"]).trim() === commit) {
          report.commit = commit;
          return accepted;
        }
        report.warnings = [];
        accepted = stageEdits(repo, accepted, report);
        if (!accepted.length) return [];
      }
    }
  } catch (error) {
    report.errors.push({ error: errorMessage(error) });
    try {
      reset(repo);
    } catch (cleanupError) {
      report.errors.push({ error: "Scratch cleanup failed: " + errorMessage(cleanupError) });
    }
  }
  return [];
}

export function publish(options: Options, input: unknown, noSign: boolean): PublishReport {
  assert(isRecord(input) && isRecord(input.prepared) && Array.isArray(input.prepared.changed) &&
    Array.isArray(input.results), "Expected { prepared, results } from prepare and the owner updaters");
  assert(!noSign || !/^[^/]+:/.test(options.repoUrl) || options.repoUrl.startsWith("file://"),
    "--no-sign requires a local test remote");
  const { prepared, results } = input;
  return withScratch(options, repo => publishPrepared(options, repo, prepared.changed as unknown[], results, noSign));
}

function publishPrepared(options: Options, repo: string, changed: unknown[], results: unknown[], noSign: boolean) {
  const report = publishReport();
  const watermarks = readWatermarks(options.watermarks);
  const directory = ownerDirectory(repo);
  const owners = new Map(options.owners.map(owner => [owner.slug, owner]));
  const prepared = new Map<string, Record<string, unknown>>();
  for (const entry of changed) {
    assert(isRecord(entry) && typeof entry.slug === "string" && !prepared.has(entry.slug),
      "Invalid or duplicate prepared owner");
    prepared.set(entry.slug, entry);
  }

  const resultCounts = new Map<string, number>();
  for (const result of results) {
    if (isRecord(result) && typeof result.slug === "string") {
      resultCounts.set(result.slug, (resultCounts.get(result.slug) ?? 0) + 1);
    }
  }

  const edits: Edit[] = [];
  for (const result of results) {
    if (!isRecord(result) || typeof result.slug !== "string") {
      report.errors.push({ error: "Updater result is missing its slug" });
      continue;
    }
    const { slug } = result;
    try {
      const owner = owners.get(slug);
      const entry = prepared.get(slug);
      assert(resultCounts.get(slug) === 1, "Duplicate updater result");
      assert(owner && entry && entry.kind === owner.kind && entry.file === owner.file &&
        typeof entry.baseBlobSha === "string" && gitSha(entry.baseBlobSha) && isWatermark(entry.candidateWatermark),
      "Result has no valid prepared owner");
      assert(typeof result.unchanged === "boolean" && typeof result.summary === "string" &&
        typeof result.markdown === "string", "Invalid updater result schema");
      const resolvedHolds = parseResolvedHolds(result.resolvedHolds);
      checkOwner(owner, directory);
      assert(entry.priorFingerprint === (watermarks.get(slug)?.fingerprint ?? null),
        "Owner watermark has changed since prepare");
      if (result.unchanged) {
        report.unchanged.push(slug);
        watermarks.set(slug, entry.candidateWatermark);
      } else {
        edits.push({ owner, base: entry.baseBlobSha, watermark: entry.candidateWatermark,
          markdown: result.markdown, resolvedHolds });
      }
    } catch (error) {
      report.rejected.push({ slug, error: errorMessage(error) });
    }
  }
  for (const slug of prepared.keys()) {
    if (!resultCounts.has(slug)) report.errors.push({ slug, error: "Missing updater result" });
  }

  const pushed = edits.length ? pushEdits(repo, edits, noSign, report) : [];
  for (const { owner, watermark } of pushed) {
    report.updated.push(owner.slug);
    watermarks.set(owner.slug, watermark);
  }
  if (report.updated.length || report.unchanged.length) {
    try {
      saveWatermarks(options.watermarks, watermarks);
    } catch (error) {
      report.errors.push({ error: "Watermarks were not saved: " + errorMessage(error) });
    }
  }
  return report;
}
