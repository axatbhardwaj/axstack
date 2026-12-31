import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { isAbsolute, relative, sep } from 'node:path';
import { gitArgv, gitEnv } from '../review/git-argv.mjs';

const maxBytes = 4 * 1024 * 1024;

export const normalizeQuote = text => text.trim().replace(/\s+/gu, ' ');
const fail = reason => ({ ok: false, reason });

export function within(root, path) {
  const rel = relative(root, path);
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

// These checks return the reason for a rejection, or nothing.
function invalidExcerpt({ startLine, endLine, quote }) {
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine)
      || startLine < 1 || startLine > endLine || endLine - startLine >= 60) return 'invalid citation range';
  if (typeof quote !== 'string' || quote.length > 200 || !normalizeQuote(quote)) return 'invalid citation quote';
}

// Check only the fields. A stored citation must pass even after its source is gone.
export function invalidCitationShape(entry, { repoPinned = false } = {}) {
  const { path } = entry ?? {};
  if (repoPinned) {
    if (!isCanonicalRelPath(path)) return 'canonical repo-relative path required';
  } else if (typeof path !== 'string' || !isAbsolute(path) || !path.isWellFormed()) {
    return 'absolute file path required';
  }
  return invalidExcerpt(entry);
}

function missingQuote(bytes, { startLine, endLine, quote }) {
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (endLine > lines.length) return 'citation outside file';
  const excerpt = normalizeQuote(lines.slice(startLine - 1, endLine).join(' '));
  if (!excerpt.includes(normalizeQuote(quote))) return 'quote missing from cited lines';
}

export function validateCitation(entry, allowedRoots, { pinned = false } = {}) {
  const invalid = invalidCitationShape(entry);
  if (invalid) return fail(invalid);
  try {
    const resolvedPath = fs.realpathSync(entry.path);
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
    let bytes;
    try {
      const st = fs.fstatSync(fd);
      if (!st.isFile()) return fail('citation must name a regular file');
      if (st.size > maxBytes) return fail('citation file too large');
      bytes = fs.readFileSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const missing = missingQuote(bytes, entry);
    return missing ? fail(missing) : { ok: true, resolvedPath };
  } catch {
    return fail('citation must be readable UTF-8');
  }
}

export const isFullGitSha = rev => typeof rev === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(rev);

export function isCanonicalRelPath(path) {
  return typeof path === 'string' && path.length <= 1024 && path.isWellFormed() && !/[\x00-\x1f\x7f\\]/.test(path)
    && path.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git');
}

// Read objects only from memory and only from this repository. Never fetch or run its hooks.
function git(repo, ...args) {
  const [command, ...argv] = gitArgv('-C', repo, ...args);
  const { status, stdout, error } = spawnSync(command, argv, { maxBuffer: maxBytes + 1024,
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
  if (error || status !== 0) throw Error('git object unavailable');
  return stdout;
}

// Return the revision only when it is the full name of a commit and the repository path is the
// canonical top directory of its own worktree. Checkout digests use the same boundary.
export function resolvePinnedCommit(repo, rev) {
  if (!isFullGitSha(rev)) throw Error('expected a full commit SHA');
  if (typeof repo !== 'string' || !isAbsolute(repo) || fs.realpathSync(repo) !== repo
      || !fs.statSync(repo).isDirectory()) throw Error('expected a canonical repository directory');
  if (git(repo, 'rev-parse', '--show-toplevel').toString().replace(/\n$/, '') !== repo) {
    throw Error('expected the top directory of a worktree');
  }
  if (git(repo, 'rev-parse', '--verify', '--quiet', `${rev}^{commit}`).toString().trimEnd() !== rev) {
    throw Error('expected a full commit SHA');
  }
  return rev;
}

export function validateRepoCitation(entry, { repo, rev, pinned = false }) {
  if (!isFullGitSha(rev) || entry?.rev !== rev) return fail('citation revision mismatch');
  const invalid = invalidCitationShape(entry, { repoPinned: true });
  if (invalid) return fail(invalid);
  const { path } = entry;
  try {
    const dir = fs.realpathSync(repo);
    if (pinned && dir !== repo) return fail('citation repository moved');
    resolvePinnedCommit(dir, rev);
    // Check the type and size before buffering any content.
    const listing = new TextDecoder('utf-8', { fatal: true })
      .decode(git(dir, 'ls-tree', '--full-tree', '-z', '-l', rev, '--', `:(literal)${path}`));
    const [, mode, type, oid, size, name] = /^(\d{6}) (\w+) ([0-9a-f]+) +(\d+|-)\t([^\0]+)\0$/.exec(listing) ?? [];
    if (name !== path) return fail('citation path not found at revision');
    if (type !== 'blob' || !['100644', '100755'].includes(mode)) return fail('citation must name a regular file');
    if (!(Number(size) <= maxBytes)) return fail('citation file too large');
    // Name the blob by its ID, because Git reads a path such as x..main as a commit range.
    const bytes = git(dir, 'show', '--no-textconv', oid);
    if (bytes.length > maxBytes) return fail('citation file too large');
    const missing = missingQuote(bytes, entry);
    return missing ? fail(missing) : { ok: true, resolvedPath: path, rev };
  } catch {
    return fail('citation must be readable UTF-8 at the pinned revision');
  }
}
