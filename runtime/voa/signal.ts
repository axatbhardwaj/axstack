import { voaTimeZone } from "./source.ts";

export function normalizeCalendar(data: any, now: number) {
  const timeZone = voaTimeZone();
  const time = (p: any) => {
    if (p?.dateTime) return Date.parse(p.dateTime);
    if (typeof p?.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(p.date)) return NaN;
    try {
      return Temporal.PlainDate.from(p.date).toZonedDateTime(timeZone).epochMilliseconds;
    } catch {
      return NaN;
    }
  };
  const result = new Map();
  for (const account of data.accounts)
    for (const cal of account.calendars)
      for (const e of cal.events ?? []) {
        const start = e.period?.start,
          end = e.period?.end;
        const at = time(start),
          until = time(end);
        if (!Number.isFinite(at) || !(until > now) || /cancel|declin/i.test(e.eventStatus))
          continue;
        const title = String(e.summary || "Busy").slice(0, 160);
        const rank = start.date || e.isTransparent ? 5 : at <= now + 1800000 ? 1 : 4;
        const key = JSON.stringify([title, at]);
        const previous = result.get(key);
        if (previous && previous.rank <= rank) {
          previous.url ||= e.webUrl;
          continue;
        }
        result.set(key, {
          title,
          at,
          until,
          url: e.webUrl || previous?.url,
          detail: start.date ? "All day" : e.isTransparent ? "Optional" : "Calendar",
          rank,
        });
      }
  return [...result.values()].sort((a, b) => a.at - b.at);
}
export function incident(i: any) {
  return (
    /\b(incident|outage|sev[01])\b/i.test(i.title) ||
    (/\b(prod|production)\b/i.test(i.title) &&
      /\b(oom|crash\w*|fail\w*|kill\w*|broken|bug|investigate|down|regression|error\w*|timeout\w*|5\d\d)\b/i.test(
        i.title,
      )) ||
    i.labels?.some((l: string) => /^(prod|production|incident|outage|sev[01])$/i.test(l)) === true
  );
}
export function blocker(i: any) {
  return (
    i.relations?.blockedBy?.some((b: any) => !/^(Done|Canceled|Duplicate)$/i.test(b.status)) ===
      true ||
    /\bblocked\b/i.test(i.status ?? "") ||
    i.labels?.includes("Blocked") === true
  );
}
// Tickets of mine that others wait for. Each must be read in full and be free to work on
// itself. Anything unknown about it keeps it off the list.
export function unblockers(issues: Map<string, any>, items: any[], assignee?: string) {
  const open = (i: any) =>
    i.statusType && !["completed", "canceled", "duplicate"].includes(i.statusType);
  const free = (i: any) =>
    open(i) &&
    !!assignee && i.assignee === assignee &&
    i.relations &&
    !i.relations.blockedBy.some((d: any) => open(issues.get(d.id) ?? d)) &&
    !blocker({ ...i, relations: undefined });
  const paths = new Map<string, Set<string>>();
  for (const issue of items)
    for (const { id } of issue.relations?.blockedBy ?? []) {
      const up = issues.get(id);
      if (up && free(up)) paths.set(id, (paths.get(id) ?? new Set()).add(issue.id));
    }
  return [...paths].map(([id, downstream]) => ({ id, downstream: [...downstream] }));
}
