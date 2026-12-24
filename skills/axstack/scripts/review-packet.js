import { readFileSync } from 'node:fs';
import { gitArgv, gitEnv } from './git-argv.js';
import { decodeUtf8 } from './lib/strict-input.js';
import { bindingLine, receiptLine } from './private-review.js';
import rubric from './review-rubric.json';

const help = `Usage: axstack pr review --repo R --base B --head H [--receipt FILE]
       [--requirements FILE] [--round N] [--json]
Read only Git objects in R from the unique merge-base of B and H through H.
No writes, network calls or approval. --json compacts the default indented JSON.
--receipt reads JSON {digest, round (positive integer), lab, run (T3 run ID),
  angles: {angleId: response}, signals: {signalId: {disposition, evidence}},
  paths: {changedPath: note}}. Use the exact packet keys and nonblank strings.
--requirements reads JSON {ticket, proof, excused} with exactly these keys:
  the approved ticket with one proof entry per requirementId, the SHA-256
  fingerprint of the proof record and the requirement IDs a Council exception
  excuses. Use ticket null for a peer PR without a ticket (proof may be null).
  The packet then prints requirements {id, name, kinds, expected, laterPr}
  (null without a ticket) and proof. The receipt must add verdict (APPROVE,
  REQUEST_CHANGES or INCOMPLETE), proof (the fingerprint judged),
  results: {requirementId: {result: Met|Not met|Not proven, checked}} and
  unrequested: [{change, note}] (may be empty). Without a ticket, name each
  requirement from the PR description. The comparison term reports errors,
  approves and flags. APPROVE needs every result Met. Only an excused or
  laterPr requirement may be Not proven. INCOMPLETE never completes a receipt.
  A complete receipt also prints receiptLine. End the reviewer's final message
  with that exact line and do not change the receipt afterwards except its run.
--round N (positive integer) prints bindingLine, which names the round, base,
  head and digest. Put it unchanged on its own line in both launch prompts.
  Take N from your own T3 history and count every attempted pair across
  restarts and replacement PRs, because nothing here stores it.
Signals are heuristic prompts only. Exit 0 for complete supplied terms,
1 for input or Git errors, 2 for unknown ancestry or incomplete receipts.
--help shows this text.`;

function options(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    if (Object.hasOwn(args, key)) throw Error(`duplicate argument: ${key}`);
    if (key === '--json') args[key] = true;
    else if (['--repo', '--base', '--head', '--receipt', '--requirements', '--round'].includes(key)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw Error(`missing value for ${key}`);
      args[key] = value;
    } else throw Error(`unexpected argument: ${key}`);
  }
  for (const key of ['--repo', '--base', '--head']) if (!args[key]) throw Error(`missing ${key}`);
  const round = args['--round'];
  const valid = !round || (/^[1-9]\d*$/.test(round) && Number.isSafeInteger(Number(round)));
  if (!valid) throw Error('invalid --round: expected a positive integer');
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

// Strict checks also refuse malformed Unicode. Plain mode stays lenient, because its output must not change.
function validateReceipt(receipt, packet, strict = false) {
  const readable = value => text(value) && (!strict || value.isWellFormed());
  const errors = [];
  if (!token(receipt?.digest) || receipt.digest !== packet.digest) errors.push('digest mismatch');
  if (!Number.isSafeInteger(receipt?.round) || receipt.round < 1) errors.push('invalid round');
  for (const key of ['lab', 'run']) if (!token(receipt?.[key]) || !readable(receipt[key])) errors.push('invalid ' + key);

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
  coverage('angles', Object.keys(packet.rubric), readable);
  coverage('paths', packet.paths, readable);
  coverage('signals', packet.signals.map(s => s.id), value => readable(value?.disposition) && readable(value?.evidence));
  return term(errors.length ? 'fail' : 'pass', { errors, digest: packet.digest });
}

const clean = value => text(value) && value.isWellFormed();
const list = (items, valid) => Array.isArray(items) && items.length > 0 && items.every(valid);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, ...keys) => object(value) && Object.keys(value).length === keys.length
  && keys.every(key => Object.hasOwn(value, key));

// Only what a comparison needs. The ticket check owns the full proof rules.
function usableProof(ticket) {
  const ids = ticket?.requirementIds, entries = ticket?.proof;
  return list(ids, clean) && new Set(ids).size === ids.length
    && list(entries, entry => ['name', 'expected'].every(key => clean(entry?.[key])) && list(entry.kinds, clean)
      && (entry.laterPr === undefined || clean(entry.laterPr)))
    && entries.length === ids.length && ids.every(id => entries.some(entry => entry.requirement === id));
}

function requirementErrors({ ticket, proof, excused }) {
  if (ticket !== null && !usableProof(ticket)) return ['ticket needs a usable proof entry for each requirement'];
  const errors = [];
  if (!(ticket === null && proof === null) && !(typeof proof === 'string' && /^[0-9a-f]{64}$/.test(proof))) {
    errors.push('proof must be a SHA-256 fingerprint');
  }
  if (!Array.isArray(excused) || ![...excused].every(id => ticket?.requirementIds.includes(id))) {
    errors.push('excused must list requirements of the ticket');
  }
  return errors;
}

function readStrict(file) {
  const content = decodeUtf8(readFileSync(file));
  if (content === null) throw Error(`${file} must be UTF-8 without BOM`);
  return JSON.parse(content);
}

