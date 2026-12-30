import { readJson } from "./json.ts";
import { scopeLine } from "./scopes.ts";
import { priorities, type Snapshot } from "./voaSignals.ts";
import { sliceProgress } from "./ledger.ts";
import { voaTimeZone } from "./source.ts";
const stamp = new Intl.DateTimeFormat("en-GB", {
  timeZone: voaTimeZone(), day: "numeric", month: "short", year: "numeric",
  hour: "2-digit", minute: "2-digit", timeZoneName: "short",
});
const data: Snapshot = await readJson(
  process.env.HOME + "/.local/state/axstack-voa/snapshot.json",
);
const now = Date.now();
const clean = (s: string) => s.replace(/[\x00-\x1f\x7f-\x9f]/g, " ").slice(0, 100);
console.log("External feeds · " + stamp.format(data.at));
if (now - data.at > 1800000) {
  console.error("Stale · run axstack-voa refresh");
  process.exit(1);
}
const rows = priorities(data.feeds, now);
const next = rows
  .filter((i) => i.source === "Calendar" && i.detail === "Calendar")
  .sort((a, b) => a.at - b.at)[0];
if (next) console.log(stamp.format(next.at) + " · " + clean(next.title));
for (const row of rows.filter((i) => i.rank <= 3 && i !== next).slice(0, 5))
  console.log(row.source + " · " + clean(row.title) + " · " + clean(row.detail));
for (const slice of data.slices)
  console.log(
    clean(slice.title) +
      " · " +
      (scopeLine(slice) || (sliceProgress(slice) * 100).toFixed(1) + "%"),
  );
if (data.gaps.length) console.log("Coverage · " + data.gaps.join(", "));
