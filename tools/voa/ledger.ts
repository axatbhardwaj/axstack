import { parseJson } from "./json.ts";
import {
  closeSync,
  fchmodSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";

export type Checkpoint = {
  id: string;
  title: string;
  done: boolean;
  children: Checkpoint[];
  baseline: number;
  issue?: string;
  area?: string;
  thread?: { environmentId: string; threadId: string };
};

export type Slice = {
  id: string;
  project: string;
  title: string;
  checkpoints: Checkpoint[];
  baseline: number;
};

type Entry = Slice | Checkpoint;

function children(entry: Entry) {
  return "checkpoints" in entry ? entry.checkpoints : entry.children;
}

function average(items: Checkpoint[]): number {
  return items.length ? items.reduce((sum, item) => sum + progress(item), 0) / items.length : 0;
}

export function progress(checkpoint: Checkpoint): number {
  return checkpoint.children.length ? average(checkpoint.children) : Number(checkpoint.done);
}

export function sliceProgress(slice: Slice): number {
  return average(slice.checkpoints);
}

const validText = (s: unknown) => typeof s === "string" && s.trim() !== "";
export const issueKey = /^[A-Z][A-Z0-9]*-[1-9]\d*$/;

// Derive completion bottom-up on both read and write, including after expansion.
function index(slices: Slice[]) {
  const entries = new Map<string, Entry>();
  function visit(item: Entry, depth: number, issues: Set<string>) {
    if (
      !item ||
      !validText(item.id) ||
      !validText(item.title) ||
      !Number.isSafeInteger(item.baseline) ||
      item.baseline < 0 ||
      "checkpoints" in item !== (depth === 0) ||
      !Array.isArray(children(item))
    ) {
      throw new Error("Invalid ledger entry");
    }
    if (entries.has(item.id)) throw new Error(`Duplicate ID: ${item.id}`);
    entries.set(item.id, item);
    for (const child of children(item)) visit(child, depth + 1, issues);
    if ("checkpoints" in item) {
      if (!validText(item.project)) throw new Error(`Missing project for ${item.id}`);
    } else {
      if (
        typeof item.done !== "boolean" ||
        (item.area !== undefined && !validText(item.area)) ||
        (item.issue !== undefined &&
          (typeof item.issue !== "string" || !issueKey.test(item.issue))) ||
        (item.thread !== undefined &&
          (!validText(item.thread?.environmentId) || !validText(item.thread?.threadId)))
      ) {
        throw new Error(`Invalid checkpoint: ${item.id}`);
      }
      if (item.area !== undefined && depth !== 1)
        throw new Error("Set area on the top-level checkpoint. Nested steps inherit its scope.");
      if (item.issue) {
        if (issues.has(item.issue)) throw new Error("Duplicate issue in slice: " + item.issue);
        issues.add(item.issue);
      }
      if (item.children.length) item.done = item.children.every((child) => child.done);
    }
  }
  if (!Array.isArray(slices)) throw new Error("Expected an array of slices");
  for (const slice of slices) visit(slice, 0, new Set());
  return entries;
}

export function loadSlices(path: string): Slice[] {
  const slices = parseJson(readFileSync(path, "utf8"));
  index(slices);
  return slices;
}

// The exclusive lock doubles as the staging file. Rename releases it at commit.
function acquire(lock: string) {
  const deadline = Date.now() + 3000;
  while (true) {
    try {
      return openSync(lock, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      if (Date.now() >= deadline)
        throw new Error(`Ledger busy. Check for an interrupted writer at ${lock}`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
    }
  }
}

function update(path: string, command: string, args: string[]) {
  const lock = path + ".lock";
  const fd = acquire(lock);
  try {
    try {
      const current = lstatSync(path, { throwIfNoEntry: false });
      let slices: Slice[] = [];
      if (command === "init") {
        if (args.length || current) throw new Error("init requires a new file and no arguments");
      } else {
        if (!current?.isFile()) throw new Error("Expected an existing regular ledger file");
        slices = parseJson(readFileSync(path, "utf8"));
        edit(slices, command, args);
        index(slices);
      }
      fchmodSync(fd, 0o600);
      writeFileSync(fd, JSON.stringify(slices, null, 2) + "\n");
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(lock, path);
  } catch (error) {
    unlinkSync(lock);
    throw error;
  }
}

function snapshot(entry: Entry, reset: boolean) {
  if (entry.baseline && !reset)
    throw new Error(`Use reset-baseline to replace ${entry.id}'s baseline`);
  entry.baseline = children(entry).length;
  for (const child of children(entry)) snapshot(child, reset);
}

function edit(slices: Slice[], command: string, args: string[]) {
  const entries = index(slices);
  const [id, value, ...rest] = args;
  const title = rest.join(" ");
  if (command === "add-slice" && id && value && title) {
    slices.push({ id, project: value, title, checkpoints: [], baseline: 0 });
    return;
  }
  const item = id && entries.get(id);
  if (!item) throw new Error(`Expected an existing slice or checkpoint ID, got ${id ?? "none"}`);
  if (command === "add" && value && title) {
    children(item).push({ id: value, title, done: false, children: [], baseline: 0 });
    return;
  }
  if ((command === "baseline" || command === "reset-baseline") && args.length === 1) {
    return snapshot(item, command === "reset-baseline");
  }
  if ("children" in item) {
    if ((command === "done" || command === "reopen") && args.length === 1) {
      if (item.children.length) throw new Error("Change the leaf checkpoints instead");
      item.done = command === "done";
      return;
    }
    if (command === "area" && value) {
      item.area = args.slice(1).join(" ");
      return;
    }
    if (command === "link" && value === "issue" && rest.length === 1) {
      item.issue = rest[0]!.toUpperCase();
      return;
    }
    if (command === "link" && value === "thread" && rest.length === 2) {
      item.thread = { environmentId: rest[0]!, threadId: rest[1]! };
      return;
    }
  }
  throw new Error("Invalid arguments. Run axstack voa help");
}

const help = `Ledger commands (axstack voa COMMAND, or node ledger.ts --file PATH COMMAND)
  init                                Create a new empty ledger
  add-slice ID PROJECT TITLE...       Create a slice
  add PARENT_ID ID TITLE...           Add a checkpoint to a slice or checkpoint
  [checkpoint] done|reopen ID         Change a leaf checkpoint
  area ID NAME...                     Set a top-level checkpoint area (e.g. Wallet Core)
  link ID issue TEAM-123              Set a checkpoint's Linear issue
  link ID thread ENV_ID THREAD_ID     Set a checkpoint's T3 thread
  baseline ID                         Record child counts throughout a subtree
  reset-baseline ID                   Replace counts with current scope
  list [--json]                       Read the ledger
  help                                Show this help
IDs are unique across the file. Edits use PATH.lock and atomically replace PATH (0600).
Links are stored locally. No network calls.`;

function printEntry(item: Entry, indent = "") {
  const fraction = "project" in item ? sliceProgress(item) : progress(item);
  const label = "project" in item ? `[${item.project}] ` : "";
  console.log(
    `${indent}${fraction === 1 ? 100 : Math.min(99, Math.round(fraction * 100))}% ${item.id} ${label}${item.title}`,
  );
  for (const child of children(item)) printEntry(child, indent + "  ");
}

function run(args: string[]) {
  const path = args[0] === "--file" ? args.splice(0, 2)[1] : undefined;
  if (args[0] === "checkpoint") args.shift();
  const command = args.shift();
  if (!command || command === "--help" || command === "help") return console.log(help);
  if (!path) throw new Error("Specify --file PATH");
  if (command !== "list") return update(path, command, args);
  const slices = loadSlices(path);
  if (!args.length) for (const slice of slices) printEntry(slice);
  else if (args.length === 1 && args[0] === "--json") console.log(JSON.stringify(slices, null, 2));
  else throw new Error("Expected list [--json]");
}

export function main(args: string[]) {
  try {
    run(args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

if (import.meta.main) main(process.argv.slice(2));
