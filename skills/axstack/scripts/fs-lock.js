// Dirfd-relative locking and atomic replacement over Linux/glibc libc.so.6 through bun:ffi.
// Every syscall is relative to an O_NOFOLLOW directory fd, so symlinked or swapped
// path components never redirect a read or write. Errors carry exit code 1 (platform)
// or 2 (hold: symlink, non-directory, non-regular, busy lock or unexpected errno).
// errno is read through bun:ffi after each failed call, but the runtime can run its own syscalls in between and
// overwrite it (observed: ENOENT/EEXIST read back as 11). Control flow therefore never branches on that value:
// a failed call is classified by entryKind(), and the FFI errno is kept only as evidence text.
import { dlopen, read } from 'bun:ffi';
import { fstatSync, lstatSync, readdirSync, readSync, statSync, writeSync } from 'node:fs';

export class FsLockError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const hold = (message) => new FsLockError(2, message);

const ARCH_FLAGS = {
  x64: { O_DIRECTORY: 0o200000, O_NOFOLLOW: 0o400000 },
  arm64: { O_DIRECTORY: 0o40000, O_NOFOLLOW: 0o100000 },
};
const ERRNO = { 2: 'ENOENT', 11: 'EWOULDBLOCK', 17: 'EEXIST', 20: 'ENOTDIR', 21: 'EISDIR', 40: 'ELOOP' };
const O_RDONLY = 0, O_WRONLY = 1, O_RDWR = 2, O_CREAT = 0o100, O_EXCL = 0o200, O_NONBLOCK = 0o4000, O_CLOEXEC = 0o2000000;
const LOCK_EX = 2, LOCK_NB = 4, AT_FDCWD = -100;

let ffi;
function libc() {
  if (ffi) return ffi;
  const arch = ARCH_FLAGS[process.arch];
  if (process.platform !== 'linux' || !arch) throw new FsLockError(1, `fs-lock needs Linux/glibc on x64 or arm64; got ${process.platform}/${process.arch}`);
  let lib;
  try {
    lib = dlopen('libc.so.6', {
      openat: { args: ['i32', 'cstring', 'i32', 'u32'], returns: 'i32' },
      mkdirat: { args: ['i32', 'cstring', 'u32'], returns: 'i32' },
      renameat: { args: ['i32', 'cstring', 'i32', 'cstring'], returns: 'i32' },
      unlinkat: { args: ['i32', 'cstring', 'i32'], returns: 'i32' },
      flock: { args: ['i32', 'i32'], returns: 'i32' },
      fsync: { args: ['i32'], returns: 'i32' },
      close: { args: ['i32'], returns: 'i32' },
      __errno_location: { args: [], returns: 'ptr' },
    });
  } catch (error) {
    throw new FsLockError(1, `cannot dlopen libc.so.6 (Linux/glibc required): ${error.message}`);
  }
  // errno is thread-local and fs-lock runs on the JS thread, so its address is resolved once.
  const errnoPtr = lib.symbols.__errno_location();
  ffi = { ...lib.symbols, errno: () => read.i32(errnoPtr, 0), DFLAGS: O_RDONLY | arch.O_DIRECTORY | arch.O_NOFOLLOW | O_CLOEXEC,
    RFLAGS: O_RDONLY | arch.O_NOFOLLOW | O_NONBLOCK | O_CLOEXEC, NOFOLLOW: arch.O_NOFOLLOW };
  return ffi;
}
const c = (text) => Buffer.from(`${text}\0`);

// Test seams (in-process only; no CLI flag): an observer of completed syscalls, and faults that replace a named
// syscall's {result, errno} or point the fd view somewhere else.
let observer = null;
export function traceSyscalls(fn) {
  const previous = observer;
  observer = fn;
  return previous;
}
let faults = {};
export function setTestFaults(next) {
  const previous = faults;
  faults = next ?? {};
  return previous;
}
const fdView = () => faults.fdView ?? '/proc/self/fd';

// Calls one syscall; returns [result, error]. A negative result is a failure whatever errno reads, and error is then
// never null ("errno 0 (unavailable)" when errno reads zero). Callers branch on the result; error is evidence text.
function sys(name, ...args) {
  const f = libc();
  const injected = faults.syscall?.(name, args);
  const result = injected ? injected.result : f[name](...args);
  const code = result >= 0 ? 0 : injected ? injected.errno : f.errno();
  const error = result >= 0 ? null : (ERRNO[code] ?? (code ? `errno ${code}` : 'errno 0 (unavailable)'));
  observer?.(name, args, result, error);
  return [result, error];
}
function must(name, what, ...args) {
  const [result, error] = sys(name, ...args);
  if (result < 0) throw hold(`${name} ${what}: ${error}`);
  return result;
}

const SEGMENT = /^[^/\\\0]+$/;
function validSegment(seg) {
  return typeof seg === 'string' && SEGMENT.test(seg) && seg !== '.' && seg !== '..';
}

