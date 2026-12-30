import { runSync } from './lib/process.mjs';
import { createHash } from 'node:crypto';
// Handoff check: before a run stops with a hold or a question, run the real read-only helpers through their CLIs
// and record the decisions. It composes hold-check, tracker-receipt, consent-ref, forge-collect and decision-record
// and reimplements none of them. The Wait record's typed dependency.pr is the only forge selector. It never grants
// authority.
import { closeSync, constants, fstatSync, fsyncSync, lstatSync,
  openSync, readFileSync, renameSync, unlinkSync,
  writeFileSync } from 'node:fs';
import { parseRequest } from './lib/forge-collect.mjs';
import { CLASSES, classifyInput } from './lib/hold-check.mjs';
import { decodeUtf8 } from './lib/strict-input.mjs';
import { parseExpect } from './lib/tracker-receipt.mjs';
import { MAX_BLOCK, validateWaitRecord } from './wait.mjs';

export const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
const MAX_INPUT_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
const INPUT_KEYS = ['hold', 'tracker', 'consent', 'decisions'];
const TRACKER_KEYS = ['expect', 'receipt', 'maxAgeSeconds', 'accounts'];
const CONSENT_USE = 'evidence for the parent, never a grant';
const NOT_COMPARED = 'scope not compared here';

const help = `Usage:
  node handoff.mjs check --input FILE|- --decisions PATH [--json]
  node handoff.mjs [check] --help

Run before a run stops with a hold or a question, so that a source, a script or standing consent answers
first. Spawns each helper CLI below with the same Node runtime and never reimplements one.
  --input      one JSON object (- for stdin, at most 6 MiB, strict UTF-8 with no BOM)
  --decisions  decision-record.mjs store (see its --help for file rules)
               Use <run-dir>/decisions.json beside progress.md.
               A non-*.json path or an empty, . or .. segment is
               invalid input (exit 1) before any check runs.
  --json       print {schemaVersion:1, tool:"handoff-check", mode:"check", terms, grantsAuthority:false}
               instead of text lines "<term> <state> <evidence JSON>" and a final "grantsAuthority false"
Every argument is parsed before any I/O: an unknown, repeated or valueless flag or a positional exits 1.

Input schema (closed: an unknown key or a wrong type is invalid input, exit 1; errors name fields, never values):
  {hold:      {record, step, grants}   hold-check.mjs classify input: the run's Wait v2 record and proposed step,
   tracker?:  {expect, receipt?, maxAgeSeconds?, accounts?: {work?, personal?}}
              present when the stop asks a tracker question; expect is tracker-receipt.mjs --expect
   consent?:  consent-ref.mjs check input {reference, request, read}
   decisions: [decision, ...]          decision-record.mjs record decisions for this stop}
  The retired forge key is invalid input (exit 1): hold.record.dependency.pr selects the pull request.

Terms, in this fixed order: ${TERMS.join(', ')} (state pass|fail|unknown|n/a).
  hold     hold-check.mjs classify on hold. pass only for decision reversible-step; a hold fails and its
           holdCode is in evidence. Always applicable.
  tracker  tracker-receipt.mjs check --expect for a tracker question; n/a without one. A missing receipt is
           unknown and evidence.missing names the read ("tracker read of <expect>").
  consent  consent-ref.mjs check when hold-check holds with holdCode consent, or holds and a consent reference is
           given; n/a otherwise. Always unknown ("scope not compared here"), never pass: consent-ref's result
           (evidence.reference: pass, fail or unknown) is evidence for the parent, never a grant, as evidence.use
           says. A missing reference is unknown ("consent reference read").
  forge    forge-collect.mjs collect --repo --pr (live) on hold.record.dependency.pr, the only selector: null (no PR
           dependency) or a closed {repo, number} that forge-collect.mjs parseRequest accepts. Unknown with zero gh
           calls unless wait.mjs validateWaitRecord accepts a waiting-turn record (including dependency.id),
           dependency.pr is present (a record without it is legacy, never read as null), hold-check's shape and
           authority-source terms pass and step.target is a hold-check read-only target shape (so an untyped target
           such as {pr: 8} holds). A {repo, pr} step.target also leaves forge unknown with zero calls when it names
           another pull request (owner/name ASCII case-folded, number exact; beside null any such PR) or parseRequest
           rejects it. Otherwise null is n/a and {repo, number} reads that pull request only; pass
           needs forge-collect's two complete matching reads (evidence.blockers lists its fail or unknown terms).
           The tracker and untyped leaves never select or veto.
           Trust boundary: a wrong dependency.pr is the producer's defect, and wait.mjs build rejects every
           contradiction its owners can establish.
  record   decision-record.mjs record --file <--decisions>. Runs last
           to record decisions before a hold or question reaches a
           parent. An empty list is unknown ("no decision to record")
           and writes nothing. Successful recording writes a snapshot
           only for a valid waiting-turn record with dependency.pr and
           canonical JSON at most ${MAX_BLOCK} bytes, when replay
           preserves the hold decision, hold code and every term state.
           If the snapshot write fails, this term fails. Decisions
           already recorded remain in the store.

Snapshot: replace the final .json in --decisions with .handoff.json.
  {schemaVersion:1, runId, recordSha256, step, grants, tracker,
   decisions:[{id, revision}, ...], grantsAuthority:false}
  recordSha256 hashes the Wait record as UTF-8 JSON with recursively
  sorted object keys, original array order and no whitespace. step
  and grants come from the classified hold input. An unrecognized
  target becomes {} when that preserves the verdict. tracker is null
  or {expect}, validated by tracker-receipt.mjs. Receipt options apply
  to the current check only. Decisions are the references from this
  successful batch, including identical retries.
  The snapshot excludes consent input and tracker receipt bodies.
A helper that cannot start, exits 1, times out (${TIMEOUT_MS / 1000} s) or prints no valid output is unknown; a
helper's fail term makes the term fail, else its unknown term makes it unknown. Evidence carries exit codes, term
names, hold codes and identities only: no message text, receipt or reference value is printed.

Freshness: none of its own. tracker-receipt judges the read against the current time (default 900 s age),
consent-ref reads the clock once and forge-collect reads the forge twice now.
Files and services: reads --input; spawns hold-check.mjs, tracker-receipt.mjs and consent-ref.mjs (no writes, no
network), forge-collect.mjs (two read-only gh api graphql queries, only for a typed dependency.pr, with GH_HOST
pinned to github.com and GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN and GH_REPO removed from its environment) and
decision-record.mjs, which writes --decisions with a temp file and
PATH.lock. The snapshot uses the same ownership, 0600 regular file
and parent directory rules. It rejects symlinks and uses a private
temp file and atomic rename into place.
No Git, SSH or T3 calls.
Nothing grants, unblocks or persists consent: output never grants authority and always carries grantsAuthority:false.
Exit codes: 0 every applicable term passes, 1 invalid input or usage, 2 any fail or unknown (a hold included).`;

