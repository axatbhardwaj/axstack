import { parseTomlStrict } from '../skills/axstack/scripts/toml-strict.js';
import { requireSafe } from './context-files.js';

export function mergeStatusLine(text, template) {
  /** @type {{ tui?: { status_line?: string[] } }} */
  const request = parseTomlStrict(template);
  const items = request.tui?.status_line;
  requireSafe(Array.isArray(items));
  requireSafe(items.length &&
    items.every(item => typeof item === 'string' && item.trim()) &&
    Bun.deepEquals(request, { tui: { status_line: items } }, true));

  /** @type {{ tui?: { status_line?: unknown } }} */
  const config = parseTomlStrict(text);
  if (config.tui?.status_line !== undefined) {
    requireSafe(Bun.deepEquals(config.tui.status_line, items, true));
    return text;
  }

  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const values = items.map(item => JSON.stringify(item)).join(', ');
  const line = `status_line = [${values}]${newline}`;
  let output;
  if (config.tui === undefined) {
    const separator = !text || text.endsWith('\n') ? '' : newline;
    output = `${text + separator}[tui]${newline}${line}`;
    config.tui = {};
  } else {
    // Only splice after one unambiguous standalone table header.
    requireSafe(!text.includes('"""') && !text.includes("'''"));
    const headers = [...text.matchAll(/^[ \t]*\[tui\][ \t]*(?:#[^\r\n]*)?(?:\r?\n|$)/gm)];
    requireSafe(headers.length === 1);
    const end = headers[0].index + headers[0][0].length;
    const separator = text[end - 1] === '\n' ? '' : newline;
    output = text.slice(0, end) + separator + line + text.slice(end);
  }
  config.tui.status_line = items;
  requireSafe(Bun.deepEquals(parseTomlStrict(output), config, true));
  return output;
}
