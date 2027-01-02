import { readFile } from "node:fs/promises";

// V8 syntax errors can include the original JSON, including private headers.
export function parseJson(raw: string) {
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON");
  }
}

export async function readJson(path: string) {
  return parseJson(new TextDecoder().decode(await readFile(path)));
}
