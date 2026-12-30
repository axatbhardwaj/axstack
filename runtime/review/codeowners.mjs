import { runGit } from './git-argv.mjs';
import { decodeUtf8 } from './strict-input.mjs';

export const CODEOWNERS_PATHS = Object.freeze(['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS']);
const MAX_BYTES = 3 * 1024 * 1024;

export function asciiLower(value) {
  return value.replace(/[A-Z]/g, char => char.toLowerCase());
}

export function isValidGithubLogin(value) {
  return typeof value === 'string' && /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?$/.test(value)
    && !value.includes('--') && !value.includes('__');
}

export function isValidRequestedReviewerLogin(value) {
  return isValidGithubLogin(value) || (typeof value === 'string'
    && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\[bot\]$/.test(value) && !value.includes('--'));
}

// Each bit marks a reachable input offset. Advance in reverse for a single
// item, forward for a wildcard so it can consume any number without recursion.
function matchSequence(tokens, input, wildcard, accepts, prefix = false) {
  const reachable = new Uint8Array(input.length + 1);
  reachable[0] = 1;
  for (const [index, token] of tokens.entries()) {
    if (token === wildcard) {
      // A trailing /** must consume at least one segment. A **/ may skip all.
      if (token === '**' && index === tokens.length - 1) {
        const first = reachable.indexOf(1);
        return first !== -1 && (prefix || first < input.length);
      }
      for (let i = 1; i <= input.length; i++) reachable[i] |= reachable[i - 1];
    } else {
      for (let i = input.length; i > 0; i--) {
        reachable[i] = reachable[i - 1] && accepts(token, input[i - 1]);
      }
      reachable[0] = 0;
    }
  }
  return prefix ? reachable.includes(1, 1) : Boolean(reachable[input.length]);
}

const matchChar = (token, char) => token === '?' || token === char;

function matchSegment(pattern, segment) {
  if (pattern === '*') return true;
  if (typeof pattern === 'string') return pattern === segment;
  return matchSequence(pattern, [...segment], '*', matchChar);
}

function pathSegments(path) {
  if (typeof path !== 'string' || !path || path.includes('\0')) return [];
  const segments = path.split('/');
  return segments.some(part => !part || part === '.' || part === '..') ? [] : segments;
}

function compilePattern(pattern) {
  const dirOnly = pattern.endsWith('/');
  const stripped = dirOnly ? pattern.slice(0, -1) : pattern;
  const anchored = stripped.includes('/');
  const parts = stripped.replace(/^\//, '').split('/').map(part => {
    if (part === '*' || part === '**' || !/[?*]/.test(part)) return part;
    return [...part.replace(/\*+/g, '*')];
  });
  const last = parts.at(-1);
  const literal = typeof last === 'string' && last !== '*' && last !== '**';
  function matchesFile(segments) {
    if (anchored) return matchSequence(parts, segments, '**', matchSegment);
    return last === '**' || matchSegment(last, segments.at(-1));
  }
  function matchesAncestor(segments) {
    if (segments.length < 2) return false;
    const parents = segments.slice(0, -1);
    if (anchored) return matchSequence(parts, parents, '**', matchSegment, true);
    return last === '**' || parents.some(part => matchSegment(last, part));
  }
  function match(path) {
    const segments = pathSegments(path);
    if (!segments.length) return false;
    if (dirOnly) return matchesAncestor(segments);
    if (literal && !anchored) return segments.some(part => matchSegment(last, part));
    return matchesFile(segments) || (literal && matchesAncestor(segments));
  }
  // A partial wildcard in a filename may also name a directory. Only the
  // base-commit gate needs to withhold exemptions in that ambiguous case.
  function matchesDirPrefix(path) {
    const segments = pathSegments(path);
    return matchesAncestor(segments) && !matchesFile(segments);
  }
  return !dirOnly && Array.isArray(last) ? { match, matchesDirPrefix } : { match };
}

const unsupportedSpace = /[^\S \t]|\u200b/u;

