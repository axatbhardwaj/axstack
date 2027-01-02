import { parseJson, readJson } from "./json.ts";
import { homedir } from "node:os";
// Use the installed Executor MCP transport. Never forward its headers to a different address.
export async function connect() {
  const { transport: t } = (await readJson(homedir() + "/.t3/userdata/settings.json"))
    .mcpServers.executor;
  if (t.url !== "http://127.0.0.1:4788/mcp") throw Error("Unexpected Executor address");
  const headers: Record<string, string> = {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    ...Object.fromEntries(t.headers.map((h: { name: string; value: string }) => [h.name, h.value])),
  };
  let id = 0;
  async function rpc(method: string, params: unknown, notify = false) {
    const res = await fetch(t.url, {
      method: "POST",
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(60000),
      body: JSON.stringify({ jsonrpc: "2.0", id: notify ? undefined : ++id, method, params }),
    });
    if (!res.ok) throw Error("Executor transport unavailable");
    if (res.headers.has("mcp-session-id"))
      headers["mcp-session-id"] = res.headers.get("mcp-session-id")!;
    const s = await res.text();
    const body = s.startsWith("event:")
      ? s
          .split("\n")
          .filter((l) => l.startsWith("data: "))
          .at(-1)
          ?.slice(6)
      : s;
    return body ? parseJson(body).result : null;
  }
  await rpc("initialize", {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "axstack-voa", version: "1" },
  });
  await rpc("notifications/initialized", {}, true);
  return async (code: string) => {
    const r = await rpc("tools/call", { name: "execute", arguments: { code } });
    if (r?.structuredContent?.status !== "completed") throw Error("Executor read failed");
    return r.structuredContent.result;
  };
}
