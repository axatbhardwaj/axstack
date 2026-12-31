import { spawn } from "node:child_process";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { ContactRefused, PURPOSES, sshArgs } from "../fleet/holds.mjs";
import { connect } from "./executor.ts";
import { issueKey, loadSlices, type Checkpoint } from "./ledger.ts";
import { currentCycle, getIssues, isOpen, linearTeam, listIssues, newest, type Issue } from "./linear.ts";
import { normalizeCalendar, incident, blocker, unblockers } from "./signal.ts";
import { save } from "./save.ts";
import { read, reason, SourceError, toolPrefix, voaTimeZone } from "./source.ts";
import { parseSweep, slack, stamp } from "./sweep.ts";
const teamsPurpose = PURPOSES.teamsHistoryRead;
const teamsFilter =
  '[.[] | select(.app=="Teams for Linux") | {title:(.summary // "Teams"),detail:((.body // "")[0:140]),at:(.ts*1000)}] | sort_by(.at) | reverse | .[:20]';

// Keep the remote command independent of the installed refresh during mixed-version rollouts.
const teamsCommand = `unset NODE_OPTIONS NODE_PATH NODE_COMPILE_CACHE NODE_V8_COVERAGE &&
exec "$HOME/.local/share/agent-ops/node" --input-type=module - <<'AXSTACK_TEAMS_HISTORY'
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const home = process.env.HOME;
let decision;
try {
  const reader = pathToFileURL(join(home, ".local/share/agent-ops/current/fleet/holds.mjs"));
  const { contactDecision, kernelHostName, PURPOSES, readHolds } = await import(reader);
  decision = contactDecision(readHolds(), PURPOSES.teamsHistoryRead, kernelHostName());
} catch {
  decision = { allowed: false, reason: "hold state unknown" };
}
if (!decision.allowed) {
  writeFileSync(1, JSON.stringify({ refused: decision.reason }) + "\\n");
  process.exit(2);
}
const history = join(home, ".local/state/omarchy/notifications/history.json");
const result = spawnSync("jq", ["-c", ${JSON.stringify(teamsFilter)}, history], { stdio: ["ignore", "inherit", "inherit"] });
process.exitCode = result.status === 0 ? 0 : 1;
AXSTACK_TEAMS_HISTORY
`;

const dir = homedir() + "/.local/state/axstack-voa";
const now = Date.now();
const timeZone = voaTimeZone();
const gaps: string[] = [];
const notes: string[] = [];
const feeds: Record<string, unknown[]> = {};
// A lost connection only stops the sources that need it.
const session = connect();
session.catch(() => {});
const run = async (code: string) => (await session)(code);
async function collect(key: string, fn: () => Promise<unknown[]>) {
  try {
    const rows = await fn();
    const valid = rows.filter(
      (r: any) =>
        r &&
        typeof r.title === "string" &&
        typeof r.detail === "string" &&
        Number.isFinite(r.at) &&
        Math.abs(r.at) <= 8.64e15 &&
        (r.until === undefined || Number.isFinite(r.until)) &&
        (!r.url || typeof r.url === "string") &&
        Number.isFinite(r.rank),
    );
    if (valid.length < rows.length) gaps.push(key + " · skipped invalid updates");
    feeds[key] = valid;
  } catch (error) {
    gaps.push(key + " · " + reason(error));
  }
}
function item(i: Issue, rank: number, extra = "") {
  return {
    title: i.id + " · " + i.title,
    detail: [extra, i.status, i.assignee, i.dueDate].filter(Boolean).join(" · "),
    url: i.url,
    rank,
    at: Date.parse(i.updatedAt),
  };
}
const issues = new Map<string, Issue>();
function keep(i: Issue) {
  if (isOpen(i) && !i.relations) gaps.push("Linear · missing relations");
  issues.set(i.id, newest(issues.get(i.id), i));
}
async function list(input: object, max: number) {
  const data = await listIssues(run, { orderBy: "updatedAt", ...input }, max);
  if (!data.complete) gaps.push("Linear · incomplete list");
  if (data.skipped) gaps.push("Linear · skipped incomplete tickets");
  data.issues.forEach(keep);
  return data.issues.map((i) => i.id);
}
// Rows are built after the last read, so every tab shows the same version of a ticket.
const current = (ids: Iterable<string>) => [...ids].flatMap((id) => issues.get(id) ?? []);
let assigned: string[] = [];
let suspects: string[] = [];
const me = process.env.AXSTACK_VOA_ASSIGNEE?.trim();
function assignedRows() {
  const today = Temporal.Instant.fromEpochMilliseconds(now)
    .toZonedDateTimeISO(timeZone).toPlainDate().toString();
  const rows = current(assigned)
    .filter((i) => isOpen(i) && i.statusType !== "backlog" && i.assignee === me)
    .map((i) => item(i, i.urgent || (i.dueDate && i.dueDate <= today) ? 2 : 4))
    .sort((a, b) => a.rank - b.rank);
  if (rows.length > 24) notes.push("Linear shows 24 of " + rows.length + " assigned tickets");
  return rows.slice(0, 24);
}
const incidentRows = () =>
  current(suspects)
    .filter((i) => isOpen(i) && incident(i))
    .map((i) => item(i, i.urgent ? 0 : 2, "Possible incident"));
