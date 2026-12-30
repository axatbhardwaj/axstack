import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { parseArgs } from 'node:util';
import { gitArgv, gitEnv, runGit } from '../review/git-argv.mjs';
import { compileGlob } from '../review/glob.mjs';
import { labOf } from '../review/labs.mjs';
import { decodeUtf8 } from '../review/strict-input.mjs';

const HELP = `Usage: node check.mjs --map <file> [--repo <path>]
  [--check-diff] [--export-isolation] [--json]

Validate an axstack-slices/1 map and print its topological waves.
A trailing slash gives a directory prefix. Ambiguous glob overlap fails closed.
--check-diff checks both ends of a rename against the assigned paths.
--export-isolation emits an isolation roster for the parallel waves.
Git checks require full history and bind starts to the base or dependency tips.`;

const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const isSha = value => typeof value === 'string'
  && (value.length === 40 || value.length === 64) && !/[^a-f0-9]/i.test(value);
const isId = value => typeof value === 'string'
  && /^[a-z0-9]/i.test(value) && !/[^a-z0-9._-]/i.test(value);
const isPath = value => typeof value === 'string' && value.isWellFormed()
  && !/^[a-z]:/i.test(value) && !/[\\\0]/.test(value)
  && value.replace(/\/$/, '').split('/').every(part => part && part !== '.' && part !== '..');
const asGlob = path => path.endsWith('/') ? path + '**' : path;

const ANY = Symbol('any character');
const NON_SLASH = Symbol('any character except slash');

// Model ordinary globs as transitions over characters. For braces, classes and
// extglobs keep the proven prefix and allow any suffix. This over-approximation
// can reject ambiguous ownership, but cannot prove disjointness by guessing.
function pathLanguage(glob) {
  const chars = [...glob];
  const edges = [[]];
  let state = 0;
  const step = (symbol, repeat = false) => {
    const next = edges.push([]) - 1;
    if (repeat) edges[state].push([state, symbol], [next, null]);
    else edges[state].push([next, symbol]);
    state = next;
  };
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i];
    if ((i === 0 && char === '!') || '{['.includes(char)
      || ('@?*+!'.includes(char) && chars[i + 1] === '(')) {
      step(ANY, true);
      break;
    }
    if (char === '*') {
      const start = i;
      while (chars[i + 1] === '*' && chars[i + 2] !== '(') i++;
      const recursive = i === start + 1 && (start === 0 || chars[start - 1] === '/')
        && (i + 1 === chars.length || chars[i + 1] === '/');
      if (recursive && chars[i + 1] === '/') {
        const skip = state;
        step(null);
        step(ANY, true);
        step('/');
        edges[skip].push([state, null]);
        i++;
      } else {
        step(recursive ? ANY : NON_SLASH, true);
      }
    } else {
      step(char === '?' ? NON_SLASH : char);
    }
  }
  // A file claim also conflicts with any path that needs it as a directory.
  const exact = state;
  step('/');
  step(ANY, true);
  edges[exact].push([state, null]);
  return edges;
}

function shareCharacter(left, right) {
  return left === right || left === ANY || right === ANY
    || (left === NON_SLASH && right !== '/') || (right === NON_SLASH && left !== '/');
}

function intersect(left, right) {
  const pending = [[0, 0]];
  const visited = new Set();
  while (pending.length) {
    const [a, b] = pending.pop();
    const key = a * right.length + b;
    if (visited.has(key)) continue;
    visited.add(key);
    if (a === left.length - 1 && b === right.length - 1) return true;
    for (const [next, symbol] of left[a]) {
      if (symbol === null) pending.push([next, b]);
    }
    for (const [next, symbol] of right[b]) {
      if (symbol === null) pending.push([a, next]);
    }
    for (const [nextA, symbolA] of left[a]) {
      if (symbolA === null) continue;
      for (const [nextB, symbolB] of right[b]) {
        if (symbolB !== null && shareCharacter(symbolA, symbolB)) pending.push([nextA, nextB]);
      }
    }
  }
  return false;
}

function pathConflicts(slices) {
  const claims = slices.flatMap(({ id, paths }) => paths.map(pattern => {
    const glob = asGlob(pattern);
    return { id, pattern, language: pathLanguage(glob) };
  }));
  const conflicts = [];
  for (let i = 0; i < claims.length; i++) {
    const left = claims[i];
    for (let j = i + 1; j < claims.length; j++) {
      const right = claims[j];
      if (left.id === right.id || !intersect(left.language, right.language)) continue;
      conflicts.push({ slices: [left.id, right.id], patterns: [left.pattern, right.pattern] });
    }
  }
  return conflicts;
}

