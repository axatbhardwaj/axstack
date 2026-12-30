import * as fs from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';

export const normalizeQuote = text => text.trim().replace(/\s+/gu, ' ');
const fail = reason => ({ ok: false, reason });

export function within(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

export function validateCitation(entry, allowedRoots, { pinned = false } = {}) {
  const { path, startLine, endLine, quote } = entry ?? {};
  if (typeof path !== 'string' || !isAbsolute(path) || !path.isWellFormed()) return fail('absolute file path required');
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
      || startLine < 1 || startLine > endLine || endLine - startLine >= 60) return fail('invalid citation range');
  if (typeof quote !== 'string' || quote.length > 200 || !normalizeQuote(quote)) return fail('invalid citation quote');
  try {
    const resolvedPath = fs.realpathSync(path);
    if (!Array.isArray(allowedRoots) || !allowedRoots.some(root => {
      try {
        if (!isAbsolute(root)) return false;
        const dir = fs.realpathSync(root);
        // Boards pin canonical roots at init. Never follow a replacement link.
        return (!pinned || dir === root) && within(dir, resolvedPath) && fs.statSync(dir).isDirectory();
      } catch {
        return false;
      }
    })) return fail('citation outside allowed roots');
    // A FIFO must reach the regular-file check without waiting for a writer.
    const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
    const fd = fs.openSync(resolvedPath, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
    let text;
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return fail('citation must name a regular file');
      if (st.size > 4 * 1024 * 1024) return fail('citation file too large');
      text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(fd));
    } finally {
      fs.closeSync(fd);
    }
    const lines = text.split(/\r?\n/);
    if (lines.at(-1) === '') lines.pop();
    if (endLine > lines.length) return fail('citation outside file');
    const excerpt = normalizeQuote(lines.slice(startLine - 1, endLine).join(' '));
    if (!excerpt.includes(normalizeQuote(quote))) return fail('quote missing from cited lines');
    return { ok: true, resolvedPath };
  } catch {
    return fail('citation must be readable UTF-8');
  }
}
