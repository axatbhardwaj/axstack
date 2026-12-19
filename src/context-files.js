import {
  closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync,
  lstatSync, mkdirSync, openSync, readFileSync, readlinkSync, realpathSync,
  renameSync, unlinkSync, writeFileSync,
} from 'node:fs';

export const STATE = '.local/state/axstack/context';
export const PROFILE = '.config/axstack/context';
export const GEMINI = '.gemini/GEMINI.md';
export const FILES = [
  ['.claude/CLAUDE.md', '.claude-alt/CLAUDE.md'],
  ['.codex/AGENTS.md', '.codex-alt/AGENTS.md'],
  ['.config/opencode/AGENTS.md'],
  [GEMINI],
];

export const TX_ID_SOURCE = '[0-9a-f]{32}';
const TX_ID = new RegExp(`^${TX_ID_SOURCE}$`);

export const newTxId = () => Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
export const validTxId = value => typeof value === 'string' && TX_ID.test(value);

export function stagePath(path, txId) {
  const slash = path.lastIndexOf('/');
  return `${path.slice(0, slash + 1)}.${path.slice(slash + 1)}.axstack-tmp-${txId}`;
}

export function requireSafe(condition) {
  if (!condition) throw new Error('unsafe context input');
}

const identity = stat => stat && [
  stat.dev, stat.ino, stat.uid, stat.gid, stat.mode,
  stat.isDirectory() ? null : stat.ctimeMs,
].join(':');

// Remember each component, including absent files, across preflight and commit.
export function contextFiles(home) {
  requireSafe(!home?.split('/').some(part => part === '.codex-alt' || part === '.claude-alt'));
  const identities = new Map();
  function inspect(path, refresh = false) {
    requireSafe(home?.startsWith('/') && home !== '/' && realpathSync(home) === home);
    let current = '';
    for (const part of ['', ...path.split('/').filter(Boolean)]) {
      current = current ? `${current}/${part}` : part;
      const stat = lstatSync(current ? `${home}/${current}` : home, { throwIfNoEntry: false });
      if (identities.has(current) && !(refresh && current === path)) {
        requireSafe(identities.get(current) === identity(stat));
      }
      identities.set(current, identity(stat));
      if (!stat) return null;
      requireSafe(stat.uid === process.geteuid());
      if (!stat.isSymbolicLink()) requireSafe(!(stat.mode & 0o022));
      if (!current || current !== path) requireSafe(stat.isDirectory());
      if (current === STATE || current.startsWith(`${STATE}/`)) {
        requireSafe((stat.mode & 0o7777) === (stat.isDirectory() ? 0o700 : 0o600));
      }
      if (current === path) return stat;
    }
  }

  function read(path) {
    const stat = inspect(path);
    if (!stat) return null;
    requireSafe(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o7000));
    const fd = openSync(`${home}/${path}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      requireSafe(identity(fstatSync(fd)) === identity(stat));
      const text = new TextDecoder('utf-8', {
        fatal: true, ignoreBOM: true,
      }).decode(readFileSync(fd));
      requireSafe(!text.includes('\0') && identity(fstatSync(fd)) === identity(stat));
      return { text, mode: stat.mode & 0o777, gid: stat.gid };
    } finally {
      closeSync(fd);
    }
  }

  function targets([path, alias], exists) {
    if (!alias) return [path];
    const stat = inspect(alias);
    if (!stat) return [path];
    requireSafe(exists && stat.isSymbolicLink());
    const link = readlinkSync(`${home}/${alias}`);
    requireSafe(link === `${home}/${path}` || link === `../${path}`);
    return [path, alias];
  }

  function directory(path, exclusive = false) {
    const parent = path.slice(0, path.lastIndexOf('/'));
    if (path.includes('/')) directory(parent);
    const stat = inspect(path);
    if (!stat) {
      mkdirSync(`${home}/${path}`, { mode: 0o700 });
      requireSafe(inspect(path, true).isDirectory());
    } else requireSafe(!exclusive && stat.isDirectory());
  }

  function replace(path, output, verify, txId = newTxId()) {
    const parent = path.slice(0, path.lastIndexOf('/'));
    const stat = inspect(parent);
    requireSafe(stat?.isDirectory());
    const fd = openSync(`${home}/${parent}`, constants.O_DIRECTORY | constants.O_NOFOLLOW);
    try {
      requireSafe(identity(fstatSync(fd)) === identity(stat));
      const dir = process.platform === 'linux' ? `/proc/self/fd/${fd}` : `${home}/${parent}`;
      const base = path.slice(parent.length + 1);
      const dest = `${dir}/${base}`;
      if (!output) {
        verify();
        unlinkSync(dest);
        return;
      }
      const tmp = `${dir}/.${base}.axstack-tmp-${txId}`;
      const handle = openSync(tmp, 'wx', 0o600);
      try {
        writeFileSync(handle, output.text);
        if (output.gid !== undefined && fstatSync(handle).gid !== output.gid) {
          fchownSync(handle, process.geteuid(), output.gid);
        }
        fchmodSync(handle, output.mode);
        fsyncSync(handle);
        verify();
        requireSafe(identity(fstatSync(handle)) === identity(lstatSync(tmp)));
        renameSync(tmp, dest);
      } catch (error) {
        if (identity(lstatSync(tmp, { throwIfNoEntry: false })) === identity(fstatSync(handle))) {
          unlinkSync(tmp);
        }
        throw error;
      } finally {
        closeSync(handle);
      }
    } finally {
      closeSync(fd);
    }
  }
  inspect('');
  return { inspect, read, targets, directory, replace, home };
}