class Usage extends Error {}
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const term = (name, state, evidence) => ({ term: name, state, evidence });

function closed(value, keys, field) {
  if (!isObject(value)) throw new Usage(`${field} must be an object`);
  if (Object.keys(value).some((k) => !keys.includes(k))) throw new Usage(`${field} has an unknown key`);
}

function parseInput(data) {
  if (isObject(data) && Object.hasOwn(data, 'forge')) throw new Usage('forge is retired: hold.record.dependency.pr selects the PR');
  closed(data, INPUT_KEYS, 'input');
  if (!isObject(data.hold)) throw new Usage('hold must be an object');
  if (!Array.isArray(data.decisions)) throw new Usage('decisions must be an array');
  if (data.consent !== undefined && !isObject(data.consent)) throw new Usage('consent must be an object');
  const { tracker } = data;
  if (tracker !== undefined) {
    closed(tracker, TRACKER_KEYS, 'tracker');
    if (typeof tracker.expect !== 'string') throw new Usage('tracker.expect must be a string');
    try { parseExpect(tracker.expect); } catch { throw new Usage('tracker.expect is not a tracker-receipt.mjs --expect identity'); }
    if (tracker.receipt !== undefined && !isObject(tracker.receipt)) throw new Usage('tracker.receipt must be an object');
    if (tracker.maxAgeSeconds !== undefined && !Number.isInteger(tracker.maxAgeSeconds)) throw new Usage('tracker.maxAgeSeconds must be an integer');
    if (tracker.accounts !== undefined) {
      closed(tracker.accounts, ['work', 'personal'], 'tracker.accounts');
      if (Object.values(tracker.accounts).some((a) => typeof a !== 'string')) throw new Usage('tracker.accounts values must be strings');
    }
  }
  return data;
}

