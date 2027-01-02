import { readdir, lstat } from "node:fs/promises";
import { join } from "node:path";
import owners from "../../owner-sync/owners.json";
import { sweepFreshnessMs } from "../sweep.ts";
import { summarize, type Checkpoint } from "../voaProgress.ts";
import { displayName, redact, renderMarkdown, safeHref } from "./markdown.ts";

export type DataPaths = { voaDir: string; contextDir: string; watermarks: string };
export const record = (value: unknown) =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
const list = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const strings = (value: unknown) => list(value).flatMap((item) => typeof item === "string" ? [redact(item)] : []);
const rows = <T>(value: unknown, select: (row: Record<string, unknown>) => T) => list(value).flatMap((item) => {
  const row = record(item);
  return row ? [select(row)] : [];
});
const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const epoch = (value: unknown) => {
  const at = number(value);
  return at !== null && at > 0 && at <= 8.64e15 ? at : null;
};
const minute = 60_000;
const maxFileSize = 2 * 1024 * 1024;
const pilots = new Set(owners.map(({ slug }) => slug));
const feedNames = ["Blockers", "Production", "Calendar", "Linear", "Teams", "Notion"] as const;

export const t3Environments = {
  "e7396ed4-18a6-4e8b-9dfa-efc00fb38932": { host: "axat-vps", base: "https://axat-vps.tail140c22.ts.net:8443" },
  "84d5d408-3cc1-4d32-8cea-51fde55203dc": { host: "io", base: "https://io.tail140c22.ts.net" },
  "f6ccfabe-fdd5-4cb8-b9cc-bcab6c6e44be": { host: "iobook", base: "https://iobook.tail140c22.ts.net" },
  "13673cd7-7b66-4d5c-a544-798ebdff8e57": { host: "iobox", base: "https://iobox.tail140c22.ts.net" },
  "410afa8b-991d-4327-ad58-0330d4660030": { host: "iosatellite", base: "https://iosatellite.tail140c22.ts.net" },
};

async function readFile(path: string) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > maxFileSize) throw new Error("Unreadable file");
  return Bun.file(path).text();
}

