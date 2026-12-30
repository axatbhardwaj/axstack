import { readJson } from "./json.ts";
import { scopeLine } from "./scopes.ts";
import { sliceProgress, progress, type Checkpoint, type Slice } from "./ledger.ts";
const data = await readJson(process.env.HOME + "/.local/state/axstack-voa/snapshot.json");
const pct = (x: number) => (x === 1 ? 100 : Math.min(99, Math.round(100 * x)));
function show(item: Checkpoint, indent: string) {
  console.log(
    indent +
      pct(progress(item)) +
      "% " +
      item.id +
      " " +
      item.title +
      (item.area ? " · " + item.area : ""),
  );
  item.children.forEach((c) => show(c, indent + "  "));
}
if (process.argv[2] === "--json" && process.argv.length === 3) {
  console.log(JSON.stringify(data.slices));
} else if (process.argv.length > 2) {
  throw Error("Expected list [--json]");
} else {
  for (const slice of data.slices as Slice[]) {
    console.log(
      slice.project +
        " · " +
        slice.title +
        " (" +
        slice.id +
        ") " +
        (scopeLine(slice) || pct(sliceProgress(slice)) + "%"),
    );
    slice.checkpoints.forEach((c) => show(c, "  "));
  }
}