// Spawn one helper CLI with the same Node runtime; its JSON output is trusted only when it names the tool and grants nothing.
// A launch that throws (an argv over the kernel limit, a missing binary) is caught here, so that later terms still run.
function spawn(tool, args, input, env = process.env) {
  let r;
  try {
    r = runSync([process.execPath, `${import.meta.dirname}/lib/${tool}.mjs`, ...args, '--json'], {
      stdin: input === undefined ? 'ignore' : Buffer.from(JSON.stringify(input)), stdout: 'pipe', stderr: 'pipe', timeout: TIMEOUT_MS,
      env,
    });
  } catch {
    return { exit: null, out: null, started: false };
  }
  let out = null;
  try { out = JSON.parse(r.stdout.toString()); } catch { out = null; }
  const valid = out?.tool === tool && Array.isArray(out.terms) && out.grantsAuthority === false;
  return { exit: r.exitCode, out: valid ? out : null, started: true };
}

// Map a helper's exit and terms to one term: exit 0 with no failing term passes; a fail beats an unknown.
function fromHelper(name, { exit, out, started }, extra = {}) {
  if (!started) return term(name, 'unknown', { exit, reason: 'helper could not start', ...extra });
  if (!out || (exit !== 0 && exit !== 2)) return term(name, 'unknown', { exit, reason: 'no valid helper output', ...extra });
  const failed = out.terms.filter((t) => t.state === 'fail').map((t) => t.term);
  const unknown = out.terms.filter((t) => !['pass', 'n/a', 'fail'].includes(t.state)).map((t) => t.term);
  const state = exit === 0 && !failed.length && !unknown.length ? 'pass' : failed.length ? 'fail' : 'unknown';
  return term(name, state, { exit, failed, unknown, ...extra });
}

function holdTerm(hold) {
  const r = spawn('hold-check', ['classify', '--input', '-'], hold);
  const extra = { decision: r.out?.decision ?? null, holdCode: r.out?.holdCode ?? null };
  const t = fromHelper('hold', r, extra);
  // A hold is the classifier's verdict, so it fails even when only an unknown term caused it.
  if (t.state === 'unknown' && r.out?.decision === 'hold') t.state = 'fail';
  const accepted = r.out !== null && (r.exit === 0 || r.exit === 2);
  return { t, out: r.out, accepted };
}

function trackerTerm(tracker) {
  if (!tracker) return term('tracker', 'n/a', 'no tracker question');
  const expect = tracker.expect;
  if (!tracker.receipt) return term('tracker', 'unknown', { missing: `tracker read of ${expect}` });
  const args = ['check', '--input', '-', '--expect', expect];
  if (tracker.maxAgeSeconds !== undefined) args.push('--max-age-seconds', String(tracker.maxAgeSeconds));
  for (const [scope, account] of Object.entries(tracker.accounts ?? {})) args.push('--account', `${scope}=${account}`);
  return fromHelper('tracker', spawn('tracker-receipt', args, tracker.receipt), { expect });
}

