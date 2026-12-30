import { chmodSync, renameSync, writeFileSync } from "node:fs";
// The view drops a longer file as truncated, which would blank the whole panel.
export const viewLimit = 1024 * 1024;
export function save(file: string, data: unknown, limit = viewLimit) {
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > limit) throw Error("File too large for the view");
  const temp = file + "." + process.pid;
  writeFileSync(temp, body, { mode: 0o600, flag: "wx" });
  chmodSync(temp, 0o600);
  renameSync(temp, file);
}
