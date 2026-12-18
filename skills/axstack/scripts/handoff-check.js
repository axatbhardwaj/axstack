// Handoff check: before a run stops with a hold or a question, run the real read-only helpers through their CLIs
// and record the decisions. It composes hold-check, tracker-receipt, consent-ref, forge-collect and decision-record
// and reimplements none of them. A consent reference is evidence for the parent with its scope not compared here.
// It never grants authority.
import { readFileSync } from 'node:fs';
import { branchName, decodeUtf8, githubPrUrl, repoSlug } from './lib/strict-input.js';
import { parseExpect } from './tracker-receipt.js';
import { validateWaitRecord } from './wait-record.js';

export const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
const MAX_INPUT_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
const INPUT_KEYS = ['hold', 'tracker', 'consent', 'forge', 'decisions'];
const TRACKER_KEYS = ['expect', 'receipt', 'maxAgeSeconds', 'accounts'];
const CONSENT_USE = 'evidence for the parent, never a grant';
const NOT_COMPARED = 'scope not compared here';

const help = `Usage:
  bun skills/axstack/scripts/handoff-check.js check --input FILE|- --decisions PATH [--json]
  bun skills/axstack/scripts/handoff-check.js [check] --help

Run before a run stops with a hold or a question, so that a source, a script or standing consent answers
first. Spawns each helper CLI below with the same Bun and never reimplements one.
  --input      one JSON object (- for stdin, at most 6 MiB, strict UTF-8 with no BOM)
  --decisions  the decision store decision-record.js writes (*.json; see its --help for the file rules). A path that
               is not *.json or has an empty, . or .. segment is invalid input (exit 1) before any check runs
  --json       print {schemaVersion:1, tool:"handoff-check", mode:"check", terms, grantsAuthority:false}
               instead of text lines "<term> <state> <evidence JSON>" and a final "grantsAuthority false"

Input schema (closed: an unknown key or a wrong type is invalid input, exit 1; errors name fields, never values):
  {hold:      {record, step, grants}   hold-check.js classify input: the run's Wait v2 record and proposed step,
   tracker?:  {expect, receipt?, maxAgeSeconds?, accounts?: {work?, personal?}}
              present when the stop asks a tracker question; expect is tracker-receipt.js --expect
   consent?:  consent-ref.js check input {reference, request, read}
   forge?:    {repo: repoSlug, pr: positive integer}  present when the stop rests on a PR or forge fact
   decisions: [decision, ...]          decision-record.js record decisions for this stop}

Terms, in this fixed order: ${TERMS.join(', ')} (state pass|fail|unknown|n/a).
  hold     hold-check.js classify on hold. pass only for decision reversible-step; a hold fails and its
           holdCode is in evidence. Always applicable.
  tracker  tracker-receipt.js check --expect for a tracker question; n/a without one. A missing receipt is
           unknown and evidence.missing names the read ("tracker read of <expect>").
  consent  consent-ref.js check when hold-check holds with holdCode consent, or holds and a consent reference is
           given; n/a otherwise. The term is always unknown ("scope not compared here"), never pass: consent-ref's
           result is evidence for the parent (evidence.reference is its pass, fail or unknown), never a grant, and
           this helper does not compare the reference's repository or branch with the hold. A missing reference is
           unknown ("consent reference read"). evidence.use says it is evidence, never a grant.
  forge    forge-collect.js collect --repo --pr (live). It applies on record.waitKind own-pr-ci-review, any
           comparable or unresolved pointer, a step.target with pr or an explicit forge object; n/a otherwise.
           Identity: exactly one distinct PR, and the forge coordinates must equal it (owner/name compared
           case-insensitively) before any read. With no PR named and no PR wait kind the forge object is the one PR.
           Otherwise unknown with zero gh calls: an unresolved scope, a pointer outside the allow list
           (evidence.paths lists field paths), forge.pr past the safe integer range, more than one PR, a missing
           forge object ("forge read of <owner/name#n>"), a PR wait kind naming no comparable PR, or a mismatch.
           There is no read without a forge object. evidence.blockers lists forge-collect's fail or unknown terms.
  record   decision-record.js record --file <--decisions>. Runs last and runs whatever the other terms say, so
           that decisions are recorded before any hold or question reaches a parent. An empty list is unknown
           ("no decision to record") and writes nothing.
Scope: derived once from the whole hold. The pointer leaves of hold.record are wake.id, dependency.id,
  dependency.evidence[*], authority.evidence, nextAction.evidence and lastMeaningfulProgress.evidence. The other
  non-prose leaves (runId, recordedAt, owner.*, cleanupOwner.*, conditionId, authority.scope and the closed enums) are
  typed fields that validateWaitRecord checks, so they are not classified; but a typed field that is PR-like is
  unresolved. PR-like is checked after percent-decoding to a fixed point (a decode error or 16 rounds still
  changing holds): GitHub's autolinked references (#N, owner/repo#N, GH-N, issue and pull request URLs with or
  without a scheme), the letters pr, pull or mr, merge before request, !, a bare number, a character outside
  printable ASCII and space, or a URL scheme other than a leading t3-thread://. waitKind is exempt because
  own-pr-ci-review already makes forge apply. Prose paths are the ones hold-check reports. A tracker question's
  expect, item URL and item id are pointers too: a Linear or Notion item that tracker-receipt verified is typed (the
  PR-like check runs on its id, URL path and identity), a verified GitHub item is decided by its URL (a githubPrUrl
  is comparable, an issue URL holds) and an unverified item goes through the allow list. The scope is
  unresolved unless the record is a waiting-turn that wait-record.js validateWaitRecord accepts and hold-check's
  shape and authority-source terms both pass, so that a closing, invalid, unknown-key or evidence-less record
  (authority.evidence missing, empty or blank) makes forge unknown.
Allow list: a pointer is non-PR only when it fully matches one of these closed grammars; there is no deny list.
    token          [a-z][a-z-]* with one optional ":" and the same again (no digit, case, =, #, !, /, %, _)
    T3 thread link t3-thread://ID or t3-thread://ID/ID (wait-record.js threadLink, as in wait-record.test.js
                   t3-thread://thr-1), each ID a token, so t3-thread://thr-1 itself is unresolved
    T3 v2 link     t3-thread://v2/UUID/UUID (launch-check.js t3-thread://v2/<environment>/<thread>), lowercase UUIDs
    commit id      40 lowercase hex (pr-digest.js oid, race-evidence.js COMMIT)
    evidence path  token segments, a dotted token extension and an optional #token anchor (progress.md#next,
                   brief.md, evidence/stage-a/driver/record.md, as in the Wait v2 producer fixtures)
    node id        node:delegated-task:command%3Amcp%3A<uuid>%3A(delegate-task|thread-send)%3A<slot>
                   (launch-check.test.js delegated-task:command%3Amcp%3A<parent>%3Adelegate-task%3A<child>), with
                   a lowercase UUID parent; slot is a lowercase UUID or a step request label of
                   [a-z0-9]+(-[a-z0-9]+)* segments joined by %253A, held when the typed-field PR-like check hits any
                   segment or the joined label (so axstack-reviewer-primary holds on its bare pr)
  The only comparable PR pointer is a githubPrUrl (owner/name#n, case-folded). Everything else is unresolved and
  never discarded because another pointer matched. A typed step target is one small shape check whose fields are
  its grammar, and then its leaves are not pointers: {repo, ref}, {repo, pr} with a safe positive integer pr, or
  {repo, path}, where repo is a repoSlug and ref a branchName. A typed field counts as non-PR only when it also fully
  matches its token grammar (repo token/token, ref token segments joined by /, path token segments with dotted
  token extensions), because a slug or refname such as pull/8 or pull/8/head can carry a PR; otherwise it is
  unresolved. Any other target shape is untyped and its string leaves are pointers; a pr key in it is unresolved,
  and so is a PR-like key or a number under pr, number or a PR-like key at any depth. Untyped paths use schema
  names (repo, ref, path, pr, runId), [key N] for other keys and [i] for array entries, so no key text reaches the
  output. Prose is never read.
Strict input: lib/strict-input.js supplies these rows; none trims, case-folds, percent-decodes or normalizes.
    decodeUtf8   --input is decoded with a fatal UTF-8 decoder; invalid UTF-8 or a BOM is invalid input (exit 1)
    repoSlug     owner/name with GitHub's rules (owner 1-39 alphanumerics with single inner hyphens; name
                 [A-Za-z0-9._-]{1,100} but not . or ..); also forge.repo
    branchName   ^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$ with no .., //, @{, trailing / or ., or a segment that starts
                 with . or ends with .lock
    githubPrUrl  exactly https://github.com/<owner>/<name>/pull/<n> with a repoSlug pair and n 1 to 15 digits with
                 no leading zero, kept a string
Over-holding is accepted: evidence paths with digits (evidence/driver/record-step-26.json), node id labels with
  a PR-like segment (reviewer-primary), dated label ids, run:thread: ids, scheduled task ids, launch thread ids in
  pointer leaves, Actions run URLs (forge evidence) and bare run ids, slugs or refs with case, digits or dots, and
  any URL other than a githubPrUrl are unresolved and hold forge unknown, because only an allow-listed grammar can
  prove a pointer names no pull request.
Open gap: a PR named only by an opaque token dependency.id (such as upstream-pr) beside a prose dependency.kind
  carries nothing comparable and is not seen; closing it needs a typed PR dependency in Wait v2.
A helper that cannot start, exits 1, times out (${TIMEOUT_MS / 1000} s) or prints no valid output is unknown; a
helper's fail term makes the term fail, else its unknown term makes it unknown. Evidence carries exit codes, term
names, hold codes and identities only: no message text, receipt or reference value is printed.

Freshness: none of its own. tracker-receipt judges the read against the current time (default 900 s age);
consent-ref reads the clock once; forge-collect reads the forge twice now.
Files and services: reads --input; spawns hold-check.js, tracker-receipt.js and consent-ref.js (no writes, no
network), forge-collect.js (two read-only gh api graphql queries, only for a matching forge object, with GH_HOST
pinned to github.com and GH_ENTERPRISE_TOKEN, GITHUB_ENTERPRISE_TOKEN and GH_REPO removed from its environment) and
decision-record.js, whose write of --decisions (with its temporary file and PATH.lock) is the only write.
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
  closed(data, INPUT_KEYS, 'input');
  if (!isObject(data.hold)) throw new Usage('hold must be an object');
  if (!Array.isArray(data.decisions)) throw new Usage('decisions must be an array');
  if (data.consent !== undefined && !isObject(data.consent)) throw new Usage('consent must be an object');
  const { tracker, forge } = data;
  if (tracker !== undefined) {
    closed(tracker, TRACKER_KEYS, 'tracker');
    if (typeof tracker.expect !== 'string') throw new Usage('tracker.expect must be a string');
    try { parseExpect(tracker.expect); } catch { throw new Usage('tracker.expect is not a tracker-receipt.js --expect identity'); }
    if (tracker.receipt !== undefined && !isObject(tracker.receipt)) throw new Usage('tracker.receipt must be an object');
    if (tracker.maxAgeSeconds !== undefined && !Number.isInteger(tracker.maxAgeSeconds)) {
      throw new Usage('tracker.maxAgeSeconds must be an integer');
    }
    if (tracker.accounts !== undefined) {
      closed(tracker.accounts, ['work', 'personal'], 'tracker.accounts');
      if (Object.values(tracker.accounts).some((a) => typeof a !== 'string')) throw new Usage('tracker.accounts values must be strings');
    }
  }
  if (forge !== undefined) {
    closed(forge, ['repo', 'pr'], 'forge');
    if (!repoSlug(forge.repo) || !Number.isInteger(forge.pr) || forge.pr < 1) {
      throw new Usage('forge needs repo as an owner/name slug and pr as a positive integer');
    }
  }
  return data;
}

// Spawn one helper CLI with the same Bun; its JSON output is trusted only when it names the tool and grants nothing.
// A launch that throws (an argv over the kernel limit, a missing binary) is caught here, so that later terms still run.
function spawn(tool, args, input, env = process.env) {
  let r;
  try {
    r = Bun.spawnSync([process.execPath, '--no-env-file', `${import.meta.dir}/${tool}.js`, ...args, '--json'], {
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
  return { t, out: r.out };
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

const prKey = (repo, pr) => `${repo.toLowerCase()}#${pr}`;