// ---- forge: the typed dependency.pr is the selector and a typed target can veto ----
// ASCII-only case fold over parsed slugs, so that no locale or Unicode mapping can make two names equal.
const fold = (s) => s.replace(/[A-Z]/g, (c) => c.toLowerCase());
const samePr = (a, b) => fold(a.repo.owner) === fold(b.repo.owner) && fold(a.repo.name) === fold(b.repo.name) && a.pr === b.pr;
const prName = (p) => `${p.repo.owner}/${p.repo.name}#${p.pr}`;
const isWaitingRecord = (record) =>
  record?.recordType === 'waiting-turn'
  && validateWaitRecord(record).length === 0;
const readTarget = CLASSES.get('read-only').target;
const passed = (holdOut, name) => holdOut?.terms?.find((t) => t.term === name)?.state === 'pass';
// A closed {repo, number} that forge-collect's own request grammar accepts, else null.
const typedPr = (v) => (isObject(v) && Object.keys(v).length === 2 && Object.hasOwn(v, 'repo') && Object.hasOwn(v, 'number')
  ? parseRequest(v) : null);

// The pull request this stop may read: {pr} (null for n/a) or {reason} when a precondition or veto holds.
function forgeScope(hold, holdOut) {
  const record = hold.record, target = hold.step?.target;
  if (!isWaitingRecord(record)) {
    return { reason: 'no valid waiting-turn record' };
  }
  if (!passed(holdOut, 'shape') || !passed(holdOut, 'authority-source')) return { reason: 'hold-check shape or authority-source did not pass' };
  if (!Object.hasOwn(record.dependency, 'pr')) return { reason: 'legacy record: no dependency.pr' };
  if (!readTarget(target)) return { reason: 'step.target is not a typed read target' };
  const pr = record.dependency.pr === null ? null : typedPr(record.dependency.pr);
  if (record.dependency.pr !== null && !pr) return { reason: 'dependency.pr is not a closed {repo, number}' };
  // A target pr that fails its owner's parse holds, so that no grammar gap skips a veto.
  const named = Object.hasOwn(target, 'pr') && (parseRequest({ repo: target.repo, number: target.pr }) ?? 'unparsed');
  if (named === 'unparsed') return { reason: 'a typed field names a pull request its owner cannot parse' };
  if (named && !(pr && samePr(named, pr))) return { reason: 'a typed field names another pull request' };
  return { pr };
}

// The live forge read: forge-collect pinned to github.com. Tests inject a stub in its place.
const readForge = (pr) => spawn('forge-collect', ['collect', '--repo', `${pr.repo.owner}/${pr.repo.name}`, '--pr', pr.pr], undefined,
  githubEnv());

/**
 * The forge term for one parsed input and hold-check's classification, with the forge read injectable, so that
 * sweeps run the same scope rules in process. handoff() calls it with the live read.
 */
export function forgeCheck(data, holdOut, read = readForge) {
  const scope = forgeScope(parseInput(data).hold, holdOut);
  if (scope.reason) return term('forge', 'unknown', { reason: scope.reason });
  if (!scope.pr) return term('forge', 'n/a', 'dependency.pr is null');
  const r = read(scope.pr);
  return fromHelper('forge', r, { pr: prName(scope.pr), blockers: r.out?.blockers ?? null });
}

// The composer binds every PR identity to github.com, so the forge child reads github.com whatever the caller's gh
// environment says: GH_HOST is pinned and the enterprise tokens and GH_REPO are dropped.
function githubEnv() {
  const env = { ...process.env, GH_HOST: 'github.com' };
  for (const name of ['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_REPO']) delete env[name];
  return env;
}

// consent-ref's result is evidence only: this helper does not compare the reference's scope with the hold, so the
// term is unknown whatever consent-ref says. Scope comparison is the separate consent-scope concept.
function consentTerm(consent, holdOut) {
  const decision = holdOut?.decision ?? null;
  const applies = decision !== 'reversible-step' && (holdOut?.holdCode === 'consent' || consent !== undefined);
  if (!applies) return term('consent', 'n/a', decision === 'hold' ? 'not a consent hold' : 'no hold needs consent');
  const note = { scope: NOT_COMPARED, use: CONSENT_USE };
  if (!consent) return term('consent', 'unknown', { missing: 'consent reference read', ...note });
  const ref = fromHelper('consent', spawn('consent-ref', ['check', '--input', '-'], consent));
  return term('consent', 'unknown', { reference: ref.state, ...ref.evidence, ...note });
}

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(',')}]`;
  }
  if (!isObject(value)) return JSON.stringify(value);
  const fields = Object.keys(value).sort().map((key) =>
    `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
  return `{${fields.join(',')}}`;
}