function splitRule(line) {
  let pattern = '';
  let i = 0;
  while (i < line.length && line[i] !== ' ' && line[i] !== '\t') {
    if (line[i] === '\\') {
      i++;
      if (line[i] !== ' ' && line[i] !== '\\') return null;
    }
    pattern += line[i++];
  }
  if (!pattern || pattern === '/' || pattern.includes('//') || pattern.startsWith('!')
    || /[\[\]{}]/.test(pattern) || unsupportedSpace.test(pattern)) return null;
  const rest = line.slice(i).split(/[ \t]#/, 1)[0];
  const owners = unsupportedSpace.test(rest) ? null : individualOwners(rest.match(/[^ \t]+/g) ?? []);
  return { pattern, owners };
}

// Check each domain label independently to bound backtracking on malformed input.
function isEmail(token) {
  const [local, domain, extra] = token.split('@', 3);
  if (!local || !domain || extra !== undefined || !/^[A-Za-z0-9._%+-]+$/.test(local)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

function individualOwners(tokens) {
  const owners = new Set();
  for (const token of tokens) {
    if (token.startsWith('@')) {
      const [login, team, extra] = token.slice(1).split('/', 3);
      if (!isValidGithubLogin(login) || extra !== undefined) return null;
      if (team === undefined) owners.add(asciiLower(login));
      else if (!/^[A-Za-z0-9_-]{1,100}$/.test(team)) return null;
    } else if (!isEmail(token)) return null;
  }
  return [...owners];
}

export function parseCodeowners(text) {
  if (text.includes('\uFEFF')) return { rules: [], error: 'UTF-8 BOM is not supported in CODEOWNERS' };
  if (/\r(?!\n)/.test(text)) return { rules: [], error: 'bare CR line ending is not supported in CODEOWNERS' };
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u2028\u2029]/.test(text)) {
    return { rules: [], error: 'unsupported control or line separator character in CODEOWNERS' };
  }
  const rules = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.replace(/^[ \t]+/, '');
    if (!line || line.startsWith('#')) continue;
    const rule = splitRule(line);
    if (!rule) return { rules: [], error: `invalid or unsupported pattern at line ${index + 1}` };
    const { owners } = rule;
    if (!owners) return { rules: [], error: `invalid owner token at line ${index + 1}` };
    // Empty, team-only and email-only rules still supersede earlier matches.
    rules.push({ ...compilePattern(rule.pattern), owners });
  }
  return { rules, error: null };
}

function collectOwners(rules, paths, checkAmbiguity) {
  const owners = new Set();
  for (const path of paths) {
    // A definite match supersedes every earlier rule, including ambiguous ones.
    for (let i = rules.length - 1; i >= 0; i--) {
      const rule = rules[i];
      if (rule.match(path)) {
        for (const login of rule.owners) owners.add(login);
        break;
      }
      if (checkAmbiguity && rule.matchesDirPrefix?.(path)) return null;
    }
  }
  return owners;
}

export function matchCodeowners(rules, paths) {
  return collectOwners(rules, paths, false);
}

function gitBytes(repo, ...args) {
  try {
    const result = runGit(repo, ...args);
    return result.status === 0 && !result.signal ? result.stdout : null;
  } catch {
    return null;
  }
}

const absent = (path, error) => ({ found: false, path, content: null, error });

export function readBaseCodeowners(repo, base) {
  if (typeof base !== 'string' || !base || base.startsWith('-') || /[\s\0]/.test(base)) {
    return absent(null, 'invalid base ref');
  }
  const tree = gitBytes(repo, 'ls-tree', '-l', '-z', base, '--', ...CODEOWNERS_PATHS);
  if (!tree) return absent(null, 'failed to inspect base CODEOWNERS');
  const entries = new Map();
  for (const entry of tree.toString().split('\0')) {
    if (!entry) continue;
    const [metadata, path] = entry.split('\t');
    entries.set(path, metadata.trim().split(/ +/));
  }
  for (const path of CODEOWNERS_PATHS) {
    if (!entries.has(path)) continue;
    const [mode, type, oid, sizeRaw] = entries.get(path);
    if ((mode !== '100644' && mode !== '100755') || type !== 'blob') {
      return absent(path, `non-regular CODEOWNERS entry at ${path}`);
    }
    const size = Number(sizeRaw);
    if (!Number.isSafeInteger(size) || size < 0 || size > MAX_BYTES) {
      return absent(path, `${path} exceeds 3 MiB limit`);
    }
    const bytes = gitBytes(repo, 'cat-file', 'blob', oid);
    if (!bytes) return absent(path, `failed to read base ${path}`);
    if (bytes.length > MAX_BYTES) return absent(path, `${path} exceeds 3 MiB limit`);
    if (bytes.includes(0)) return absent(path, `binary or NUL-containing ${path}`);
    const content = decodeUtf8(bytes);
    if (content === null) return absent(path, `invalid UTF-8 or BOM in ${path}`);
    return { found: true, path, content, error: null };
  }
  return absent(null, null);
}

export function baseCodeownersForPaths(repo, base, paths) {
  const { found, path, content, error } = readBaseCodeowners(repo, base);
  if (!found) return { codeownersFile: path, owners: new Set(), error };
  const parsed = parseCodeowners(content);
  if (parsed.error) return { codeownersFile: path, owners: new Set(), error: parsed.error };
  const owners = collectOwners(parsed.rules, paths, true);
  if (!owners) {
    return { codeownersFile: path, owners: new Set(), error: 'ambiguous wildcard directory match in CODEOWNERS' };
  }
  return { codeownersFile: path, owners, error: null };
}