// ---- The allow list: a pointer is non-PR only when it fully matches one of these closed grammars ----
// token: lowercase letters and dashes, with one optional colon and the same again. No digit, case, =, #, !, /, %
// or _ can appear, so that no token can carry a PR number.
const TOKEN = '[a-z][a-z-]*';
const TOKEN_POINTER = new RegExp(`^${TOKEN}(?::${TOKEN})?$`);
// T3 thread link: wait-record.js threadLink's scheme (wait-record.test.js 't3-thread://thr-1') with one or two
// token ids, because an id with digits or dots, such as t3-thread://github.com/pull-8, could carry a PR.
const T3_ID = `${TOKEN}(?::${TOKEN})?`;
const T3_LINK = new RegExp(`^t3-thread://${T3_ID}(?:/${T3_ID})?$`);
// T3 v2 thread link: launch-check.js t3-thread://v2/<environment>/<thread> with both ids lowercase UUIDs, which hold
// only hex digits and dashes.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const T3_V2_LINK = new RegExp(`^t3-thread://v2/${UUID}/${UUID}$`);
// Commit id: pr-digest.js oid and race-evidence.js COMMIT, 40 lowercase hex; 40 characters exceed any PR number.
const COMMIT = /^[0-9a-f]{40}$/;
// Run-relative evidence path, as the Wait v2 producer fixtures cite (progress.md#next, brief.md,
// evidence/stage-a/driver/record.md): token segments, a dotted token extension on the last one and an optional
// #token anchor. No digit can appear and a token cannot be . or .., so the path cannot carry a PR or leave the run.
const EVIDENCE_PATH = new RegExp(`^(?:${TOKEN}/)*${TOKEN}(?:\\.${TOKEN})+(?:#${TOKEN})?$`);
// Delegated-task node id: the delegated-task:command%3Amcp%3A<parent>%3Adelegate-task%3A<child> form of
// launch-check.test.js and launch-sync.test.js, as a node: pointer for delegate-task or thread-send. The parent is a
// lowercase UUID. The task slot is a lowercase UUID or a T3 workflow step request label (<run>:<step label>:step-N:aN,
// as in the Wait v2 producer fixtures): [a-z0-9]+(-[a-z0-9]+)* segments joined by %253A, ASCII only.
const SLOT_SEGMENT = '[a-z0-9]+(?:-[a-z0-9]+)*';
const NODE_ID = new RegExp(`^node:delegated-task:command%3Amcp%3A${UUID}%3A(?:delegate-task|thread-send)%3A`
  + `(${UUID}|${SLOT_SEGMENT}(?:%253A${SLOT_SEGMENT})*)$`);
