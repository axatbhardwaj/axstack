import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { voaTimeZone } from "./source.ts";
// Results of the 90-minute VOA sweep, saved by `axstack-voa sweep` and merged by refresh.ts.
const minute = 60000;
const current = 135 * minute;
export const slack = 5 * minute;
const largest = 128 * 1024;
const tabs = ["Blockers", "Production", "Linear", "Teams", "Notion"];
const hosts = ["github.com", "app.notion.com", "www.notion.so", "linear.app"];
type Row = { title: string; detail: string; url?: string; rank: number; at: number; until: number };
export function stamp(at: number) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: voaTimeZone(), day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  }).format(at);
}
const text = (v: unknown, max: number) => typeof v === "string" && v.trim() !== "" && v.length <= max;
function link(value: unknown) {
  const url = text(value, 500) ? URL.parse(value as string) : null;
  return url?.protocol === "https:" && hosts.includes(url.hostname) && !url.username && !url.password;
}
function problem(r: any, now: number) {
  if (!text(r?.title, 160)) return "title";
  if (!text(r.detail, 300)) return "detail";
  if (!Number.isInteger(r.rank) || r.rank < 0 || r.rank > 6) return "rank";
  if (r.url !== undefined && !link(r.url)) return "url";
  if (r.at !== undefined && !(Number.isFinite(r.at) && r.at > 0 && r.at <= now + slack)) return "at";
  if (r.until !== undefined && !Number.isFinite(r.until)) return "until";
}
export function parseSweep(raw: string, now: number) {
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: voaTimeZone(), hour: "2-digit", minute: "2-digit",
  });
  const feeds: Record<string, Row[]> = {};
  const unreadable = (why: string) => ({
    feeds,
    notes: [] as string[],
    gaps: ["Sweep · unreadable results"],
    errors: [why],
  });
  // The view cannot read a snapshot over 1 MB, so a sweep may only use a small part of it.
  if (Buffer.byteLength(raw) > largest) return unreadable("too large");
  let s: any;
  try {
    s = JSON.parse(raw);
  } catch {
    return unreadable("not JSON");
  }
  if (s?.version !== 1) return unreadable("version");
  if (typeof s.stamp !== "string" || !/^\d{8}T\d{4}$/.test(s.stamp)) return unreadable("stamp");
  if (!Number.isFinite(s.at) || s.at <= 0 || s.at > now + slack) return unreadable("at");
  if (!s.feeds || typeof s.feeds !== "object" || Array.isArray(s.feeds)) return unreadable("feeds");
  const listed = s.gaps === undefined ? [] : s.gaps;
  if (!Array.isArray(listed)) return unreadable("gaps");
  const own = listed.filter((g, n) => n < 20 && text(g, 200));
  const errors = Array(listed.length - own.length).fill("invalid gap") as string[];
  const until = s.at + current;
  let count = 0;
  for (const [tab, rows] of Object.entries<any>(s.feeds)) {
    if (!tabs.includes(tab) || !Array.isArray(rows)) {
      errors.push(tab + " is not an allowed list");
      continue;
    }
    const good: Row[] = [];
    rows.forEach((r, n) => {
      const bad = problem(r, now) ?? (good.length >= 20 ? "over 20 updates" : undefined);
      if (bad) return void errors.push(tab + " " + (n + 1) + ": " + bad);
      good.push({
        title: r.title,
        detail: "Sweep " + clock.format(s.at) + " · " + r.detail,
        ...(r.url && { url: r.url }),
        rank: r.rank,
        at: r.at ?? s.at,
        until: Math.min(r.until ?? until, until),
      });
    });
    const live = good.filter((r) => r.until > now);
    if (live.length) feeds[tab] = live;
    count += live.length;
  }
  const gaps = own.map((g: string) => "Sweep · " + g);
  if (errors.length) gaps.push("Sweep · skipped " + errors.length + " invalid parts");
  if (until <= now)
    return { feeds: {}, notes: [], errors, gaps: ["Sweep · out of date, last " + stamp(s.at)] };
  return { feeds, notes: ["Sweep " + stamp(s.at) + " · " + count + " updates"], gaps, errors };
}
if (import.meta.main) {
  const raw = readFileSync(process.argv[2] ?? "/dev/stdin", "utf8");
  const { errors, gaps, notes } = parseSweep(raw, Date.now());
  if (errors.length || !notes.length) {
    console.error("Sweep not saved. " + (errors.join("; ") || gaps.join("; ")));
    process.exit(1);
  }
  const dir = homedir() + "/.local/state/axstack-voa";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = dir + "/sweep.json";
  const temp = file + "." + process.pid;
  writeFileSync(temp, raw, { mode: 0o600, flag: "wx" });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
  console.log(notes[0]);
}
