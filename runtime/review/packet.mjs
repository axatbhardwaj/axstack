#!/usr/bin/env node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/review-packet.js (MIT, see LICENSE).
import { createHash } from 'node:crypto';
import { runGit } from './git-argv.mjs';
import rubric from './review-rubric.json' with { type: 'json' };
import { reviewLines } from './t3-review.mjs';

const help = `Usage: node packet.mjs --repo R --base B --head H [--json]
Read only Git objects in R from the unique merge-base of B and H through H.
Prints requestLine (paste into the reviewer's prompt) and replyLine (the
first line of the reviewer's final message; repeat it first if anything wakes
the reviewer afterwards) alongside the packet, rubric and signals.
No writes, network calls or approval. --json compacts the default indented JSON.
Signals are heuristic prompts only. Exit 0 for complete ancestry,
1 for input or Git errors, 2 for unknown ancestry.
--help shows this text.`;

function options(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json') args[key] = true;
    else if (['--repo', '--base', '--head'].includes(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  for (const key of ['--repo', '--base', '--head']) if (!args[key]) throw Error(`missing ${key}`);
  return args;
}

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const term = (status, evidence) => ({ status, evidence });

function git(repo, ...args) {
  const r = runGit(repo, ...args);
  const unrelated = args[0] === 'merge-base' && r.status === 1;
  if (r.signal || (r.status !== 0 && !unrelated)) {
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

// The packet CLI also needs the changed blobs for signals. Facts only need scope.
export function packetScope(repo, base, head, files = []) {
  const bases = git(repo, 'merge-base', '--all', base, head).toString().trim().split('\n').filter(Boolean);
  if (bases.length !== 1) return { bases };
  const [mergeBase] = bases;
  const paths = changes(repo, mergeBase, head, files);
  const scope = { base, mergeBase, head, paths };
  return { ...scope, digest: hash({ version: 1, ...scope }) };
}

// The full packet, or only {base, head, bases} without one unique merge-base.
function packetFor(repo, baseRef, headRef) {
  const [base, head] = [baseRef, headRef].map(ref =>
    git(repo, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').toString().trim());
  const files = [];
  const scope = packetScope(repo, base, head, files);
  if (!('mergeBase' in scope)) return { base, head, bases: scope.bases };
  return { version: 1, ...scope, ...reviewLines(scope), rubric, signals: signalsFor(repo, files) };
}

export function main(argv) {
  try {
    if (argv.length === 1 && argv[0] === '--help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const packet = packetFor(args['--repo'], args['--base'], args['--head']);
    const print = output => console.log(JSON.stringify(output, null, args['--json'] ? 0 : 2));
    if (!('mergeBase' in packet)) {
      const { base, head, bases } = packet;
      print({ base, head, terms: { ancestry: term('unknown', { bases }) } });
      return 2;
    }
    const terms = { ancestry: term('pass', { bases: [packet.mergeBase] }) };
    print({ ...packet, terms });
    return 0;
  } catch (error) {
    console.error(`pr review: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