function snapshotParent(path) {
  const st = lstatSync(path);
  if (!st.isDirectory() || st.uid !== process.getuid()
    || (st.mode & 0o022) !== 0) {
    throw new Error('unsafe snapshot parent');
  }
  return st;
}

function snapshotFile(path) {
  const st = lstatSync(path, { throwIfNoEntry: false });
  if (st && (!st.isFile() || st.uid !== process.getuid()
    || (st.mode & 0o777) !== 0o600)) throw new Error('unsafe snapshot');
  return st;
}

const sameEntry = (a, b) => a?.ino === b?.ino && a?.dev === b?.dev;

function writeSnapshot(file, data) {
  const path = `${file.slice(0, -5)}.handoff.json`;
  const parent = path.includes('/')
    ? path.slice(0, path.lastIndexOf('/')) || '/' : '.';
  const dir = snapshotParent(parent);
  const previous = snapshotFile(path);
  const temp = `${parent}/.handoff-${crypto.randomUUID()}.tmp`;
  const bytes = Buffer.from(`${JSON.stringify(data)}\n`);
  const flags = constants.O_WRONLY | constants.O_CREAT
    | constants.O_EXCL | constants.O_NOFOLLOW;
  const fd = openSync(temp, flags, 0o600);
  try {
    let written;
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
      written = fstatSync(fd);
      if (written.size !== bytes.length) throw new Error('short write');
    } finally {
      closeSync(fd);
    }
    if (!sameEntry(dir, snapshotParent(parent))
      || !sameEntry(written, snapshotFile(temp))
      || !sameEntry(previous, snapshotFile(path))) {
      throw new Error('snapshot path changed while writing');
    }
    renameSync(temp, path);
  } catch (error) {
    unlinkSync(temp);
    throw error;
  }
}

function replayStep(step) {
  const { class: operation, target, undo, description,
    assumption } = step;
  const { repo, path, ref, pr, runId } = target;
  // An unrecognized target must stay unrecognized on replay, because
  // dropping just its extra keys could turn a hold into a valid read.
  return { class: operation,
    target: readTarget(target) ? { repo, path, ref, pr, runId } : {},
    undo, description, assumption };
}

function verdictKey({ decision, holdCode, terms }) {
  return JSON.stringify([decision, holdCode,
    terms.map(({ term, state }) => [term, state])]);
}

function replayProjection({ record, step, grants }, original) {
  try {
    // Compare the wire value, including omission of optional keys.
    const projected = JSON.parse(JSON.stringify({
      record, step: replayStep(step), grants: grants ?? [],
    }));
    return verdictKey(classifyInput(projected)) === verdictKey(original)
      ? projected : null;
  } catch {
    return null;
  }
}

function recordTerm(input, file, hold) {
  const { decisions, hold: { record }, tracker } = input;
  if (!decisions.length) return term('record', 'unknown', { missing: 'no decision to record' });
  const r = spawn('decision-record', ['record', '--file', file, '--input', '-'], { decisions });
  const result = fromHelper('record', r, {
    written: r.out?.written ?? false, added: r.out?.added ?? [],
  });
  if (result.state !== 'pass' || !hold.accepted
    || !isWaitingRecord(record)
    || !Object.hasOwn(record.dependency, 'pr')) {
    return result;
  }
  const canonical = canonicalJson(record);
  if (Buffer.byteLength(canonical) > MAX_BLOCK) return result;
  const projected = replayProjection(input.hold, hold.out);
  if (!projected) return result;
  try {
    const recordSha256 = createHash('sha256')
      .update(canonical).digest('hex');
    writeSnapshot(file, {
      schemaVersion: 1, runId: record.runId, recordSha256,
      step: projected.step, grants: projected.grants,
      // parseInput already validated expect with the owner parser.
      tracker: tracker ? { expect: tracker.expect } : null,
      decisions: decisions.map(({ id, revision }) => ({
        id, revision,
      })),
      grantsAuthority: false,
    });
  } catch {
    return term('record', 'fail', { ...result.evidence,
      reason: 'handoff snapshot could not be written' });
  }
  return result;
}