// The fd view proves itself before any classification: <view>/<dfd> must be a directory with the same (dev, ino)
// as fstat(dfd). A missing, unreadable or foreign view holds; its ENOENT never stands for the leaf's absence.
function requireFdView(dfd, what) {
  let view, real;
  try {
    view = statSync(`${fdView()}/${dfd}`, { bigint: true });
    real = fstatSync(dfd, { bigint: true });
  } catch (error) {
    throw hold(`cannot classify ${what}: fd view ${fdView()}/${dfd} unavailable (${error.code ?? error.message})`);
  }
  if (!view.isDirectory() || view.dev !== real.dev || view.ino !== real.ino) {
    throw hold(`cannot classify ${what}: fd view ${fdView()}/${dfd} is not the open directory`);
  }
}
// Authoritative kind of dfd/name after a failed call: Bun's lstat captures errno in its own native frame.
// name is a validated basename, so <view>/<dfd>/<name> resolves inside the proven open directory and the final
// component is never followed. Returns 'absent' | 'symlink' | 'dir' | 'file' | 'other'.
function entryKind(dfd, name) {
  requireFdView(dfd, name);
  try {
    const stat = lstatSync(`${fdView()}/${dfd}/${name}`);
    return stat.isSymbolicLink() ? 'symlink' : stat.isDirectory() ? 'dir' : stat.isFile() ? 'file' : 'other';
  } catch (error) {
    if (error.code === 'ENOENT') return 'absent';
    throw hold(`lstat ${name}: ${error.code ?? error.message}`);
  }
}

export function closeFd(fd) { if (fd >= 0) libc().close(fd); }
function fsyncFd(fd, what) { must('fsync', what, fd); }

// Creates dir/name (0700) if absent and makes it durable: fsync(child) then fsync(parent), on a fresh
// mkdirat and on EEXIST alike, so a reopen never reports success before the creator's sync.
function ensureDir(dfd, name) {
  const [made, mkError] = sys('mkdirat', dfd, c(name), 0o700);
  if (made < 0 && entryKind(dfd, name) === 'absent') throw hold(`mkdirat ${name}: ${mkError}`);
  const child = must('openat', name, dfd, c(name), libc().DFLAGS, 0);
  try {
    fsyncFd(child, name);
    fsyncFd(dfd, name);
  } finally {
    closeFd(child);
  }
  return made >= 0;
}

// Root must be canonical (absolute; no empty, ".", ".." or trailing components). Every root component
// and segment is opened from "/" with O_NOFOLLOW|O_DIRECTORY, so no symlink anywhere is followed.
export function walkAt(root, segs, create) {
  if (typeof root !== 'string' || !root.startsWith('/')) throw hold(`root must be an absolute path: ${root}`);
  const rootSegs = root === '/' ? [] : root.slice(1).split('/');
  if (!rootSegs.every(validSegment)) throw hold(`root must be canonical (no //, ., .. or trailing /): ${root}`);
  for (const seg of segs) if (!validSegment(seg)) throw hold(`invalid path segment ${JSON.stringify(seg)}`);
  const { DFLAGS } = libc();
  let dfd = must('openat', '/', AT_FDCWD, c('/'), DFLAGS, 0);
  try {
    for (const [index, seg] of [...rootSegs, ...segs].entries()) {
      const creatable = create && index >= rootSegs.length;
      let [next, error] = sys('openat', dfd, c(seg), DFLAGS, 0);
      if (next < 0 && creatable && entryKind(dfd, seg) === 'absent') {
        const [made, mkError] = sys('mkdirat', dfd, c(seg), 0o700);
        // A concurrent creator is EEXIST-equivalent: the reopen below still refuses symlinks and non-directories.
        if (made < 0 && entryKind(dfd, seg) === 'absent') throw hold(`mkdirat ${seg}: ${mkError}`);
        [next, error] = sys('openat', dfd, c(seg), DFLAGS, 0);
      }
      if (next < 0) throw hold(`openat ${seg}: ${error} (entry: ${entryKind(dfd, seg)})`);
      // Every creatable step syncs child then parent, also for an already-visible entry left by a crashed creator.
      if (creatable) {
        try {
          fsyncFd(next, seg);
          fsyncFd(dfd, seg);
        } catch (syncError) {
          closeFd(next);
          throw syncError;
        }
      }
      closeFd(dfd);
      dfd = next;
    }
    return dfd;
  } catch (error) {
    closeFd(dfd);
    throw error;
  }
}

// Creates a durable 0700 directory below dfd when absent; an existing directory is accepted.
export function mkdirAt(dfd, name) {
  if (!validSegment(name)) throw hold(`invalid directory name ${JSON.stringify(name)}`);
  return ensureDir(dfd, name);
}

