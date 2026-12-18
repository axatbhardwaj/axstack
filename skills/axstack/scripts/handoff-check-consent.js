// Read-only comparison of a consent reference's repository and branch with a verified scope. Evidence only, never a grant.
import { readFileSync } from 'node:fs';
import { validRefname } from './consent-ref.js';
import { TERMS as FORGE_TERMS } from './forge-collect.js';

export const TERMS = ['repo', 'branch'];
export const NOTE = 'evidence only, never a grant';
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const FLAGS = ['--input', '--json'];
const INPUT_KEYS = ['reference', 'target', 'forge'];

// ---- strict-input interface: a local copy until scripts/lib/strict-input.js merges, then one import ----
// Same names and behaviour as the shared module: null means unknown, and nothing is trimmed or normalised.
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
function decodeUtf8(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return null;
  try { return UTF8.decode(bytes); } catch { return null; }
}
const SLUG_PART = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
function repoSlug(s) {
  if (typeof s !== 'string') return null;
  const parts = s.split('/');
  if (parts.length !== 2 || !parts.every(part => SLUG_PART.test(part) && part !== '.' && part !== '..')) return null;
  return { owner: parts[0], name: parts[1] };
}
const BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
function branchName(s) {
  if (typeof s !== 'string' || !BRANCH.test(s)) return null;
  if (s.includes('..') || s.includes('//') || s.includes('@{')) return null;
  if (s.endsWith('/') || s.endsWith('.') || s.endsWith('.lock')) return null;
  return s;
}
// ---- end strict-input interface ----

// A branch must pass both the shared grammar and consent-ref's refname check.
const branchOk = s => branchName(s) !== null && validRefname(s);
const repoOk = s => repoSlug(s) !== null;

export const HELP = `Usage:
  bun --no-env-file scripts/handoff-check-consent.js compare --input FILE [--json]
  bun --no-env-file scripts/handoff-check-consent.js [compare] --help

compare reads one JSON object from --input (- for stdin, at most 4 MiB, strict UTF-8 with no byte order mark;
any invalid byte, even in an ignored field, is invalid input) and compares a consent reference's
repository and branch with a verified scope. It reads only that file or stdin, writes nothing and uses no network
and no GitHub CLI. It never creates, stores or widens consent.
  --input  input file path, or - for stdin (required)
  --json   print {schemaVersion:1, tool, mode, terms, note, grantsAuthority:false}
           instead of text lines "<term> <state> <evidence JSON>"

Input schema (closed top level; each key may be absent or null):
  {reference: <consent reference as consent-ref.js defines it; only repo and target are read>,
   target: <hold step target, exactly one of {repo, ref} | {repo, pr} | {repo, path} | {repo, runId}, or null>,
   forge: <forge-collect collect --json output | null>}
A non-object input, an unexpected top-level key, bad JSON or an unknown flag is invalid (exit 1). A reference,
target or forge read that is absent, malformed or incomparable never fails the input: its terms are unknown.

Grammar, on the reference, the target and the forge base alike (an invalid value on any side is unknown):
  repository  owner/name, each part [A-Za-z0-9][A-Za-z0-9._-]{0,99}, never . or ..
  branch      [A-Za-z0-9][A-Za-z0-9._/-]{0,199} with no .., //, @{, trailing / or ., or .lock suffix, and also
              consent-ref's refname check (no component starting with . or ending in .lock)
  Values are never trimmed, case-folded, decoded or normalised before these checks, so look-alikes stay unknown.

Where the verified scope comes from:
  repo     target.repo of a typed target (exactly two keys: repo and ref, pr, path or runId), compared
           case-insensitively with reference.repo. Any other key set is no typed target.
  branch   only a target of exactly {repo, ref} or {repo, pr}, with no other key. The ref of a {repo, ref}
           target, compared exactly; and for either shape, the forge read's baseRefName (from the head-base
           term evidence). Freshness: the forge base counts only from a stable double read: tool forge-collect,
           mode collect, schemaVersion 1; the complete term set (${FORGE_TERMS.join(', ')}),
           each exactly once in that order, each exactly {term, state, evidence} with a known state and an
           evidence object; blockers equal to the fail and unknown terms in order; reads.pullRequest and
           reads.recheck both null; no term evidence carrying firstState or malformed; and a valid baseRefName.
           This holds even when head-base fails for another reason, such as a conflicting pull request.
           The helper reads no clock: the caller owns the read's age.
           A path or run target, a null target, mixed or extra keys, a pr that is not a positive safe integer,
           or a pull request target without a stable read names no verified branch. The pull request number
           is not compared: references carry none.

Terms, in this order: ${TERMS.join(', ')} ({term, state, evidence}; state pass|fail|unknown).
  Each axis fails when any verified source mismatches, is unknown when any source is absent, malformed or
  unverified (or none exists), and passes only when every source matches. evidence.comparison is
  match|mismatch|unknown; evidence holds fixed labels only and never echoes a repository, branch or other value.

Exit 0 only when both terms pass, 1 for invalid input or usage, 2 for any fail or unknown.
Output is ${NOTE}: it always carries grantsAuthority:false and never grants authority.`;