/** Run every check in order, then record decisions and the snapshot. */
export function handoff(data, file) {
  const input = parseInput(data);
  const hold = holdTerm(input.hold);
  const terms = [hold.t, trackerTerm(input.tracker), consentTerm(input.consent, hold.out), forgeCheck(input, hold.out),
    recordTerm(input, file, hold)];
  return { schemaVersion: 1, tool: 'handoff-check', mode: 'check', terms, grantsAuthority: false };
}

// The whole argv is parsed with a switch before any I/O, so that an unknown, inherited (constructor, __proto__ and
// every Object.prototype name), repeated or valueless flag, or a positional, exits 1 before anything is read, spawned,
// fetched or written.
function parseArgs(args) {
  const [mode, ...rest] = args;
  if (mode !== 'check') throw new Usage('pass the check mode; use --help');
  /** @type {{json: boolean, input?: string, decisions?: string}} */
  const o = { json: false };
  const refuse = () => { throw new Usage('unknown, repeated or valueless argument; use --help'); };
  for (let i = 0; i < rest.length; i++) {
    switch (rest[i]) {
      case '--json':
        if (o.json) refuse();
        o.json = true;
        break;
      case '--input':
      case '--decisions': {
        const key = rest[i] === '--input' ? 'input' : 'decisions';
        const value = rest[i + 1];
        if (o[key] !== undefined || value === undefined || value.startsWith('--')) refuse();
        o[key] = value;
        i++;
        break;
      }
      default:
        refuse();
    }
  }
  if (o.input === undefined || o.decisions === undefined) throw new Usage('check needs --input and --decisions');
  if (!decisionsPath(o.decisions)) throw new Usage('--decisions must be a *.json path with no empty, . or .. segment');
  return o;
}

// decision-record.mjs refuses a store that is not *.json or has an empty, . or .. segment. Checking that shape before
// any check runs keeps a bad path from spending forge reads on a run that cannot record.
function decisionsPath(path) {
  const parts = path.split('/').slice(path.startsWith('/') ? 1 : 0);
  return parts.every((part) => part !== '' && part !== '.' && part !== '..') && /^.+\.json$/.test(parts.at(-1));
}

function readInput(path) {
  let bytes;
  try { bytes = readFileSync(path === '-' ? 0 : path); } catch { throw new Usage('--input could not be read'); }
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('--input is over 6 MiB');
  const text = decodeUtf8(bytes);
  if (text === null) throw new Usage('--input is not strict UTF-8 (or starts with a BOM)');
  try { return JSON.parse(text); } catch { throw new Usage('--input is not JSON'); }
}

export function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if ((args.length === 1 && args[0] === '--help') || (args.length === 2 && args[0] === 'check' && args[1] === '--help')) {
      io.stdout(`${help}\n`);
      return 0;
    }
    const o = parseArgs(args);
    const out = handoff(readInput(o.input), o.decisions);
    io.stdout(o.json ? `${JSON.stringify(out)}\n`
      : `${out.terms.map((t) => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\ngrantsAuthority false\n`);
    return out.terms.every((t) => t.state === 'pass' || t.state === 'n/a') ? 0 : 2;
  } catch (error) {
    // Usage messages are fixed or name fields; any other error gets a fixed diagnostic, so that no input value echoes.
    io.stderr(`handoff-check error: ${error instanceof Usage ? error.message : 'unexpected failure'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
