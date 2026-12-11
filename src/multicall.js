// Multicall CLI dispatcher for axstack subcommands and BusyBox argv[0] symlinks.
// Uses lazy dynamic imports so minimal installer fixtures (without skills/tools)
// continue to run install/check/uninstall cleanly while `bun build --compile`
// bundles every applet into one standalone executable.
import { readFileSync } from 'node:fs';
import { basename } from './posixpath.js';

export const APPLET_ALIASES = {
  'axstack-quota': 'quota',
  'axstack-pr': 'pr',
  'axstack-dispatch': 'dispatch',
  'axnet-load': 'load',
};

export const SUBCOMMANDS = ['quota', 'pr', 'dispatch', 'load'];

const PR_HELP = `Usage: axstack pr facts --repo <path> --base <ref> --head <ref>
       [--pr-file <json>] [--stops <file>] [--security] [--json]
(Delegates to pr-gate fact evaluation.)
--repo, --base, --head  Compare the merge-base to the resolved head in this checkout.
--pr-file  Read saved PR metadata for scope, head, checks and cross-lab review.
--stops    Add globs from {"stops":[...]} (default: .axstack/stops.json in base commit).
--security Allow review round 3, as for a changed stop path.
--json     Emit compact JSON (default: indented JSON).
--help     Show this help.
Exit 0: pass or n/a. Exit 1: argument, Git or input error. Exit 2: fail or unknown.`;

function aliasOf(candidate) {
  if (typeof candidate !== 'string' || !candidate) return null;
  const name = basename(candidate).replace(/\.js$/, '');
  return APPLET_ALIASES[name] ?? null;
}

export function resolveMulticall({ argv0 = process.argv0, argv = Bun.argv } = {}) {
  const fromBinary = aliasOf(argv0) ?? aliasOf(argv[1]) ?? aliasOf(argv[0]);
  if (fromBinary) return { applet: fromBinary, args: argv.slice(2), via: 'argv0' };
  const first = argv[2];
  if (SUBCOMMANDS.includes(first)) return { applet: first, args: argv.slice(3), via: 'subcommand' };
  return null;
}

function parsePrOptions([command, ...argv]) {
  if (command !== 'facts') throw Error('expected facts; see --help');
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json' || key === '--security') args[key] = true;
    else if (['--repo', '--base', '--head', '--pr-file', '--stops'].includes(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  for (const key of ['--repo', '--base', '--head']) if (!args[key]) throw Error(`missing ${key}`);
  return args;
}

function parseJsonObject(bytes, file) {
  const value = JSON.parse(bytes);
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw Error(`expected JSON object in ${file}`);
  return value;
}

async function runPrApplet(argv) {
  if (argv.length === 0 || argv.join(' ') === '--help' || argv.join(' ') === 'facts --help') {
    console.log(PR_HELP);
    return 0;
  }
  const { evaluatePrGate } = await import('../skills/axstack/scripts/pr-gate.js');
  const { gitArgv, gitEnv } = await import('../skills/axstack/scripts/git-argv.js');
  const runGit = (repo, ...args) => Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1' }, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe',
  });
  const git = (repo, ...args) => {
    const res = runGit(repo, ...args);
    if (res.exitCode !== 0 || res.signalCode) throw Error(`git ${args[0]} failed: ${res.stderr.toString().trim()}`);
    return new TextDecoder('utf-8', { fatal: true }).decode(res.stdout);
  };
  try {
    const args = parsePrOptions(argv);
    const repo = git(args['--repo'], 'rev-parse', '--show-toplevel').replace(/\n$/, '');
    const resolveRef = (ref) => git(repo, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`).trim();
    const base = resolveRef(args['--base']);
    const head = resolveRef(args['--head']);
    const merge = runGit(repo, 'merge-base', base, head);
    const mergeBase = merge.exitCode === 0 && !merge.signalCode ? merge.stdout.toString().trim() : null;
    const comparisonError = mergeBase ? '' : merge.stderr.toString().trim() || 'no common ancestor';
    let paths = [];
    if (mergeBase) {
      const records = git(repo, 'diff', '--numstat', '-z', '-M', '--no-relative', '--no-ext-diff',
        '--no-textconv', '--ignore-submodules=none', mergeBase, head, '--').split('\0');
      if (records.pop() !== '') throw Error('incomplete Git numstat output');
      const set = new Set();
      for (let i = 0; i < records.length; i++) {
        const row = records[i];
        const path = row.slice(row.indexOf('\t', row.indexOf('\t') + 1) + 1);
        if (path) set.add(path);
        else { set.add(records[++i]); set.add(records[++i]); }
      }
      paths = [...set].sort();
    }
    const readStops = () => {
      if (args['--stops']) return parseJsonObject(readFileSync(args['--stops'], 'utf8'), args['--stops']);
      if (!git(repo, 'ls-tree', '-z', '--name-only', base, '--', '.axstack/stops.json')) return { stops: [] };
      const blob = `${base}:.axstack/stops.json`;
      return parseJsonObject(git(repo, 'show', blob), blob);
    };
    const { stops } = readStops();
    if (!Array.isArray(stops) || !stops.every((p) => typeof p === 'string' && p.trim())) {
      throw Error('stops must be an array of non-empty glob strings');
    }
    const pr = args['--pr-file'] ? parseJsonObject(readFileSync(args['--pr-file'], 'utf8'), args['--pr-file']) : null;
    const facts = evaluatePrGate({ paths, head, stops, pr, comparisonError, security: args['--security'] });
    console.log(JSON.stringify({ base, head, mergeBase, ...facts }, null, args['--json'] ? 0 : 2));
    return facts.summary.fail || facts.summary.unknown ? 2 : 0;
  } catch (err) {
    console.error(`pr-gate: ${err.message}`);
    return 1;
  }
}

export async function runMulticall(route) {
  switch (route.applet) {
    case 'quota': {
      const { main } = await import('../skills/axstack/scripts/quota.js');
      return await main(route.args);
    }
    case 'dispatch': {
      const { main } = await import('../skills/axstack/scripts/dispatch.js');
      return await main(route.args);
    }
    case 'pr':
      return await runPrApplet(route.args);
    case 'load': {
      Bun.argv.splice(2, Bun.argv.length - 2, ...route.args);
      // Constant template literal is folded by `bun build --compile` while keeping
      // tools/axnet-load/ outside jsconfig.json's checkJs surface.
      await import(`${'../tools/axnet-load/axnet-load.js'}`);
      return undefined;
    }
    default:
      throw Error(`unknown multicall applet: ${route.applet}`);
  }
}
