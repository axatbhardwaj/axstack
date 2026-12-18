import { dlopen, FFIType } from 'bun:ffi';
import {
  closeSync, constants, fchmodSync, fchownSync, fstatSync, lstatSync,
  mkdirSync, openSync, rmdirSync, unlinkSync,
} from 'node:fs';
import { readHosts } from './context-hosts.js';
import { readModules } from './context-modules.js';
import { profileText } from './context-block.js';
import { FILES, STATE, TX_ID_SOURCE, contextFiles, newTxId, requireSafe, stagePath } from './context-files.js';
import {
  BACKUPS, LOCK, MANIFEST, OWNER, PENDING, SOURCE, backup, currentOwner,
  dirImageOf, encode, encodeJournal, imageOf, listDirSafe, loadJournal,
  loadOwner, loadState, ownerAlive, permittedJournalDirs, sameDir, sameFile, snapshot,
} from './context-state.js';

const OWNER_STAGE_RE = new RegExp(`^\\.owner\\.json\\.axstack-tmp-(${TX_ID_SOURCE})$`);
const PENDING_STAGE_RE = new RegExp(`^\\.pending\\.json\\.axstack-tmp-(${TX_ID_SOURCE})$`);
const BACKUP_STAGE_RE = txId => new RegExp(`^\\.[a-f0-9]{64}\\.axstack-tmp-${txId}$`);

const byDepthDesc = (a, b) => (b.split('/').length - a.split('/').length) || (a < b ? -1 : 1);
const byDepthAsc = (a, b) => (a.path.split('/').length - b.path.split('/').length) || (a.path < b.path ? -1 : 1);

let libcFchmod;
function applyDirMode(fd, mode) {
  fchmodSync(fd, mode);
  if ((fstatSync(fd).mode & 0o7777) === mode) return;
  if (libcFchmod === undefined) {
    const lib = process.platform === 'darwin' ? 'libSystem.B.dylib' : 'libc.so.6';
    libcFchmod = dlopen(lib, { fchmod: { args: [FFIType.i32, FFIType.u32], returns: FFIType.i32 } }).symbols.fchmod;
  }
  requireSafe(libcFchmod(fd, mode) === 0);
}

function ensureDirImage(files, dir, image) {
  if (dir.includes('/')) files.directory(dir.slice(0, dir.lastIndexOf('/')));
  let stat = files.inspect(dir);
  if (!stat) { mkdirSync(`${files.home}/${dir}`, { mode: 0o700 }); stat = files.inspect(dir, true); }
  requireSafe(stat?.isDirectory());
  const fd = openSync(`${files.home}/${dir}`, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    requireSafe(opened.dev === stat.dev && opened.ino === stat.ino);
    if (opened.gid !== image.gid) fchownSync(fd, process.geteuid(), image.gid);
    if ((fstatSync(fd).mode & 0o7777) !== image.mode) applyDirMode(fd, image.mode);
  } finally { closeSync(fd); }
  requireSafe(sameDir(files.inspect(dir, true), image));
}

function pruneEmptyDirs(files, dirs, allowedDirs, requireEmpty = false) {
  for (const dir of [...new Set(dirs)].sort(byDepthDesc)) {
    requireSafe(allowedDirs.has(dir));
    const stat = files.inspect(dir);
    if (!stat) continue;
    requireSafe(stat.isDirectory());
    if (listDirSafe(files, dir).length) { if (requireEmpty) requireSafe(false); continue; }
    rmdirSync(`${files.home}/${dir}`);
    files.inspect(dir, true);
  }
}

function removeStageFile(files, path) {
  const slash = path.lastIndexOf('/');
  const [parent, base] = [path.slice(0, slash), path.slice(slash + 1)];
  const parentStat = files.inspect(parent);
  if (!parentStat) return false;
  requireSafe(parentStat.isDirectory());
  const stat = files.inspect(path);
  if (!stat) return false;
  requireSafe(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o7000));
  const full = `${files.home}/${parent}`;
  const fd = openSync(full, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    requireSafe(opened.dev === parentStat.dev && opened.ino === parentStat.ino);
    const target = `${process.platform === 'linux' ? `/proc/self/fd/${fd}` : full}/${base}`;
    const live = lstatSync(target);
    requireSafe(live.dev === stat.dev && live.ino === stat.ino && live.isFile());
    unlinkSync(target);
  } finally { closeSync(fd); }
  files.inspect(path, true);
  return true;
}

