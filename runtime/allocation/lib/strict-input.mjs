// Adapted from Axstack 12.0.0, skills/axstack/scripts/lib/strict-input.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Shared strict input: accept untrusted ids, repo slugs, branches and GitHub PR URLs only
// through exact allow-list grammars after fatal UTF-8 decoding, so that a caller compares
// exactly the value that was checked. Pure ES module with no CLI, no imports and no I/O:
// callers read bytes themselves, pass them to decodeUtf8 and then to JSON.parse.
// Nothing here trims, case-folds, percent-decodes or normalizes. Every check returns null
// for unknown.
//
// Export                       | Accepts exactly                                   | Returns
// decodeUtf8(bytes)            | a Uint8Array (Buffer included) of valid UTF-8     | string or null
//                              | (fatal) without BOM; any other type is null       |
// ticketId(s)                  | ^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$, not none or     | s or null
//                              | unknown in any case                               |
// repoSlug(s)                  | owner/name with GitHub's rules: owner 1-39 ASCII  | {owner, name} or null
//                              | alphanumerics and single inner hyphens            |
//                              | (^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$  |
//                              | and no --); name ^[A-Za-z0-9._-]{1,100}$ but not  |
//                              | . or .. (so .github and _private are accepted)    |
// branchName(s)                | ^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$ without ..    | s or null
//                              | // @{ a trailing / or . or a path segment that    |
//                              | starts with . or ends with .lock, so that every   |
//                              | accepted value passes git check-ref-format        |
// githubPrUrl(s)               | exactly https://github.com/<owner>/<name>/pull/<n>| {repo: {owner, name},
//                              | with a repoSlug pair (owner and name rules above) |  pr: '<digits>'} or null
//                              | and n of 1-15 digits with no leading zero         |
// printable(s)                 | any string                                        | s with every code unit
//                              |                                                   | outside 0x21-0x7E and the
//                              |                                                   | backslash as \uXXXX
//                              |                                                   | (lowercase hex) or null

const isBom = (bytes) => bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;

export function decodeUtf8(bytes) {
  if (!(bytes instanceof Uint8Array) || isBom(bytes)) return null;
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

const match = (pattern, s) => typeof s === 'string' && pattern.test(s);

const TICKET = /^[A-Za-z0-9][A-Za-z0-9.-]{0,63}$/;
const RESERVED_TICKETS = /^(?:none|unknown)$/i; // ASCII-only reject test; s itself is returned as given.
export const ticketId = (s) => (match(TICKET, s) && !RESERVED_TICKETS.test(s) ? s : null);

// GitHub owners: 1-39 alphanumerics with single inner hyphens. Names: 1-100 of [A-Za-z0-9._-] except . and ..
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const isOwner = (part) => match(OWNER, part) && !part.includes('--');
const isName = (part) => match(NAME, part) && part !== '.' && part !== '..';
export function repoSlug(s) {
  if (typeof s !== 'string') return null;
  const parts = s.split('/');
  return parts.length === 2 && isOwner(parts[0]) && isName(parts[1]) ? { owner: parts[0], name: parts[1] } : null;
}

const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
// Segment rules match git check-ref-format: no segment starts with . or ends with .lock.
const BRANCH_FORBIDDEN = /\.\.|\/\/|@\{|[/.]$|(?:^|\/)\.|\.lock(?:\/|$)/;
export const branchName = (s) => (match(BRANCH, s) && !BRANCH_FORBIDDEN.test(s) ? s : null);

const PR_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]{0,14})$/;
export function githubPrUrl(s) {
  const parts = typeof s === 'string' ? PR_URL.exec(s) : null;
  if (!parts || !Number.isSafeInteger(Number(parts[3]))) return null;
  const repo = repoSlug(`${parts[1]}/${parts[2]}`);
  return repo ? { repo, pr: parts[3] } : null;
}

export function printable(s) {
  if (typeof s !== 'string') return null;
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const unit = s.charCodeAt(i);
    out += unit >= 0x21 && unit <= 0x7e && unit !== 0x5c ? s[i] : `\\u${unit.toString(16).padStart(4, '0')}`;
  }
  return out;
}
