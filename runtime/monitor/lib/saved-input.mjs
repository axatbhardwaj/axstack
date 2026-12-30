// V8 SyntaxError messages can quote private input. Report only the failure category.
export function parseSaved(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('input must be valid UTF-8 JSON');
  }
}