function listBackupStages(files, txId) {
  if (!txId || !files.inspect(BACKUPS)?.isDirectory()) return [];
  const pattern = BACKUP_STAGE_RE(txId);
  return listDirSafe(files, BACKUPS).filter(n => pattern.test(n)).map(n => `${BACKUPS}/${n}`);
}

function clearLockFiles(files, txId, lockStages, unlinkPending, unlinkOwner) {
  for (const stage of [...lockStages, ...listBackupStages(files, txId)]) {
    if (files.inspect(stage)) removeStageFile(files, stage);
  }
  if (unlinkPending && files.inspect(PENDING)) unlinkSync(`${files.home}/${PENDING}`);
  if (unlinkOwner && files.inspect(OWNER)) unlinkSync(`${files.home}/${OWNER}`);
  if (files.inspect(LOCK)) rmdirSync(`${files.home}/${LOCK}`);
}

function collectJournalDirs(files, entries, removeDirs = []) {
  const dirs = [];
  const seen = new Set();
  const egid = process.getegid();
  for (const entry of entries) {
    if (entry.kind === 'manifest' || entry.kind === 'source-state') continue;
    if (!entry.after || sameFile(entry.before, entry.after)) continue;
    let current = '';
    for (const part of entry.path.split('/').slice(0, -1)) {
      current = current ? `${current}/${part}` : part;
      if (seen.has(current) || current === STATE || current.startsWith(`${STATE}/`)) continue;
      seen.add(current);
      if (!files.inspect(current)) dirs.push({ path: current, before: null, after: { mode: 0o700, gid: egid } });
    }
  }
  for (const dir of [...new Set(removeDirs)].sort()) {
    if (seen.has(dir)) continue;
    const stat = files.inspect(dir);
    requireSafe(stat?.isDirectory());
    seen.add(dir);
    dirs.push({ path: dir, before: dirImageOf(stat), after: null });
  }
  return dirs;
}

function checkOutputAlias(files, entry, exists) {
  if (entry.kind !== 'output') return;
  const pair = FILES.find(([p]) => p === entry.path);
  if (pair?.[1] && files.inspect(pair[1])) files.targets(pair, exists);
}

// Single restartable rollback routine shared by applyContext catch and recoverContext --apply.
function rollbackJournal(files, journal, gaps) {
  const { txId } = journal;
  const allowedDirs = permittedJournalDirs(journal.entries, journal.kind);
  const foreign = [];
  const checkJournal = () => {
    requireSafe(files.inspect(LOCK)?.isDirectory() && files.read(PENDING)?.text === journal.raw);
  };
  checkJournal();

  for (const entry of journal.entries) {
    const stage = stagePath(entry.path, txId);
    try { if (files.inspect(stage)) removeStageFile(files, stage); }
    catch { foreign.push(stage); gaps.push(`${stage} needs reconciliation`); }
  }

  // 1. Recreate removed directories with their exact before mode and gid.
  for (const dir of journal.dirs.filter(d => d.before !== null && d.after === null).sort(byDepthAsc)) {
    try { checkJournal(); requireSafe(allowedDirs.has(dir.path)); ensureDirImage(files, dir.path, dir.before); }
    catch { foreign.push(dir.path); gaps.push(`${dir.path} needs reconciliation`); }
  }

  // 2. Restore entries in reverse order; preserve any foreign/concurrently edited entry.
  for (const entry of [...journal.entries].reverse()) {
    try {
      checkJournal();
      const current = files.read(entry.path);
      checkOutputAlias(files, entry, !!current);
      if (sameFile(current, entry.before)) continue;
      if (!sameFile(current, entry.after)) { foreign.push(entry.path); gaps.push(`${entry.path} needs reconciliation`); continue; }
      const stillOurs = () => {
        checkJournal();
        const live = files.read(entry.path);
        requireSafe(sameFile(live, entry.after));
        checkOutputAlias(files, entry, !!live);
      };
      stillOurs();
      if (entry.before !== null) files.directory(entry.path.slice(0, entry.path.lastIndexOf('/')));
      files.replace(entry.path, entry.before, stillOurs, txId);
      files.inspect(entry.path, true);
    } catch { foreign.push(entry.path); gaps.push(`${entry.path} needs reconciliation`); }
  }

  // 3. Prune directories created by the transaction (deepest first).
  const createdDirs = journal.dirs.filter(d => d.before === null && d.after !== null).map(d => d.path);
  if (createdDirs.length) {
    try { checkJournal(); pruneEmptyDirs(files, createdDirs, allowedDirs); }
    catch { gaps.push('Created directories need reconciliation'); }
  }

  if (!gaps.length) {
    for (const entry of journal.entries) if (!sameFile(files.read(entry.path), entry.before)) gaps.push(`${entry.path} needs reconciliation`);
    for (const dir of journal.dirs) if (!sameDir(files.inspect(dir.path), dir.before)) gaps.push(`${dir.path} needs reconciliation`);
  }
  return foreign;
}

