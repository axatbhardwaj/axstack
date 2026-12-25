import { applySyncContext, contextManifestEntry } from './context-apply.js';
import { PROFILE, contextFiles, requireSafe } from './context-files.js';
import { SOURCE_STATE, journalDirectories } from './context-journal.js';
import { SOURCE_DIRS } from './context-layout.js';
import {
  confirmContextRepository, fetchContextProfile, resolveContextRevision,
} from './context-remote.js';
import {
  matchesSources, readLocalSources, readSourceState, sameRepo, sourceDigests,
} from './context-source-state.js';
import { LOCK, encode, loadState, sameFile, snapshot } from './context-state.js';
import { boundRepo } from './repo-binding.js';

function sourceEntries(local, sources) {
  const names = new Set(['core.md', 'legacy.md', ...local.keys(), ...sources.keys()]);
  return [...names].sort().map(name => {
    const before = local.get(name) ?? null;
    const after = sources.has(name) ? {
      text: sources.get(name), mode: 0o600, gid: before?.gid ?? process.getegid(),
    } : null;
    return { path: `${PROFILE}/${name}`, before, after };
  });
}

function sourceChanges(entries) {
  return entries.filter(row => !sameFile(row.before, row.after))
    .map(({ path, before, after }) => ({
      path, status: !after ? 'removed' : before ? 'updated' : 'added',
    }));
}

// A source-only apply ends the prior restore window. Record the current
// outputs on both sides of the v1 manifest so restore can remain render-only.
function checkpointManifest(files, manifest, changes) {
  const entries = changes.map(({ path, after, separator }) => {
    const image = snapshot(after, separator);
    return { path, before: image, after: image };
  });
  return { ...manifest, after: {
    text: encode(files.home, entries, false),
    mode: 0o600, gid: manifest.before?.gid ?? process.getegid(),
  } };
}

export function runSourceSync({ home, revision, apply, run, afterWrite }, render) {
  const gaps = [];
  let destinations = [];
  let target = null;
  let phase = 'Cannot open context state or another writer is active';
  try {
    const files = contextFiles(home);
    requireSafe(!files.inspect(LOCK));
    const { before, recorded } = readSourceState(files);

    phase = 'Cannot resolve the bound context repository and revision';
    const resolved = resolveContextRevision({ home, revision, run });
    if ('hold' in resolved) {
      if (resolved.rateLimited) phase = resolved.hold;
      throw new Error(phase);
    }
    target = resolved.revision;
    phase = 'The bound repository differs from the recorded source';
    requireSafe(!recorded || sameRepo(recorded.repo, resolved.record));

    phase = 'Cannot safely inventory context sources or destination directories';
    const local = readLocalSources(files, journalDirectories('sync'));

    phase = 'Cannot verify the complete context source tree';
    const localText = new Map([...local].map(([name, file]) => [name, file.text]));
    const fetched = fetchContextProfile({ home, resolved, local: localText, run });
    if ('hold' in fetched) {
      if (fetched.rateLimited) phase = fetched.hold;
      throw new Error(phase);
    }
    const { sources, profile } = fetched;
    const digests = sourceDigests(sources);
    const sameRevision = recorded?.commit === target;
    phase = 'The recorded digests differ from this revision';
    requireSafe(!sameRevision || Object.keys(digests).length ===
      Object.keys(recorded.files).length && Object.entries(digests).every(
        ([name, digest]) => recorded.files[name] === digest));

    const entries = sourceEntries(local, sources);
    const differing = entries.filter(row => row.before?.text !== row.after?.text);
    if (!recorded && differing.length) {
      gaps.push('Adoption requires local sources that match the target byte for byte');
      for (const { path } of differing) gaps.push(`Differs from target: ${path}`);
      return { action: 'held', revision: target, destinations, gaps };
    }
    phase = 'Local sources differ from the last sync and target';
    requireSafe(!differing.length || matchesSources(local, recorded.files));

    phase = 'Cannot safely preview the context render';
    const state = loadState(files);
    const planned = render(files, state, profile, gaps);
    destinations = planned.destinations;
    if (gaps.length) return { action: 'held', revision: target, destinations, gaps };

    const removeDirectories = SOURCE_DIRS.slice(1).filter(dir =>
      files.inspect(dir) && !entries.some(row =>
        row.after && row.path.startsWith(dir + '/')));
    const after = sameRevision ? before : {
      text: JSON.stringify({ version: 1, repo: resolved.record, commit: target,
        previousCommit: recorded?.commit ?? null, files: digests }) + '\n',
      mode: 0o600, gid: before?.gid ?? process.getegid(),
    };
    const changedSources = sourceChanges(entries);
    const sourceChanged = !sameFile(before, after) ||
      removeDirectories.length > 0 || changedSources.length > 0;
    let manifest = contextManifestEntry(files, state, planned.changes);
    if (sourceChanged && sameFile(manifest.before, manifest.after)) {
      manifest = checkpointManifest(files, manifest, planned.changes);
    }
    for (const { path, before, after } of planned.changes) {
      entries.push({ path, before, after });
    }
    entries.push(manifest, { path: SOURCE_STATE, before, after });

    // The commit read can be the last remote call, and the repository can change while it runs.
    if (removeDirectories.length || entries.some(row => !sameFile(row.before, row.after))) {
      phase = 'Cannot verify the bound repository before writing';
      const refused = confirmContextRepository({ home, record: resolved.record, run });
      if (refused) {
        if (refused.rateLimited) phase = refused.hold;
        throw new Error(phase);
      }
    }

    phase = 'Context inputs changed during sync planning';
    requireSafe(!files.inspect(LOCK));
    readSourceState(files);
    const again = readLocalSources(files, journalDirectories('sync'));
    requireSafe(again.size === local.size && [...again].every(([name, file]) =>
      sameFile(file, local.get(name))));
    phase = 'The context binding changed during sync';
    const binding = boundRepo(home, 'context');
    requireSafe('record' in binding && sameRepo(binding.record, resolved.record));
    phase = 'Context transaction stopped. Check context doctor and recover';
    let action = 'preview';
    if (apply) {
      action = applySyncContext(files, { entries, removeDirectories }, afterWrite)
        ? 'applied' : 'unchanged';
    }
    return { action, revision: target, sources: changedSources, destinations, gaps };
  } catch {
    gaps.push(phase);
    return { action: 'held', revision: target, destinations, gaps };
  }
}