const team = () => ({ type: "Team", teamId: linearTeam(), facet: "all" });
const closed = ["completed", "canceled", "duplicate"];
const slices = loadSlices(dir + "/work.json");
const points: Checkpoint[] = [];
function add(point: Checkpoint) {
  points.push(point);
  point.children.forEach(add);
}
for (const slice of slices) slice.checkpoints.forEach(add);
await Promise.all([
  collect("Calendar", async () => {
    const calendar = toolPrefix("notion_com", "user", "AXSTACK_VOA_CALENDAR_CONNECTION");
    const data = await read(run, calendar + "notion_calendar_list_events", {
      timeMin: new Date(now - 86400000).toISOString(),
      timeMax: new Date(now + 7 * 86400000).toISOString(),
      timeZone,
      includeDeclinedInvites: false,
    });
    if (data.errors?.length) gaps.push("Calendar · partial");
    notes.push(
      data.accounts.reduce((n: number, a: any) => n + a.calendars.length, 0) +
        " calendars · 7 days",
    );
    return normalizeCalendar(data, now).slice(0, 40);
  }),
  collect("Notion", async () => {
    const notion = toolPrefix("notion_com", "org", "AXSTACK_VOA_NOTION_CONNECTION");
    const data = await read(run, notion + "notion_search", {
      query: "engineering",
      sort: "last_edited",
      page_size: 10,
      max_highlight_length: 100,
    });
    return data.results.map((r: any) => ({
      title: r.title,
      url: r.url,
      detail: "Engineering · work",
      rank: 6,
      at: Date.parse(r.timestamp),
    }));
  }),
  collect("Teams", async () => {
    const host = process.env.AXSTACK_VOA_TEAMS_HOST;
    if (!host || !/^(?:[a-z_][a-z0-9_-]*@)?[a-z0-9][a-z0-9.-]{0,252}(?![\s\S])/i.test(host))
      throw new SourceError("AXSTACK_VOA_TEAMS_HOST is not configured");
    let args: string[];
    try {
      args = sshArgs(host, teamsPurpose, {
        options: ["BatchMode=yes", "ConnectTimeout=6"],
        command: [teamsCommand],
      });
    } catch (error) {
      if (error instanceof ContactRefused) throw new SourceError(error.message);
      throw error;
    }
    const child = spawn("ssh", args, { stdio: ["ignore", "pipe", "ignore"], timeout: 12000 });
    const [output, [code]] = await Promise.all([text(child.stdout), once(child, "close")]);
    if (code === 2) {
      const { refused } = JSON.parse(output);
      if (typeof refused === "string" && refused.length <= 2048 && !/\p{Cc}/u.test(refused)) {
        throw new SourceError(refused);
      }
    }
    if (code !== 0) throw Error("Teams history unavailable");
    return JSON.parse(output)
      .filter((r: any) => r.at > now - 86400000)
      .map((r: any) => ({ ...r, title: r.title ?? "Teams", detail: r.detail ?? "", rank: 5 }));
  }),
  collect("Linear", async () => {
    if (!me) throw new SourceError("AXSTACK_VOA_ASSIGNEE is not configured");
    assigned = await list(
      {
        view: team(),
        filter: { assignee: { $is: "current" }, statusType: { $not: [...closed, "backlog"] } },
      },
      100,
    );
    return [];
  }),
  collect("Production", async () => {
    const words = ["prod", "incident", "outage", "sev0", "sev1"];
    // Label filters are case-sensitive.
    const labels = [...words, "production"].flatMap((w) => [
      w,
      w.slice(0, 1).toUpperCase() + w.slice(1),
      w.toUpperCase(),
    ]);
    suspects = await list(
      {
        view: team(),
        filter: {
          updatedAt: { $after: "-P14D" },
          statusType: { $not: closed },
          $or: [
            ...words.map((word) => ({ title: { $contains: word } })),
            { labels: { $any: labels } },
          ],
        },
      },
      200,
    );
    return [];
  }),
]);
// Linked checkpoints are independent of whether the team has a current cycle.
const linked = [...new Set(points.flatMap((p) => (p.issue ? [p.issue] : [])))];
async function details(ids: string[]) {
  const found = await getIssues(run, ids);
  found.issues.forEach(keep);
  gaps.push(...found.failed.map((why) => "Linear tickets · " + why));
  if (!found.failed.length && found.missing.length) gaps.push("Linear · tickets not found");
}
await details(linked);
await collect("Blockers", async () => {
  const ids = new Set(linked);
  try {
    const cycle = await currentCycle(run);
    if (!cycle) throw Error("No cycle");
    const active = await list(
      {
        view: { type: "Cycle", cycleId: cycle.id },
        filter: { status: { $is: "In Progress" } },
      },
      150,
    );
    for (const id of active) ids.add(id);
    notes.push(cycle.name + " · " + active.length + " in progress plus slice tickets");
  } catch (error) {
    gaps.push("Linear · current cycle unavailable");
    if (!linked.some((id) => issues.has(id))) throw error;
  }
  // A ticket's own record beats the short copy inside the ticket it blocks.
  const dependencies = (i: Issue) =>
    (i.relations?.blockedBy ?? []).map((d) => issues.get(d.id) ?? d);
  const candidatesNow = () =>
    current(ids).filter(
      (i) => isOpen(i) && (dependencies(i).some(isOpen) || blocker({ ...i, relations: undefined })),
    );
  const missing = [...new Set(candidatesNow().flatMap(dependencies).map((d) => d.id))].filter(
    (id) => issueKey.test(id) && !issues.has(id),
  );
  if (missing.length) await details(missing);
  const candidates = candidatesNow();
  const rows = [];
  for (const candidate of candidates) {
    const waiting = dependencies(candidate).filter(isOpen);
    const detail = waiting.length
      ? "Blocked by " + waiting.map((d) => [d.id, d.assignee].filter(Boolean).join(" · ")).join(", ")
      : "Blocked";
    rows.push(item(candidate, 2, detail));
  }
  notes.push(current(ids).length + " Linear tickets checked for dependencies");
  const actions = unblockers(issues, candidates, me).map(({ id, downstream }) =>
    item(issues.get(id)!, 1, "Unblocks " + downstream.join(", ")),
  );
  return [...actions, ...rows];
});
if (feeds.Linear) feeds.Linear = assignedRows();
if (feeds.Production) feeds.Production = incidentRows();
for (const p of points) {
  if (!p.issue) continue;
  const i = issues.get(p.issue);
  if (!i) {
    gaps.push("Missing " + p.issue);
    continue;
  }
  Object.assign(p, {
    mine: !!me && i.assignee === me,
    status: i.status,
    url: i.url,
    owner: i.assignee ?? undefined,
  });
  if (!p.children.length) p.done = i.statusType === "completed";
}
// Sweep results join after the live reads, so they never hide a source that failed.
// They count as a current source, so a full outage still shows a fresh sweep.
const saved = (name: string) =>
  existsSync(dir + "/" + name) ? readFileSync(dir + "/" + name, "utf8") : null;
