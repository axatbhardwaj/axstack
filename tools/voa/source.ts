export type Run = (code: string) => Promise<any>;
export const text = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
export class SourceError extends Error {}
// Short reasons only. Error text from a source can hold private content.
export function reason(error: unknown) {
  if (error instanceof SourceError) return error.message;
  return (error as Error)?.name === "TimeoutError" ? "timed out" : "read failed";
}
export async function read(run: Run, path: string, input: object) {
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
