import { FILES, PROFILE, STATE, requireSafe } from './context-files.js';
import { ROLE_DIRS, SOURCE_DIRS, isSourcePath } from './context-layout.js';
import { MANIFEST } from './context-state.js';
import { hashContent } from './manifest.js';
import { normalize } from './posixpath.js';

export const SOURCE_STATE = `${STATE}/source.json`;

const roleDirectories = ROLE_DIRS.map((path) => `${PROFILE}/${path}`);
const destinations = [...FILES.map(([path]) => path), MANIFEST];
const sourceFiles = [
  `${PROFILE}/core.md`, `${PROFILE}/legacy.md`, SOURCE_STATE,
];
const parentOf = path => path.substring(0, path.lastIndexOf('/'));
const aliasDirs = FILES.flatMap(([, alias]) =>
  alias ? [parentOf(alias)] : [],
);
const kinds = ['install', 'uninstall', 'restore', 'sync'];
const txIdPattern = new RegExp(
  '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-' +
  '[0-9a-f]{12}$',
);
const hashPattern = /^[0-9a-f]{64}$/;

// The empty relative name denotes HOME. The writer checks its lock and
// backups separately, so only data paths contribute ancestors here.
export function journalDirectories(kind) {
  requireSafe(kinds.includes(kind));
  const roots = [...destinations.map(parentOf), ...aliasDirs];
  if (kind === 'sync') roots.push(...SOURCE_DIRS);
  const dirs = new Set(['']);
  for (let path of roots) {
    while (path && !dirs.has(path)) {
      dirs.add(path);
      path = parentOf(path);
    }
  }
  return [...dirs].sort();
}

function hasFields(value, keys) {
  return value !== null && typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key));
}

function validateRows(rows, pathAllowed, validateImage) {
  requireSafe(Array.isArray(rows));
  const byPath = new Map();
  for (const row of rows) {
    requireSafe(hasFields(row, ['path', 'before', 'after']));
    requireSafe(typeof row.path === 'string' && pathAllowed(row.path) &&
      !byPath.has(row.path));
    for (const image of [row.before, row.after]) {
      if (image !== null) validateImage(image, row.path);
    }
    byPath.set(row.path, row);
  }
  return byPath;
}

function safeText(value) {
  return typeof value === 'string' && value.isWellFormed() &&
    !value.includes('\0');
}

function validateMetadata(image, requiredMode) {
  const { mode, gid } = image;
  requireSafe(Number.isInteger(mode) && mode >= 0 && mode <= 0o777 &&
    !(mode & 0o022) &&
    (requiredMode === undefined || mode === requiredMode) &&
    Number.isInteger(gid) && gid >= 0 && gid < 0xffffffff);
}

function validateJournal(journal, stored) {
  requireSafe(hasFields(journal, ['txId', 'kind', 'entries', 'dirs']));
  const { txId, kind, entries, dirs } = journal;
  requireSafe(typeof txId === 'string' && txIdPattern.test(txId) &&
    kinds.includes(kind));
  const sync = kind === 'sync';
  const required = sync ?
    [...destinations, ...sourceFiles] : destinations;
  const field = stored ? 'hash' : 'text';
  const files = validateRows(
    entries,
    (path) =>
      required.includes(path) ||
      (sync && path.startsWith(`${PROFILE}/`) && isSourcePath(path.slice(PROFILE.length + 1))),
    (image, path) => {
      requireSafe(hasFields(image, [field, 'mode', 'gid']));
      const stateFile = path.startsWith(`${STATE}/`);
      validateMetadata(image, stateFile ? 0o600 : undefined);
      requireSafe(stored ? typeof image.hash === 'string' &&
        hashPattern.test(image.hash) : safeText(image.text));
    },
  );
  requireSafe(required.every(path => files.has(path)));

  const dirPaths = journalDirectories(kind);
  const directories = validateRows(
    dirs,
    path => dirPaths.includes(path),
    (image, path) => {
      requireSafe(hasFields(image, ['mode', 'gid']));
      validateMetadata(image, path === STATE ? 0o700 : undefined);
    },
  );
  // Older on-disk sync journals predate both role directories.
  const legacySync = stored && sync && !roleDirectories.some((path) => directories.has(path));
  requireSafe(dirPaths.every((path) => directories.has(path) || (legacySync && roleDirectories.includes(path))));
  const root = directories.get('');
  requireSafe(root.before !== null && root.after !== null);
  for (const path of ['', ...aliasDirs]) {
    const { before, after } = directories.get(path);
    requireSafe(
      before?.mode === after?.mode && before?.gid === after?.gid,
    );
  }
  for (const { path, before, after } of [...dirs, ...entries]) {
    if (path === '') continue;
    const parent = directories.get(parentOf(path));
    requireSafe(parent && (before === null || parent.before !== null) &&
      (after === null || parent.after !== null));
  }
}

function serialize(home, { txId, kind, entries, dirs }) {
  requireSafe(safeText(home) && home.startsWith('/') &&
    !home.endsWith('/') && normalize(home) === home);
  const data = {
    version: 1, home: hashContent(home), txId, kind, entries, dirs,
  };
  return JSON.stringify({ ...data, checksum: hashContent(data) });
}

function mapEntries(entries, image) {
  return entries.map(({ path, before, after }) => ({
    path, before: before === null ? null : image(before),
    after: after === null ? null : image(after),
  }));
}

// The writer makes the referenced blobs durable before publishing this.
export function encodeJournal(home, journal) {
  validateJournal(journal, false);
  const entries = mapEntries(journal.entries, ({ text, mode, gid }) =>
    ({ hash: hashContent(text), mode, gid }),
  );
  return serialize(home, { ...journal, entries });
}

function freezeRows(rows) {
  for (const row of rows) {
    Object.freeze(row.before);
    Object.freeze(row.after);
    Object.freeze(row);
  }
  return Object.freeze(rows);
}

// readBackup receives a validated hash and safely reads the UTF-8 text
// from backups/<hash>. Validate the structure before reading any blob.
export function decodeJournal(home, raw, readBackup) {
  requireSafe(typeof raw === 'string');
  const { txId, kind, entries, dirs } = JSON.parse(raw);
  const journal = { txId, kind, entries, dirs };
  validateJournal(journal, true);
  requireSafe(serialize(home, journal) === raw);

  const backups = new Map();
  const unpack = ({ hash, mode, gid }) => {
    if (!backups.has(hash)) {
      const text = readBackup(hash);
      requireSafe(safeText(text) && hashContent(text) === hash);
      backups.set(hash, text);
    }
    return { text: backups.get(hash), mode, gid };
  };
  return Object.freeze({
    txId, kind,
    entries: freezeRows(mapEntries(entries, unpack)),
    dirs: freezeRows(dirs),
  });
}
