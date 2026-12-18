import { closeSync, constants, fstatSync, openSync, readFileSync, readdirSync } from 'node:fs';
import { hashContent } from './manifest.js';
import { FILES, PROFILE, STATE, requireSafe, validTxId } from './context-files.js';
import { splitContext } from './context-block.js';

export const MANIFEST = `${STATE}/manifest.json`;
export const SOURCE = `${STATE}/source.json`;
export const LOCK = `${STATE}/writer`;
export const PENDING = `${LOCK}/pending.json`;
export const OWNER = `${LOCK}/owner.json`;
export const BACKUPS = `${STATE}/backups`;
export const SOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,62}\.md$/;

const REPO_NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;
const JOURNAL_KINDS = ['sync', 'install', 'uninstall', 'restore'];
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validMode = (mode, privateOnly = false) => Number.isInteger(mode) && mode >= 0 && mode <= 0o777 &&
  !(mode & 0o022) && (!privateOnly || mode === 0o600);
const validDirMode = mode => Number.isInteger(mode) && mode >= 0 && mode <= 0o7777 && !(mode & 0o022);
const validGid = gid => Number.isSafeInteger(gid) && gid >= 0;

export const isCommitSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);

export function isSourcePath(rel) {
  if (rel === 'core.md' || rel === 'legacy.md') return true;
  if (rel.startsWith('modules/')) return SOURCE_NAME.test(rel.slice('modules/'.length));
  if (rel.startsWith('hosts/')) return SOURCE_NAME.test(rel.slice('hosts/'.length));
  return false;
}

export function listDirSafe(files, dir) {
  const stat = files.inspect(dir);
  requireSafe(stat?.isDirectory());
  const full = `${files.home}/${dir}`;
  const fd = openSync(full, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    requireSafe(opened.dev === stat.dev && opened.ino === stat.ino);
    const target = process.platform === 'linux' ? `/proc/self/fd/${fd}` : full;
    const names = readdirSync(target).sort();
    files.inspect(dir);
    return names;
  } finally {
    closeSync(fd);
  }
}

export function snapshot(file, separator) {
  if (!file) return null;
  const { text, mode, gid } = file;
  const hash = hashContent(text);
  return { hash, mode, gid, separator };
}

export function imageOf(file) {
  return file ? { hash: hashContent(file.text), mode: file.mode, gid: file.gid } : null;
}

export function dirImageOf(stat) {
  return stat ? { mode: stat.mode & 0o7777, gid: stat.gid } : null;
}

export function sameFile(a, b) {
  if (!a && !b) return true;
  return Boolean(a && b && a.text === b.text && a.mode === b.mode && a.gid === b.gid);
}

export function sameDir(stat, expected) {
  if (!expected) return !stat;
  return Boolean(stat?.isDirectory() && (stat.mode & 0o7777) === expected.mode && stat.gid === expected.gid);
}

function unpack(files, record) {
  if (record === null) return { file: null, owner: null };
  const { hash, mode, gid, separator } = record;
  requireSafe(digest(hash) && validMode(mode) && validGid(gid));
  const { text } = files.read(`${BACKUPS}/${hash}`);
  const file = { text, mode, gid };
  requireSafe(JSON.stringify(snapshot(file, separator)) === JSON.stringify(record));
  const parts = splitContext(text, separator);
  requireSafe(parts ? separator !== null : separator === null);
  return { file, owner: parts && { separator, block: parts.block } };
}

function unpackImage(files, image, kind) {
  if (image === null) return null;
  requireSafe(image && typeof image === 'object' && Object.keys(image).length === 3);
  const { hash, mode, gid } = image;
  const privateOnly = kind === 'manifest' || kind === 'source-state';
  requireSafe(digest(hash) && validMode(mode, privateOnly) && validGid(gid));
  const stored = files.read(`${BACKUPS}/${hash}`);
  requireSafe(stored && hashContent(stored.text) === hash);
  return { text: stored.text, mode, gid };
}