const UUID_ONLY = new RegExp(`^${UUID}$`);

// A label is free text like a typed identity field, so the same prLike check runs on each segment and on the joined
// label; a hit holds the pointer.
function nodeIdPointer(value) {
  const slot = NODE_ID.exec(value)?.[1];
  if (slot === undefined) return false;
  if (UUID_ONLY.test(slot)) return true;
  const segments = slot.split('%253A');
  return ![...segments, segments.join(':')].some(prLike);
}
// Typed target fields: repoSlug and branchName type the target, but a field counts as non-PR only when it also
// fully matches these token grammars, because a slug or refname such as pull/8/head (GitHub's PR ref) can carry a PR.
const SEGMENT = `${TOKEN}(?:\\.${TOKEN})*`;
const TARGET_FIELDS = {
  repo: new RegExp(`^${TOKEN}/${TOKEN}$`),
  ref: new RegExp(`^${TOKEN}(?:/${TOKEN})*$`),
  path: new RegExp(`^${SEGMENT}(?:/${SEGMENT})*$`),
};

// comparable: only a githubPrUrl, its digits kept as a string. other: a full match of the token, T3 thread link,
// T3 v2 thread link, commit, run-relative evidence path or node id grammar. Everything else is unresolved.
export function classifyPointer(value) {
  const pr = githubPrUrl(value);
  if (pr) return { kind: 'pr', key: prKey(`${pr.repo.owner}/${pr.repo.name}`, pr.pr) };
  const allowed = [TOKEN_POINTER, T3_LINK, T3_V2_LINK, COMMIT, EVIDENCE_PATH].some((grammar) => grammar.test(value))
    || nodeIdPointer(value);
  return { kind: allowed ? 'other' : 'unresolved' };
}

