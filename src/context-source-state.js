import { PROFILE, contextFiles, requireSafe } from './context-files.js';
import { observeInventory } from './context-inventory.js';
import { SOURCE_STATE } from './context-journal.js';
import { isSourcePath } from './context-layout.js';
import { LOCK } from './context-state.js';
import { hashContent } from './manifest.js';

export const revisionSha = value => typeof value === 'string' &&
  value.length === 40 && /^[a-f0-9]+$/.test(value);

export function sameRepo(a, b) {
  return !!a && !!b && a.id === b.id && a.ownerId === b.ownerId &&
    a.fullName === b.fullName;
}

export function readSourceState(files) {
  const before = files.read(SOURCE_STATE);
  if (!before) return { before, recorded: null };
  const recorded = JSON.parse(before.text);
  const { version, repo, commit, previousCommit, files: digests } = recorded;
  const id = value => Number.isSafeInteger(value) && value > 0;
  requireSafe(
    version === 1 &&
      Object.keys(recorded).length === 5 &&
      repo &&
      Object.keys(repo).length === 3 &&
      id(repo.id) &&
      id(repo.ownerId) &&
      typeof repo.fullName === 'string' &&
      revisionSha(commit) &&
      (previousCommit === null || (revisionSha(previousCommit) && previousCommit !== commit)) &&
      digests &&
      typeof digests === 'object' &&
      !Array.isArray(digests) &&
      Object.hasOwn(digests, 'core.md') &&
      Object.entries(digests).every(
        ([name, hash]) => isSourcePath(name) && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash),
      ),
  );
  return { before, recorded };
}

export function readLocalSources(files, dirs = []) {
  const observe = () => observeInventory(files, [], dirs, true).listings;
  const listings = observe();
  const paths = [];
  for (const [dir, names] of listings) {
    for (const name of names) {
      const child = `${dir}/${name}`;
      if (listings.has(child)) continue;
      const path = child.slice(PROFILE.length + 1);
      requireSafe(isSourcePath(path));
      paths.push(path);
    }
  }
  const sources = new Map(paths.map(name => {
    const file = files.read(`${PROFILE}/${name}`);
    requireSafe(file);
    return [name, file];
  }));
  requireSafe(JSON.stringify([...observe()]) === JSON.stringify([...listings]));
  return sources;
}

export function sourceDigests(sources) {
  return Object.fromEntries([...sources].sort(([a], [b]) =>
    a < b ? -1 : 1).map(([name, text]) => [name, hashContent(text)]));
}

export function matchesSources(local, digests) {
  return local.size === Object.keys(digests).length &&
    [...local].every(([name, file]) => digests[name] === hashContent(file.text));
}

function interrupted(files) {
  // An unsafe writer entry still makes this operation interrupted.
  try {
    return !!files.inspect(LOCK);
  } catch {
    return true;
  }
}

function sourceModified(files, recorded) {
  try {
    const local = readLocalSources(files);
    return !matchesSources(local, recorded.files) ||
      [...local.values()].some(file => file.mode !== 0o600);
  } catch {
    return true;
  }
}

// A clean managed profile is unknown until a caller verifies its revision.
export function observeDoctorSource(home, pendingRender) {
  try {
    const files = contextFiles(home);
    if (interrupted(files)) return { state: 'interrupted', recorded: null };
    const { recorded } = readSourceState(files);
    let state = 'unknown';
    if (recorded && sourceModified(files, recorded)) state = 'locally-modified';
    else if (pendingRender) state = 'pending-render';
    else if (!recorded) state = 'unmanaged';
    return { state, recorded };
  } catch {
    return { state: 'unknown', recorded: null };
  }
}
