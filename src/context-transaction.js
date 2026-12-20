import {
  closeSync, constants, fchmodSync, fchownSync, fstatSync, fsyncSync,
  lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, rmdirSync,
  unlinkSync, writeFileSync,
} from 'node:fs';
import { classify } from './context-classify.js';
import { FILES, PROFILE, contextFiles, requireSafe } from './context-files.js';
import { observeInventory } from './context-inventory.js';
import { decodeJournal } from './context-journal.js';
import {
  ContextRecoveryError, PENDING, atDirectory, directoryNames, finishWriter,
  internalStages, nameOf, parentOf,
} from './context-lock.js';
import { BACKUPS, sameFile } from './context-state.js';
import { hashContent } from './manifest.js';

const sameDir = (a, b) => a?.mode === b?.mode && a?.gid === b?.gid;
const identity = (a, b) => ['dev', 'ino', 'uid', 'gid', 'mode', 'ctimeMs']
  .every(key => a[key] === b[key]);
const fileMode = 0o600;
export const newDir = () => ({ mode: 0o700, gid: process.getegid() });

function stagePath(path, txId) {
  return [parentOf(path), `.axstack-${txId}-${nameOf(path)}`]
    .filter(Boolean).join('/');
}

function stagesFor(journal) {
  return [false, true].flatMap(directory =>
    (directory ? journal.dirs : journal.entries)
      .filter(({ before, after }) => !(directory ? sameDir : sameFile)(before, after))
      .map(row => ({
        path: stagePath(row.path, journal.txId), directory,
        images: [row.before, row.after].filter(Boolean),
      })));
}

