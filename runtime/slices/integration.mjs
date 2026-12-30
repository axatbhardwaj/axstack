import { labOf } from '../review/labs.mjs';
import {
  checkSlices, gitText, isAncestor, mechanicalMerge, parseOptions, readSliceMap, requireWholeHistory, resolveCommit,
} from './check.mjs';

const HELP = `Usage: node integration.mjs [--repo <path>] --base <ref> --head <ref>
  (--tips <sha1,sha2,...> | --map <file>)
  --commander-lab <lab> --author-labs <lab1,...> [--json]

--map checks slice starts and changed paths before merging in topological wave order.
--tips checks tree equality and commit ancestry for the supplied tips.
The map must name the same base commit. The resulting tree must equal head's tree.
Leads to same-family Integrator dispatch when the mechanical merge conflicts.`;

const MISMATCH = 'integrated head tree differs from deterministic mechanical merge';

export function orderedTips({ slices, waves }) {
  const tips = new Map(slices.map(({ id, tip }) => [id, tip]));
  return waves.flatMap(wave => wave.map(id => tips.get(id)));
}

function uniqueLabs(authors) {
  const labs = new Map();
  for (const author of authors) {
    const lab = labOf(author);
    if (!labs.has(lab)) labs.set(lab, author);
  }
  return labs;
}

export function integrationVerdict(expectedTree, actualTree, authorLabs, commanderLab) {
  const commander = labOf(commanderLab);
  const labs = uniqueLabs(authorLabs);
  if (expectedTree === actualTree) {
    return { status: 'pass', editFree: true, expectedTree, actualTree, authorLabs: [...labs.values()] };
  }
  if (!labs.has(commander)) labs.set(commander, commander);
  return {
    status: 'fail', editFree: false, expectedTree, actualTree, authorLabs: [...labs.values()], reason: MISMATCH,
  };
}

function verify(options, proof) {
  if ((options.map === undefined) === (options.tips === undefined)) throw Error('provide exactly one of --tips or --map');
  proof.verifiedBy = options.map === undefined ? 'tips' : 'map';
  const repo = options.repo ?? '.';
  requireWholeHistory(repo);
  const base = proof.base = resolveCommit(repo, options.base);
  const head = proof.head = resolveCommit(repo, options.head);
  const commanderLab = labOf(options['commander-lab']);
  if (!options['author-labs']) throw Error('--author-labs is required');
  const authorLabs = uniqueLabs(options['author-labs'].split(','));
  const map = options.map === undefined ? null : readSliceMap(options.map, { requireStart: true, requireTip: true });
  const tips = proof.tips = (map ? orderedTips(map) : options.tips.split(','))
    .map(tip => resolveCommit(repo, tip, { full: true }));
  if (map) {
    if (map.base.toLowerCase() !== base) throw Error('slice map base differs from --base');
    if (!authorLabs.has(labOf(map.writingLab))) throw Error('map writing lab must be included in --author-labs');
    checkSlices(repo, map, { checkDiff: true });
  } else if (new Set(tips).size !== tips.length) {
    throw Error('duplicate commit in --tips');
  }
  for (const tip of tips) {
    if (!isAncestor(repo, base, tip)) throw Error(`base is not an ancestor of tip ${tip}`);
  }
  if (!isAncestor(repo, base, head)) throw Error('base is not an ancestor of head');
  const result = mechanicalMerge(repo, base, tips);
  if (result.status === 'conflict') return result;
  for (const tip of tips) {
    if (!isAncestor(repo, tip, head)) throw Error(`tip ${tip} is not an ancestor of head`);
  }
  const actualTree = gitText(repo, 'rev-parse', '--verify', `${head}^{tree}`).trim();
  return integrationVerdict(result.tree, actualTree, authorLabs.values(), commanderLab);
}

function main(args) {
  let json = args.includes('--json');
  let result;
  const proof = { verifiedBy: null, base: null, head: null, tips: null };
  try {
    const options = parseOptions(args, ['repo', 'base', 'head', 'tips', 'map', 'commander-lab', 'author-labs']);
    if (options.help) {
      console.log(HELP);
      return 0;
    }
    json = options.json;
    result = verify(options, proof);
  } catch (error) {
    result = { status: 'fail', reason: error.message, ...error };
  }
  if (json || result.status === 'conflict' || result.editFree !== undefined) {
    console.log(JSON.stringify({ ...result, ...proof }));
  }
  else console.error(`slices-integration: ${result.reason}`);
  return result.status === 'pass' ? 0 : 2;
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
