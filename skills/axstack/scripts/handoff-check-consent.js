// Read-only comparison of a consent reference's repository and branch with a verified scope. Evidence only, never a grant.
// Each value is judged by the script that owns its rule; this file keeps no copy of another script's rule.
import { readFileSync } from 'node:fs';
import { checkReference, validRefname } from './consent-ref.js';
import { stableScope } from './forge-collect.js';
import { CLASSES } from './hold-check.js';
import { branchName, decodeUtf8, repoSlug } from './lib/strict-input.js';

export const TERMS = ['repo', 'branch'];
export const NOTE = 'evidence only, never a grant';
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const FLAGS = ['--input', '--json'];
const INPUT_KEYS = ['reference', 'target', 'forge'];
// A fixed valid repository, so that hold-check judges a branch candidate on its ref alone.
const SAMPLE_REPO = 'sample-owner/sample-repo';

const holdTarget = CLASSES.get('read-only').target;
// A value is a verified branch only when every owner accepts it.
const branchOk = s => branchName(s) !== null && validRefname(s) && holdTarget({ repo: SAMPLE_REPO, ref: s });
// consent-ref owns the reference schema: a reference it refuses is not comparable.
function referenceOk(reference) {
  try {
    checkReference({ reference, read: {} }, { now: 0 });
    return true;
  } catch {
    return false;
  }
}
// ASCII-only case fold over a parsed slug, so that no locale or Unicode mapping can make two names equal.
const asciiLower = s => Array.from(s, c => (c >= 'A' && c <= 'Z' ? String.fromCharCode(c.charCodeAt(0) + 32) : c)).join('');
const slugKey = slug => `${asciiLower(slug.owner)}/${asciiLower(slug.name)}`;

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
  {reference: <consent reference that consent-ref.js check accepts>,
   target: <hold step target that hold-check accepts: {repo, ref} | {repo, pr} | {repo, path} | {repo, runId}>,
   forge: <the saved forge-collect --input pair {pullRequest, recheck} | null>}
A non-object input, an unexpected top-level key, bad JSON or an unknown flag is invalid (exit 1). A reference,
target or forge read that is absent, malformed or incomparable never fails the input: its terms are unknown.

Owners decide first. If consent-ref refuses the reference, or hold-check's read-only target validator refuses
the target, both terms are unknown before anything else is read.

Owner rules, on every side (an invalid value on any side is unknown, never a pass):
  repository  strict-input repoSlug (GitHub owner and name rules) on the reference and the target, plus
              hold-check acceptance of the target. Compared case-insensitively by an ASCII-only fold.
  branch      accepted by strict-input branchName, consent-ref validRefname and hold-check (as the ref of a
              target in a fixed sample repository), so HEAD, FETCH_HEAD and refs/tags/v1 never pass.
  Values are never trimmed, case-folded, decoded or normalised before these checks, so look-alikes stay unknown.

Where the branch comes from: only a target of exactly {repo, ref} or {repo, pr}.
  {repo, ref}  its ref, compared exactly with the reference target. A forge read beside it is unknown.
  {repo, pr}   the base of the saved read pair, only when forge-collect's stableScope verifies two identical,
               well-formed reads of that same pull request number in that same repository, and the base
               passes the branch rule. A merge conflict does not invalidate the base. Any other read is unknown,
               including one the collector throws on.
  A path or run target names no branch. The caller owns the reads and their freshness: no provenance is
  claimed, and the helper reads no clock.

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
const unknown = (source, issue) => ({ source, state: 'unknown', issue });
const check = (source, ok, same, issue) => (ok ? { source, state: same ? 'pass' : 'fail' } : unknown(source, issue));

// Any mismatch fails; otherwise any unverified source or no source at all leaves the axis unknown.
function axis(name, sources, emptyIssue) {
  const states = sources.map(s => s.state);
  const state = states.includes('fail') ? 'fail' : !states.length || states.includes('unknown') ? 'unknown' : 'pass';
  return term(name, state, { comparison: COMPARISON[state], sources, ...(!sources.length && { issue: emptyIssue }) });
}

function repoTerm(reference, target) {
  const want = repoSlug(reference.repo);
  const have = repoSlug(target.repo);
  if (!want) return axis('repo', [unknown('reference', 'reference repo is not a valid slug')]);
  return axis('repo', [check('target-repo', have, have && slugKey(have) === slugKey(want), 'target repo is not a valid slug')]);
}

// A read the collector cannot even decode (it threw) is unavailable scope, so that hostile input stays unknown.
function verifiedBase(forge, request) {
  try {
    return stableScope(forge, request)?.baseRefName;
  } catch {
    return undefined;
  }
}

function branchTerm(reference, target, forge) {
  if (!branchOk(reference.target)) return axis('branch', [unknown('reference', 'reference target is not a valid branch')]);
  const hasForge = forge !== null && forge !== undefined;
  if (Object.hasOwn(target, 'ref')) {
    const sources = [check('typed-ref', branchOk(target.ref), target.ref === reference.target, 'ref is not a valid branch')];
    if (hasForge) sources.push(unknown('forge-base', 'a forge read verifies only a pull request target'));
    return axis('branch', sources);
  }
  if (Object.hasOwn(target, 'pr')) {
    if (!hasForge) return axis('branch', [unknown('forge-base', 'no forge read')]);
    // forge-collect owns the read: only a stable read of this pull request in this repository yields a base.
    const base = verifiedBase(forge, { repo: target.repo, number: target.pr });
    const verified = base !== undefined && branchOk(base);
    return axis('branch', [check('forge-base', verified, base === reference.target, 'the collector does not verify this read')]);
  }
  return axis('branch', [], 'target names no branch');
}

export function compare(input) {
  if (!isObject(input)) throw new Usage('input must be one JSON object');
  if (Object.keys(input).some(key => !INPUT_KEYS.includes(key))) throw new Usage('input has an unexpected key');
  const { reference, target, forge } = input;
  // Owners first: an input an owner refuses is incomparable, whatever else it carries.
  const refused = !referenceOk(reference) ? unknown('reference', 'consent-ref refuses the reference')
    : !holdTarget(target) ? unknown('target', 'hold-check refuses the target') : null;
  if (refused) return [axis('repo', [refused]), axis('branch', [refused])];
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
