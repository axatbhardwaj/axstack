import type { Slice } from "./voaProgress.ts";

export type Signal = {
  title: string;
  detail: string;
  url?: string;
  at: number;
  rank: number;
  until?: number;
};
export type Snapshot = {
  version: 1;
  at: number;
  feeds: Record<string, Signal[]>;
  notes: string[];
  gaps: string[];
  slices: Slice[];
};

export function priorities(feeds: Record<string, Signal[]>, now: number) {
  const rows = Object.entries(feeds).flatMap(([source, items]) =>
    items
      .filter((i) => !i.until || i.until > now)
      .map((i) => ({
        ...i,
        source,
        rank:
          source === "Calendar" &&
          i.detail !== "All day" &&
          i.detail !== "Optional" &&
          i.at <= now + 1800000
            ? 1
            : i.rank,
      })),
  );
  rows.sort(
    (a, b) =>
      a.rank - b.rank ||
      Number(a.source !== "Calendar") - Number(b.source !== "Calendar") ||
      (a.source === "Calendar" ? a.at - b.at : b.at - a.at) ||
      a.source.localeCompare(b.source) ||
      a.title.localeCompare(b.title) ||
      (a.url ?? "").localeCompare(b.url ?? ""),
  );
  const seen = new Set<string>();
  return rows.filter((r) => {
    const id = r.url || [r.source, r.title, r.at].join("/");
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}
