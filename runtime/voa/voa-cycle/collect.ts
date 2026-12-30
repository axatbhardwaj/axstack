import { readJson } from "../json.ts";
import { objectiveGoals, objectiveSource, parsePlan, planWeek } from "./cycle.ts";
import { currentCycle, getIssues, linearIssuePrefix, listIssues, type Issue } from "../linear.ts";
import { read, text, toolPrefix, type Run } from "../source.ts";
export async function collect(
  now: number,
  run: Run,
  snapshot = process.env.HOME + "/.local/state/axstack-voa/snapshot.json",
) {
  const notion = toolPrefix("notion_com", "org", "AXSTACK_VOA_NOTION_CONNECTION");
  const collection = process.env.AXSTACK_VOA_PLAN_COLLECTION;
  if (!collection || !/^collection:\/\/[a-zA-Z0-9-]+(?![\s\S])/.test(collection))
    throw Error("AXSTACK_VOA_PLAN_COLLECTION is not configured");
  const workspace = process.env.AXSTACK_VOA_LINEAR_WORKSPACE;
  if (!workspace || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]*(?![\s\S])/.test(workspace))
    throw Error("AXSTACK_VOA_LINEAR_WORKSPACE is not configured");
  const issueId = new RegExp("\\b" + linearIssuePrefix() + "-[1-9]\\d*\\b", "g");
  const [search, cycle] = await Promise.all([
    read(run, notion + "notion_search", { query: "Cycle Plan", page_size: 50 }),
    currentCycle(run),
  ]);
  const gaps: string[] = [];
  let plan;
  for (const hit of search.results
    .filter(
      (r: any) =>
        /^Cycle \d+ Plan$/i.test(r.title) && Date.parse(r.timestamp) > now - 45 * 86400000,
    )
    .sort((a: any, b: any) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
    .slice(0, 5)) {
    const page = await read(run, notion + "notion_fetch", { id: hit.id });
    if (![page.text, page.title, page.url].every(text)) continue;
    if (!page.text.match(/\bcollection:\/\/[\w-]+/g)?.includes(collection)) continue;
    const parsed = parsePlan(page.text, now) ?? (await databasePlan(run, notion, page.text, now, gaps));
    if (parsed) {
      plan = { ...parsed, plan: page.title, url: page.url, key: hit.id + "-" + parsed.start };
      break;
    }
  }
  if (!plan) throw Error("No matching weekly plan in work Product Docs");
  // Written so that an unreadable date also fails.
  const overlaps =
    cycle?.id &&
    Date.parse(cycle.startsAt) < Date.parse(plan.end) + 86400000 &&
    Date.parse(cycle.endsAt) > Date.parse(plan.start);
  if (!overlaps) throw Error("No overlapping current Linear cycle");
  const listed = await listIssues(
    run,
    { view: { type: "Cycle", cycleId: cycle.id }, orderBy: "createdAt" },
    2000,
  );
  if (!listed.complete) throw Error("Incomplete Linear pagination");
  if (listed.skipped) gaps.push("Skipped incomplete tickets");
  const member = listed.issues.filter((t) => t.cycleId === cycle.id);
  if (member.length < listed.issues.length) gaps.push("Skipped tickets outside the cycle");
  const tickets = new Map<string, Issue>(
    member.map((t) => [t.id, t]),
  );
  if (!tickets.size) throw Error("No cycle tickets");
  const tracked = await trackedIssues(snapshot, gaps);
  const direct = new Set(
    plan.goals.flatMap(
      (g) => [g.title, ...(g.steps || [])].join(" ").match(issueId) || [],
    ),
  );
  tracked.push(...direct);
  const inCycle = [...tickets.keys()];
  async function details(ids: string[]) {
    const wanted = [...new Set(ids)].filter((id) => !tickets.has(id));
    const found = await getIssues(run, wanted);
    for (const t of found.issues) tickets.set(t.id, t);
    gaps.push(...found.failed.map((why) => "Linear tickets · " + why));
    for (const id of wanted) if (!tickets.has(id)) gaps.push("Missing ticket · " + id);
  }
  await details(tracked);
  const candidates = [...tickets.values()].filter(
    (t) => !["duplicate", "canceled"].includes(t.statusType),
  );
  for (const t of candidates)
    if (t.statusType !== "completed" && !t.relations) gaps.push("Missing dependencies · " + t.id);
  await details(
    candidates
      .flatMap((t) => (t.relations?.blockedBy ?? []).map((d) => d.id))
      .filter((id) => /^[A-Z][A-Z0-9]*-[1-9]\d*$/.test(id)),
  );
  if (Date.parse(plan.end) >= Date.parse(cycle.endsAt))
    gaps.push("Linear ends before the Notion week");
  const facts = candidates.map((t) => [
    t.id,
    t.assignee || "-",
    t.project || "-",
    t.title.slice(0, 130),
    inCycle.includes(t.id) ? "cycle" : direct.has(t.id) ? "plan link" : "prior scope",
  ]);
  return { plan, cycle: cycle.name, issues: [...tickets.values()], gaps, facts };
}

async function databasePlan(run: Run, notion: string, text: string, now: number, gaps: string[]) {
  const dates = planWeek(text, now),
    source = objectiveSource(text);
  if (!dates || !source) return null;
  const [found, names] = await Promise.all([
    read(run, notion + "notion_query_data_sources", {
      data: {
        mode: "sql",
        data_source_urls: [source],
        query: `SELECT * FROM "${source}" WHERE "Type" = ? AND "Week" = ?`,
        params: ["Person", "Week " + dates.week],
      },
    }),
    userNames(run, notion),
  ]);
  if (found.has_more !== false) throw Error("Incomplete objectives");
  const parsed = objectiveGoals(found.results, names);
  if (!parsed.goals.length) return null;
  gaps.push(...parsed.gaps);
  return { ...dates, goals: parsed.goals };
}
async function userNames(run: Run, notion: string) {
  const names = new Map<string, string>();
  let start_cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const data = await read(run, notion + "notion_get_users", { page_size: 100, start_cursor });
    const before = names.size;
    for (const u of data.results) if (text(u?.id)) names.set(u.id, text(u.name) ? u.name : "");
    if ((page || data.has_more) && names.size === before) break;
    if (data.has_more === false) return names;
    if (!data.next_cursor || data.next_cursor === start_cursor) break;
    start_cursor = data.next_cursor;
  }
  throw Error("Incomplete user list");
}

export async function trackedIssues(path: string, gaps: string[]): Promise<string[]> {
  const ids = new Set<string>();
  try {
    const snapshot = await readJson(path);
    for (const slice of snapshot.slices) {
      const queue = [...slice.checkpoints];
      for (const point of queue) {
        if (typeof point.issue === "string" && /^[A-Z][A-Z0-9]*-[1-9]\d*$/.test(point.issue))
          ids.add(point.issue);
        queue.push(...(point.children ?? []));
      }
    }
  } catch {
    gaps.push("Prior checkpoints unavailable");
    return [];
  }
  return [...ids];
}
