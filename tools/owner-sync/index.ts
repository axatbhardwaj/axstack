import { parseArgs } from "node:util";
import { errorMessage, options } from "./common";
import { prepare } from "./prepare";
import { publish, publishReport } from "./publish";
import { validateFile } from "./validate";

const help = "axstack owner-sync <command>\n" +
  "  prepare   Read pilot owner sources and print JSON for changed owners\n" +
  "  validate  Check a Captain or Yonko handoff and print validation JSON\n" +
  "  publish   Publish validated results from stdin and advance their watermarks\n\n" +
  "Prepare and publish accept --repo-url, --repo-dir, --watermarks and --owners.\n" +
  "Validate requires --file and accepts --prior, --repo and --resolved-holds.\n" +
  "Tracker closure clears only a hold awaiting that single item. Other holds require direct human clearance.\n" +
  "Publish reads { prepared, results } and accepts --no-sign for local test remotes.";

const value = { type: "string" } as const;
const stateFlags = { "repo-url": value, "repo-dir": value, watermarks: value, owners: value };

export async function ownerSync([action = "help", ...args]: string[]) {
  if (["help", "-h", "--help"].includes(action) || args.includes("--help")) {
    console.log(help);
    return;
  }
  switch (action) {
    case "prepare": {
      const { values } = parseArgs({ args, options: stateFlags });
      try {
        console.log(JSON.stringify(prepare(options(values))));
      } catch (error) {
        const errors = [{ type: "sourceError", error: errorMessage(error) }];
        console.log(JSON.stringify({ preparedAt: new Date().toISOString(), changed: [], skipped: [], errors }));
        process.exitCode = 1;
      }
      return;
    }
    case "validate": {
      const { values } = parseArgs({ args, options: {
        file: value, prior: value, repo: value, "resolved-holds": value,
      } });
      try {
        const result = validateFile(values);
        console.log(JSON.stringify(result));
        if (!result.valid) process.exitCode = 1;
      } catch (error) {
        console.log(JSON.stringify({ valid: false, warnings: [], errors: [errorMessage(error)] }));
        process.exitCode = 1;
      }
      return;
    }
    case "publish": {
      const { values: { "no-sign": noSign, ...values } } = parseArgs({ args, options: {
        ...stateFlags, "no-sign": { type: "boolean" },
      } });
      let report = publishReport();
      try {
        const input = JSON.parse(await Bun.stdin.text());
        report = publish(options(values), input, noSign ?? false);
      } catch (error) {
        report.errors.push({ error: errorMessage(error) });
      }
      console.log(JSON.stringify(report));
      if (report.errors.length || report.rejected.length) process.exitCode = 1;
      return;
    }
    default:
      throw new Error("Unknown owner-sync command. Run axstack owner-sync help");
  }
}