export function applyContext(files, state, changes, profile, restore, afterWrite, gaps, options = {}) {
  const { home } = files;
  const kind = options.kind ?? (restore ? 'restore' : profile ? 'install' : 'uninstall');
  const isSync = kind === 'sync';
  const manifestChange = options.manifestChange ?? {
    before: files.read(MANIFEST),
    after: {
      text: encode(home, restore ? state.entries : changes.map(c => ({
        path: c.path, before: snapshot(c.before, c.oldSeparator), after: snapshot(c.after, c.separator),
      })), restore),
      mode: 0o600, gid: process.getegid(),
    },
  };
  const planEntries = [
    ...(isSync ? (options.sourceChanges ?? []).map(c => ({ ...c, kind: 'source' })) : []),
    ...changes.map(c => ({ ...c, kind: 'output' })),
    { path: MANIFEST, kind: 'manifest', before: manifestChange.before, after: manifestChange.after },
    ...(isSync ? [{
      path: SOURCE, kind: 'source-state', before: options.sourceState.before, after: options.sourceState.after,
    }] : []),
  ];
  const txId = newTxId();
  const journalDirs = collectJournalDirs(files, planEntries, options.removeDirs ?? []);
  const allowedDirs = permittedJournalDirs(planEntries, kind);
  requireSafe(journalDirs.every(d => allowedDirs.has(d.path)));
  const createdDirMap = new Map(journalDirs.filter(d => d.after !== null).map(d => [d.path, d.after]));
  const removedDirPaths = journalDirs.filter(d => d.after === null).map(d => d.path);
  const journalEntries = planEntries.map(e => ({
    path: e.path, kind: e.kind, before: imageOf(e.before), after: imageOf(e.after),
  }));
  const journalText = encodeJournal(home, { txId, kind, dirs: journalDirs, entries: journalEntries });
  const journal = { raw: journalText, txId, kind, dirs: journalDirs, entries: planEntries };
  const ownerText = JSON.stringify(currentOwner(txId));
  const written = new Set();
  let prunedSources = false;
  let wroteJournal = false;
  const expectedSources = () => new Set(planEntries
    .filter(e => e.kind === 'source' && (written.has(e) ? e.after : e.before) !== null)
    .map(e => e.path));

  function verify(activeStage = null) {
    requireSafe(files.inspect(LOCK)?.isDirectory() && files.read(OWNER)?.text === ownerText);
    if (!isSync) {
      const manifestEntry = planEntries.find(e => e.kind === 'manifest');
      if (!written.has(manifestEntry)) requireSafe(loadState(files).raw === state.raw);
      if (profile) {
        requireSafe(profileText(files, 'core') === profile.core &&
          profileText(files, 'legacy') === profile.legacy &&
          JSON.stringify(readModules(files)) === JSON.stringify(profile.modules) &&
          JSON.stringify(readHosts(files)) === JSON.stringify(profile.hosts));
      }
    }
    for (const entry of planEntries) {
      const expected = written.has(entry) ? entry.after : entry.before;
      requireSafe(sameFile(files.read(entry.path), expected));
      if (entry.kind === 'output') {
        requireSafe(files.targets(entry.pair, !!expected).length === entry.targets.length);
      }
    }
    for (const dir of journalDirs) {
      if (dir.after === null) {
        requireSafe(sameDir(files.inspect(dir.path), prunedSources ? null : dir.before));
      }
    }
    if (options.checkSources) {
      const extra = options.checkSources(files, expectedSources(), activeStage);
      if (extra.length) {
        for (const p of extra) gaps.push(`${p} needs reconciliation`);
        requireSafe(false);
      }
    }
  }

  files.directory(BACKUPS);
  files.directory(LOCK, true);
  try {
    files.replace(OWNER, { text: ownerText, mode: 0o600 }, () => {
      requireSafe(files.inspect(LOCK)?.isDirectory());
    }, txId);
    files.inspect(OWNER, true);
    verify();
    for (const entry of planEntries) {
      requireSafe(!files.inspect(stagePath(entry.path, txId)));
      backup(files, entry.before, verify, txId);
      backup(files, entry.after, verify, txId);
    }
    wroteJournal = true;
    files.replace(PENDING, { text: journalText, mode: 0o600 }, verify, txId);
    files.inspect(PENDING, true);

    function ready(activeStage = null) {
      verify(activeStage);
      requireSafe(files.read(PENDING)?.text === journalText);
      for (const entry of journalEntries) {
        for (const image of [entry.before, entry.after]) {
          if (image) requireSafe(Boolean(files.inspect(`${BACKUPS}/${image.hash}`)));
        }
      }
    }

    for (const entry of planEntries) {
      if (!prunedSources && entry.kind !== 'source') {
        if (removedDirPaths.length) {
          ready();
          pruneEmptyDirs(files, removedDirPaths, allowedDirs, true);
        }
        prunedSources = true;
      }
      if (sameFile(entry.before, entry.after)) continue;
      ready();
      if (entry.after !== null) {
        let current = '';
        for (const part of entry.path.split('/').slice(0, -1)) {
          current = current ? `${current}/${part}` : part;
          const expectedDir = createdDirMap.get(current);
          if (expectedDir) ensureDirImage(files, current, expectedDir);
          else if (!files.inspect(current)) files.directory(current);
        }
      }
      const stage = entry.after !== null ? stagePath(entry.path, txId) : null;
      files.replace(entry.path, entry.after, () => ready(stage), txId);
      written.add(entry);
      files.inspect(entry.path, true);
      if (entry.kind === 'output' || isSync) afterWrite?.(entry.path);
    }
    if (!prunedSources && removedDirPaths.length) {
      ready();
      pruneEmptyDirs(files, removedDirPaths, allowedDirs, true);
      prunedSources = true;
    }

    // Verify every journal entry, directory and source membership before discarding lock/journal.
    let finalFailed = false;
    for (const entry of planEntries) {
      try {
        requireSafe(files.inspect(LOCK)?.isDirectory() && files.read(OWNER)?.text === ownerText &&
          files.read(PENDING)?.text === journalText && sameFile(files.read(entry.path), entry.after));
        if (entry.kind === 'output') requireSafe(files.targets(entry.pair, !!entry.after).length === entry.targets.length);
      } catch { gaps.push(`${entry.path} failed final image verification`); finalFailed = true; }
    }
    for (const dir of journalDirs) {
      try { requireSafe(sameDir(files.inspect(dir.path), dir.after)); }
      catch { gaps.push(`${dir.path} failed final directory verification`); finalFailed = true; }
    }
    if (options.checkSources) {
      const extra = options.checkSources(files, expectedSources(), null);
      for (const p of extra) { gaps.push(`${p} needs reconciliation`); finalFailed = true; }
    }
    if (finalFailed) throw new Error('final journal verification failed');
  } catch (error) {
    try { const fresh = contextFiles(home); if (fresh.inspect(PENDING)) rollbackJournal(fresh, journal, gaps); }
    catch { gaps.push('Rollback stopped during transaction'); }
    throw error;
  } finally {
    if (!gaps.length || !wroteJournal) {
      const cleanup = contextFiles(home);
      if (!gaps.length || !cleanup.inspect(PENDING)) {
        clearLockFiles(cleanup, txId, [OWNER, PENDING].map(p => stagePath(p, txId)), true, true);
      }
    }
  }
}

