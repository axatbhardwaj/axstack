import { createHash } from 'node:crypto';
import { isSourceDirectory, isSourceFile } from './context-layout.js';
import { parseContextProfile } from './context-profile.js';
import { boundRepo, defaultRun, verifyBound } from './repo-binding.js';

/** @typedef {{id: number, ownerId: number, fullName: string}} Binding */
/** @typedef {{record: Binding, revision: string, tree: string}} Resolved */
/** @typedef {{hold: string, rateLimited?: boolean}} Hold */
/** @typedef {{home: string, run?: typeof defaultRun}} Connection */
/** @typedef {{path: string, sha: string, mode: string, type: string, size?: number}} Entry */

const objectId = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function currentBinding(home) {
  const result = boundRepo(home, 'context');
  if ('hold' in result) throw new Error(result.hold);
  return result.record;
}

function requireBinding(home, expected) {
  const current = currentBinding(home);
  if (current.id !== expected.id || current.ownerId !== expected.ownerId ||
      current.fullName !== expected.fullName) throw new Error('context binding changed during read');
}

class RateLimited extends Error {}

// From this second on, an ISO time no longer has the four-digit year that the run log accepts.
const YEAR_10000 = 253_402_300_800;

const holdFor = error => ({ hold: error.message, rateLimited: error instanceof RateLimited });

// Return fixed text and a time only, because gh output can hold a token or private names.
function rateLimitError(run, reply) {
  const limited = /\(HTTP 429\)/.test(reply.stderr) ||
    (/rate limit/i.test(reply.stderr) && /\(HTTP 403\)/.test(reply.stderr));
  if (!limited) return null;
  let reset = 'reset time unknown';
  try {
    // GitHub does not count this request. Secondary limits leave calls remaining and have no reset time here.
    const answer = run(['gh', 'api', 'rate_limit']);
    const { core } = JSON.parse(utf8.decode(answer.bytes)).resources;
    if (answer.code === 0 && core.remaining === 0 && Number.isSafeInteger(core.reset) &&
        core.reset > 0 && core.reset < YEAR_10000) {
      reset = `resets at ${new Date(core.reset * 1000).toISOString()}`;
    }
  } catch {}
  return new RateLimited(`GitHub API rate limit reached; ${reset}`);
}

// Holds unless the approval on this host and the live repository both match the record.
function verifyRepository({ home, run, record }) {
  requireBinding(home, record);
  let limited = null;
  const verified = verifyBound(args => {
    const reply = run(args);
    if (reply.code !== 0) limited = rateLimitError(run, reply);
    return reply.code === 0 && !reply.spawnError ? { ...reply, stdout: utf8.decode(reply.bytes) } : reply;
  }, record);
  if (!verified.repo) throw limited ?? new Error(verified.hold);
  // The approval can change while gh is checking the repository identity.
  requireBinding(home, record);
  return verified.repo;
}

/**
 * Check the live repository against its record without reading any content.
 * @param {Connection & {record: Binding}} options
 * @returns {Hold | null}
 */
export function confirmContextRepository({ home, record, run = defaultRun }) {
  try {
    verifyRepository({ home, run, record });
    return null;
  } catch (error) {
    return holdFor(error);
  }
}

function readBound(connection, suffix) {
  const repo = verifyRepository(connection);
  const { home, run, record } = connection;
  let reply;
  try {
    reply = run(['gh', 'api', `repos/${repo}/${suffix}`]);
  } catch {
    throw new Error(`context ${suffix} read failed`);
  }
  if (reply.code !== 0 || reply.spawnError) {
    throw rateLimitError(run, reply) ?? new Error(`context ${suffix} read failed`);
  }
  requireBinding(home, record);
  try {
    return JSON.parse(utf8.decode(reply.bytes));
  } catch {
    throw new Error(`context ${suffix} returned invalid JSON or UTF-8`);
  }
}

/**
 * Resolve main or an explicit full SHA. Doctor can stop here before reading any tree or blob.
 * @param {Connection & {revision?: string}} options
 * @returns {Resolved | Hold}
 */
export function resolveContextRevision({ home, revision, run = defaultRun }) {
  if (revision !== undefined && !objectId(revision)) return { hold: 'revision must be a full lowercase commit SHA' };
  try {
    const record = currentBinding(home);
    const result = readBound({ home, run, record }, `commits/${revision ?? 'main'}`);
    const sha = result?.sha;
    const tree = result?.commit?.tree?.sha;
    if (!objectId(sha) || !objectId(tree) || (revision !== undefined && sha !== revision)) {
      return { hold: 'invalid context commit response' };
    }
    return { record, revision: sha, tree };
  } catch (error) {
    return holdFor(error);
  }
}

function gitObjectId(type, bytes) {
  return createHash('sha1')
    .update(`${type} ${bytes.length}\0`)
    .update(bytes)
    .digest('hex');
}

function isDirectory(entry) {
  return entry.type === 'tree' && entry.mode === '040000';
}

function isFile(entry) {
  return entry.type === 'blob' && ['100644', '100755'].includes(entry.mode) &&
    Number.isSafeInteger(entry.size) && entry.size >= 0;
}

function allowedEntry(entry, directory) {
  if (!objectId(entry?.sha) || typeof entry.path !== 'string' || entry.path.includes('/')) return false;
  if (!isDirectory(entry)) return isSourceFile(directory, entry.path) && isFile(entry);
  return isSourceDirectory(directory ? `${directory}/${entry.path}` : entry.path);
}

