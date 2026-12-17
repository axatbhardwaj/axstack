import { readFileSync } from 'node:fs';
import { gitArgv, gitEnv } from './git-argv.js';
import rubric from './review-rubric.json';

const help = `Usage: axstack pr review --repo R --base B --head H [--receipt FILE] [--json]
Read only Git objects in R from the unique merge-base of B and H through H.
No writes, network calls or approval. --json compacts the default indented JSON.
--receipt reads JSON {digest, round (positive integer), lab, run (T3 run ID),
  angles: {angleId: response}, signals: {signalId: {disposition, evidence}},
  paths: {changedPath: note}}. Use the exact packet keys and nonblank strings.
Signals are heuristic prompts only. Exit 0 for complete supplied terms,
1 for input or Git errors, 2 for unknown ancestry or incomplete receipts.
--help shows this text.`;

function options(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json') args[key] = true;
    else if (['--repo', '--base', '--head', '--receipt'].includes(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  for (const key of ['--repo', '--base', '--head']) if (!args[key]) throw Error(`missing ${key}`);
  return args;
}

const hash = value => new Bun.CryptoHasher('sha256').update(JSON.stringify(value)).digest('hex');
const term = (status, evidence) => ({ status, evidence });

function git(repo, ...args) {
  const r = Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1' }, stdin: 'ignore',
  });
  const unrelated = args[0] === 'merge-base' && r.exitCode === 1;
  if (r.signalCode || (r.exitCode !== 0 && !unrelated)) {
    throw Error(`git ${args[0]} failed: ${r.stderr.toString().trim()}`);
  }
  return r.stdout;
}

const diff = ['diff', '--diff-algorithm=myers', '--inter-hunk-context=0', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', '--ignore-submodules=none'];

function changes(repo, mergeBase, head, files) {
  const raw = git(repo, ...diff, '--raw', '--no-abbrev', '-z', '-M', mergeBase, head, '--');
  const fields = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw).split('\0');
  const paths = new Set();
  for (let i = 0; i < fields.length - 1;) {
    const [before, after, oldId, id, status] = fields[i++].split(' ');
    const oldPath = fields[i++];
    const path = status.startsWith('R') ? fields[i++] : oldPath;
    paths.add(oldPath);
    paths.add(path);
    const oldBlob = before.startsWith(':100') ? oldId : null;
    files.push({ path, id: after.startsWith('100') ? id : null, oldId: oldBlob });
  }
  return [...paths].sort();
}

// Mask whole source before selecting added lines so block comments can span hunks.
function codeLines(source) {
  const tokens = /\/\/[^\n]*|\/\*[\s\S]*?(?:\*\/|$)|"(?:\\[\s\S]|[^"\\\n])*"|'(?:\\[\s\S]|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`|(?<![\w./])\/(?:\\.|[^/\\\s])+\/[dgimsuvy]*/g;
  return source.replace(tokens, token => /^\/[^/*]/.test(token) ? token : token.replace(/[^\n]/g, ' ')).split('\n');
}

const lineCount = source => source ? source.split('\n').length - Number(source.endsWith('\n')) : 0;

function signalsFor(repo, files) {
  const signals = [], seen = new Map();
  function add(kind, details) {
    signals.push({ kind, id: kind + ':' + hash(details), ...details });
  }
  function duplicate(kind, value, location) {
    const key = hash([kind, value]);
    const first = seen.get(key);
    if (!first) seen.set(key, location);
    else if (first.path !== location.path) add(kind, { first, ...location, fingerprint: key });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  // Count removed lines so each one excuses a single moved copy, not every duplicate.
  const removed = new Map();
  const remove = line => removed.set(line, (removed.get(line) ?? 0) + 1);
  for (const file of files) {
    const { id, oldId } = file;
    if (!oldId || id === oldId) continue;
    if (!id) {
      const bytes = git(repo, 'cat-file', 'blob', oldId);
      if (!bytes.includes(0)) for (const line of bytes.toString().split('\n')) remove(line.trim());
      continue;
    }
    file.patch = git(repo, ...diff, '-U0', oldId, id).toString().split('\n');
    let inHunk = false;
    for (const line of file.patch) {
      if (line.startsWith('@@ ')) inHunk = true;
      if (inHunk && line.startsWith('-')) remove(line.slice(1).trim());
    }
  }
  for (const { path, id, oldId, patch } of files) {
    if (!id || id === oldId) continue;
    const bytes = git(repo, 'cat-file', 'blob', id);
    if (bytes.includes(0)) continue;
    const source = bytes.toString();
    const lines = lineCount(source);
    if (lines > 400) {
      const prior = oldId ? lineCount(git(repo, 'cat-file', 'blob', oldId).toString()) : 0;
      if (prior <= 400 || lines - prior > 100) add('large-file', { path, lines });
    }
    const code = codeLines(source);
    let line = 0;
    const block = [];
    function inspect(text) {
      const location = { path, line: ++line };
      const key = text.trim();
      // A moved line keeps an existing reach-in but still counts toward duplication.
      const moved = key && removed.get(key) > 0;
      if (moved) removed.set(key, removed.get(key) - 1);
      for (const match of moved ? [] : code[line - 1].matchAll(/(?<![\w$])([\w$]+)\._[a-zA-Z]\w*/g)) {
        const [access, owner] = match;
        if (!['this', 'self', 'cls'].includes(owner)) add('private-reach', { ...location, access, column: match.index + 1 });
      }
      for (const match of code[line - 1].matchAll(/(?<![\w./])\/(?:\\.|[^/\\\s])+\/[dgimsuvy]*/g)) {
        duplicate('duplicate-regex', match[0], { ...location, column: match.index + 1 });
      }
      if (!text.trim()) return;
      block.push(text.trim());
      if (block.length > 6) block.shift();
      if (block.length === 6) duplicate('duplicate-block', block, location);
    }
    if (!oldId) {
      for (const text of source.split('\n')) inspect(text);
      continue;
    }
    let inHunk = false;
    for (const text of patch) {
      const hunk = /^@@ .*? \+(\d+)/.exec(text);
      if (hunk) {
        inHunk = true;
        line = Number(hunk[1]) - 1;
        block.length = 0;
      } else if (inHunk && text.startsWith('+')) inspect(text.slice(1));
    }
  }
  return signals;
}