export function encode(home, entries, restored) {
  const data = { version: 1, home: hashContent(home), restored, entries };
  return JSON.stringify({ ...data, checksum: hashContent(data) });
}

export function loadState(files) {
  for (const dir of [STATE, BACKUPS]) {
    const stat = files.inspect(dir);
    requireSafe(!stat || stat.isDirectory());
  }
  const raw = files.read(MANIFEST)?.text ?? null;
  if (raw === null) return { raw, entries: [], rows: [] };
  const { entries, restored } = JSON.parse(raw);
  requireSafe(typeof restored === 'boolean' && Array.isArray(entries) &&
    entries.length === FILES.length && encode(files.home, entries, restored) === raw);
  const rows = FILES.map(([path], index) => {
    const entry = entries[index];
    requireSafe(entry.path === path && Object.keys(entry).length === 3);
    const before = unpack(files, entry.before);
    const after = unpack(files, entry.after);
    return { current: restored ? before : after, previous: before };
  });
  return { raw, entries, rows };
}

const validRepoMeta = repo => Boolean(repo && typeof repo === 'object' && Object.keys(repo).length === 3 &&
  Number.isSafeInteger(repo.id) && repo.id > 0 && Number.isSafeInteger(repo.ownerId) && repo.ownerId > 0 &&
  typeof repo.fullName === 'string' && REPO_NAME.test(repo.fullName));

export function encodeSource(home, { repo, commit, previousCommit, files }) {
  const sorted = Object.fromEntries(Object.keys(files).sort().map(key => [key, files[key]]));
  const data = { version: 1, home: hashContent(home), repo, commit, previousCommit, files: sorted };
  return JSON.stringify({ ...data, checksum: hashContent(data) });
}

export function loadSource(files) {
  const raw = files.read(SOURCE)?.text ?? null;
  if (raw === null) return { raw: null, data: null };
  const { repo, commit, previousCommit, files: tracked } = JSON.parse(raw);
  requireSafe(validRepoMeta(repo) && isCommitSha(commit) &&
    (previousCommit === null || isCommitSha(previousCommit)) &&
    tracked && typeof tracked === 'object' && !Array.isArray(tracked));
  const keys = Object.keys(tracked);
  requireSafe(keys.includes('core.md') &&
    keys.every(key => isSourcePath(key) && digest(tracked[key])) &&
    encodeSource(files.home, { repo, commit, previousCommit, files: tracked }) === raw);
  return { raw, data: { repo, commit, previousCommit, files: tracked } };
}

const validJournalDir = dir => typeof dir === 'string' && dir.length > 0 && !dir.startsWith('/') &&
  !dir.endsWith('/') && dir !== STATE && !dir.startsWith(`${STATE}/`) &&
  !dir.split('/').some(p => !p || p === '.' || p === '..' || p === '.codex-alt' || p === '.claude-alt');

const validDirImage = image => image === null || Boolean(
  image && typeof image === 'object' && Object.keys(image).length === 2 &&
  validDirMode(image.mode) && validGid(image.gid));

export function permittedJournalDirs(entries, kind = null) {
  const allowed = new Set();
  const addAncestors = rel => {
    let current = '';
    for (const part of rel.split('/').slice(0, -1)) {
      current = current ? `${current}/${part}` : part;
      if (current === STATE || current.startsWith(`${STATE}/`)) continue;
      allowed.add(current);
    }
  };
  for (const entry of entries) {
    if (entry.kind === 'manifest' || entry.kind === 'source-state') continue;
    addAncestors(entry.path);
  }
  if (kind === 'sync') {
    for (const dir of [`${PROFILE}/hosts`, `${PROFILE}/modules`]) {
      addAncestors(dir);
      allowed.add(dir);
    }
  }
  return allowed;
}

function validEntryPath(kind, path) {
  if (kind === 'source') return path.startsWith(`${PROFILE}/`) && isSourcePath(path.slice(PROFILE.length + 1));
  if (kind === 'output') return FILES.some(([primary]) => primary === path);
  return (kind === 'manifest' && path === MANIFEST) || (kind === 'source-state' && path === SOURCE);
}