function topologicalWaves(slices) {
  const pending = new Map(slices.map(slice => [slice.id, slice]));
  const waves = [];
  while (pending.size) {
    const wave = [...pending.values()]
      .filter(({ dependsOn }) => dependsOn.every(id => !pending.has(id)))
      .map(({ id }) => id);
    if (!wave.length) throw Error(`dependency cycle prevents scheduling: ${[...pending.keys()].join(', ')}`);
    waves.push(wave);
    for (const id of wave) pending.delete(id);
  }
  return waves;
}

export function validateSliceMap(input, { requireStart = false, requireTip = false } = {}) {
  if (!record(input) || input.version !== 'axstack-slices/1') throw Error('expected axstack-slices/1 map');
  if (!isSha(input.base)) throw Error('base must be a full commit SHA');
  labOf(input.writingLab);
  if (!Array.isArray(input.slices) || input.slices.length < 1 || input.slices.length > 12) {
    throw Error('map must contain 1 to 12 slices');
  }
  const slices = Array.from(input.slices, slice => {
    if (!record(slice) || !isId(slice.id)) throw Error('slice ID must be a safe identifier');
    const { id, paths, dependsOn = [], start, tip } = slice;
    if (!Array.isArray(paths) || !paths.length || !Array.from(paths).every(isPath)) {
      throw Error(`slice ${id} requires clean repo-relative paths or globs`);
    }
    if (!Array.isArray(dependsOn) || !Array.from(dependsOn).every(isId)
      || new Set(dependsOn).size !== dependsOn.length || dependsOn.includes(id)) {
      throw Error(`slice ${id} has invalid dependencies`);
    }
    if ((requireStart || start !== undefined) && !isSha(start)) throw Error(`slice ${id} requires a full start SHA`);
    if ((requireTip || tip !== undefined) && !isSha(tip)) throw Error(`slice ${id} requires a full tip SHA`);
    return { id, paths: [...paths], dependsOn: [...dependsOn], start, tip };
  });
  const ids = new Set(slices.map(({ id }) => id));
  if (ids.size !== slices.length) throw Error('slice IDs must be unique');
  for (const { id, dependsOn } of slices) {
    if (dependsOn.some(dependency => !ids.has(dependency))) throw Error(`slice ${id} references an unknown dependency`);
  }
  const waves = topologicalWaves(slices);
  const conflicts = pathConflicts(slices);
  if (conflicts.length) throw Object.assign(Error('slice paths can overlap'), { conflicts });
  return { base: input.base, writingLab: input.writingLab, slices, waves };
}

export function exportIsolation({ slices, waves }) {
  const writers = new Map(slices.map(({ id, start, tip }) => [id, { id, start, tip }]));
  return {
    groups: waves.filter(wave => wave.length >= 2).map(wave => ({
      complete: true, writers: wave.map(id => writers.get(id)),
    })),
  };
}

export function readSliceMap(path, options) {
  const data = decodeUtf8(readFileSync(path));
  if (data === null) throw Error('slice map is not valid UTF-8 JSON');
  return validateSliceMap(JSON.parse(data), options);
}

export function gitText(repo, ...args) {
  if (!repo) throw Error('repository path is empty');
  const run = runGit(repo, ...args);
  if (run.status !== 0) throw Error(`Git ${args[0]} failed in the specified repository`);
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(run.stdout);
}

