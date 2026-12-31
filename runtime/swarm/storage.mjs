// Local private files. A nonempty lock directory is installed in one rename, so
// a crashed owner never leaves an ambiguous half-written PID in an active lock.
import * as fs from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

const { O_APPEND, O_CREAT, O_DIRECTORY, O_EXCL, O_NOFOLLOW, O_RDWR, O_WRONLY } = fs.constants;
const create = O_CREAT | O_EXCL | O_NOFOLLOW | O_WRONLY;
const inspect = file => fs.lstatSync(file, { throwIfNoEntry: false });

export function privatePath(name) {
  if (!name || name.includes('\0') || !basename(name)) throw Error('missing file path');
  let path = name.startsWith(sep) ? sep : process.cwd();
  for (const part of dirname(name).split(sep)) {
    path = resolve(path, part);
    if (!fs.lstatSync(path).isDirectory()) throw Error('unsafe parent directory');
  }
  const file = resolve(name);
  if (inspect(file)?.isSymbolicLink()) throw Error('symlink refused');
  return file;
}

function syncParent(file) {
  const fd = fs.openSync(dirname(file), O_DIRECTORY | O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function reclaim(lock) {
  try {
    if (!fs.lstatSync(lock).isDirectory()) throw Error('unsafe lock');
    const names = fs.readdirSync(lock);
    if (names.length !== 1) return;
    const match = /^([1-9]\d{0,8})-([a-f0-9-]{36})$/.exec(names[0]);
    if (!match) return;
    try { process.kill(Number(match[1]), 0); }
    catch (error) {
      // Only remove this exact dead owner's unique marker. A successor has a different name.
      if (error.code === 'ESRCH') fs.rmdirSync(lock + '/' + names[0]);
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

export async function locked(file, run) {
  const lock = file + '.lock';
  const marker = process.pid + '-' + randomUUID();
  const staging = fs.mkdtempSync(lock + '-');
  let owned = false;
  let markerCreated = false;
  try {
    fs.mkdirSync(staging + '/' + marker, 0o700);
    markerCreated = true;
    const deadline = performance.now() + 30000;
    for (let attempt = 0;; attempt++) {
      try {
        fs.renameSync(staging, lock);
        owned = true;
        break;
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY'].includes(error.code)) throw error;
        if (performance.now() >= deadline) throw Object.assign(Error('board lock timeout'), { retryable: true });
        reclaim(lock);
        const base = Math.min(100, 15 + attempt * 10);
        await sleep(base + Math.random() * 40);
      }
    }
    return await run();
  } finally {
    const dir = owned ? lock : staging;
    try {
      if (markerCreated) fs.rmdirSync(dir + '/' + marker);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    } finally {
      // A concurrent rename may already have replaced our empty lock.
      try { fs.rmdirSync(dir); } catch (error) {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes(error.code)) throw error;
      }
    }
  }
}

function write(fd, data) {
  const bytes = Buffer.from(data);
  for (let offset = 0; offset < bytes.length;) {
    const n = fs.writeSync(fd, bytes, offset, bytes.length - offset);
    if (n <= 0) throw Error('incomplete write');
    offset += n;
  }
  fs.fsyncSync(fd);
}

function createPrivate(file, bytes, onDurable) {
  const fd = fs.openSync(file, create, 0o600);
  try {
    try { write(fd, bytes); } finally { fs.closeSync(fd); }
    syncParent(file);
    onDurable?.();
  } catch (error) {
    try { fs.unlinkSync(file); } catch (cleanup) {
      if (cleanup.code !== 'ENOENT') throw cleanup;
    }
    throw error;
  }
}

export function createBoard(file, meta) {
  createPrivate(file, JSON.stringify(meta) + '\n');
}

export function privateBoard(stat) {
  return stat.isFile() && stat.nlink === 1 && stat.uid === process.getuid() && (stat.mode & 0o777) === 0o600;
}

// A crash mid-append leaves bytes after the last newline, possibly inside a character.
// Drop them only once every complete record passes the check. Call this under the board lock.
function recoverRecords(fd, validate) {
  const raw = fs.readFileSync(fd);
  const end = raw.lastIndexOf(0x0a) + 1;
  if (!end) throw Error('incomplete board record');
  const text = new TextDecoder('utf-8', { fatal: true }).decode(raw.subarray(0, end));
  const records = text.slice(0, -1).split('\n').map(line => JSON.parse(line));
  const state = validate(records);
  if (end < raw.length) {
    fs.ftruncateSync(fd, end);
    fs.fsyncSync(fd);
  }
  return state;
}

// Pass run the result of validate, or the plain records without one.
export function withBoard(file, run, validate = records => records) {
  const stat = fs.lstatSync(file);
  if (!privateBoard(stat)) throw Error('expected a private, owned 0600 board');
  const fd = fs.openSync(file, O_RDWR | O_APPEND | O_NOFOLLOW);
  try {
    const current = fs.fstatSync(fd);
    if (!privateBoard(current) || current.dev !== stat.dev || current.ino !== stat.ino) throw Error('board changed');
    return run(recoverRecords(fd, validate), line => {
      const prevSize = fs.fstatSync(fd).size;
      try {
        write(fd, line + '\n');
      } catch (error) {
        fs.ftruncateSync(fd, prevSize);
        fs.fsyncSync(fd);
        throw error;
      }
    });
  } finally {
    fs.closeSync(fd);
  }
}

// Prepare durable bytes before the irreversible freeze. Link publishes atomically
// without replacing an existing packet. Keep staged bytes on a publication failure.
export function publish(out, bytes, freeze) {
  if (inspect(out)) throw Error('output already exists');
  const temp = out + '.pending-' + randomUUID();
  createPrivate(temp, bytes, () => freeze());
  fs.linkSync(temp, out);
  fs.unlinkSync(temp);
  syncParent(out);
}
