import { SOURCE_DIRS } from './context-journal.js';
import { sameFile } from './context-state.js';

const sameDir = (a, b) => a?.mode === b?.mode && a?.gid === b?.gid;
const parentOf = path => path.substring(0, path.lastIndexOf('/'));
const nameOf = path => path.slice(path.lastIndexOf('/') + 1);

function matches(current, image, equal) {
  if (current === undefined || current === null || image === null) {
    return current === image;
  }
  return equal(current, image);
}

function checkListings(journal, observation, stages, foreign) {
  const { files, dirs, listings } = observation;
  const expected = new Map(SOURCE_DIRS.map(path => [path, new Set()]));
  const managed = new Set();
  function collect(rows, images) {
    for (const { path } of rows) {
      managed.add(path);
      if (images?.get(path)) {
        expected.get(parentOf(path))?.add(nameOf(path));
      }
    }
  }
  collect(journal.entries, files);
  collect(journal.dirs, dirs);
  for (const [path, names] of expected) {
    const listing = listings?.get(path);
    if (!dirs?.get(path)) {
      if (listing !== undefined || names.size) foreign.add(path);
      continue;
    }
    if (!Array.isArray(listing)) {
      foreign.add(path);
      continue;
    }
    const seen = new Set();
    for (const name of listing) {
      if (typeof name !== 'string' || name === '' || name === '.' ||
        name === '..' || name.includes('/') || name.includes('\0')) {
        foreign.add(path);
        continue;
      }
      const child = `${path}/${name}`;
      const stage = !managed.has(child) && stages?.has(child);
      if (seen.has(name) || (!names.has(name) && !stage)) {
        foreign.add(child);
      }
      seen.add(name);
    }
    for (const name of names) {
      if (!seen.has(name)) foreign.add(`${path}/${name}`);
    }
  }
}

// Classify a validated journal against one observation. The optional
// set contains exact HOME-relative stages verified by the writer.
export function classify(journal, observation, stages = undefined) {
  let allBefore = true;
  let allAfter = true;
  const foreign = new Set();
  function compare(rows, observed, equal) {
    for (const { path, before, after } of rows) {
      const current = observed?.get(path);
      const atBefore = matches(current, before, equal);
      const atAfter = matches(current, after, equal);
      allBefore &&= atBefore;
      allAfter &&= atAfter;
      const missingParent = path && current &&
        !observation.dirs?.get(parentOf(path));
      if ((!atBefore && !atAfter) || missingParent) {
        foreign.add(path);
      }
    }
  }
  compare(journal.entries, observation.files, sameFile);
  compare(journal.dirs, observation.dirs, sameDir);
  if (journal.kind === 'sync') {
    checkListings(journal, observation, stages, foreign);
  }
  const state = foreign.size ? 'foreign' :
    allAfter ? 'after' : allBefore ? 'before' : 'mixed';
  return { state, foreign: [...foreign] };
}