const hold = (state, paths, reason) => ({ action: 'held', state, paths, gaps: [reason] });

export function recoverContext(home, { apply = false, now = Date.now(), isAlive = ownerAlive } = {}) {
  let files, lockStat, lockEntries;
  try {
    files = contextFiles(home);
    lockStat = files.inspect(LOCK);
    if (!lockStat) return { action: 'unchanged', state: 'clean', paths: [], gaps: [] };
    requireSafe(lockStat.isDirectory());
    lockEntries = listDirSafe(files, LOCK);
  } catch { return hold('held', [LOCK], 'Unsafe home or writer lock'); }

  const hasOwner = lockEntries.includes('owner.json');
  const hasJournal = lockEntries.includes('pending.json');
  const ownerStages = [];
  const pendingStages = [];
  const unexpected = [];
  for (const name of lockEntries) {
    if (name === 'owner.json' || name === 'pending.json') continue;
    const om = OWNER_STAGE_RE.exec(name);
    if (om) { ownerStages.push({ path: `${LOCK}/${name}`, txId: om[1] }); continue; }
    const pm = PENDING_STAGE_RE.exec(name);
    if (pm) { pendingStages.push({ path: `${LOCK}/${name}`, txId: pm[1] }); continue; }
    unexpected.push(`${LOCK}/${name}`);
  }
  if (unexpected.length || ownerStages.length > 1 || pendingStages.length > 1) {
    return hold('held', unexpected.length ? unexpected : [LOCK], 'Unexpected entries in writer lock');
  }

  let activeTxId = null;
  if (hasOwner) {
    let owner;
    try { owner = loadOwner(files); requireSafe(owner !== null); } catch {
      return hold('held', [OWNER], 'Writer owner record is damaged');
    }
    if (isAlive(owner)) return hold('held', [LOCK], 'Writer lock is held by a running process');
    activeTxId = owner.txId;
    const badStage = [...ownerStages, ...pendingStages].filter(s => !activeTxId || s.txId !== activeTxId);
    if (badStage.length) return hold('held', badStage.map(s => s.path), 'Unowned staging file in writer lock');
  } else if (hasJournal) {
    return hold('held', [PENDING], 'Writer lock has a journal without an owner record');
  } else if (pendingStages.length) {
    return hold('held', pendingStages.map(s => s.path), 'Staged journal without an owner record');
  } else if (ownerStages.length === 1) {
    let stagedOwner = null;
    try { stagedOwner = loadOwner(files, ownerStages[0].path); } catch { stagedOwner = null; }
    if (stagedOwner) {
      if (stagedOwner.txId !== ownerStages[0].txId) {
        return hold('held', [ownerStages[0].path], 'Staged owner record does not match its transaction ID');
      }
      if (isAlive(stagedOwner)) return hold('held', [LOCK], 'Writer lock is held by a running process');
      activeTxId = stagedOwner.txId;
    } else if (now - lockStat.mtimeMs <= 60_000) {
      return hold('held', [LOCK], 'Writer lock has no owner record and is younger than 60 seconds');
    } else {
      activeTxId = ownerStages[0].txId;
    }
  } else if (now - lockStat.mtimeMs <= 60_000) {
    return hold('held', [LOCK], 'Writer lock has no owner record and is younger than 60 seconds');
  }

  const lockStages = [...pendingStages, ...ownerStages].map(s => s.path);
  let backupStages;
  try { backupStages = listBackupStages(files, activeTxId); }
  catch { return hold('held', [BACKUPS], 'Unsafe backups directory'); }
  const clearLock = (fsHandle, txId) => clearLockFiles(fsHandle, txId, lockStages, hasJournal, hasOwner);
  if (!hasJournal) {
    const paths = [...lockStages, ...backupStages];
    if (!apply) return { action: 'preview', state: 'no-journal', paths, gaps: [] };
    try {
      requireSafe(files.inspect(LOCK)?.isDirectory() && !files.inspect(PENDING));
      clearLock(files, activeTxId);
      return { action: 'applied', state: 'no-journal', paths, gaps: [] };
    } catch { return hold('held', [LOCK], 'Writer lock changed during recovery'); }
  }

  let journal;
  try { journal = loadJournal(files); requireSafe(journal !== null); }
  catch { return hold('held', [PENDING], 'Journal or backup image is damaged'); }
  if (!activeTxId || journal.txId !== activeTxId) return hold('held', [PENDING], 'Journal transaction ID does not match writer owner');
  const txId = journal.txId, foreign = [], unsafeStages = [], toRestore = [], dirsToRestore = [], entryStages = [];
  let allAfter = true;

  for (const entry of journal.entries) {
    let current;
    try { current = files.read(entry.path); checkOutputAlias(files, entry, !!current); }
    catch { foreign.push(entry.path); allAfter = false; continue; }
    const atAfter = sameFile(current, entry.after), atBefore = sameFile(current, entry.before);
    if (!atAfter) allAfter = false;
    if (!atAfter && !atBefore) foreign.push(entry.path);
    else if (!atBefore) toRestore.push(entry);

    // Owned iff name matches stagePath(entry.path, journal.txId) and passes safe regular-file check.
    const stage = stagePath(entry.path, txId);
    try {
      const stageStat = files.inspect(stage);
      if (stageStat) {
        requireSafe(stageStat.isFile() && stageStat.nlink === 1 && !(stageStat.mode & 0o7000));
        entryStages.push(stage);
      }
    } catch { unsafeStages.push(stage); allAfter = false; }
  }
  for (const dir of journal.dirs) {
    let stat;
    try { stat = files.inspect(dir.path); requireSafe(!stat || stat.isDirectory()); }
    catch { foreign.push(dir.path); allAfter = false; continue; }
    if (!sameDir(stat, dir.after)) allAfter = false;
    if (!sameDir(stat, dir.before)) dirsToRestore.push(dir.path);
  }
  if (unsafeStages.length) return hold('tampered', unsafeStages, `Tampered or mismatched entries: ${unsafeStages.join(', ')}`);

  if (!foreign.length && allAfter) {
    if (!apply) return { action: 'preview', state: 'committed', paths: entryStages, gaps: [] };
    try {
      requireSafe(files.inspect(LOCK)?.isDirectory() && files.read(PENDING)?.text === journal.raw);
      for (const entry of journal.entries) requireSafe(sameFile(files.read(entry.path), entry.after));
      for (const dir of journal.dirs) requireSafe(sameDir(files.inspect(dir.path), dir.after));
      for (const stage of entryStages) removeStageFile(files, stage);
      clearLock(files, txId);
      return { action: 'applied', state: 'committed', paths: entryStages, gaps: [] };
    } catch { return hold('held', [PENDING], 'Journal state changed during recovery'); }
  }

  const paths = [...entryStages, ...[...toRestore].reverse().map(e => e.path), ...dirsToRestore];
  if (!apply) {
    if (foreign.length) return hold('tampered', foreign, `Tampered or mismatched entries: ${foreign.join(', ')}`);
    return { action: 'preview', state: 'rollback', paths, gaps: [] };
  }
  const gaps = [];
  try {
    const fresh = contextFiles(home);
    const rbForeign = rollbackJournal(fresh, journal, gaps);
    if (!gaps.length) {
      clearLock(fresh, txId);
      return { action: 'applied', state: 'rollback', paths, gaps: [] };
    }
    const reported = [...new Set([...foreign, ...rbForeign])];
    if (reported.length) {
      return {
        action: 'held', state: 'tampered', paths: reported,
        gaps: [`Tampered or mismatched entries: ${reported.join(', ')}`, ...gaps],
      };
    }
    return hold('held', paths, gaps[0] ?? 'Rollback stopped during recovery');
  } catch { return hold('held', paths, 'Rollback stopped during recovery'); }
}