class Usage extends Error {}

const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const term = (name, state, evidence) => ({ term: name, state, evidence });
const COMPARISON = { pass: 'match', fail: 'mismatch', unknown: 'unknown' };
const check = (source, ok, same, issue) => ({ source, state: !ok ? 'unknown' : same ? 'pass' : 'fail', ...(!ok && { issue }) });

// Any mismatch fails; otherwise any unverified source or no source at all leaves the axis unknown.
function axis(name, sources, emptyIssue) {
  const states = sources.map(s => s.state);
  const state = states.includes('fail') ? 'fail' : !states.length || states.includes('unknown') ? 'unknown' : 'pass';
  return term(name, state, { comparison: COMPARISON[state], sources, ...(!sources.length && { issue: emptyIssue }) });
}

// A typed target is exactly {repo, <kind>} as hold-check defines it; any other key set is no scope.
const TARGET_KINDS = ['ref', 'pr', 'path', 'runId'];
function targetKind(target) {
  if (!isObject(target)) return null;
  const keys = Object.keys(target);
  return keys.length === 2 && keys.includes('repo') ? (TARGET_KINDS.find(kind => keys.includes(kind)) ?? null) : null;
}

function repoTerm(reference, target) {
  const want = isObject(reference) && repoOk(reference.repo) ? reference.repo : null;
  if (!want) return axis('repo', [{ source: 'reference', state: 'unknown', issue: 'reference repo is absent or invalid' }]);
  if (!targetKind(target)) return axis('repo', [], 'no typed target');
  const have = repoOk(target.repo) ? target.repo : null;
  return axis('repo', [check('target-repo', have, have?.toLowerCase() === want.toLowerCase(), 'target repo is absent or invalid')]);
}

// A forge term has exactly term, state and evidence, with a known state and an evidence object.
const FORGE_STATES = ['pass', 'fail', 'unknown', 'n/a'];
const forgeTermOk = (t, i) => isObject(t) && Object.keys(t).length === 3 && t.term === FORGE_TERMS[i]
  && FORGE_STATES.includes(t.state) && isObject(t.evidence);