async function readObject(path: string) {
  try {
    const data = record(JSON.parse(await readFile(path)));
    return { data, issue: data ? null : "invalid" } as const;
  } catch (error) {
    return {
      data: null,
      issue: (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid",
    } as const;
  }
}

function freshness(source: Awaited<ReturnType<typeof readObject>>, shapeValid: boolean, limitMs: number, now: number) {
  const at = epoch(source.data?.at);
  const ageMs = at === null ? null : now - at;
  const status = source.issue ?? (!shapeValid || ageMs === null || ageMs < -5 * minute
    ? "invalid"
    : ageMs > limitMs ? "stale" : "fresh");
  return { status, at, ageMs, limitMinutes: limitMs / minute };
}

function feeds(value: unknown, fallbackAt: number | null) {
  const source = record(value);
  return Object.fromEntries(feedNames.flatMap((name) => {
    if (!Array.isArray(source?.[name])) return [];
    return [[name, rows(source[name], (row) => ({
      title: redact(row.title),
      detail: redact(row.detail),
      url: safeHref(row.url),
      rank: number(row.rank),
      at: epoch(row.at) ?? fallbackAt,
      until: epoch(row.until),
    })).filter((row) => row.title)]];
  }));
}

function checkpoint(row: Record<string, unknown>): Checkpoint & { threadUrl: string | null } {
  const thread = record(row.thread);
  const environment = redact(thread?.environmentId);
  const threadId = redact(thread?.threadId);
  const threadUrl = environment && threadId && environment === thread?.environmentId && threadId === thread?.threadId
    ? safeHref(`t3-thread://v2/${encodeURIComponent(environment)}/${encodeURIComponent(threadId)}`)
    : null;
  return {
    id: redact(row.id),
    title: redact(row.title),
    done: row.done === true,
    baseline: number(row.baseline) ?? 0,
    children: rows(row.children, checkpoint),
    issue: redact(row.issue),
    area: redact(row.area),
    mine: row.mine === true,
    owner: displayName(row.owner),
    status: redact(row.status),
    url: safeHref(row.url) ?? undefined,
    threadUrl,
  };
}

function slices(value: unknown) {
  return rows(value, (row) => {
    const checkpoints = rows(row.checkpoints, (child) => checkpoint(child));
    const baseline = number(row.baseline) ?? 0;
    const { done, total, fraction, delta } = summarize(checkpoints, baseline);
    return {
      id: redact(row.id), project: redact(row.project), title: redact(row.title),
      baseline, checkpoints, progress: { done, total, fraction, delta },
    };
  });
}

function weekData(week: Record<string, unknown> | null) {
  if (!week) return null;
  return {
    week: number(week.week),
    plan: redact(week.plan),
    start: redact(week.start),
    end: redact(week.end),
    cycle: redact(week.cycle),
    url: safeHref(week.url),
    reconciled: typeof week.reconciled === "boolean" ? week.reconciled : null,
    seats: strings(week.seats),
    goals: rows(week.goals, (goal) => ({
      id: redact(goal.id),
      title: redact(goal.title),
      owner: displayName(goal.owner),
      projects: redact(goal.projects),
      checked: goal.checked === true,
      review: goal.review === true,
      dependencies: strings(goal.dependencies),
      steps: strings(goal.steps),
      tickets: rows(goal.tickets, (ticket) => ({
        id: redact(ticket.id), title: redact(ticket.title), owner: displayName(ticket.owner),
        status: redact(ticket.status), done: ticket.done === true, url: safeHref(ticket.url),
      })),
    })),
    blockers: rows(week.blockers, (blocker) => ({
      id: redact(blocker.id), title: redact(blocker.title), owner: displayName(blocker.owner),
      since: epoch(blocker.since), by: strings(blocker.by), affected: strings(blocker.affected),
    })),
    assessments: rows(week.assessments, (assessment) => ({
      model: redact(assessment.model), note: redact(assessment.note), ids: strings(assessment.ids),
    })),
  };
}

async function ownerDirectory(contextDir: string, kind: "captain" | "yonko", watermarks: Record<string, unknown> | null) {
  const dir = join(contextDir, "modules", kind + "s");
  const gaps: string[] = [];
  const files = await readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!files) return { owners: [], gaps: [`Owner directory unavailable (${kind}s)`] };
  const names = files.filter((file) => file.isFile() && /^[a-z\d]+(?:-[a-z\d]+)*\.md$/.test(file.name))
    .map((file) => file.name).sort();
  const result = await Promise.all(names.map(async (name) => {
    const slug = name.slice(0, -3);
    const raw = await readFile(join(dir, name)).catch(() => null);
    if (!raw?.trim()) return null;

    const body = raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "");
    const lines = raw.replace(/\r?\n$/, "").split(/\r?\n/).length;
    const prose = body.split(/^\x60{3}.*$/m).filter((_, index) => index % 2 === 0).join("\n");
    const thread = prose.match(/\]\((t3-thread:\/\/[^\s)]+)\)/i)?.[1];
    const holds = [...prose.matchAll(/^- \*\*HOLD \(([^\n)]+)\):\*\*[ \t]+([^\r\n]+)/gm)]
      .map(([, id, text]) => ({ id: redact(id), text: redact(text), html: renderMarkdown(text!) }));
    return {
      slug, kind, title: redact(body.match(/^# (.+)$/m)?.[1]) || slug,
      threadUrl: safeHref(thread), pilot: pilots.has(slug), lines,
      overSoftCap: lines > 300, overHardCap: lines > 500, holds,
      pilotSynced: watermarks !== null && Object.hasOwn(watermarks, slug), lastSyncedAt: null,
      bodyHtml: renderMarkdown(body),
    };
  }));
  for (const [index, owner] of result.entries()) {
    if (!owner) gaps.push(`Owner handoff unavailable (${names[index]!.slice(0, -3)})`);
  }
  return { owners: result.filter((owner) => owner !== null), gaps };
}

export async function readDashboard(paths: DataPaths, now = Date.now()) {
  const watermarks = readObject(paths.watermarks);
  const [snapshot, week, sweep, captains, yonkos] = await Promise.all([
    readObject(join(paths.voaDir, "snapshot.json")),
    readObject(join(paths.voaDir, "week.json")),
    readObject(join(paths.voaDir, "sweep.json")),
    watermarks.then(({ data }) => ownerDirectory(paths.contextDir, "captain", data)),
    watermarks.then(({ data }) => ownerDirectory(paths.contextDir, "yonko", data)),
  ]);
  const sources = {
    snapshot: freshness(snapshot, !!record(snapshot.data?.feeds) && Array.isArray(snapshot.data?.slices), 45 * minute, now),
    week: freshness(week, Array.isArray(week.data?.goals), 240 * minute, now),
    sweep: freshness(sweep, !!record(sweep.data?.feeds), sweepFreshnessMs, now),
  };
  return {
    checkedAt: now,
    sources,
    gaps: {
      snapshot: strings(snapshot.data?.gaps),
      week: strings(week.data?.gaps),
      sweep: strings(sweep.data?.gaps),
      owners: [...captains.gaps, ...yonkos.gaps],
    },
    snapshot: snapshot.data ? {
      feeds: feeds(snapshot.data.feeds, sources.snapshot.at),
      notes: strings(snapshot.data.notes),
      slices: slices(snapshot.data.slices),
    } : null,
    week: weekData(week.data),
    sweep: sweep.data ? { feeds: feeds(sweep.data.feeds, sources.sweep.at), stamp: redact(sweep.data.stamp) } : null,
    owners: [...captains.owners, ...yonkos.owners],
    t3Environments,
  };
}