try {
  const sweep = saved("sweep.json");
  if (sweep === null) gaps.push("Sweep · no results yet");
  else {
    const found = parseSweep(sweep, now);
    for (const [tab, rows] of Object.entries(found.feeds))
      feeds[tab] = [...(feeds[tab] ?? []), ...rows];
    notes.push(...found.notes);
    gaps.push(...found.gaps);
  }
} catch {
  gaps.push("Sweep · unreadable results");
}
if (!Object.keys(feeds).length) throw Error("No feeds could be refreshed");
try {
  const raw = saved("week.json");
  const at = raw === null ? 0 : JSON.parse(raw).at;
  if (raw === null) gaps.push("Weekly report · missing");
  else if (!Number.isFinite(at) || at <= 0 || at > now + slack) gaps.push("Weekly report · unreadable");
  else if (now - at > 5 * 3600000)
    gaps.push("Weekly report · out of date, last " + stamp(at));
} catch {
  gaps.push("Weekly report · unreadable");
}
// Do not turn a missing issue into a false regression in a progress bar.
function covered(p: Checkpoint): boolean {
  return (!p.issue || issues.has(p.issue)) && p.children.every(covered);
}
const available = slices.filter((slice) => slice.checkpoints.every(covered));
const output = { version: 1, at: now, feeds, slices: available, gaps: [...new Set(gaps)], notes };
save(dir + "/snapshot.json", output);
console.log(
  JSON.stringify({
    counts: Object.fromEntries(Object.entries(feeds).map(([k, v]) => [k, v.length])),
    notes,
    gaps: output.gaps,
  }),
);
