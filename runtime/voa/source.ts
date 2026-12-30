export type Run = (code: string) => Promise<any>;
export const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
export class SourceError extends Error {}

export function voaTimeZone() {
  const timeZone = process.env.AXSTACK_VOA_TIMEZONE || process.env.TZ || "UTC";
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone });
  } catch {
    throw new SourceError("Invalid VOA timezone in AXSTACK_VOA_TIMEZONE or TZ");
  }
  return timeZone;
}

const identifier = /^[a-zA-Z_][a-zA-Z0-9_]*(?![\s\S])/;
const toolSegment = (name: string) =>
  identifier.test(name) && !["__proto__", "prototype", "constructor"].includes(name);

export function toolPrefix(service: string, scope: "org" | "user", setting: string) {
  const connection = process.env[setting];
  if (!connection || !toolSegment(connection)) throw new SourceError(setting + " is not configured");
  return [service, scope, connection, ""].join(".");
}

// Short reasons only. Error text from a source can hold private content.
export function reason(error: unknown) {
  if (error instanceof SourceError) return error.message;
  return (error as Error)?.name === "TimeoutError" ? "timed out" : "read failed";
}
export async function read(run: Run, path: string, input: object) {
  const segments = path.split(".");
  if (segments.length !== 4 || !segments.every(toolSegment))
    throw new SourceError("invalid tool path");
  const result = await run(
    "const r=await tools." +
      path +
      "(" +
      JSON.stringify(input) +
      ");if(!r.ok)return {failed:r.error?.code==='tool_not_found'?'tool not found':/validation error/i.test(r.error?.message)?'request rejected':'read failed'};" +
      "return {data:r.data.structuredContent??JSON.parse(r.data.content[0].text)}",
  );
  if (result?.failed) throw new SourceError(result.failed);
  if (!result?.data) throw new SourceError("no data");
  return result.data;
}