/** @param {Entry[]} entries */
function treeId(entries) {
  const parts = entries.map(entry => {
    const directory = isDirectory(entry);
    return {
      sortName: entry.path + (directory ? '/' : ''),
      bytes: Buffer.concat([
        Buffer.from(`${directory ? '40000' : entry.mode} ${entry.path}\0`),
        Buffer.from(entry.sha, 'hex'),
      ]),
    };
  });
  parts.sort((left, right) => left.sortName < right.sortName ? -1 : 1);
  return gitObjectId('tree', Buffer.concat(parts.map(part => part.bytes)));
}

// Index local files by Git ID. An ID is a hash of the content, so an equal ID proves that the local bytes
// are the bytes GitHub would send, and an equal tree ID proves every name and file below it.
function localObjects(sources) {
  /** @type {Map<string, Buffer>} */
  const blobs = new Map();
  /** @type {Map<string, Entry[]>} */
  const trees = new Map();
  function addTree(files) {
    /** @type {Entry[]} */
    const entries = [];
    const directories = new Map();
    for (const [path, bytes] of files) {
      const slash = path.indexOf('/');
      if (slash < 0) {
        const sha = gitObjectId('blob', bytes);
        blobs.set(sha, bytes);
        entries.push({ path, sha, mode: '100644', type: 'blob', size: bytes.length });
      } else {
        const name = path.slice(0, slash);
        if (!directories.has(name)) directories.set(name, []);
        directories.get(name).push([path.slice(slash + 1), bytes]);
      }
    }
    for (const [path, children] of directories) {
      entries.push({ path, sha: addTree(children), mode: '040000', type: 'tree' });
    }
    const sha = treeId(entries);
    trees.set(sha, entries);
    return sha;
  }
  addTree([...sources].map(([path, text]) => [path, Buffer.from(text)]));
  return { blobs, trees };
}

/** @returns {Entry[]} */
function readTree(connection, sha, directory) {
  const held = connection.local.trees.get(sha);
  // A local tree passes the same checks below as a downloaded one.
  const result = held ? { sha, truncated: false, tree: held } : readBound(connection, `git/trees/${sha}`);
  if (result?.sha !== sha || result.truncated !== false || !Array.isArray(result.tree)) {
    throw new Error('incomplete or invalid context tree response');
  }
  const entries = result.tree;
  const seen = new Set();
  for (const entry of entries) {
    if (!allowedEntry(entry, directory) || seen.has(entry.path)) throw new Error('invalid context tree entry');
    seen.add(entry.path);
  }
  // Reconstruct the ID to detect missing entries even if the API says it did not truncate.
  if (treeId(entries) !== sha) throw new Error('context tree bytes do not match its SHA');
  if (directory === '' ? !seen.has('core.md') : entries.length === 0) {
    throw new Error('context tree needs core.md and must omit empty source directories');
  }
  return entries;
}

function downloadBlob(connection, entry, path) {
  const result = readBound(connection, `git/blobs/${entry.sha}`);
  if (result?.sha !== entry.sha || result.size !== entry.size || result.encoding !== 'base64' ||
      typeof result.content !== 'string') throw new Error(`invalid context blob response for ${path}`);
  const encoded = result.content.replaceAll('\n', '');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) throw new Error(`invalid context blob response for ${path}`);
  return bytes;
}

function readBlob(connection, entry, path) {
  const bytes = connection.local.blobs.get(entry.sha) ?? downloadBlob(connection, entry, path);
  if (bytes.length !== entry.size || gitObjectId('blob', bytes) !== entry.sha) {
    throw new Error(`context blob bytes do not match the tree for ${path}`);
  }
  let text;
  try {
    text = utf8.decode(bytes);
  } catch {
    throw new Error(`invalid UTF-8 in context source ${path}`);
  }
  if (text.includes('\0')) throw new Error(`NUL byte in context source ${path}`);
  return text;
}

/**
 * Read the pinned tree from resolveContextRevision and return all validated
 * source text and the parsed profile in memory. Only trees and files whose Git
 * ID matches nothing in `local` are downloaded. Without a download nothing has
 * checked the live repository since the commit read, so call
 * confirmContextRepository before writing.
 * @param {Connection & {resolved: Resolved, local?: Map<string, string>}} options
 * @returns {{sources: Map<string, string>, profile: ReturnType<typeof parseContextProfile>} | Hold}
 */
export function fetchContextProfile({ home, resolved, local = new Map(), run = defaultRun }) {
  if (!objectId(resolved?.revision) || !objectId(resolved?.tree) || !resolved.record) {
    return { hold: 'invalid resolved context commit' };
  }
  try {
    const connection = { home, run, record: resolved.record, local: localObjects(local) };
    /** @type {Map<string, Entry>} */
    const entries = new Map();
    // Each directory is validated against the closed layout before descent.
    function collect(sha, directory) {
      for (const entry of readTree(connection, sha, directory)) {
        const path = directory ? `${directory}/${entry.path}` : entry.path;
        if (isDirectory(entry)) collect(entry.sha, path);
        else entries.set(path, entry);
      }
    }
    collect(resolved.tree, '');
    const sources = new Map();
    for (const path of [...entries.keys()].sort()) sources.set(path, readBlob(connection, entries.get(path), path));
    // Matching local files need no download, so check the binding here too.
    requireBinding(home, resolved.record);
    return { sources, profile: parseContextProfile(sources) };
  } catch (error) {
    return holdFor(error);
  }
}