// The base counts only from forge-collect's complete term set, in order, from two identical successful reads.
function forgeBase(forge) {
  if (!isObject(forge) || forge.tool !== 'forge-collect' || forge.mode !== 'collect' || forge.schemaVersion !== 1) {
    return { issue: 'not a forge-collect read' };
  }
  const { terms, blockers } = forge;
  if (!Array.isArray(terms) || terms.length !== FORGE_TERMS.length || !terms.every(forgeTermOk)) {
    return { issue: 'not the complete term set in order' };
  }
  const expected = terms.filter(t => t.state === 'fail' || t.state === 'unknown').map(t => t.term);
  if (!Array.isArray(blockers) || blockers.length !== expected.length || !blockers.every((b, i) => b === expected[i])) {
    return { issue: 'blockers disagree with terms' };
  }
  if (!isObject(forge.reads) || forge.reads.pullRequest !== null || forge.reads.recheck !== null) return { issue: 'a read failed' };
  if (terms.some(t => 'firstState' in t.evidence)) return { issue: 'reads differ' };
  if (terms.some(t => 'malformed' in t.evidence)) return { issue: 'read is malformed' };
  const base = terms[FORGE_TERMS.indexOf('head-base')].evidence.baseRefName;
  return branchOk(base) ? { base } : { issue: 'base is absent or not a valid branch name' };
}

function branchTerm(reference, target, forge) {
  const want = isObject(reference) && branchOk(reference.target) ? reference.target : null;
  if (!want) return axis('branch', [{ source: 'reference', state: 'unknown', issue: 'reference target is absent or invalid' }]);
  const kind = targetKind(target);
  if (!kind) return axis('branch', [], 'no typed target');
  if (kind !== 'ref' && kind !== 'pr') return axis('branch', [], 'target names no branch');
  const hasRef = kind === 'ref';
  const hasPr = kind === 'pr';
  const sources = [];
  if (hasRef) sources.push(check('typed-ref', branchOk(target.ref), target.ref === want, 'ref is null or invalid'));
  if (hasPr && !(Number.isSafeInteger(target.pr) && target.pr > 0)) {
    sources.push({ source: 'target-pr', state: 'unknown', issue: 'pr is not a positive integer' });
  }
  if (forge !== null && forge !== undefined) {
    const { base, issue } = forgeBase(forge);
    sources.push(check('forge-base', base, base === want, issue));
  } else if (hasPr) {
    sources.push({ source: 'forge-base', state: 'unknown', issue: 'no verified forge read' });
  }
  return axis('branch', sources);
}

export function compare(input) {
  if (!isObject(input)) throw new Usage('input must be one JSON object');
  if (Object.keys(input).some(key => !INPUT_KEYS.includes(key))) throw new Usage('input has an unexpected key');
  const { reference, target, forge } = input;
  return [repoTerm(reference, target), branchTerm(reference, target, forge)];
}

function parse(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'compare') throw new Usage('pass the compare mode; use --help');
  const options = { json: false };
  const seen = new Set();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    // Check the closed flag list before reading a value so that no unknown argument is echoed.
    if (!FLAGS.includes(flag)) throw new Usage('unknown argument; use --help');
    if (seen.has(flag)) throw new Usage(`${flag} given twice`);
    seen.add(flag);
    if (flag === '--json') { options.json = true; continue; }
    const value = rest[++i];
    if (value === undefined) throw new Usage(`${flag} needs a value`);
    options.input = value;
  }
  if (!options.input) throw new Usage('--input is required');
  return options;
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('input is larger than 4 MiB');
  const text = decodeUtf8(bytes);
  if (text === null) throw new Usage('input is not valid UTF-8');
  try { return JSON.parse(text); } catch { throw new Usage('input is not valid JSON'); }
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    const help = argv.length === 1 ? argv[0] === '--help' : argv.length === 2 && argv[0] === 'compare' && argv[1] === '--help';
    if (help) { io.stdout(`${HELP}\n`); return 0; }
    const options = parse(argv);
    const terms = compare(readInput(options.input));
    const out = { schemaVersion: 1, tool: 'handoff-check-consent', mode: 'compare', terms, note: NOTE, grantsAuthority: false };
    io.stdout(options.json ? `${JSON.stringify(out)}\n`
      : `${terms.map(t => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\n${NOTE}\ngrantsAuthority false\n`);
    return terms.every(t => t.state === 'pass') ? 0 : 2;
  } catch (error) {
    io.stderr(`handoff-check-consent error: ${error instanceof Usage ? error.message : 'could not read input'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
