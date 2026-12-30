import { read, reason, SourceError, text, toolPrefix, type Run } from "./source.ts";
// Linear reads for the private ledger. Only list and retrieve tools belong here.
const path = () => toolPrefix("linear_app", "org", "AXSTACK_VOA_LINEAR_CONNECTION");
export function linearTeam(id = process.env.AXSTACK_VOA_LINEAR_TEAM_ID) {
  if (typeof id !== "string" ||
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?![\s\S])/i.test(id))
    throw new SourceError("AXSTACK_VOA_LINEAR_TEAM_ID is not configured");
  return id;
}

export function linearIssuePrefix() {
  const prefix = process.env.AXSTACK_VOA_LINEAR_ISSUE_PREFIX;
  if (!prefix || !/^[A-Z][A-Z0-9]*(?![\s\S])/.test(prefix))
    throw new SourceError("AXSTACK_VOA_LINEAR_ISSUE_PREFIX is not configured");
  return prefix;
}
export type Dependency = { id: string; status: string; statusType: string; assignee?: string };
export type Issue = {
  id: string;
  title: string;
  status: string;
  statusType: string;
  url: string;
  updatedAt: string;
  dueDate?: string;
  urgent: boolean;
  assignee?: string;
  project?: string;
  cycleId?: string;
  labels: string[];
  relations?: { at: string; blockedBy: Dependency[] };
};
const state = { identifier: true, status: true, statusType: true, assignee: true };
const select = {
  ...state,
  title: true,
  url: true,
  updatedAt: true,
  dueDate: true,
  priority: true,
  project: true,
  cycle: true,
  labels: true,
  relations: { select: { relationType: true, issue: { select: state } } },
};
const states = ["triage", "backlog", "unstarted", "started", "completed", "canceled", "duplicate"];
const known = (i: any) =>
  [i?.identifier, i?.status].every(text) &&
  states.includes(i.statusType) &&
  (i.assignee == null || text(i.assignee.name));
export const isOpen = (i: { statusType: string }) =>
  !["completed", "canceled", "duplicate"].includes(i.statusType);
const dependency = (i: any): Dependency => ({
  id: i.identifier,
  status: i.status,
  statusType: i.statusType,
  assignee: i.assignee?.name,
});
const date = (v: unknown) => text(v) && Number.isFinite(Date.parse(v));
// A ticket with a field of the wrong kind is reported as skipped, never half read.
function toIssue(i: any): Issue | undefined {
  const sound =
    known(i) &&
    [i.title, i.url, i.priority].every(text) &&
    date(i.updatedAt) &&
    (i.dueDate == null || date(i.dueDate)) &&
    (i.project == null || text(i.project.name)) &&
    (i.cycle == null || text(i.cycle.id)) &&
    (i.labels == null || (Array.isArray(i.labels) && i.labels.every((l: any) => text(l?.name))));
  if (!sound) return;
  const typed = Array.isArray(i.relations) && i.relations.every((r: any) => text(r?.relationType));
  const blockers = typed
    ? i.relations.filter((r: any) => r.relationType === "blockedBy").map((r: any) => r.issue)
    : undefined;
  return {
    ...dependency(i),
    title: i.title,
    url: i.url,
    updatedAt: i.updatedAt,
    dueDate: i.dueDate ?? undefined,
    urgent: i.priority === "Urgent",
    project: i.project?.name,
    cycleId: i.cycle?.id,
    labels: (i.labels ?? []).map((l: any) => l.name),
    // Unknown relations stay unknown. They never mean "not blocked".
    relations: blockers?.every(known)
      ? { at: i.updatedAt, blockedBy: blockers.map(dependency) }
      : undefined,
  };
}
// The newest copy of a ticket wins and the newest known blockers win, each by its own
// date, so the order of reads never matters. Callers report copies without blockers.
export function newest(old: Issue | undefined, next: Issue): Issue {
  if (!old) return next;
  const later = (a?: string, b?: string) => !b || (!!a && Date.parse(a) >= Date.parse(b));
  const best = later(next.updatedAt, old.updatedAt) ? next : old;
  const known = later(next.relations?.at, old.relations?.at) ? next : old;
  return { ...best, relations: known.relations };
}
// Complete means every promised page arrived and added something new. Otherwise the
// tickets already read are kept and the caller reports or rejects the short list.
export async function listIssues(run: Run, input: object, max = 50) {
  const issues = new Map<string, Issue>();
  const seen = new Set<string>();
  const unknown = new Set<string>();
  let skip = 0,
    more = true,
    skipped = 0;
  const result = (complete: boolean) => {
    const filled = [...unknown].filter((id) => issues.get(id)!.relations).length;
    return { issues: [...issues.values()], complete, skipped: skipped + filled };
  };
  while (more && skip < max) {
    const limit = Math.min(50, max - skip);
    let data;
    try {
      data = await read(run, path() + "listissues", { ...input, limit, skip, select });
    } catch (error) {
      if (!skip) throw error;
      return result(false);
    }
    const { offset, hasMore, count } = data.page ?? {};
    const rows: any[] = Array.isArray(data.issues) ? data.issues : [];
    const before = seen.size;
    for (const raw of rows) {
      const issue = toIssue(raw);
      if (issue) issues.set(issue.id, newest(issues.get(issue.id), issue));
      else skipped++;
      if (issue && !issue.relations) unknown.add(issue.id);
      if (text(raw?.identifier)) seen.add(raw.identifier);
    }
    const sound =
      Array.isArray(data.issues) &&
      offset === skip &&
      typeof hasMore === "boolean" &&
      (count === undefined || count === rows.length) &&
      (seen.size > before || (!skip && !hasMore));
    if (!sound && !skip) throw new SourceError("incomplete list");
    if (!sound) return result(false);
    more = hasMore;
    skip += rows.length;
  }
  return result(!more);
}
export async function getIssues(run: Run, ids: string[]) {
  const issues: Issue[] = [];
  const failed: string[] = [];
  for (let n = 0; n < ids.length; n += 10) {
    try {
      const data = await read(run, path() + "retrieveentities", {
        entities: ids.slice(n, n + 10).map((id) => ({ type: "Issue", id })),
        selectByType: { Issue: select },
      });
      issues.push(...data.entities.map(toIssue).filter((i?: Issue) => i && ids.includes(i.id)));
    } catch (error) {
      failed.push(reason(error));
    }
  }
  const found = new Set(issues.map((i) => i.id));
  return { issues, failed, missing: ids.filter((id) => !found.has(id)) };
}
export async function currentCycle(run: Run, id?: string) {
  const team = { id: linearTeam(id) };
  const data = await read(run, path() + "listcycles", {
    team,
    selector: { type: "active" },
  });
  if (!Array.isArray(data.cycles)) throw new SourceError("unusable cycle");
  const cycle = data.cycles.find((c: any) => c?.isCurrent === true);
  if (!cycle) return;
  const dates = [cycle.startsAt, cycle.endsAt];
  if (![cycle.id, cycle.name].every(text) || !dates.every(date) || !(Date.parse(dates[0]) < Date.parse(dates[1])))
    throw new SourceError("unusable cycle");
  return cycle as { id: string; name: string; startsAt: string; endsAt: string };
}
