import { readHosts } from './context-hosts.js';
import { readModules } from './context-modules.js';
import { rmdirSync, unlinkSync } from 'node:fs';
import { profileText } from './context-block.js';
import { requireSafe } from './context-files.js';
import {
  BACKUPS, LOCK, MANIFEST, backup, encode, loadState, sameFile, snapshot,
} from './context-state.js';

const pending = `${LOCK}/pending.json`;

export function applyContext(files, state, changes, profile, restore, afterWrite, gaps) {
  const { home } = files;
  const entries = restore ? state.entries : changes.map(change => ({
    path: change.path,
    before: snapshot(change.before, change.oldSeparator),
    after: snapshot(change.after, change.separator),
  }));
  const text = encode(home, entries, restore);
  const written = new Set();
  function verify() {
    requireSafe(files.inspect(LOCK)?.isDirectory() && loadState(files).raw === state.raw);
    if (profile) {
      requireSafe(profileText(files, 'core') === profile.core &&
        profileText(files, 'legacy') === profile.legacy &&
        JSON.stringify(readModules(files)) === JSON.stringify(profile.modules) &&
        JSON.stringify(readHosts(files)) === JSON.stringify(profile.hosts));
    }
    for (const change of changes) {
      const expected = written.has(change) ? change.after : change.before;
      requireSafe(sameFile(files.read(change.path), expected));
      requireSafe(files.targets(change.pair, !!expected).length === change.targets.length);
    }
  }

  files.directory(BACKUPS);
  files.directory(LOCK, true);
  try {
    verify();
    for (const change of changes) {
      backup(files, change.before, verify);
      backup(files, change.after, verify);
    }
    files.replace(pending, { text, mode: 0o600 }, verify);
    function ready() {
      verify();
      requireSafe(files.read(pending).text === text);
      for (const entry of entries) {
        for (const image of [entry.before, entry.after]) {
          if (image) files.inspect(`${BACKUPS}/${image.hash}`);
        }
      }
    }
    for (const change of changes) {
      if (sameFile(change.before, change.after)) continue;
      ready();
      files.directory(change.path.slice(0, change.path.lastIndexOf('/')));
      files.replace(change.path, change.after, ready);
      written.add(change);
      files.inspect(change.path, true);
      afterWrite?.(change.path);
    }
    files.replace(MANIFEST, { text, mode: 0o600 }, ready);
  } catch (error) {
    for (const change of [...written].reverse()) {
      try {
        // A changed source can abort the batch without invalidating prior outputs.
        function stillOurs() {
          requireSafe(files.inspect(LOCK)?.isDirectory());
          requireSafe(sameFile(files.read(change.path), change.after));
          requireSafe(files.targets(change.pair, !!change.after).length === change.targets.length);
        }
        stillOurs();
        files.replace(change.path, change.before, stillOurs);
      } catch {
        gaps.push(`${change.path} needs reconciliation`);
      }
    }
    throw error;
  } finally {
    if (!gaps.length) {
      if (files.inspect(pending)) unlinkSync(`${home}/${pending}`);
      if (files.inspect(LOCK)) rmdirSync(`${home}/${LOCK}`);
    }
  }
}