// The pointer leaves of a Wait v2 record: the dependency, the wake and the evidence pointers. Every other non-prose
// leaf (runId, recordedAt, owner, cleanupOwner, conditionId, authority.scope and the closed enums) is a typed field
// that validateWaitRecord, required for a resolved scope, already checks.
const POINTER_PATH = /^record\.(?:wake\.id|dependency\.id|dependency\.evidence\[\d+\]|authority\.evidence|nextAction\.evidence|lastMeaningfulProgress\.evidence)$/;

// A typed field must still never hide a PR, so that skipping its classification grants nothing. The value is
// percent-decoded to a fixed point first; a decode error or a value still changing after 16 rounds holds.
// PR-like forms, in one set:
//   GitHub's autolinked references (https://docs.github.com/en/get-started/writing-on-github/working-with-advanced-
//   formatting/autolinked-references-and-urls): #N and owner/repo#N, GH-N, and issue and pull request URLs, with or
//   without a scheme (/issues/N, /pull/N, /pulls/N);
//   the pr, pull and mr letter runs, merge before request, a ! shorthand and a bare number;
//   any character outside printable ASCII and space, and any URL scheme other than a leading t3-thread://.
// waitKind is exempt, because own-pr-ci-review is a closed value that already makes forge apply.
// This deny list is deliberate: it only adds holds and never grants a pass, and full allow lists here would hold every
// real record again.
const MAX_DECODE_ROUNDS = 16;
const GITHUB_AUTOLINK = /#\d|(?:^|[^a-z0-9])gh-\d|\/(?:issues|pull|pulls)\/\d/;
const PR_SPELLING = /[#!]|pr|pull|mr|merge[^a-z]*req|^[0-9]+$/;
export function prLike(value) {
  let text = value;
  for (let round = 0; ; round++) {
    let decoded;
    try { decoded = decodeURIComponent(text); } catch { return true; }
    if (decoded === text) break;
    if (round === MAX_DECODE_ROUNDS) return true;
    text = decoded;
  }
  const lower = text.toLowerCase();
  if (/[^\x20-\x7e]/.test(lower) || lower.replace(/^t3-thread:\/\//, '').includes('://')) return true;
  return GITHUB_AUTOLINK.test(lower) || PR_SPELLING.test(lower);
}

// The one small shape check for a typed step target: {repo, ref} with a branchName ref, {repo, pr} with a safe
// positive integer or {repo, path}, each with a repoSlug repo. An untyped target's leaves are classified as pointers.
function typedTarget(target) {
  if (!isObject(target) || !repoSlug(target.repo)) return null;
  const keys = Object.keys(target).sort().join(',');
  if (keys === 'ref,repo' && branchName(target.ref)) return { repo: target.repo, ref: target.ref };
  if (keys === 'pr,repo' && Number.isSafeInteger(target.pr) && target.pr > 0) return { repo: target.repo, pr: target.pr };
  if (keys === 'path,repo' && typeof target.path === 'string' && target.path) return { repo: target.repo, path: target.path };
  return null;
}

// An untyped step target is walked with fixed path components: its schema names (repo, ref, path, pr, runId) or
// [key N] for any other key and [i] for array entries, so that no key text from the input reaches the output.
// String leaves are pointers, and a PR-like key holds by the typed-field check. A number under pr, number or another
// PR-like key (array entries keep their key) names a pull request, so it holds too; a numeric string is already a
// pointer outside the allow list.
const TARGET_KEYS = ['repo', 'ref', 'path', 'pr', 'runId'];
const prKeyName = (key) => key === 'pr' || key === 'number' || prLike(key);
function untypedTarget(value, path, pointers, held, key = null) {
  if (Array.isArray(value)) {
    for (const [i, v] of value.entries()) untypedTarget(v, `${path}[${i}]`, pointers, held, key);
  } else if (isObject(value)) {
    for (const [n, [name, v]] of Object.entries(value).entries()) {
      const at = `${path}.${TARGET_KEYS.includes(name) ? name : `[key ${n}]`}`;
      if (!TARGET_KEYS.includes(name) && prLike(name)) held.push(at);
      untypedTarget(v, at, pointers, held, name);
    }
  } else if (typeof value === 'string') pointers.push([path, value]);
  else if (typeof value === 'number' && key !== null && prKeyName(key)) held.push(path);
  return { pointers, held };
}

function stringLeaves(value, path, out) {
  if (typeof value === 'string') out.push([path, value]);
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) stringLeaves(v, `${path}[${i}]`, out);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) stringLeaves(v, `${path}.${k}`, out);
  return out;
}

/**
 * One scope from the whole hold: every string leaf of the record, except the prose paths hold-check reports, and of
 * an untyped step target is a pointer. The scope resolves only for a waiting-turn record that validateWaitRecord
 * accepts and whose hold-check shape and authority-source terms pass, so that a closing, invalid, unknown-key or
 * evidence-less record never passes.
 */
export function deriveScope(hold, holdOut, tracked = { pointers: [], typed: [] }) {
  const target = isObject(hold.step) ? hold.step.target : undefined;
  const typed = typedTarget(target);
  const state = (name) => (Array.isArray(holdOut?.terms) ? holdOut.terms.find((t) => t.term === name)?.state : undefined);
  const resolved = validateWaitRecord(hold.record).length === 0 && hold.record.recordType === 'waiting-turn'
    && state('shape') === 'pass' && state('authority-source') === 'pass';
  const prose = new Set(Array.isArray(holdOut?.prose) ? holdOut.prose : []);
  const walked = typed ? { pointers: [], held: [] } : untypedTarget(target, 'step.target', [], []);
  const pointers = [...stringLeaves(hold.record, 'record', []), ...walked.pointers, ...tracked.pointers];
  const prs = new Set();
  // A typed field outside its token grammar is unresolved, so that it never names a PR the forge check skips.
  const unresolved = typed ? Object.keys(TARGET_FIELDS).filter((field) => typeof typed[field] === 'string'
    && !TARGET_FIELDS[field].test(typed[field])).map((field) => `step.target.${field}`) : [...walked.held];
  for (const [path, value] of pointers) {
    if (prose.has(path)) continue;
    if (path.startsWith('record.') && !POINTER_PATH.test(path)) {
      if (path !== 'record.waitKind' && prLike(value)) unresolved.push(path);
      continue;
    }
    const pointer = classifyPointer(value);
    if (pointer.kind === 'pr') prs.add(pointer.key);
    else if (pointer.kind === 'unresolved') unresolved.push(path);
  }
  for (const [path, value] of tracked.typed) if (prLike(value)) unresolved.push(path);
  const prTarget = isObject(target) && 'pr' in target;
  if (typed?.pr !== undefined) prs.add(prKey(typed.repo, typed.pr));
  else if (prTarget) unresolved.push('step.target.pr');
  const prWait = hold.record?.waitKind === 'own-pr-ci-review' || prs.size > 0 || unresolved.length > 0 || prTarget;
  return { resolved, prs: [...prs], unresolved: [...new Set(unresolved)], prWait };
}

// Identity: exactly one distinct PR, and the forge coordinates match it before any read. No read without forge input.
// The live forge read: forge-collect pinned to github.com. Tests inject a stub in its place.
const readForge = (forge) => spawn('forge-collect', ['collect', '--repo', forge.repo, '--pr', String(forge.pr)], undefined, githubEnv());

function forgeTerm(forge, scope, read = readForge) {
  if (!(!scope.resolved || scope.prWait || forge !== undefined)) return term('forge', 'n/a', 'no PR or forge fact');
  if (!scope.resolved) return term('forge', 'unknown', { reason: 'scope unresolved: no valid classified waiting-turn record' });
  if (scope.unresolved.length) {
    return term('forge', 'unknown', { reason: 'a pointer outside the allow list', paths: scope.unresolved });
  }
  if (forge && !Number.isSafeInteger(forge.pr)) return term('forge', 'unknown', { reason: 'forge coordinates are not a safe integer' });
  if (scope.prs.length > 1) return term('forge', 'unknown', { reason: 'the PR wait names more than one pull request' });
  if (!forge) return term('forge', 'unknown', { missing: `forge read of ${scope.prs[0] ?? 'the PR wait'}` });
  // With no PR named and no PR wait kind, the explicit forge coordinates are the one PR.
  const key = scope.prs[0] ?? (scope.prWait ? null : prKey(forge.repo, forge.pr));
  if (!key) return term('forge', 'unknown', { reason: 'the PR wait names no comparable pull request' });
  if (prKey(forge.repo, forge.pr) !== key) return term('forge', 'unknown', { reason: 'forge coordinates do not match the PR wait' });
  const r = read(forge);
  return fromHelper('forge', r, { pr: key, blockers: r.out?.blockers ?? null });
}

/**
 * The forge term for one parsed input from hold-check's classification and whether the tracker term passed, with
 * the forge read injectable, so that sweeps run the same scope rules in process. handoff() calls it with the live
 * read.
 */
export function forgeCheck(data, holdOut, trackerVerified, read = readForge) {
  const input = parseInput(data);
  return forgeTerm(input.forge, deriveScope(input.hold, holdOut, trackerPointers(input.tracker, trackerVerified)), read);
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

function recordTerm(decisions, file) {
  if (!decisions.length) return term('record', 'unknown', { missing: 'no decision to record' });
  const r = spawn('decision-record', ['record', '--file', file, '--input', '-'], { decisions });
  return fromHelper('record', r, { written: r.out?.written ?? false, added: r.out?.added ?? [] });
}

// A tracker item feeds the PR scope like any other pointer. A Linear or Notion item that tracker-receipt verified
// against --expect sits on that tracker's host, so it is typed and only the PR-like check runs on its id, URL path and
// expected identity. A verified GitHub item is decided by its URL (a githubPrUrl is comparable, an issue URL holds).
// Anything unverified goes through the allow list, so it holds unless it is a githubPrUrl.
function trackerPointers(tracker, verified) {
  if (!tracker) return { pointers: [], typed: [] };
  const item = isObject(tracker.receipt?.item) ? tracker.receipt.item : {};
  const fields = [['tracker.expect', tracker.expect], ['tracker.receipt.item.url', item.url], ['tracker.receipt.item.id', item.id]]
    .filter(([, value]) => typeof value === 'string');
  if (!verified) return { pointers: fields, typed: [] };
  if (tracker.expect.startsWith('github:')) return { pointers: fields.filter(([path]) => path.endsWith('.url')), typed: [] };
  const typedValue = ([path, value]) => [path, path.endsWith('.url') ? new URL(value).pathname
    : path === 'tracker.expect' ? value.slice(value.indexOf(':') + 1) : value];
  return { pointers: [], typed: fields.map(typedValue) };
}

/** Run every applicable check, report them in the fixed order and record the decisions last. */
export function handoff(data, file) {
  const input = parseInput(data);
  const hold = holdTerm(input.hold);
  const tracker = trackerTerm(input.tracker);
  const terms = [hold.t, tracker, consentTerm(input.consent, hold.out), forgeCheck(data, hold.out, tracker.state === 'pass'),
    recordTerm(input.decisions, file)];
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

// decision-record.js refuses a store that is not *.json or has an empty, . or .. segment. Checking that shape before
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
