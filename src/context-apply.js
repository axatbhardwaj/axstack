import { readHosts } from './context-hosts.js';
import { readModules } from './context-modules.js';
import { profileText } from './context-block.js';
import { FILES, STATE, contextFiles, requireSafe } from './context-files.js';
import { observeInventory } from './context-inventory.js';
import { SOURCE_STATE, encodeJournal, journalDirectories } from './context-journal.js';
import { SOURCE_DIRS } from './context-layout.js';
import {
  ContextRecoveryError, beginWriter, parentOf, readWriter,
} from './context-lock.js';
import { MANIFEST, encode, sameFile, snapshot } from './context-state.js';
import {
  clearJournal, inspectTransaction, newDir, readJournal, requireImage,
  requirePrivateSyncSources, rollbackJournal, writeAfter, writeJournal,
} from './context-transaction.js';

export function contextManifestEntry(files, state, changes, restore = false) {
  const before = files.read(MANIFEST);
  requireSafe((before?.text ?? null) === state.raw);
  if (changes.every(change => sameFile(change.before, change.after))) {
    return { path: MANIFEST, before, after: before };
  }
  const entries = restore ? state.entries : changes.map(change => ({
    path: change.path,
    before: snapshot(change.before, change.oldSeparator),
    after: snapshot(change.after, change.separator),
  }));
  const after = {
    text: encode(files.home, entries, restore), mode: 0o600,
    gid: before?.gid ?? process.getegid(),
  };
  return { path: MANIFEST, before, after };
}

function buildJournal(files, kind, entries, removeDirectories, txId) {
  requireSafe(removeDirectories.every(path => SOURCE_DIRS.slice(1).includes(path)));
  const paths = journalDirectories(kind);
  const { dirs } = observeInventory(files, [], paths, false);
  const needed = new Set();
  for (const { path, after } of entries) {
    if (!after) continue;
    for (let dir = parentOf(path); dir && !needed.has(dir); dir = parentOf(dir)) {
      needed.add(dir);
    }
  }
  return { txId, kind, entries, dirs: paths.map(path => {
    const before = dirs.get(path);
    const after = removeDirectories.includes(path) ? null :
      before ?? (needed.has(path) ? newDir() : null);
    return { path, before, after };
  }) };
}

function checkBefore(home, journal, verifyInput) {
  verifyInput?.();
  const observed = inspectTransaction(home, journal);
  if (observed.state === 'after' && journal.entries.every(row =>
    sameFile(row.before, row.after)) && journal.dirs.every(row =>
    row.before?.mode === row.after?.mode && row.before?.gid === row.after?.gid)) {
    return false;
  }
  requireImage(observed, 'before');
  return true;
}

function applyPlan(files, kind, entries, removeDirectories, afterWrite, verifyInput) {
  const { home } = files;
  const txId = crypto.randomUUID();
  const initial = buildJournal(files, kind, entries, removeDirectories, txId);
  encodeJournal(home, initial);
  requirePrivateSyncSources(initial);
  requireSafe(!readWriter(files));
  if (!checkBefore(home, initial, verifyInput)) return false;

  const verifyLock = beginWriter(files, txId);
  let raw;
  try {
    // Bootstrap may create state ancestors. Only those safe private
    // scaffolding directories can differ from the original directory plan.
    const journal = buildJournal(contextFiles(home), kind, entries, removeDirectories, txId);
    journal.dirs.forEach((row, i) => {
      const prior = initial.dirs[i].before;
      const scaffold = row.path && (row.path === STATE || STATE.startsWith(row.path + '/'));
      const expected = prior ?? (scaffold ? newDir() : null);
      requireSafe(row.before?.mode === expected?.mode && row.before?.gid === expected?.gid);
    });
    raw = encodeJournal(home, journal);
    writeJournal(home, journal, raw, verifyLock, () =>
      checkBefore(home, journal, verifyInput));
    writeAfter(home, readJournal(home, raw), () => {
      requireSafe(verifyLock().raw === raw);
      verifyInput?.();
    }, afterWrite);
  } catch (error) {
    const current = verifyLock().raw;
    if (current === null) {
      clearJournal(files, verifyLock, null, null, undefined);
    } else {
      requireSafe(current === raw);
      const journal = readJournal(home, raw);
      function verify() { requireSafe(verifyLock().raw === raw); }
      rollbackJournal(home, journal, verify, true);
      clearJournal(files, verifyLock, journal, raw, 'before');
    }
    throw error;
  }
  clearJournal(files, verifyLock, readJournal(home, raw), raw, 'after');
  return true;
}

export function applyContext(files, state, changes, profile, restore, afterWrite, gaps) {
  const entries = changes.map(({ path, before, after }) => ({ path, before, after }));
  entries.push(contextManifestEntry(files, state, changes, restore));
  function verifyInput() {
    if (profile) {
      requireSafe(profileText(files, 'core') === profile.core &&
        profileText(files, 'legacy') === profile.legacy &&
        JSON.stringify(readModules(files)) === JSON.stringify(profile.modules) &&
        JSON.stringify(readHosts(files)) === JSON.stringify(profile.hosts));
    }
    for (const change of changes) {
      requireSafe(change.after || change.targets.length === 1);
      requireSafe(files.targets(change.pair, !!(change.before || change.after))
        .length === change.targets.length);
    }
  }
  try {
    applyPlan(files, restore ? 'restore' : profile ? 'install' : 'uninstall',
      entries, [], path => { if (path !== MANIFEST) afterWrite?.(path); }, verifyInput);
  } catch (error) {
    if (error instanceof ContextRecoveryError) gaps.push(error.message);
    throw error;
  }
}

/**
 * Supply all fixed files and the union of local and target source files.
 * Every retained or written source must have mode 0600 in its after image.
 * Use contextManifestEntry for the manifest. Only source directories below the
 * profile root may be removed. afterWrite receives each changed file path after publication.
 * Returns false for a verified no-op and throws if the plan cannot be applied.
 * @param {ReturnType<typeof contextFiles>} files
 * @param {{entries: SyncRow[], removeDirectories?: string[]}} plan
 * @param {(path: string) => void} [afterWrite]
 */
export function applySyncContext(
  files, { entries, removeDirectories = [] }, afterWrite = undefined,
) {
  const byPath = new Map(entries.map(row => [row.path, row]));
  const tail = [...FILES.map(([path]) => path), MANIFEST, SOURCE_STATE];
  const ordered = [...entries.filter(row => !tail.includes(row.path)),
    ...tail.map(path => byPath.get(path))];
  requireSafe(ordered.every(Boolean) && byPath.size === entries.length);
  return applyPlan(files, 'sync', ordered, removeDirectories, afterWrite, undefined);
}

/** @typedef {{text: string, mode: number, gid: number} | null} FileImage */
/** @typedef {{path: string, before: FileImage, after: FileImage}} SyncRow */
