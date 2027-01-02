import { existsSync, lstatSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { MODULE_DIRS } from "../context-sync/src/context-layout.js";
import { parseModule } from "../context-sync/src/context-modules.js";
import { parseContextProfile } from "../context-sync/src/context-profile.js";
import {
  assert, commandJson, errorMessage, isRecord, loadOwners, regularFile, threadIdPattern, unlinkedPath,
} from "./common";
import { messageId, readThread } from "./thread";

export type ResolvedHold = { holdId: string; evidence: string };
type Hold = { id: string; line: string; text: string };
type Validation = { valid: boolean; warnings: string[]; errors: string[] };

const trackerLink = /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(pull|issues)\/([1-9]\d*)(?=$|[\s)\]>,./?#])/;
const threadLink = /t3-thread:\/\/v2\/([\w-]+)\/([\w:%.-]+)#(message|position|run)=([\w:%.-]+)/;
const humanHold = /\bhuman\b|\bconsent\b|\bAxat\b|\buser[- ]only\b|\buser(?:'s)?\s+(?:approval|clearance|confirmation|decision|permission)\b|\bmanual\s+(?:approval|clearance|authorization|sign-off)\b/i;

function holds(text: string): Hold[] {
  return text.split(/\r?\n/).flatMap(line => {
    const match = /^- \*\*HOLD \(([^()\r\n]+)\):\*\* (\S.*)$/.exec(line);
    return match ? [{ id: match[1]!, line, text: match[2]! }] : [];
  });
}

function whenLine(text: string): string | undefined {
  const lines = text.split(/\r?\n/);
  return lines.slice(1, lines.indexOf("---", 1)).find(line => line.startsWith("when:"));
}

export function parseResolvedHolds(value: unknown): ResolvedHold[] {
  const ids = new Set<string>();
  assert(Array.isArray(value), "resolvedHolds must be an array");
  return value.map(resolution => {
    assert(isRecord(resolution) && typeof resolution.holdId === "string" && resolution.holdId.trim() &&
      typeof resolution.evidence === "string" && resolution.evidence.trim() && !ids.has(resolution.holdId),
    "Each resolved hold needs a unique holdId and non-empty evidence");
    ids.add(resolution.holdId);
    return { holdId: resolution.holdId, evidence: resolution.evidence };
  });
}

// The pure checks take clearance receipts from the source reader rather than trusting updater claims.
export function validateOwner({
  file, markdown, prior, sources, cleared = new Set<string>(),
}: {
  file: string;
  markdown: string;
  prior?: string;
  sources?: Map<string, string>;
  cleared?: ReadonlySet<string>;
}): Validation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const lineCount = markdown.split("\n").length - Number(markdown.endsWith("\n"));
  if (lineCount > 500) errors.push("Owner handoff exceeds the 500-line cap (" + lineCount + " lines)");
  else if (lineCount > 300) warnings.push("Owner handoff exceeds the 300-line target (" + lineCount + " lines)");
  if (markdown.includes("\0")) errors.push("Owner handoff contains a NUL byte");
  try {
    parseModule(file.slice("modules/".length), markdown);
    if (prior !== undefined) {
      parseModule(file.slice("modules/".length), prior);
      if (whenLine(markdown) !== whenLine(prior)) errors.push("The exact when: front matter must be preserved");
    }
  } catch {
    errors.push("Invalid owner module front matter or empty body");
  }
  if (prior !== undefined) {
    const lines = new Set(markdown.split(/\r?\n/));
    for (const hold of holds(prior)) {
      if (!lines.has(hold.line) && !cleared.has(hold.line)) {
        errors.push("HOLD (" + hold.id + ") requires verbatim preservation or verified clearance");
      }
    }
  }
  if (sources) {
    try {
      parseContextProfile(new Map(sources).set(file, markdown));
    } catch (error) {
      errors.push("Invalid context profile: " + errorMessage(error));
    }
  }
  return { valid: !errors.length, warnings, errors };
}

function namesClearance(text: string, hold: Hold, wholeMessage = false): boolean {
  const escaped = hold.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const clear = new RegExp(
    "^(?:(?:I )?(?:explicitly )?(?:clear|approve clearing|lift|release)|clears) (?:the )?HOLD \\(" + escaped + "\\)[.!]?$",
    wholeMessage ? "i" : "im",
  );
  return clear.test(text.trim());
}

function verifyHuman(evidence: string, hold: Hold): boolean {
  const match = threadLink.exec(evidence);
  if (!match) return false;
  const [, environment, thread, kind, reference] = match;
  const item = decodeURIComponent(reference!);
  assert(threadIdPattern.test(thread!) && !thread!.startsWith("-"), "Invalid clearance thread ID");
  const { messages } = readThread(environment!, thread!, 100);
  const matching = messages.filter(message => {
    if (message.role !== "user" || message.createdBy !== "user" || message.senderThreadId) return false;
    if (kind === "position") return String(message.position) === item;
    if (kind === "run") return message.runId === item;
    return messageId(message) === item;
  });
  return matching.length === 1 && namesClearance(matching[0]!.text, hold, true);
}

function verifyTracker(evidence: string, hold: Hold): boolean {
  const match = trackerLink.exec(evidence);
  if (!match) return false;
  const [, repo, type, number] = match;
  const resource = type === "pull" ? "pulls" : "issues";
  const item = commandJson(["gh", "api", "repos/" + repo + "/" + resource + "/" + number], "hold tracker evidence");
  if (!isRecord(item) || item.state !== "closed") return false;
  if (type === "pull" ? item.merged !== true : item.state_reason !== "completed" || item.pull_request != null) return false;

  const priorLink = trackerLink.exec(hold.text);
  const sameItem = priorLink?.[1] === repo && priorLink?.[2] === type && priorLink?.[3] === number;
  const shorthand = (repo + "#" + number).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const priorNamesItem = new RegExp("(^|[\\s(])" + shorthand + "(?!\\d)", "i").test(hold.text);
  const explicitlyCleared = typeof item.body === "string" && isRecord(item.user) &&
    item.user.login === "axatbhardwaj" && namesClearance(item.body, hold);
  return sameItem || priorNamesItem || explicitlyCleared;
}

export function checkClearances(markdown: string, prior: string, resolutions: ResolvedHold[]) {
  const lines = new Set(markdown.split(/\r?\n/));
  const evidenceById = new Map(resolutions.map(({ holdId, evidence }) => [holdId, evidence]));
  const cleared = new Set<string>();
  const errors: string[] = [];
  for (const hold of holds(prior)) {
    const evidence = evidenceById.get(hold.id);
    if (lines.has(hold.line) || !evidence) continue;
    try {
      const confirmed = verifyHuman(evidence, hold) ||
        (!humanHold.test(hold.id + " " + hold.text) && verifyTracker(evidence, hold));
      if (confirmed) cleared.add(hold.line);
    } catch (error) {
      errors.push("Cannot verify clearance for HOLD (" + hold.id + "): " + errorMessage(error));
    }
  }
  return { cleared, errors };
}

export function contextSources(repo: string): Map<string, string> {
  const sources = new Map<string, string>();
  repo = unlinkedPath(repo);
  const roots = readdirSync(repo);
  for (const name of ["core.md", "legacy.md"]) {
    if (roots.includes(name)) sources.set(name, readFileSync(regularFile(join(repo, name)), "utf8"));
  }
  for (const directory of [...MODULE_DIRS, "hosts"]) {
    const path = unlinkedPath(join(repo, directory));
    let names: string[];
    try {
      names = readdirSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    for (const name of names) {
      const file = directory + "/" + name;
      if (MODULE_DIRS.includes(file) && lstatSync(join(repo, file)).isDirectory()) continue;
      sources.set(file, readFileSync(regularFile(join(repo, file)), "utf8"));
    }
  }
  return sources;
}

export function validateCandidate(file: string, markdown: string, prior: string | undefined,
  resolutions: ResolvedHold[], sources?: Map<string, string>): Validation {
  const clearance = prior === undefined ? { cleared: new Set<string>(), errors: [] }
    : checkClearances(markdown, prior, resolutions);
  const result = validateOwner({ file, markdown, prior, sources, cleared: clearance.cleared });
  result.errors.push(...clearance.errors);
  return { ...result, valid: result.errors.length === 0 };
}

export function validateFile(flags: Record<string, string | undefined>): Validation {
  assert(flags.file, "Supply --file for validation");
  const candidate = regularFile(flags.file);
  const owner = loadOwners(flags.owners).find(entry => candidate.endsWith("/" + entry.file));
  assert(owner, "Candidate path must match a registered modules/captains or modules/yonkos file");
  const markdown = readFileSync(candidate, "utf8");
  const prior = flags.prior ? readFileSync(regularFile(flags.prior), "utf8") : undefined;
  const resolutions = flags["resolved-holds"] ? parseResolvedHolds(JSON.parse(flags["resolved-holds"])) : [];
  const candidateRoot = candidate.slice(0, -owner.file.length);
  const repo = flags.repo ?? (existsSync(join(candidateRoot, "core.md")) ? candidateRoot : undefined);
  const sources = repo ? contextSources(repo) : undefined;
  return validateCandidate(owner.file, markdown, prior, resolutions, sources);
}
