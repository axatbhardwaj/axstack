// Adapted from Axstack 12.0.0, skills/axstack/scripts/lib/strict-input.js (MIT, see LICENSE).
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

// GitHub owners: 1-39 alphanumerics with single inner hyphens. Names: 1-100 of [A-Za-z0-9._-] except . and ..
const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const isOwner = (part) => match(OWNER, part) && !part.includes('--');
const isName = (part) => match(NAME, part) && part !== '.' && part !== '..';
function repoSlug(s) {
  if (typeof s !== 'string') return null;
  const parts = s.split('/');
  return parts.length === 2 && isOwner(parts[0]) && isName(parts[1]) ? { owner: parts[0], name: parts[1] } : null;
}

const PR_URL = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/([1-9][0-9]{0,14})$/;
export function githubPrUrl(s) {
  const parts = typeof s === 'string' ? PR_URL.exec(s) : null;
  if (!parts || !Number.isSafeInteger(Number(parts[3]))) return null;
  const repo = repoSlug(`${parts[1]}/${parts[2]}`);
  return repo ? { repo, pr: parts[3] } : null;
}