function readRequirements(file) {
  const input = readStrict(file);
  const errors = exact(input, 'ticket', 'proof', 'excused')
    ? requirementErrors(input) : ['expected exactly ticket, proof and excused'];
  if (errors.length) throw Error(`invalid --requirements: ${errors.join(', ')}`);
  return input;
}

/** Match a reviewer's results to the approved ticket. Any error means the receipt is incomplete. */
export function validateResults(input) {
  const { ticket, receipt, proof, excused = [] } = input ?? {};
  const flags = ticket === null ? ['missing ticket'] : [];
  const errors = requirementErrors({ ticket, proof, excused });
  if (errors.length) return { errors, approves: false, flags };

  const { verdict, results, unrequested } = receipt ?? {};
  if (verdict === 'INCOMPLETE') errors.push('reviewer returned INCOMPLETE');
  else if (!['APPROVE', 'REQUEST_CHANGES'].includes(verdict)) errors.push('invalid verdict');
  if (receipt?.proof !== proof) errors.push('proof mismatch');

  const rows = object(results) ? results : {};
  const ids = ticket?.requirementIds ?? Object.keys(rows);
  const later = (ticket?.proof ?? []).filter(entry => entry.laterPr).map(entry => entry.requirement);
  if (!ids.length) errors.push('results need at least one requirement');
  for (const id of new Set([...ids, ...Object.keys(rows)])) {
    const row = rows[id];
    if (!Object.hasOwn(rows, id)) errors.push(`missing result: ${id}`);
    else if (!ids.includes(id)) errors.push(`unexpected result: ${id}`);
    else if (!clean(id) || !exact(row, 'result', 'checked') || !clean(row.checked)
      || !['Met', 'Not met', 'Not proven'].includes(row.result)) errors.push(`invalid result: ${id}`);
    else if (verdict === 'APPROVE' && row.result !== 'Met'
      && !(row.result === 'Not proven' && [...excused, ...later].includes(id))) {
      errors.push(`APPROVE with ${row.result}: ${id}`);
    }
  }
  if (Array.isArray(unrequested)
    && [...unrequested].every(item => exact(item, 'change', 'note') && clean(item.change) && clean(item.note))) {
    flags.push(...unrequested.map(item => `unrequested change: ${item.change}`));
  } else errors.push('unrequested must list {change, note} entries');
  return { errors, approves: errors.length === 0 && verdict === 'APPROVE', flags };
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
  return { version: 1, ...scope, rubric, signals: signalsFor(repo, files) };
}

/** Check receipts against the packet built from these revisions. Every problem is a failed term, never a throw. */
export function checkReceipts(repo, base, head, receipts) {
  if (!Array.isArray(receipts)) return [term('fail', { errors: ['receipts must be an array'] })];
  // Copying turns holes into missing receipts, so that none is skipped.
  const all = [...receipts];
  try {
    // Git reads an empty path as the current directory, and a missing revision would become a branch name.
    if (![repo, base, head].every(text)) throw Error('repository, base and head must be nonblank text');
    const packet = packetFor(repo, base, head);
    if ('mergeBase' in packet) return all.map(receipt => validateReceipt(receipt, packet, true));
    return all.map(() => term('fail', { errors: ['no unique merge-base'], bases: packet.bases }));
  } catch (error) {
    return all.map(() => term('fail', { errors: [error.message] }));
  }
}

export function main(argv) {
  try {
    if (argv.length === 1 && argv[0] === '--help') {
      console.log(help);
      return 0;
    }
    const args = options(argv);
    const file = args['--requirements'];
    const requirements = file ? readRequirements(file) : null;
    const packet = packetFor(args['--repo'], args['--base'], args['--head']);
    const print = output => console.log(JSON.stringify(output, null, args['--json'] ? 0 : 2));
    if (!('mergeBase' in packet)) {
      const { base, head, bases } = packet;
      print({ base, head, terms: { ancestry: term('unknown', { bases }) } });
      return 2;
    }
    const compared = requirements && {
      requirements: requirements.ticket?.proof.map(
        ({ requirement: id, name, kinds, expected, laterPr }) => ({ id, name, kinds, expected, laterPr })) ?? null,
      proof: requirements.proof,
    };
    const round = args['--round'];
    const binding = round && bindingLine({ ...packet, round });
    let line;
    const terms = { ancestry: term('pass', { bases: [packet.mergeBase] }), receipt: term('n/a', { reason: 'no --receipt supplied' }) };
    if (args['--receipt']) {
      // Plain receipts keep lenient decoding, because their output must not change.
      const receipt = requirements ? readStrict(args['--receipt']) : JSON.parse(readFileSync(args['--receipt'], 'utf8'));
      terms.receipt = validateReceipt(receipt, packet, requirements !== null);
      if (requirements) {
        const comparison = validateResults({ ...requirements, receipt });
        terms.comparison = term(comparison.errors.length ? 'fail' : 'pass', comparison);
        if ([terms.receipt, terms.comparison].every(({ status }) => status === 'pass')) line = receiptLine(receipt);
      }
    }
    print({ ...packet, ...compared, ...(binding && { bindingLine: binding }), ...(line && { receiptLine: line }), terms });
    return Object.values(terms).some(({ status }) => status === 'fail') ? 2 : 0;
  } catch (error) {
    console.error(`pr review: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
