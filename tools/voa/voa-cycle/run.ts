import { parseJson, readJson as read } from "../json.ts";
import { text } from "node:stream/consumers";
import { normalize } from "./votes.ts";
import { mkdirSync, statSync } from "node:fs";
import { save } from "../save.ts";
import { connect } from "../executor.ts";
import { collect } from "./collect.ts";
import { prepare, finish } from "./report.ts";
const dir = process.env.HOME + "/.local/state/axstack-voa/";
const path = dir + "week.json";
function hasFile(name: string) {
  const stat = statSync(name, { throwIfNoEntry: false });
  return stat?.isFile() || stat?.isFIFO();
}
const command = process.argv[2];
if (command === "prepare") {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const at = Date.now();
  const f = await collect(at, await connect());
  const prior = hasFile(path) ? await read(path) : null;
  const { weekly, packet, base } = prepare(f, prior, at);
  save(dir + "cycle-input.json", { f, base }, Infinity);
  console.log(JSON.stringify({ weekly, at, packet }));
} else if (command === "publish") {
  const { at, votes, expected } = parseJson(await text(process.stdin));
  const { f, base } = await read(dir + "cycle-input.json");
  if (at !== base.at) throw Error("Observation superseded");
  const exclusions = dir + "week-exclusions.json";
  const omit = hasFile(exclusions) ? (await read(exclusions))[base.key] : {};
  const report = finish(f, base, normalize(votes), omit);
  for (const name of expected)
    if (!report.seats.includes(name)) report.gaps.push(name + " unavailable");
  if (!report.seats.length) report.gaps.push("No model assessment available");
  save(path, report);
  console.log(
    JSON.stringify({
      week: report.start,
      seats: report.seats,
      goals: report.goals.length,
      matched: report.goals.filter((g: any) => g.tickets.length).length,
      blockers: report.blockers.length,
      gaps: report.gaps.length,
    }),
  );
} else if (command === "week") {
  const report = await read(path);
  if (process.argv[3] === "--json") console.log(JSON.stringify(report));
  else {
    console.log(
      report.plan,
      "·",
      report.start,
      "to",
      report.end,
      "·",
      report.cycle,
      "·",
      new Date(report.at).toISOString(),
    );
    for (const g of report.goals)
      console.log(
        g.owner,
        "·",
        g.title,
        "·",
        g.tickets.length
          ? g.tickets.filter((t: any) => t.done).length + "/" + g.tickets.length
          : "unmatched",
        g.review ? "· review" : "",
      );
    for (const b of report.blockers)
      console.log(
        b.id,
        b.owner,
        Math.floor((report.at - b.since) / 3600000) + "h",
        b.by.join(", "),
      );
    for (const a of report.assessments)
      console.log(a.model, "·", a.note.replace(/[\x00-\x1f\x7f-\x9f]/g, " "));
    if (report.gaps.length) console.log("Coverage", report.gaps.join(", "));
  }
} else throw Error("Use axstack voa week [--json]");
