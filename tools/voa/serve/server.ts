import { homedir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { assets } from "./assets.ts";
import { readDashboard, type DataPaths } from "./data.ts";
import { createLiveLoader } from "./live.ts";

type Options = DataPaths & { host: string; port: number; t3Bin: string };
const help = `Usage: axstack voa serve [--host 127.0.0.1] [--port 8445] [--help]
Serve the read-only VOA dashboard on loopback.
  --host HOST           Loopback address (127.0.0.1, localhost or ::1)
  --port PORT           Listening port (0 selects an ephemeral port)
  --voa-dir DIR         Directory containing the VOA snapshots
  --context-dir DIR     Context root containing modules/captains and modules/yonkos
  --watermarks FILE     Owner sync watermark file
  --t3-bin FILE         Absolute path to the T3 CLI`;
const hosts = ["127.0.0.1", "localhost", "axat-vps.tail140c22.ts.net", "[::1]"];
const security = {
  "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
};

export function serve(options: Options, readQuota?: Parameters<typeof createLiveLoader>[1]) {
  const live = createLiveLoader(options.t3Bin, readQuota);
  return Bun.serve({
    hostname: options.host,
    port: options.port,
    development: false,
    async fetch(request, server) {
      const path = new URL(request.url).pathname;
      const api = path.startsWith("/api/");
      const head = request.method === "HEAD";
      const headers = { ...security, ...(api ? { "Cache-Control": "no-store" } : {}) };
      const respond = (body: string | Blob | null, status: number, extra?: Record<string, string>) =>
        new Response(head ? null : body, { status, headers: { ...headers, ...extra } });
      if (request.method !== "GET" && !head) {
        return respond("Method Not Allowed", 405, { Allow: "GET, HEAD" });
      }
      const host = request.headers.get("host")?.toLowerCase();
      if (!hosts.some((name) => host === `${name}:${server.port}`)) {
        return respond("Forbidden", 403);
      }
      if (api) {
        const json = (body: unknown, status = 200) =>
          respond(head ? null : JSON.stringify(body), status, { "Content-Type": "application/json" });
        try {
          switch (path) {
            case "/api/health": return json({ ok: true });
            case "/api/dashboard": return json(head ? null : await readDashboard(options));
            case "/api/live": return json(head ? null : await live());
            default: return json({ ok: false, error: "Not Found" }, 404);
          }
        } catch {
          return json({ ok: false, error: "Dashboard data unavailable." }, 500);
        }
      }
      const asset = assets.get(path);
      return asset
        ? respond(asset[0], 200, { "Content-Type": asset[1] })
        : respond("Not Found", 404);
    },
  });
}

export function main(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      host: { type: "string", default: "127.0.0.1" },
      port: { type: "string", default: "8445" },
      "voa-dir": { type: "string" },
      "context-dir": { type: "string" },
      watermarks: { type: "string" },
      "t3-bin": { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(help);

  const host = values.host === "[::1]" ? "::1" : values.host!;
  const port = Number(values.port);
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) throw new Error("Choose a loopback --host.");
  if (!/^\d+$/.test(values.port!) || !Number.isInteger(port) || port > 65535) throw new Error("Choose a --port from 0 to 65535.");
  const home = homedir();
  const t3Bin = values["t3-bin"] ?? join(home, ".local/bin/t3");
  if (!t3Bin.startsWith("/")) throw new Error("Give an absolute --t3-bin path.");

  const server = serve({
    host, port, t3Bin,
    voaDir: values["voa-dir"] ?? join(home, ".local/state/axstack-voa"),
    contextDir: values["context-dir"] ?? join(home, ".config/axstack/context"),
    watermarks: values.watermarks ?? join(home, ".local/state/axstack/owner-sync-watermarks.json"),
  });
  const urlHost = host === "::1" ? "[::1]" : host;
  console.log(`VOA listening on http://${urlHost}:${server.port}`);
}
