import { goalId } from "./goal-id.ts";
import { text, voaTimeZone } from "../source.ts";
const hour = 3600000,
  day = 24 * hour;
type Goal = {
  id: string;
  title: string;
  owner: string;
  checked: boolean;
  dependencies: string[];
  steps?: string[];
  projects?: string;
};
type Dependency = { id: string; status?: string; statusType?: string; assignee?: string };
type Issue = {
  id: string;
  title?: string;
  assignee?: string;
  status?: string;
  statusType?: string;
  labels?: string[];
  relations?: { blockedBy?: Dependency[] };
};
type Vote = { name: string; matches: { goal: string; ids: string[] }[] };
const fromEmail = (name: string) =>
  name
    .split("@")[0]!
    .split(".")
    .map((s) => s.slice(0, 1).toUpperCase() + s.slice(1))
    .join(" ");
const plain = (line: string) =>
  line
    .replace(/<mention [^>]*\/([\w.]+)@[^>]+>Anonymous<\/mention>/gi, (_, name) => fromEmail(name))
    .replace(
      /\[([^\]]+)\]\(<?https:\/\/linear\.app\/([\w-]+)\/issue\/([a-z][a-z0-9]*-\d+)\b[^)]*\)/gi,
      (_, label, workspace, id) => {
        const sameWorkspace = workspace.toLowerCase() === process.env.AXSTACK_VOA_LINEAR_WORKSPACE?.toLowerCase();
        const sameTeam = id.split("-")[0].toUpperCase() === process.env.AXSTACK_VOA_LINEAR_ISSUE_PREFIX;
        return sameWorkspace && sameTeam && !label.includes(id) ? label + " " + id.toUpperCase() : label;
      },
    )
    .replace(/<[^>]*>/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replaceAll("\\|", "|")
    .replaceAll("&amp;", "&")
    .trim();
const body = (raw: string) => raw.split("</content>")[0]!.split("<content>").at(-1)!;
export function planWeek(raw: string, now: number) {
  const local = Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO(voaTimeZone()).toPlainDate();
  const text = body(raw);
  const date = plain(text).match(
    /cycle plan\s*[-–—:]\s*(\d{1,2})\s*([a-z]+)?\s*[-–—]\s*(\d{1,2})\s*([a-z]+)/i,
  );
  if (!date) return null;
  const today = Date.parse(local.toString() + "T00:00:00Z");
  const start = [local.year - 1, local.year]
    .map((y) => Date.parse(date[1] + " " + (date[2] || date[4]) + " " + y + " UTC"))
    .find((t) => t <= today && today < t + 14 * day);
  if (start === undefined) return null;
  const last = new Date(start + 13 * day);
  if (
    last.getUTCDate() !== Number(date[3]) ||
    last.toUTCString().slice(8, 11).toLowerCase() !== date[4]!.slice(0, 3).toLowerCase()
  )
    return null;
  const week = today >= start + 7 * day ? 2 : 1;
  const iso = (offset: number) => new Date(start + offset * day).toISOString().slice(0, 10);
  return { week, start: iso((week - 1) * 7), end: iso(week * 7 - 1) };
}
// Newer plans keep objectives in a Notion database under this heading.
export const objectiveSource = (raw: string) =>
  body(raw)
    .split(/^# /m)
    .find((part) => plain(part.split("\n")[0]!) === "Objectives")
    ?.match(/data-source-url="(collection:\/\/[\w-]+)"/)?.[1];
export function objectiveGoals(rows: any[], names: Map<string, string>) {
  const goals: Goal[] = [];
  const seen = new Set<string>();
  let skipped = 0,
    unknown = false;
  for (const row of rows) {
    const r = row ?? {};
    const owners = ownerIds(r.Owner);
    const project = r.Project == null || typeof r.Project === "string";
    if (![r.id, r.Objective, r.Status].every(text) || seen.has(r.id) || !owners || !project) {
      skipped++;
      continue;
    }
    seen.add(r.id);
    // The view filters by one owner, so a shared objective becomes one goal per person.
    for (const user of owners.length ? owners : [""]) {
      const name = names.get(user)?.split(" | ")[0]!.trim();
      if (user && !name) unknown = true;
      const owner = !user
        ? "Unassigned"
        : !name
          ? "Unknown owner"
          : name.includes("@")
            ? fromEmail(name)
            : name;
      goals.push({
        // An edited objective is a new goal, so it cannot keep its old tickets.
        id: goalId([r.id, user, r.Objective]),
        title: r.Objective,
        owner,
        checked: r.Status === "Done",
        dependencies: [],
        steps: [],
        projects: r.Project || "",
      });
    }
  }
  const gaps = [
    ...(skipped ? ["Skipped " + skipped + " incomplete objectives"] : []),
    ...(unknown ? ["Unknown objective owner"] : []),
  ];
  return { goals, gaps };
}
function ownerIds(raw: unknown): string[] | null {
  if (raw == null || raw === "") return [];
  try {
    const users = Array.isArray(raw) ? raw : JSON.parse(raw as string);
    return Array.isArray(users) && users.every((u) => text(u) && /^user:\/\/\S+$/.test(u))
      ? [...new Set(users.map((u: string) => u.slice(7)))]
      : null;
  } catch {
    return null;
  }
}
export function parsePlan(raw: string, now: number) {
  const dates = planWeek(raw, now);
  if (!dates) return null;
  const text = body(raw);
  const goals: Goal[] = [];
  let owner = "",
    section = 0,
    projects = "",
    deps: string[] = [],
    active = false;
  for (const line of text.split("\n")) {
    const s = plain(line);
    if (/^# Objectives by person/i.test(s)) {
      active = true;
      continue;
    }
    if (!active || !s) continue;
    if (/^##? (Design Requirements|Appendix)/i.test(s)) break;
    if (/^## /.test(s)) {
      owner = s.slice(3).split(" | ")[0]!.trim();
      projects = "";
      deps = [];
      section = 0;
      continue;
    }
    if (!owner) continue;
    if (/^Projects?:/i.test(s)) {
      projects = s.slice(s.indexOf(":") + 1).trim();
      continue;
    }
    if (/^#/.test(s)) {
      section = /Dependencies/i.test(s) ? 3 : Number(s.match(/Week\s*(\d)/i)?.[1] || 0);
      continue;
    }
    if (section === 3) {
      if (!/^(---|https?:)/.test(s)) deps.push(s.replace(/^- /, "").slice(0, 240));
      continue;
    }
    if (section !== dates.week || !/^[-*] /.test(s)) continue;
    const title = s.replace(/^[-*] (\[[ xX]\] )?/, "").trim();
    if (/^\s+[-*]/.test(line)) {
      if (goals.at(-1)?.owner === owner) goals.at(-1)!.steps!.push(title);
      continue;
    }
    if (!title || /^OOO\b/i.test(title)) continue;
    const id = goalId([owner, title]);
    goals.push({
      id,
      title,
      owner,
      checked: /^[-*] \[x\]/i.test(s),
      dependencies: deps,
      steps: [],
      projects,
    });
  }
  if (!goals.length || new Set(goals.map((g) => g.id)).size !== goals.length) return null;
  return { ...dates, goals };
}
export function reconcile(goals: Goal[], issues: Issue[], votes: Vote[]) {
  const seats = [...new Map(votes.map((v) => [v.name, v])).values()];
  return goals.map((g) => {
    const sets = seats.map(
      (v) => new Set(v.matches.filter((m) => m.goal === g.id).flatMap((m) => m.ids)),
    );
    const count = (id: string) => sets.filter((s) => s.has(id)).length;
    const tickets = issues
      .filter((t) => count(t.id) >= 2)
      .map((t) => ({
        id: t.id,
        title: t.title || t.id,
        owner: t.assignee || "Unassigned",
        status: t.status || "Unknown",
        done: t.statusType === "completed",
      }));
    const review =
      !tickets.length ||
      seats.length < 3 ||
      sets.some((s) => s.size !== tickets.length || tickets.some((t) => !s.has(t.id))) ||
      (g.checked && tickets.some((t) => !t.done));
    return { ...g, tickets, review };
  });
}
type History = { at: number; tracks: Record<string, { since: number; signature: string }> };
// A ticket that could not be read still has the short copy inside the ticket it blocks.
export function dependencyState(issues: Issue[]) {
  const byId = new Map(issues.map((t) => [t.id, t]));
  return (d: Dependency): Issue | undefined => byId.get(d.id) ?? (d.statusType ? d : undefined);
}
export function observe(issues: Issue[], prev: History | undefined, at: number) {
  const tracks: History["tracks"] = {},
    blockers = [];
  const state = dependencyState(issues);
  const active = (t: Issue) => !["completed", "canceled", "duplicate"].includes(t.statusType || "");
  for (const t of issues) {
    if (!active(t)) continue;
    const deps = (t.relations?.blockedBy || [])
      .map(state)
      .filter((v): v is Issue => !!v && active(v))
      .sort((a, b) => a.id.localeCompare(b.id));
    if (
      !deps.length &&
      !/\bblocked\b/i.test(t.status || "") &&
      !t.labels?.some((l) => /^blocked$/i.test(l))
    )
      continue;
    const signature = JSON.stringify([t.status, deps.map((d) => [d.id, d.status])]);
    const prior = prev?.tracks[t.id];
    const since =
      prior?.signature === signature && prev && at >= prev.at && at - prev.at <= 2.5 * hour
        ? prior.since
        : at;
    tracks[t.id] = { since, signature };
    if (at - since >= 8 * hour)
      blockers.push({
        id: t.id,
        title: t.title || t.id,
        owner: t.assignee || "Unassigned",
        since,
        by: deps.map((d) => d.id + " · " + (d.assignee || "Unassigned")),
        affected: [
          ...issues
            .filter((i) => active(i) && i.relations?.blockedBy?.some((d) => d.id === t.id))
            .map((i) => i.id),
        ],
      });
  }
  return { at, tracks, blockers: blockers.sort((a, b) => a.since - b.since) };
}