const text = value => typeof value === 'string' && value.trim().length > 0;
const token = value => text(value) && !/[\s\p{Cc}\p{Cf}]/u.test(value);

function validateReceipt(file, packet) {
  if (!file) return term('n/a', { reason: 'no --receipt supplied' });
  const receipt = JSON.parse(readFileSync(file, 'utf8'));
  const errors = [];
  if (receipt?.digest !== packet.digest) errors.push('digest mismatch');
  if (!Number.isSafeInteger(receipt?.round) || receipt.round < 1) errors.push('invalid round');
  for (const key of ['lab', 'run']) if (!token(receipt?.[key])) errors.push('invalid ' + key);

  function coverage(field, keys, valid) {
    const entries = receipt?.[field];
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      errors.push(field + ' must be an object');
      return;
    }
    const expected = new Set(keys);
    for (const key of expected) {
      if (!Object.hasOwn(entries, key) || !valid(entries[key])) errors.push(`missing or invalid ${field}: ${key}`);
    }
    for (const key of Object.keys(entries)) if (!expected.has(key)) errors.push(`unexpected ${field}: ${key}`);
  }
  coverage('angles', Object.keys(packet.rubric), text);
  coverage('paths', packet.paths, text);
  coverage('signals', packet.signals.map(s => s.id), value => text(value?.disposition) && text(value?.evidence));
  return term(errors.length ? 'fail' : 'pass', { errors, digest: packet.digest });
}

// The packet CLI also needs the changed blobs for signals. Facts only need scope.
export function packetScope(repo, base, head, files = []) {
  const bases = git(repo, 'merge-base', '--all', base, head).toString().trim().split('\n').filter(Boolean);
  if (bases.length !== 1) return { bases };
  const [mergeBase] = bases;
  const paths = changes(repo, mergeBase, head, files);
  const scope = { base, mergeBase, head, paths };
  return { ...scope, digest: hash({ version: 1, ...scope }) };
}

export function main(argv) {
  try {
    if (argv.length === 1 && argv[0] === '--help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const repo = args['--repo'];
    const resolve = ref => git(repo, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim();
    const base = resolve(args['--base']), head = resolve(args['--head']);
    const files = [];
    const scope = packetScope(repo, base, head, files);
    const print = packet => console.log(JSON.stringify(packet, null, args['--json'] ? 0 : 2));
    if (!('mergeBase' in scope)) {
      print({ base, head, terms: { ancestry: term('unknown', { bases: scope.bases }) } });
      return 2;
    }
    const packet = { version: 1, ...scope, rubric, signals: signalsFor(repo, files) };
    const receipt = validateReceipt(args['--receipt'], packet);
    print({ ...packet, terms: { ancestry: term('pass', { bases: [scope.mergeBase] }), receipt } });
    return receipt.status === 'fail' ? 2 : 0;
  } catch (error) {
    console.error(`pr review: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