// Opens one directory entry below dfd without following symlinks; the caller closes it.
export function openAt(dfd, name) {
  if (!validSegment(name)) throw hold(`invalid directory name ${JSON.stringify(name)}`);
  return must('openat', name, dfd, c(name), libc().DFLAGS, 0);
}

const isRegular = (fd) => fstatSync(fd).isFile();

// Runs fn while holding an exclusive flock on dfd/lock. Never unlinks the lock file.
export function klock(dfd, lock, fn) {
  if (!validSegment(lock)) throw hold(`invalid lock name ${JSON.stringify(lock)}`);
  const f = libc();
  const fd = must('openat', lock, dfd, c(lock), O_CREAT | O_RDWR | f.NOFOLLOW | O_NONBLOCK | O_CLOEXEC, 0o600);
  try {
    if (!isRegular(fd)) throw hold(`${lock} is not a regular file`);
    fsyncFd(dfd, lock);
    // Any LOCK_NB failure is treated as busy: retry once, then hold (errno is evidence only).
    let [locked, error] = sys('flock', fd, LOCK_EX | LOCK_NB);
    if (locked < 0) {
      Bun.sleepSync(50);
      [locked, error] = sys('flock', fd, LOCK_EX | LOCK_NB);
    }
    if (locked < 0) throw hold(`${lock} busy: another writer holds it (flock: ${error})`);
    return fn();
  } finally {
    closeFd(fd);
  }
}

// Reads a regular file below dfd; null when absent. FIFOs and symlinks hold without blocking.
export function readAt(dfd, name) {
  if (!validSegment(name)) throw hold(`invalid file name ${JSON.stringify(name)}`);
  const [fd, error] = sys('openat', dfd, c(name), libc().RFLAGS, 0);
  if (fd < 0) {
    const kind = entryKind(dfd, name);
    if (kind === 'absent') return null;
    throw hold(`openat ${name}: ${error} (entry: ${kind})`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw hold(`${name} is not a regular file`);
    const chunks = [];
    for (;;) {
      const chunk = Buffer.alloc(65536);
      const read = readSync(fd, chunk, 0, chunk.length, null);
      if (!read) break;
      chunks.push(chunk.subarray(0, read));
    }
    return Buffer.concat(chunks);
  } finally {
    closeFd(fd);
  }
}

// Lists entry names below dfd through its /proc/self/fd link; never follows a swapped path.
export function listAt(dfd) {
  requireFdView(dfd, 'directory listing');
  return readdirSync(`${fdView()}/${dfd}`).sort();
}
// Returns 'file' | 'dir' | 'symlink' | 'other' | null for an entry below dfd without following it.
export function statAt(dfd, name) {
  if (!validSegment(name)) throw hold(`invalid entry name ${JSON.stringify(name)}`);
  const [fd, error] = sys('openat', dfd, c(name), libc().RFLAGS, 0);
  if (fd < 0) {
    const kind = entryKind(dfd, name);
    if (kind === 'absent') return null;
    if (kind === 'symlink') return 'symlink';
    throw hold(`openat ${name}: ${error} (entry: ${kind})`);
  }
  try {
    const stat = fstatSync(fd);
    return stat.isFile() ? 'file' : stat.isDirectory() ? 'dir' : 'other';
  } finally {
    closeFd(fd);
  }
}

// Removes one entry this process created (its own tmp). Callers never pass live files or locks.
export function unlinkAt(dfd, name) {
  if (!validSegment(name)) throw hold(`invalid file name ${JSON.stringify(name)}`);
  const [removed, error] = sys('unlinkat', dfd, c(name), 0);
  if (removed < 0 && entryKind(dfd, name) !== 'absent') throw hold(`unlinkat ${name}: ${error}`);
}

// Atomically replaces dfd/name: own tmp (O_EXCL, 0600), write, fsync(tmp), renameat, fsync(dfd).
export function replaceAt(dfd, name, bytes) {
  const kind = statAt(dfd, name);
  if (kind !== null && kind !== 'file') throw hold(`${name} is not a regular file (${kind})`);
  const tmp = `.${name}.${process.pid}.${crypto.randomUUID()}.tmp`;
  const f = libc();
  let fd = must('openat', tmp, dfd, c(tmp), O_CREAT | O_EXCL | O_WRONLY | f.NOFOLLOW | O_CLOEXEC, 0o600);
  let renamed = false;
  try {
    const data = Buffer.from(bytes);
    for (let offset = 0; offset < data.length;) offset += writeSync(fd, data, offset, data.length - offset);
    fsyncFd(fd, tmp);
    closeFd(fd);
    fd = -1;
    must('renameat', `${tmp} -> ${name}`, dfd, c(tmp), dfd, c(name));
    renamed = true;
    fsyncFd(dfd, name);
  } finally {
    closeFd(fd);
    // Cleanup removes only this call's own tmp, never a foreign or live file.
    if (!renamed) unlinkAt(dfd, tmp);
  }
}
