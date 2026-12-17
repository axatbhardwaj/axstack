import { gitArgv, gitEnv } from './git-argv.js';

export const HELP = `isolation: {groups:[{complete:true,writers:[{id,start,tip}, ...]}]}
List only T3-verified parallel writers with full start and tip commit SHAs.
Exclude serial work and race alternatives because their paths may overlap.
Read local Git objects only. Empty groups list or disjoint writers pass.
Shared paths within a group fail even after reverts. Both rename ends count.
Missing or incomplete evidence is unknown unless an overlap proves failure.`;

function git(repo, ...args) {
  const run = Bun.spawnSync(gitArgv('--no-replace-objects', '-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1' },
  });
  if (run.exitCode !== 0) throw new Error('Git history unavailable');
  return run.stdout.toString();
}

function writerPaths(repo, { start, tip }) {
  for (const sha of [start, tip]) {
    if (typeof sha !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(sha)
      || git(repo, 'cat-file', '-t', sha).trim() !== 'commit') return null;
  }
  git(repo, 'merge-base', '--is-ancestor', start, tip);
  const commits = git(repo, 'rev-list', '--no-merges', `${start}..${tip}`).trim();
  const paths = new Map();
  if (!commits) return paths;
  for (const commit of commits.split('\n')) {
    const fields = git(repo, 'diff-tree', '--root', '--no-commit-id', '-r', '-M',
      '--name-status', '-z', commit).split('\0');
    for (let i = 0; i < fields.length - 1;) {
      const count = fields[i++].startsWith('R') ? 2 : 1;
      for (let n = 0; n < count; n++) {
        const path = fields[i++];
        if (!paths.has(path)) paths.set(path, new Set());
        paths.get(path).add(commit);
      }
    }
  }
  return paths;
}

function inspectGroup(repo, group, index, overlaps) {
  const writers = group?.writers;
  if (!Array.isArray(writers)) return false;
  let complete = group.complete === true && writers.length >= 2;
  const ids = new Set();
  const owners = new Map();
  for (const writer of writers) {
    const id = typeof writer?.id === 'string' && writer.id.trim();
    if (!id) {
      complete = false;
      continue;
    }
    if (ids.has(id)) complete = false;
    ids.add(id);
    let paths;
    try {
      paths = writerPaths(repo, writer);
    } catch {
      // Keep checking other pairs because a proven overlap beats missing history.
      complete = false;
      continue;
    }
    if (!paths) {
      complete = false;
      continue;
    }
    for (const [path, commits] of paths) {
      const previous = owners.get(path) ?? [];
      const current = { id, commits: [...commits] };
      for (const other of previous) {
        if (other.id !== id) overlaps.push({ group: index, path, writers: [other, current] });
      }
      previous.push(current);
      owners.set(path, previous);
    }
  }
  return complete;
}

export function authorIsolation({ repo, roster }) {
  if (!Array.isArray(roster?.groups)) {
    return { status: 'unknown', evidence: { reason: 'missing roster' } };
  }
  if (!roster.groups.length) {
    return { status: 'pass', evidence: { reason: 'serial work only' } };
  }
  const overlaps = [];
  const incomplete = [];
  for (const [index, group] of roster.groups.entries()) {
    if (!inspectGroup(repo, group, index, overlaps)) incomplete.push(index);
  }
  if (overlaps.length) return { status: 'fail', evidence: { overlaps, incomplete } };
  if (incomplete.length) {
    return { status: 'unknown', evidence: { reason: 'incomplete roster', incomplete } };
  }
  return { status: 'pass', evidence: { groups: roster.groups.length } };
}
