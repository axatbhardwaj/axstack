import {
  closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync,
  readdirSync, rmdirSync,
} from 'node:fs';
import { STATE, contextFiles, requireSafe } from './context-files.js';
import { BACKUPS, LOCK } from './context-state.js';

export const PENDING = `${LOCK}/pending.json`;
const uuid = '[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}';
const marker = new RegExp(`^(owner|recover)-([1-9][0-9]{0,9})-(${uuid})$`);
const rescueAge = 60_000;
export const parentOf = path => path.substring(0, path.lastIndexOf('/'));
export const nameOf = path => path.slice(path.lastIndexOf('/') + 1);

export class ContextRecoveryError extends Error {
  static at(path) {
    return new ContextRecoveryError(`Cannot safely recover ${path}`);
  }
}

export function atDirectory(files, path, operation) {
  const stat = files.inspect(path);
  requireSafe(stat?.isDirectory());
  const absolute = path ? `${files.home}/${path}` : files.home;
  const fd = openSync(absolute, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const current = fstatSync(fd);
    requireSafe(['dev', 'ino', 'uid', 'gid', 'mode'].every(
      key => current[key] === stat[key],
    ));
    files.inspect(path);
    const dir = process.platform === 'linux' ? `/proc/self/fd/${fd}` : absolute;
    return operation(dir, fd);
  } finally {
    closeSync(fd);
  }
}

export function directoryNames(path) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  return readdirSync(path, { encoding: 'buffer' })
    .map(name => decoder.decode(name));
}

function alive(pid) {
  requireSafe(pid > 0 && pid <= 0x7fffffff);
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

export function internalStages(txId) {
  return [`${BACKUPS}/.axstack-${txId}-backup`, `${LOCK}/.axstack-${txId}-journal`];
}

// Marker directories publish ownership in one operation. Claimants announce
// themselves before checking for another live claimant.
export function readWriter(files) {
  const stat = files.inspect(LOCK);
  if (!stat) return null;
  const names = atDirectory(files, LOCK, directoryNames);
  const contents = contextFiles(files.home);
  const owners = [];
  const claims = [];
  const extra = [];
  for (const name of names) {
    if (name === nameOf(PENDING)) continue;
    const match = marker.exec(name);
    if (!match) {
      extra.push(`${LOCK}/${name}`);
      continue;
    }
    const path = `${LOCK}/${name}`;
    requireSafe(atDirectory(contents, path, dir => !directoryNames(dir).length));
    const [, kind, pid, txId] = match;
    (kind === 'owner' ? owners : claims).push({ path, txId, live: alive(+pid) });
  }
  requireSafe(owners.length <= 1);
  const owner = owners[0] ?? null;
  requireSafe(extra.every(path => owner && path === internalStages(owner.txId)[1]));
  let raw;
  try {
    raw = contents.read(PENDING)?.text ?? null;
    requireSafe(owner || raw === null);
  } catch {
    throw ContextRecoveryError.at(PENDING);
  }
  files.inspect(LOCK);
  return { owner, claims, extra, raw, mtimeMs: stat.mtimeMs };
}

export function recoverable(writer) {
  return !writer.owner?.live && !writer.claims.some(claim => claim.live) &&
    (writer.owner !== null || Date.now() - writer.mtimeMs > rescueAge);
}

function addMarker(files, path) {
  atDirectory(files, LOCK, (dir, fd) => {
    mkdirSync(`${dir}/${nameOf(path)}`, { mode: 0o700 });
    fsyncSync(fd);
  });
}

function removeMarker(files, path) {
  atDirectory(files, LOCK, (dir, fd) => {
    requireSafe(atDirectory(files, path, item => !directoryNames(item).length));
    rmdirSync(`${dir}/${nameOf(path)}`);
    files.inspect(path, true);
    fsyncSync(fd);
  });
}

export function beginWriter(files, txId) {
  files.directory(BACKUPS);
  files.directory(LOCK, true);
  // Persist the scaffold from the deepest directory back to HOME.
  for (let path = STATE; ; path = parentOf(path)) {
    atDirectory(files, path, (_, fd) => fsyncSync(fd));
    if (!path) break;
  }
  const owner = `${LOCK}/owner-${process.pid}-${txId}`;
  addMarker(files, owner);
  return () => {
    const writer = readWriter(files);
    requireSafe(writer?.owner?.path === owner &&
      !writer.claims.some(claim => claim.live));
    return writer;
  };
}

export function claimWriter(files, writer) {
  requireSafe(recoverable(writer));
  const path = `${LOCK}/recover-${process.pid}-${crypto.randomUUID()}`;
  addMarker(files, path);
  return {
    verify() {
      const current = readWriter(files);
      requireSafe(current && current.owner?.path === writer.owner?.path &&
        !current.owner?.live &&
        current.claims.some(claim => claim.path === path && claim.live) &&
        !current.claims.some(claim => claim.path !== path && claim.live));
      return current;
    },
    release() {
      if (files.inspect(path)) removeMarker(files, path);
    },
  };
}

export function finishWriter(files, verify) {
  const { owner, claims, extra, raw } = verify();
  requireSafe(raw === null && !extra.length);
  for (const { path, live } of claims) if (!live) removeMarker(files, path);
  if (owner) removeMarker(files, owner.path);
  for (const { path, live } of claims) if (live) removeMarker(files, path);
  atDirectory(files, STATE, (dir, fd) => {
    files.inspect(LOCK);
    rmdirSync(`${dir}/writer`);
    files.inspect(LOCK, true);
    fsyncSync(fd);
  });
}