export function resolveCommit(repo, ref, { full = false } = {}) {
  if (!ref || (full && !isSha(ref))) throw Error('expected a commit reference');
  const sha = gitText(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
  if (!isSha(sha) || (full && sha !== ref.toLowerCase())) throw Error(`invalid commit: ${ref}`);
  return sha;
}

export function requireWholeHistory(repo) {
  if (gitText(repo, 'rev-parse', '--is-shallow-repository').trim() !== 'false') {
    throw Error('cannot verify slice history in a shallow repository');
  }
  const grafts = gitText(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'info/grafts').replace(/\n$/, '');
  if (lstatSync(grafts, { throwIfNoEntry: false })) throw Error('cannot verify slice history with Git grafts');
  if (gitText(repo, 'replace', '--list').trim()) throw Error('cannot verify slice history with replace refs');
}

export function isAncestor(repo, ancestor, descendant) {
  const { status } = runGit(repo, 'merge-base', '--is-ancestor', ancestor, descendant);
  if (status !== 0 && status !== 1) throw Error('Git could not verify commit ancestry');
  return status === 0;
}

function sourceObjects(repo) {
  const objects = gitText(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
    .replace(/\n$/, '');
  if (!isAbsolute(objects) || /[\0\r\n]/.test(objects)) throw Error('cannot resolve source Git object directory');
  const format = gitText(repo, 'rev-parse', '--show-object-format').trim();
  if (format !== 'sha1' && format !== 'sha256') throw Error('unsupported Git object format');
  return { objects, format };
}

function isolatedGit(temp) {
  // Keep the source repository's objects, with no source config, refs,
  // attributes, merge drivers, replace refs, or inherited Git overrides.
  const env = {
    ...gitEnv(), HOME: temp, XDG_CONFIG_HOME: temp,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
    GIT_AUTHOR_NAME: 'Axstack', GIT_AUTHOR_EMAIL: 'merge@example.invalid',
    GIT_COMMITTER_NAME: 'Axstack', GIT_COMMITTER_EMAIL: 'merge@example.invalid',
    GIT_AUTHOR_DATE: '@0 +0000', GIT_COMMITTER_DATE: '@0 +0000',
  };
  const run = (...args) => {
    const [command, ...argv] = gitArgv('-c', 'core.attributesFile=/dev/null', ...args);
    return spawnSync(command, argv, {
      cwd: temp, env, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: Infinity,
    });
  };
  const read = (...args) => {
    const result = run(...args);
    if (result.status !== 0 || result.error) throw Error(`isolated Git ${args[0]} failed`);
    return result.stdout.toString('utf8').trim();
  };
  return { run, read };
}

export function mechanicalMerge(repo, base, tips) {
  const { objects, format } = sourceObjects(repo);
  const temp = mkdtempSync(join(tmpdir(), 'axstack-slices-merge-'));
  try {
    const { run, read } = isolatedGit(temp);
    read('init', '--quiet', '--bare', '--template=', `--object-format=${format}`);
    writeFileSync(join(temp, 'objects', 'info', 'alternates'), objects + '\n');
    let current = base;
    for (const tip of tips) {
      const fastForward = run('merge-base', '--is-ancestor', current, tip);
      if (!fastForward.error && fastForward.status === 0) {
        current = tip;
        continue;
      }
      if (fastForward.error || fastForward.status !== 1) throw Error('isolated Git could not check merge ancestry');
      const merged = run('merge-tree', '--write-tree', '--no-messages', current, tip);
      if (!merged.error && merged.status === 1) {
        return { status: 'conflict', action: 'dispatch-same-family-integrator', conflictingTip: tip };
      }
      if (merged.error || merged.status !== 0) throw Error('isolated Git merge-tree failed');
      const tree = merged.stdout.toString('utf8').trim();
      if (!isSha(tree)) throw Error('isolated Git did not return a merge tree SHA');
      // Both parents are needed so later tips can find their real merge bases.
      current = read('commit-tree', tree, '-p', current, '-p', tip, '-m', 'Axstack mechanical merge');
    }
    return { tree: read('rev-parse', '--verify', `${current}^{tree}`) };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export function requireMechanicalHistory(repo, target, allowedRefs) {
  const history = gitText(repo, 'rev-list', '--reverse', '--topo-order', '--parents',
    target, '--not', ...allowedRefs).trim();
  const verified = new Set(allowedRefs);
  for (const row of history.split('\n').filter(Boolean)) {
    const [commit, ...parents] = row.split(' ');
    const failure = `non-mechanical history at ${commit}`;
    if (parents.length < 2) throw Error(`${failure}: expected a merge commit`);
    for (const parent of parents) {
      if (verified.has(parent)) continue;
      if (!allowedRefs.some(ref => isAncestor(repo, parent, ref))) {
        throw Error(`${failure}: parent ${parent} is outside allowed history`);
      }
      verified.add(parent);
    }
    const [first, ...rest] = parents;
    const { tree } = mechanicalMerge(repo, first, rest);
    if (!tree || tree !== gitText(repo, 'rev-parse', '--verify', `${commit}^{tree}`).trim()) {
      throw Error(`${failure}: tree differs from the mechanical merge of its parents`);
    }
    verified.add(commit);
  }
}

function checkCommits(repo, base, slice, dependencies, ordered) {
  const { id } = slice;
  const start = resolveCommit(repo, slice.start, { full: true });
  const tip = resolveCommit(repo, slice.tip, { full: true });
  if (tip !== base && isAncestor(repo, tip, base)) throw Error(`map base already contains slice ${id} tip`);
  if (!isAncestor(repo, start, tip)) {
    throw Error(`slice ${id} start is not a verified ancestor of its tip`);
  }
  if (!dependencies.length && start !== base) throw Error(`slice ${id} start must equal the map base`);
  if (dependencies.length === 1 && start !== dependencies[0].tip.toLowerCase()) {
    throw Error(`slice ${id} start must equal its dependency tip`);
  }
  if (dependencies.length < 2) return;
  const depTips = dependencies.map(dep => dep.tip.toLowerCase());
  if (!isAncestor(repo, base, start) || depTips.some(tip => !isAncestor(repo, tip, start))) {
    throw Error(`slice ${id} start must descend from the map base and every dependency tip`);
  }
  const required = new Set(dependencies.map(dep => dep.id));
  // Reverse wave order visits a slice before any of its dependencies.
  for (const dep of ordered.toReversed()) {
    if (required.has(dep.id)) for (const parent of dep.dependsOn) required.add(parent);
  }
  const tips = ordered.filter(dep => required.has(dep.id)).map(dep => dep.tip.toLowerCase());
  const { tree } = mechanicalMerge(repo, base, tips);
  if (!tree || tree !== gitText(repo, 'rev-parse', '--verify', `${start}^{tree}`).trim()) {
    throw Error(`slice ${id} start does not match the mechanical merge of its dependencies`);
  }
  try {
    requireMechanicalHistory(repo, start, [base, ...depTips]);
  } catch (error) {
    throw Error(`slice ${id} start: ${error.message}`);
  }
}

function diffPaths(repo, { start, tip }) {
  const diff = ['diff-tree', '--no-renames', '--no-commit-id', '--ignore-submodules=none', '-r', '--name-only', '-z'];
  const paths = new Set(gitText(repo, ...diff, start, tip).split('\0').filter(Boolean));
  // Include reverted edits and compare merges against their in-range parents.
  const history = gitText(repo, 'rev-list', '--reverse', '--topo-order', '--parents', `${start}..${tip}`).trim();
  const line = new Set([start.toLowerCase()]);
  for (const row of history.split('\n').filter(Boolean)) {
    const [commit, ...parents] = row.split(' ');
    const inRange = parents.filter(parent => line.has(parent));
    if (inRange.length) line.add(commit);
    const comparisons = parents.length > 1 && inRange.length
      ? inRange.map(parent => [parent, commit])
      : [['-c', '--root', commit]];
    for (const args of comparisons) {
      for (const path of gitText(repo, ...diff, ...args).split('\0').filter(Boolean)) paths.add(path);
    }
  }
  return [...paths].sort();
}

export function checkSlices(repo, map, { checkDiff = false } = {}) {
  const base = resolveCommit(repo, map.base, { full: true });
  const byId = new Map(map.slices.map(slice => [slice.id, slice]));
  const ordered = map.waves.flat().map(id => byId.get(id));
  for (const slice of ordered) {
    checkCommits(repo, base, slice, slice.dependsOn.map(id => byId.get(id)), ordered);
  }
  if (!checkDiff) return;
  const outOfSlice = [];
  for (const slice of map.slices) {
    const allowed = slice.paths.map(path => {
      const matches = compileGlob(asGlob(path));
      return changed => changed === path || matches(changed);
    });
    const paths = diffPaths(repo, slice).filter(path => !allowed.some(matches => matches(path)));
    if (paths.length) outOfSlice.push({ id: slice.id, paths });
  }
  if (outOfSlice.length) throw Object.assign(Error('changed paths fall outside their slices'), { outOfSlice });
}

export function parseOptions(args, strings, switches = []) {
  const options = Object.fromEntries([
    ...strings.map(key => [key, { type: 'string' }]),
    ...['help', 'json', ...switches].map(key => [key, { type: 'boolean' }]),
  ]);
  const { values, tokens } = parseArgs({ args, options, tokens: true });
  if (new Set(tokens.map(({ name }) => name)).size !== tokens.length) throw Error('duplicate option');
  return values;
}

function main(args) {
  let json = args.includes('--json');
  try {
    const options = parseOptions(args, ['map', 'repo'], ['check-diff', 'export-isolation']);
    if (options.help) {
      console.log(HELP);
      return 0;
    }
    json = options.json;
    if (!options.map) throw Error('--map is required');
    const repo = options.repo ?? '.';
    const check = options['check-diff'];
    const exportRoster = options['export-isolation'];
    const useGit = check || exportRoster;
    const map = readSliceMap(options.map, { requireStart: useGit, requireTip: useGit });
    if (useGit) {
      requireWholeHistory(repo);
      checkSlices(repo, map, { checkDiff: check });
    }
    const result = { status: 'pass', waves: map.waves };
    if (exportRoster) result.isolation = exportIsolation(map);
    if (json) console.log(JSON.stringify(result));
    else {
      for (const [i, wave] of map.waves.entries()) console.log(`Wave ${i + 1}: ${wave.join(', ')}`);
      if (exportRoster) console.log(JSON.stringify(result.isolation));
    }
    return 0;
  } catch (error) {
    const result = { ...error, status: 'fail', reason: error.message };
    if (json || result.conflicts || result.outOfSlice) console.log(JSON.stringify(result));
    else console.error(`slices-check: ${result.reason}`);
    return 2;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