function readStage(files, { path, directory, images }) {
  const stat = files.inspect(path);
  if (!stat) return null;
  const mode = stat.mode & 0o7777;
  const gid = stat.gid;
  const initialMode = directory ? 0o700 : fileMode;
  const initial = mode === initialMode && gid === process.getegid();
  const accepts = image => (mode === initialMode || mode === image.mode) && gid === image.gid;
  if (directory) {
    requireSafe(initial || images.some(accepts));
    requireSafe(atDirectory(files, path, dir => !directoryNames(dir).length));
  } else {
    requireSafe(stat.isFile() && stat.nlink === 1);
    const fd = openSync(`${files.home}/${path}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      requireSafe(identity(stat, fstatSync(fd)));
      if (images) {
        const bytes = readFileSync(fd);
        requireSafe(images.some(image => {
          const expected = Buffer.from(image.text);
          return (initial && expected.subarray(0, bytes.length).equals(bytes)) ||
            (accepts(image) && expected.equals(bytes));
        }));
      } else requireSafe(mode === initialMode);
      requireSafe(identity(stat, fstatSync(fd)));
    } finally {
      closeSync(fd);
    }
  }
  files.inspect(path);
  return stat;
}

function removeStage(home, stage, verify) {
  const files = contextFiles(home);
  if (!readStage(files, stage)) return;
  atDirectory(files, parentOf(stage.path), (dir, fd) => {
    verify();
    readStage(files, stage);
    const path = `${dir}/${nameOf(stage.path)}`;
    if (stage.directory) rmdirSync(path);
    else unlinkSync(path);
    fsyncSync(fd);
  });
}

function stageAndRename(files, path, stage, output, directory, verify) {
  const parent = parentOf(path);
  atDirectory(files, parent, (dir, fd) => {
    const target = `${dir}/${nameOf(path)}`;
    verify();
    if (!output) {
      // rmdir also checks emptiness at the removal itself.
      if (directory) rmdirSync(target);
      else unlinkSync(target);
      fsyncSync(fd);
      return;
    }
    requireSafe(parentOf(stage) === parent);
    const temp = `${dir}/${nameOf(stage)}`;
    if (directory) mkdirSync(temp, { mode: 0o700 });
    const flags = directory ? constants.O_DIRECTORY | constants.O_NOFOLLOW :
      constants.O_CREAT | constants.O_EXCL | constants.O_RDWR;
    const handle = openSync(temp, flags, fileMode);
    try {
      if (!directory) writeFileSync(handle, output.text);
      if (output.gid !== undefined && output.gid !== fstatSync(handle).gid) {
        fchownSync(handle, process.geteuid(), output.gid);
      }
      fchmodSync(handle, output.mode);
      fsyncSync(handle);
      const ready = fstatSync(handle);
      verify();
      if (!directory) {
        const expected = Buffer.from(output.text);
        const bytes = Buffer.alloc(expected.length);
        requireSafe(ready.size === bytes.length &&
          readSync(handle, bytes, 0, bytes.length, 0) === bytes.length &&
          bytes.equals(expected));
      }
      files.inspect(parent);
      requireSafe(identity(ready, fstatSync(handle)) &&
        identity(ready, lstatSync(temp)));
      renameSync(temp, target);
      fsyncSync(fd);
    } finally {
      closeSync(handle);
    }
  });
}

function collect(home, journal, tolerant) {
  let files;
  try {
    files = contextFiles(home);
  } catch {
    throw new ContextRecoveryError('Cannot safely observe HOME');
  }
  const paths = journal.entries.map(row => row.path);
  const dirs = journal.dirs.map(row => row.path);
  const sync = journal.kind === 'sync';
  try {
    return observeInventory(files, paths, dirs, sync);
  } catch (error) {
    if (!tolerant || sync) {
      const gap = [...paths, ...dirs].map(path =>
        `Cannot safely observe ${path || 'HOME'}`,
      ).find(message => message === error.message);
      if (gap) throw new ContextRecoveryError(gap);
      throw error;
    }
    // A held live writer can still undo independent entries before returning.
    const observed = { files: new Map(), dirs: new Map(), listings: new Map() };
    for (const [kind, names] of [['files', paths], ['dirs', dirs]]) {
      for (const path of names) {
        try {
          const image = observeInventory(files, kind === 'files' ? [path] : [],
            kind === 'dirs' ? [path] : [], false);
          observed[kind].set(path, image[kind].get(path));
        } catch { /* Missing observations classify as foreign. */ }
      }
    }
    return observed;
  }
}

export function inspectTransaction(home, journal, tolerant = false, expected = journal) {
  const observed = collect(home, journal, tolerant);
  const files = contextFiles(home);
  const stages = new Set();
  const unsafe = [];
  for (const stage of stagesFor(journal)) {
    try {
      if (readStage(files, stage)) stages.add(stage.path);
    } catch {
      unsafe.push(stage.path);
    }
  }
  for (const pair of FILES) {
    if (!pair[1]) continue;
    try {
      const [path, alias] = pair;
      files.targets([path, alias], !!observed.files.get(path));
    } catch {
      unsafe.push(pair[1]);
    }
  }
  const { state, foreign } = classify(expected, observed, stages);
  const paths = new Set([...foreign, ...unsafe]);
  // New or removed directories must contain only journaled children and
  // verified stages. Existing retained directories can contain user files.
  const allowed = new Set([
    ...journal.entries.map(row => row.path),
    ...journal.dirs.map(row => row.path), ...stages,
  ]);
  for (const { path, before, after } of journal.dirs) {
    if (!!before === !!after || !observed.dirs.get(path)) continue;
    try {
      for (const name of atDirectory(files, path, directoryNames)) {
        const child = `${path}/${name}`;
        if (!allowed.has(child)) paths.add(child);
      }
    } catch {
      paths.add(path);
    }
  }
  return { ...observed, state: paths.size ? 'foreign' : state,
    foreign: [...paths] };
}

export function requireImage(observed, expectedState) {
  if (observed.state === expectedState) return;
  if (observed.foreign.length) {
    throw new ContextRecoveryError(reconciliation(observed.foreign));
  }
  throw new Error('Context transaction images changed');
}

export function reconciliation(paths) {
  const display = path => Array.from(path || 'HOME', char => {
    const code = char.charCodeAt(0);
    return code < 32 || (code >= 127 && code <= 159) ?
      `\\u${code.toString(16).padStart(4, '0')}` : char;
  }).join('');
  return `${paths.map(display).join(', ')} needs reconciliation`;
}

export function requirePrivateSyncSources({ kind, entries }) {
  if (kind === 'sync' && entries.some(({ path, after }) =>
    path.startsWith(`${PROFILE}/`) && after !== null && after.mode !== fileMode,
  )) {
    throw new Error('Managed context sources require mode 0600');
  }
}

export function readJournal(home, raw) {
  let path = PENDING;
  try {
    const files = contextFiles(home);
    const journal = decodeJournal(home, raw, hash => {
      // The decoder validates the journal and hash before requesting bytes.
      path = `${BACKUPS}/${hash}`;
      return files.read(path)?.text;
    });
    path = PENDING;
    requirePrivateSyncSources(journal);
    return journal;
  } catch {
    throw ContextRecoveryError.at(path);
  }
}

function expectRaw(verifyLock, raw) {
  requireSafe(verifyLock().raw === raw);
}

export function writeJournal(home, journal, raw, verifyLock, check) {
  const [backupStage, journalStage] = internalStages(journal.txId);
  const verify = () => {
    expectRaw(verifyLock, null);
    check();
  };
  const hashes = new Set();
  for (const { before, after } of journal.entries) {
    for (const image of [before, after]) {
      if (!image) continue;
      const hash = hashContent(image.text);
      if (hashes.has(hash)) continue;
      const files = contextFiles(home);
      const path = `${BACKUPS}/${hash}`;
      const current = files.read(path);
      if (!current) {
        stageAndRename(files, path, backupStage, { text: image.text, mode: fileMode },
          false, () => {
            verify();
            requireSafe(!files.inspect(path));
          });
      } else requireSafe(current.text === image.text);
      hashes.add(hash);
    }
  }
  readJournal(home, raw);
  atDirectory(contextFiles(home), BACKUPS, (_, fd) => fsyncSync(fd));
  stageAndRename(contextFiles(home), PENDING, journalStage,
    { text: raw, mode: fileMode }, false, verify);
}

function fixedView(journal, entries, dirs) {
  const fixed = (rows, progressed) => rows.map(row => {
    const image = progressed.has(row) ? row.after : row.before;
    return { path: row.path, before: image, after: image };
  });
  return { ...journal, entries: fixed(journal.entries, entries),
    dirs: fixed(journal.dirs, dirs) };
}

function mutate(home, journal, row, image, directory, verify) {
  const files = contextFiles(home);
  files.inspect(row.path);
  stageAndRename(files, row.path, stagePath(row.path, journal.txId),
    image, directory, () => {
      verify();
      files.inspect(row.path);
    });
}

export function writeAfter(home, journal, verify, afterWrite) {
  const entries = new Set();
  const dirs = new Set();
  const check = () => {
    verify();
    requireImage(inspectTransaction(home, journal, false,
      fixedView(journal, entries, dirs)), 'after');
  };
  function write(row, directory) {
    if ((directory ? sameDir : sameFile)(row.before, row.after)) return;
    mutate(home, journal, row, row.after, directory, check);
    (directory ? dirs : entries).add(row);
  }
  for (const row of journal.dirs) if (row.after) write(row, true);
  const last = journal.kind === 'sync' ? journal.entries.at(-1) : null;
  for (const row of journal.entries) {
    if (row === last) continue;
    write(row, false);
    if (entries.has(row)) afterWrite?.(row.path);
  }
  for (const row of journal.dirs.toReversed()) {
    if (!row.after) write(row, true);
  }
  if (last) {
    write(last, false);
    if (entries.has(last)) afterWrite?.(last.path);
  }
  check();
}

function checkItem(home, row, observed, directory) {
  const image = (directory ? observed.dirs : observed.files).get(row.path);
  requireSafe(!observed.foreign.includes(row.path));
  let path = row.path;
  while (path) {
    path = parentOf(path);
    requireSafe(observed.dirs.get(path) && !observed.foreign.includes(path));
  }
  if (!directory) {
    const pair = FILES.find(([path]) => path === row.path);
    if (pair) contextFiles(home).targets([pair[0], pair[1]], !!row.before && !!image);
  }
  return image;
}

export function rollbackJournal(home, journal, verify, tolerant = false) {
  const gaps = new Set();
  function observe() {
    verify();
    const seen = inspectTransaction(home, journal, tolerant);
    if (seen.state === 'foreign') {
      if (!tolerant || journal.kind === 'sync') requireImage(seen, 'before');
      for (const path of seen.foreign) gaps.add(path);
    }
    return seen;
  }
  observe();
  for (const stage of stagesFor(journal)) {
    try {
      removeStage(home, stage, observe);
    } catch (error) {
      if (!tolerant) throw error;
      gaps.add(stage.path);
    }
  }
  function restore(row, directory) {
    const equal = directory ? sameDir : sameFile;
    if (equal(row.before, row.after)) return;
    function current() {
      return checkItem(home, row, observe(), directory);
    }
    try {
      const seen = observe();
      const image = (directory ? seen.dirs : seen.files).get(row.path);
      if (image !== undefined && equal(image, row.before)) return;
      const before = current();
      mutate(home, journal, row, row.before, directory, () => {
        requireSafe(equal(current(), before));
      });
    } catch (error) {
      if (!tolerant) throw error;
      gaps.add(row.path);
    }
  }
  for (const row of journal.dirs) if (row.before) restore(row, true);
  for (const row of journal.entries.toReversed()) restore(row, false);
  for (const row of journal.dirs.toReversed()) {
    if (!row.before) restore(row, true);
  }
  if (gaps.size) throw new ContextRecoveryError(reconciliation([...gaps]));
  requireImage(observe(), 'before');
}

export function clearJournal(files, verifyLock, journal, raw, state) {
  const verify = () => {
    expectRaw(verifyLock, raw);
    if (journal) {
      readJournal(files.home, raw);
      requireImage(inspectTransaction(files.home, journal), state);
    }
  };
  verify();
  const stages = journal ? stagesFor(journal) : [];
  stages.push(...inspectInternalStages(files.home, verifyLock()));
  for (const stage of stages) removeStage(files.home, stage, verify);
  if (raw !== null) {
    stageAndRename(contextFiles(files.home), PENDING, '', null, false, verify);
  }
  finishWriter(files, verifyLock);
}

export function inspectInternalStages(home, writer) {
  if (!writer.owner) return [];
  const files = contextFiles(home);
  return internalStages(writer.owner.txId)
    .map(path => ({ path, directory: false, images: null }))
    .filter(stage => {
      try {
        return readStage(files, stage);
      } catch {
        throw ContextRecoveryError.at(stage.path);
      }
    });
}