export function encodeJournal(home, { txId, kind, dirs, entries }) {
  const data = { version: 2, home: hashContent(home), txId, kind, dirs, entries };
  return JSON.stringify({ ...data, checksum: hashContent(data) });
}

export function loadJournal(files) {
  const raw = files.read(PENDING)?.text ?? null;
  if (raw === null) return null;
  const { txId, kind, dirs, entries } = JSON.parse(raw);
  requireSafe(validTxId(txId) && JOURNAL_KINDS.includes(kind) &&
    Array.isArray(dirs) && Array.isArray(entries) && entries.length > 0 &&
    encodeJournal(files.home, { txId, kind, dirs, entries }) === raw);
  const seen = new Set();
  const unpacked = entries.map(entry => {
    requireSafe(entry && typeof entry === 'object' && Object.keys(entry).length === 4 &&
      validEntryPath(entry.kind, entry.path) && !seen.has(entry.path));
    seen.add(entry.path);
    return {
      path: entry.path, kind: entry.kind,
      before: unpackImage(files, entry.before, entry.kind),
      after: unpackImage(files, entry.after, entry.kind),
    };
  });
  const allowedDirs = permittedJournalDirs(unpacked, kind);
  const seenDirs = new Set();
  const unpackedDirs = dirs.map(dir => {
    requireSafe(dir && typeof dir === 'object' && Object.keys(dir).length === 3 &&
      validJournalDir(dir.path) && allowedDirs.has(dir.path) && !seenDirs.has(dir.path) &&
      validDirImage(dir.before) && validDirImage(dir.after) &&
      (dir.before === null) !== (dir.after === null));
    seenDirs.add(dir.path);
    return { path: dir.path, before: dir.before, after: dir.after };
  });
  return { raw, txId, kind, dirs: unpackedDirs, entries: unpacked };
}

function readProcStat(pid) {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const end = stat.lastIndexOf(')');
    if (end < 0) return null;
    const fields = stat.slice(end + 2).split(' ');
    const startTime = /^[0-9]+$/.test(fields[19] ?? '') ? fields[19] : null;
    return { zombie: fields[0] === 'Z', startTime };
  } catch {
    return null;
  }
}

export const currentOwner = (txId = null) => ({
  pid: process.pid, startTime: readProcStat(process.pid)?.startTime ?? null,
  ...(txId === null ? {} : { txId }),
});

export function loadOwner(files, path = OWNER) {
  const raw = files.read(path)?.text ?? null;
  if (raw === null) return null;
  const owner = JSON.parse(raw);
  const keys = owner && typeof owner === 'object' ? Object.keys(owner) : [];
  const hasTx = keys.includes('txId');
  requireSafe((keys.length === 2 || (keys.length === 3 && hasTx && validTxId(owner.txId))) &&
    Number.isSafeInteger(owner.pid) && owner.pid > 0 &&
    (owner.startTime === null || (typeof owner.startTime === 'string' && /^[0-9]+$/.test(owner.startTime))));
  return { pid: owner.pid, startTime: owner.startTime, txId: owner.txId ?? null };
}

export function ownerAlive(owner) {
  try {
    process.kill(owner.pid, 0);
  } catch (error) {
    return error?.code !== 'ESRCH';
  }
  const proc = readProcStat(owner.pid);
  if (proc?.zombie) return false;
  if (owner.startTime !== null && proc?.startTime !== null && proc.startTime !== owner.startTime) return false;
  return true;
}

export function backup(files, file, verify, txId) {
  if (!file) return;
  const path = `${BACKUPS}/${hashContent(file.text)}`;
  if (!files.read(path)) {
    files.replace(path, { text: file.text, mode: 0o600 }, () => {
      verify();
      requireSafe(!files.inspect(path));
    }, txId);
    files.inspect(path, true);
  }
  requireSafe(files.read(path).text === file.text);
}
