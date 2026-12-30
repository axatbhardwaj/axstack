import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { gitArgv, gitEnv } from '../review/git-argv.mjs';
import { labOf } from '../review/labs.mjs';
import { gitText, isSha, parseOptions, readSliceMap, resolveCommit } from './check.mjs';

const HELP = `Usage: node integration.mjs [--repo <path>] --base <ref> --head <ref>
  (--tips <sha1,sha2,...> | --map <file>)
  --commander-lab <lab> --author-labs <lab1,...> [--json]

Recompute the merge in tip order, or in topological wave order from the map.
The map must name the same base commit. The resulting tree must equal head's tree.
Leads to same-family Integrator dispatch when the mechanical merge conflicts.`;

const MISMATCH = 'integrated head tree differs from deterministic mechanical merge';

export function orderedTips({ slices, waves }) {
  const tips = new Map(slices.map(({ id, tip }) => [id, tip]));
  return waves.flatMap(wave => wave.map(id => tips.get(id)));
}

export function integrationVerdict(expectedTree, actualTree, authorLabs, commanderLab) {
  if (expectedTree === actualTree) {
    return { status: 'pass', editFree: true, expectedTree, actualTree, authorLabs: [...authorLabs] };
  }
  const labs = new Map();
  for (const author of [...authorLabs, labOf(commanderLab)]) {
    const lab = labOf(author);
    if (!labs.has(lab)) labs.set(lab, author);
  }
  return {
    status: 'fail', editFree: false, expectedTree, actualTree, authorLabs: [...labs.values()], reason: MISMATCH,
  };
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

function mechanicalMerge(repo, base, tips) {
  const { objects, format } = sourceObjects(repo);
  const temp = mkdtempSync(join(tmpdir(), 'axstack-slices-merge-'));
  try {
    const { run, read } = isolatedGit(temp);
    read('init', '--quiet', '--bare', '--template=', `--object-format=${format}`);
    writeFileSync(join(temp, 'objects', 'info', 'alternates'), objects + '\n');
    let current = base;
    for (const tip of tips) {
      const fastForward = run('merge-base', '--is-ancestor', current, tip);
      if (fastForward.status === 0) {
        current = tip;
        continue;
      }
      if (fastForward.status !== 1) throw Error('isolated Git could not check merge ancestry');
      const merged = run('merge-tree', '--write-tree', '--no-messages', current, tip);
      if (merged.error || merged.status !== 0) {
        return { status: 'conflict', action: 'dispatch-same-family-integrator', conflictingTip: tip };
      }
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

function verify(options) {
  if ((options.map === undefined) === (options.tips === undefined)) throw Error('provide exactly one of --tips or --map');
  const repo = options.repo ?? '.';
  const base = resolveCommit(repo, options.base);
  const head = resolveCommit(repo, options.head);
  const commanderLab = labOf(options['commander-lab']);
  const authorLabs = options['author-labs']?.split(',') ?? [];
  if (!authorLabs.length) throw Error('--author-labs is required');
  for (const author of authorLabs) labOf(author);
  let tips;
  if (options.map !== undefined) {
    const map = readSliceMap(options.map, { requireTip: true });
    if (map.base.toLowerCase() !== base) throw Error('slice map base differs from --base');
    tips = orderedTips(map);
  } else {
    tips = options.tips.split(',');
  }
  tips = tips.map(tip => resolveCommit(repo, tip, { full: true }));
  const actualTree = gitText(repo, 'rev-parse', '--verify', `${head}^{tree}`).trim();
  const result = mechanicalMerge(repo, base, tips);
  return result.status === 'conflict'
    ? result
    : integrationVerdict(result.tree, actualTree, authorLabs, commanderLab);
}

function main(args) {
  let json = args.includes('--json');
  let result;
  try {
    const options = parseOptions(args, ['repo', 'base', 'head', 'tips', 'map', 'commander-lab', 'author-labs']);
    if (options.help) {
      console.log(HELP);
      return 0;
    }
    json = options.json;
    result = verify(options);
  } catch (error) {
    result = { status: 'fail', reason: error.message };
  }
  if (json || result.status === 'conflict' || result.editFree !== undefined) console.log(JSON.stringify(result));
  else console.error(`slices-integration: ${result.reason}`);
  return result.status === 'pass' ? 0 : 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
