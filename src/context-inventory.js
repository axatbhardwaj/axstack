import {
  closeSync, constants, fstatSync, openSync, readdirSync,
} from 'node:fs';
import { PROFILE, requireSafe } from './context-files.js';

const sourceDirectories = [
  PROFILE, `${PROFILE}/modules`, `${PROFILE}/hosts`,
];

function requireRelativePath(path) {
  requireSafe(
    typeof path === 'string' && !/[^a-zA-Z0-9._/-]/.test(path) &&
    path.split('/').every(part =>
      part && part !== '.' && part !== '..'),
  );
}

function observe(path, read) {
  try {
    return read();
  } catch {
    throw new Error(`Cannot safely observe ${path || 'HOME'}`);
  }
}

function listNames(files, path, stat) {
  const fd = openSync(`${files.home}/${path}`,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const before = fstatSync(fd, { bigint: true });
    requireSafe(
      before.dev === BigInt(stat.dev) &&
      before.ino === BigInt(stat.ino) &&
      before.uid === BigInt(stat.uid) &&
      before.gid === BigInt(stat.gid) &&
      before.mode === BigInt(stat.mode),
    );
    const decoder = new TextDecoder('utf-8', {
      fatal: true, ignoreBOM: true,
    });
    // List via the descriptor, because the pathname can be exchanged.
    const entries = readdirSync(`/proc/self/fd/${fd}`, {
      encoding: 'buffer',
    });
    const names = entries.map(name => decoder.decode(name)).sort();
    files.inspect(path);
    const after = fstatSync(fd, { bigint: true });
    requireSafe(before.ctimeNs === after.ctimeNs &&
      before.mtimeNs === after.mtimeNs);
    return names;
  } finally {
    closeSync(fd);
  }
}

function readDirectory(files, path, list) {
  const stat = files.inspect(path);
  if (!stat) return null;
  requireSafe(stat.isDirectory());
  return {
    image: { mode: stat.mode & 0o777, gid: stat.gid },
    names: list ? listNames(files, path, stat) : null,
  };
}

/**
 * Observe relative paths and fixed source listings during sync.
 * An empty directory path represents HOME.
 * @param {ReturnType<
 *   typeof import('./context-files.js').contextFiles
 * >} files
 * @param {string[]} paths
 * @param {string[]} dirs
 * @param {boolean} sync
 */
export function observeInventory(files, paths, dirs, sync) {
  const fileImages = new Map(paths.map(path => {
    requireRelativePath(path);
    return [path, observe(path, () => files.read(path))];
  }));
  const requested = new Set(dirs);
  const sources = sync ? sourceDirectories : [];
  /** @type {Map<string, {mode: number, gid: number} | null>} */
  const dirImages = new Map();
  /** @type {Map<string, string[]>} */
  const listings = new Map();
  for (const path of new Set([...requested, ...sources])) {
    if (path !== '') requireRelativePath(path);
    const directory = observe(path, () =>
      readDirectory(files, path, sources.includes(path)));
    if (requested.has(path)) {
      dirImages.set(path, directory?.image ?? null);
    }
    if (directory?.names) listings.set(path, directory.names);
  }
  return { files: fileImages, dirs: dirImages, listings };
}
