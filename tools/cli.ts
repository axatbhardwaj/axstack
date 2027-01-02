#!/usr/bin/env bun
// Single entrypoint for the standalone helpers. scripts/build.sh compiles it to one binary.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { main as quietCheck } from "./quiet-check.mjs";
import { run as singleServer } from "./single-server.mjs";
import { main as ledger } from "./voa/ledger.ts";
import { main as sweep } from "./voa/sweep.ts";
import { ownerSync } from "./owner-sync/index.ts";

const state = homedir() + "/.local/state/axstack-voa";
const help = `axstack <command>
  quota [status] [--json] [--settings FILE]   Claude, OpenAI and Google subscription quota
  context-sync [--apply]                      Preview or apply the curated context sync
  owner-sync <command>                        Prepare, validate and publish pilot owner handoffs
  single-server [--dry-run] [--help]          Keep one live T3 server on this host
  quiet-check --input FILE --continuity FILE  Quiet facts for Review Manager (--help for the contract)
  voa <command>                               VOA snapshot, weekly cycle and ledger (voa help)
  help                                        Show this help`;
const voaHelp = `axstack voa <command>
  today                    Print five priorities and the next event
  week [--json]            Read the private weekly plan and assessments
  list [--json]            Show refreshed checkpoint progress
  status                   Show snapshot coverage, notes and gaps
  refresh                  Read Executor and Teams history, then write a private snapshot
  sweep FILE               Save checked VOA sweep results for the next refresh
  cycle prepare|publish    Collect evidence, or publish votes read from stdin
  serve [--help]           Serve the read-only VOA dashboard
Other commands edit ${state}/work.json. Refresh to publish edits.
Linear owns linked leaf completion.
`;

// Script helpers run on import and read process.argv from index 2.
function script(args: string[], load: () => Promise<unknown>) {
  process.argv = [process.argv[0]!, process.argv[1]!, ...args];
  return load();
}

function status() {
  const { at, feeds, notes, gaps } = JSON.parse(readFileSync(state + "/snapshot.json", "utf8"));
  const counts = Object.fromEntries(Object.entries<unknown[]>(feeds).map(([k, v]) => [k, v.length]));
  const time = new Date(at).toISOString().replace(/\.\d+Z$/, "Z");
  console.log(JSON.stringify({ at: time, feeds: counts, notes, gaps }, null, 2));
}

async function voa([command = "help", ...args]: string[]) {
  switch (command) {
    case "today": return script([], () => import("./voa/today.ts"));
    case "list": return script(args, () => import("./voa/list.ts"));
    case "refresh": return script([], () => import("./voa/refresh.ts"));
    case "week": return script(["week", ...args], () => import("./voa/voa-cycle/run.ts"));
    case "cycle": return script(args, () => import("./voa/voa-cycle/run.ts"));
    case "serve": return (await import("./voa/serve/server.ts")).main(args);
    case "status": return status();
    case "sweep":
      if (!args[0]) throw new Error("Give a sweep file");
      return sweep(args[0]);
    case "help": case "--help": case "-h":
      console.log(voaHelp);
      return ledger(["help"]);
    default: return ledger(["--file", state + "/work.json", command, ...args]);
  }
}

async function main([command = "help", ...args]: string[]) {
  switch (command) {
    case "quota": return (await import("./quota.mjs")).main(args);
    case "context-sync": return script(args, () => import("./context-sync/sync.mjs"));
    case "owner-sync": return ownerSync(args);
    case "single-server": process.exitCode = await singleServer(args); return;
    case "quiet-check": return quietCheck(args);
    case "voa": return voa(args);
    case "help": case "--help": case "-h": return console.log(help);
    default: throw new Error(`Unknown command: ${command}. Run axstack help`);
  }
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
