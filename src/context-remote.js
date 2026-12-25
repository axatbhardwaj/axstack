import { isSourceDirectory, isSourceFile } from './context-layout.js';
import { parseContextProfile } from './context-profile.js';
import { boundRepo, defaultRun, verifyBound } from './repo-binding.js';

/** @typedef {{id: number, ownerId: number, fullName: string}} Binding */
/** @typedef {{record: Binding, revision: string, tree: string}} Resolved */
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

function readBound({ home, run, record }, suffix) {
  requireBinding(home, record);
  const verified = verifyBound(args => {
    const reply = run(args);
    return reply.code === 0 && !reply.spawnError ? { ...reply, stdout: utf8.decode(reply.bytes) } : reply;
  }, record);
  if (!verified.repo) throw new Error(verified.hold);
  // The approval can change while gh is checking the repository identity.
  requireBinding(home, record);
  let reply;
  try {
    reply = run(['gh', 'api', `repos/${verified.repo}/${suffix}`]);
  } catch {
    throw new Error(`context ${suffix} read failed`);
  }
  if (reply.code !== 0 || reply.spawnError) throw new Error(`context ${suffix} read failed`);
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
 * @returns {Resolved | {hold: string}}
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
    return { hold: error.message };
  }
}

function gitObjectId(type, bytes) {
  return new Bun.CryptoHasher('sha1')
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

/** @returns {Entry[]} */
function readTree(connection, sha, directory) {
  const result = readBound(connection, `git/trees/${sha}`);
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

function readBlob(connection, entry, path) {
  const result = readBound(connection, `git/blobs/${entry.sha}`);
  if (result?.sha !== entry.sha || result.size !== entry.size || result.encoding !== 'base64' ||
      typeof result.content !== 'string') throw new Error(`invalid context blob response for ${path}`);
  const encoded = result.content.replaceAll('\n', '');
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length !== entry.size || bytes.toString('base64') !== encoded || gitObjectId('blob', bytes) !== entry.sha) {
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
 * source text and the parsed profile in memory.
 * @param {Connection & {resolved: Resolved}} options
 * @returns {{sources: Map<string, string>, profile: ReturnType<typeof parseContextProfile>} | {hold: string}}
 */
export function fetchContextProfile({ home, resolved, run = defaultRun }) {
  if (!objectId(resolved?.revision) || !objectId(resolved?.tree) || !resolved.record) {
    return { hold: 'invalid resolved context commit' };
  }
  try {
    const connection = { home, run, record: resolved.record };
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
    return { sources, profile: parseContextProfile(sources) };
  } catch (error) {
    return { hold: error.message };
  }
}
