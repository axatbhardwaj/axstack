// Handoff check: before a run stops with a hold or a question, run the real read-only helpers through their CLIs
// and record the decisions. It composes hold-check, tracker-receipt, consent-ref, forge-collect and decision-record
// and reimplements none of them. A passing consent reference is evidence for the parent. It never grants authority.
import { readFileSync } from 'node:fs';
import { validRefname } from './consent-ref.js';
import { parseExpect } from './tracker-receipt.js';
import { validateWaitRecord } from './wait-record.js';

export const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
const MAX_INPUT_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
const INPUT_KEYS = ['hold', 'tracker', 'consent', 'forge', 'decisions'];
const TRACKER_KEYS = ['expect', 'receipt', 'maxAgeSeconds', 'accounts'];
// Only the owner/name shape is checked here, so that evidence never echoes a value; forge-collect judges the rest.
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const CONSENT_USE ='evidence for the parent, never a grant';

const help = `Usage:
  bun skills/axstack/scripts/handoff-check.js check --input FILE|- --decisions PATH [--json]
  bun skills/axstack/scripts/handoff-check.js [check] --help

Run before a run stops with a hold or a question, so that a source, a script or standing consent answers
first. Spawns each helper CLI below with the same Bun and never reimplements one.
  --input      one JSON object (- for stdin, at most 6 MiB)
  --decisions  the decision store decision-record.js writes (*.json; see its --help for the file rules)
  --json       print {schemaVersion:1, tool:"handoff-check", mode:"check", terms, grantsAuthority:false}
               instead of text lines "<term> <state> <evidence JSON>" and a final "grantsAuthority false"

Input schema (closed: an unknown key or a wrong type is invalid input, exit 1; errors name fields, never values):
  {hold:      {record, step, grants}   hold-check.js classify input: the run's Wait v2 record and proposed step,
   tracker?:  {expect, receipt?, maxAgeSeconds?, accounts?: {work?, personal?}}
              present when the stop asks a tracker question; expect is tracker-receipt.js --expect
   consent?:  consent-ref.js check input {reference, request, read}
   forge?:    {repo: "owner/name", pr: positive integer}  present when the stop rests on a PR or forge fact
   decisions: [decision, ...]          decision-record.js record decisions for this stop}

Terms, in this fixed order: ${TERMS.join(', ')} (state pass|fail|unknown|n/a).
  hold     hold-check.js classify on hold. pass only for decision reversible-step; a hold fails and its
           holdCode is in evidence. Always applicable.
  tracker  tracker-receipt.js check --expect for a tracker question; n/a without one. A missing receipt is
           unknown and evidence.missing names the read ("tracker read of <expect>").
  consent  consent-ref.js check when hold-check holds with holdCode consent, or holds and a consent reference is
           given; n/a otherwise. A missing reference on a consent hold is unknown ("consent reference read").
           Runs after forge. evidence.scope compares two axes, because consent-ref has no PR field:
           repo    reference.repo with the typed target's repo and every PR repo in the scope (case-insensitive)
           branch  reference.target with a {repo, ref} target's ref and, when forge applies, the verified base
           Each axis is match, mismatch or unknown. Any known mismatch fails. An absent, malformed or incomparable
           axis is unknown: an unresolved scope, an untyped target (ref null included), an unresolved pointer, no
           branch at all (a path-only target without a PR) or forge applying without a verified base. consent
           passes only when both axes match. A pass is evidence for the parent, never a grant: evidence.use says so.
  forge    forge-collect.js collect --repo --pr (live). It applies on record.waitKind own-pr-ci-review, any
           comparable or unresolved PR pointer, a step.target with pr or an explicit forge object; n/a otherwise.
           Identity: exactly one distinct PR, and the forge coordinates must equal it (owner/name compared
           case-insensitively) before any read. With no PR named and no PR wait kind the forge object is the one PR.
           Otherwise unknown with zero gh calls: an unresolved scope, an unresolved pointer (evidence.paths lists
           field paths), more than one PR, a missing forge object ("forge read of <owner/name#n>"), a PR wait kind
           naming no comparable PR, or a mismatch. There is no read without a forge object. The verified base is
           head-base's baseRefName only from a stable double read (reads.pullRequest and reads.recheck null, no
           firstState or malformed marker, a validRefname name), even when head-base fails for a conflict.
           evidence.blockers lists forge-collect's fail or unknown terms.
  record   decision-record.js record --file <--decisions>. Runs last and runs whatever the other terms say, so
           that decisions are recorded before any hold or question reaches a parent. An empty list is unknown
           ("no decision to record") and writes nothing.
Scope: one scope from the whole hold, derived once and shared by forge and consent.
  Every string leaf of hold.record and hold.step.target (array entries included) is a pointer, except the prose paths
  hold-check reports (diagnosis, nextAction.action, wake.scope, lifetime.scope, dependency.kind) and the closed enum
  leaves recordType, waitKind, wake.mechanism and the two host fields. The scope is unresolved unless the record is
  a waiting-turn that wait-record.js validateWaitRecord accepts and hold-check's shape and authority-source terms both
  pass, so that a closing, invalid, unknown-key or evidence-less record (authority.evidence missing, empty or blank)
  makes forge unknown and consent never pass. Each pointer is, in one closed list:
    comparable            exactly wait-record.js's canonicalPrUrl grammar on github.com (owner/name#n, case-folded)
                          with n a safe integer; a larger number is unresolved
    recognized non-forge  only when every rule holds: one percent-decoding succeeds and leaves no escape behind; any
                          scheme is http, https or t3-thread; an http(s) URL has no percent-escape; and neither the raw
                          nor the decoded text holds a PR word (pull, pulls, pr, prs, mr, mrs, pullrequest(s),
                          mergerequest(s), merge then request(s)) as a whole letter run, case-folded, or # or ! before
                          a digit. So pr-8, PR_8, pr8, upstream_pr-8, #8, owner/name#8, !8, /pulls/8,
                          /merge_requests/8 and %70ull are never other.
    unresolved            anything else, such as another host's PR URL or a non-canonical PR URL; never discarded
                          because another pointer matched
  The typed step target is one small shape check: {repo, ref} with a validRefname ref, {repo, pr} with a safe
  positive integer pr, or {repo, path}. forge.pr past the safe integer range is unknown with zero gh calls.
  A pr key in any other target shape is unresolved. Prose never decides: the PR word list never reads a prose leaf.
Open gap: a PR named only by an opaque dependency.id (such as sched-1) beside a prose dependency.kind such as
  upstream-pr carries nothing comparable and is not seen; closing it needs a typed PR dependency in Wait v2.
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
    if (typeof forge.repo !== 'string' || !REPO.test(forge.repo) || !Number.isInteger(forge.pr) || forge.pr < 1) {
      throw new Usage('forge needs repo as a string and pr as a positive integer');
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

// Copied from wait-record.js canonicalPrUrl, which is not exported, and pinned to it by a parity test on shared
// vectors: the exact https://<host>/<owner>/<repo>/pull/<n> form that URL parsing leaves unchanged.
export function canonicalPrUrl(id) {
  let u;
  try { u = new URL(id); } catch { return false; }
  return u.protocol === 'https:' && u.href === id && !u.username && !u.password && !u.port
    && !u.search && !u.hash && u.hostname.length <= 253
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/.test(u.hostname)
    && !/^\d+$/.test(u.hostname.split('.').at(-1))
    && /^\/[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\/pull\/[1-9]\d*$/.test(u.pathname);
}

// A PR word is a whole letter run after percent-decoding and case folding, so that any delimiter, underscore or
// digit is a boundary: pull, pulls, pr, prs, mr, mrs, pullrequest(s), mergerequest(s) or merge then request(s).
// A # or ! before a digit is PR shorthand too.
const PR_WORDS = new Set(['pull', 'pulls', 'pr', 'prs', 'mr', 'mrs', 'pullrequest', 'pullrequests', 'mergerequest',
  'mergerequests']);
function prSpelling(text) {
  const words = text.toLowerCase().match(/[a-z]+/g) ?? [];
  return /[#!]\d/.test(text) || words.some((w, i) => PR_WORDS.has(w) || (w === 'merge' && /^requests?$/.test(words[i + 1] ?? '')));
}
const SCHEMES = ['http', 'https', 't3-thread'];
const unresolvedPointer = { kind: 'unresolved' };

// The one closed pointer grammar. comparable: the canonical github.com PR URL. other (recognized non-forge) only
// when every rule below holds; anything else is unresolved:
//   one percent-decoding succeeds and leaves no percent-escape behind;
//   any scheme is http, https or t3-thread, and an http(s) URL carries no percent-escape at all;
//   neither the raw nor the decoded text holds a PR word or #/! shorthand.
export function classifyPointer(value) {
  if (canonicalPrUrl(value)) {
    const u = new URL(value);
    const [, owner, name, , digits] = u.pathname.split('/');
    // The digits stay a string; a number past the safe integer range cannot name one PR exactly.
    if (u.hostname !== 'github.com' || !Number.isSafeInteger(Number(digits))) return unresolvedPointer;
    return { kind: 'pr', key: prKey(`${owner}/${name}`, digits) };
  }
  let decoded;
  try { decoded = decodeURIComponent(value); } catch { return unresolvedPointer; }
  if (/%[0-9a-f]{2}/i.test(decoded)) return unresolvedPointer;
  const scheme = /^<?([a-z][a-z0-9+.-]*):\/\//i.exec(decoded)?.[1].toLowerCase();
  if (decoded.includes('://') && !SCHEMES.includes(scheme)) return unresolvedPointer;
  if (scheme?.startsWith('http') && /%[0-9a-f]{2}/i.test(value)) return unresolvedPointer;
  return prSpelling(value) || prSpelling(decoded) ? unresolvedPointer : { kind: 'other' };
}

// The one small shape check for a typed step target: {repo, ref} with a valid ref, {repo, pr} or {repo, path}.
function typedTarget(target) {
  if (!isObject(target) || typeof target.repo !== 'string' || !REPO.test(target.repo)) return null;
  const keys = Object.keys(target).sort().join(',');
  if (keys === 'ref,repo' && validRefname(target.ref)) return { repo: target.repo, ref: target.ref };
  if (keys === 'pr,repo' && Number.isSafeInteger(target.pr) && target.pr > 0) return { repo: target.repo, pr: target.pr };
  if (keys === 'path,repo' && typeof target.path === 'string' && target.path) return { repo: target.repo, path: target.path };
  return null;
}

function stringLeaves(value, path, out) {
  if (typeof value === 'string') out.push([path, value]);
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) stringLeaves(v, `${path}[${i}]`, out);
  else if (isObject(value)) for (const [k, v] of Object.entries(value)) stringLeaves(v, `${path}.${k}`, out);
  return out;
}

// Closed Wait v2 enum leaves are not pointers: a resolved scope needs a valid record, which holds them to their
// closed sets, and the one PR value among them (waitKind own-pr-ci-review) already makes forge apply.
const ENUM_PATHS = ['record.recordType', 'record.waitKind', 'record.wake.mechanism', 'record.owner.host', 'record.cleanupOwner.host'];

/**
 * One scope from the whole hold: every string leaf of the record and the step target is a pointer except the prose
 * paths hold-check reports and the closed enum leaves. The scope is resolved only for a waiting-turn record that
 * validateWaitRecord accepts and whose hold-check shape and authority-source terms pass, so that a closing, invalid,
 * unknown-key or evidence-less record never passes.
 */
export function deriveScope(hold, holdOut) {
  const target = isObject(hold.step) ? hold.step.target : undefined;
  const typed = typedTarget(target);
  const state = (name) => (Array.isArray(holdOut?.terms) ? holdOut.terms.find((t) => t.term === name)?.state : undefined);
  const resolved = validateWaitRecord(hold.record).length === 0 && hold.record.recordType === 'waiting-turn'
    && state('shape') === 'pass' && state('authority-source') === 'pass';
  const prose = new Set(Array.isArray(holdOut?.prose) ? holdOut.prose : []);
  const prs = new Set();
  const unresolved = [];
  for (const [path, value] of [...stringLeaves(hold.record, 'record', []), ...stringLeaves(target, 'step.target', [])]) {
    if (prose.has(path) || ENUM_PATHS.includes(path)) continue;
    const pointer = classifyPointer(value);
    if (pointer.kind === 'pr') prs.add(pointer.key);
    else if (pointer.kind === 'unresolved') unresolved.push(path);
  }
  const prTarget = isObject(target) && 'pr' in target;
  if (typed?.pr !== undefined) prs.add(prKey(typed.repo, typed.pr));
  else if (prTarget) unresolved.push('step.target.pr');
  const prWait = hold.record?.waitKind === 'own-pr-ci-review' || prs.size > 0 || unresolved.length > 0 || prTarget;
  return { resolved, typed, prs: [...prs], unresolved, prWait };
}

// The base branch only from forge-collect's stable double read: both reads succeeded, head-base carries no firstState
// or malformed marker, and the name is a valid refname. A failing head-base (a conflict) still verifies the base.
function verifiedBase(out) {
  if (!isObject(out?.reads) || out.reads.pullRequest !== null || out.reads.recheck !== null) return null;
  const evidence = out.terms.find((t) => t.term === 'head-base')?.evidence;
  if (!isObject(evidence) || 'firstState' in evidence || 'malformed' in evidence) return null;
  return validRefname(evidence.baseRefName) ? evidence.baseRefName : null;
}

// Forge runs before consent. Identity: exactly one distinct PR, and the forge coordinates match it before any read.
function forgeCheck(forge, scope) {
  const applies = !scope.resolved || scope.prWait || forge !== undefined;
  const result = (t, key = null, base = null) => ({ t, applies, key, base });
  if (!applies) return result(term('forge', 'n/a', 'no PR or forge fact'));
  if (!scope.resolved) return result(term('forge', 'unknown', { reason: 'scope unresolved: no classified waiting-turn record' }));
  if (scope.unresolved.length) {
    return result(term('forge', 'unknown', { reason: 'a pull request pointer forge-collect cannot read', paths: scope.unresolved }));
  }
  if (forge && !Number.isSafeInteger(forge.pr)) {
    return result(term('forge', 'unknown', { reason: 'forge coordinates are not a safe integer' }));
  }
  if (scope.prs.length > 1) return result(term('forge', 'unknown', { reason: 'the PR wait names more than one pull request' }));
  if (!forge) return result(term('forge', 'unknown', { missing: `forge read of ${scope.prs[0] ?? 'the PR wait'}` }));
  // With no PR named and no PR wait kind, the explicit forge coordinates are the one PR.
  const key = scope.prs[0] ?? (scope.prWait ? null : prKey(forge.repo, forge.pr));
  if (!key) return result(term('forge', 'unknown', { reason: 'the PR wait names no comparable pull request' }));
  if (prKey(forge.repo, forge.pr) !== key) return result(term('forge', 'unknown', { reason: 'forge coordinates do not match the PR wait' }));
  const r = spawn('forge-collect', ['collect', '--repo', forge.repo, '--pr', String(forge.pr)], undefined, githubEnv());
  return result(fromHelper('forge', r, { pr: key, blockers: r.out?.blockers ?? null }), key, verifiedBase(r.out));
}

// The composer binds every PR identity to github.com, so the forge child reads github.com whatever the caller's gh
// environment says: GH_HOST is pinned and the enterprise tokens and GH_REPO are dropped.
function githubEnv() {
  const env = { ...process.env, GH_HOST: 'github.com' };
  for (const name of ['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GH_REPO']) delete env[name];
  return env;
}

// One axis: any known value that differs is a mismatch; a match needs a complete scope and at least one known value.
function axis(known, complete, want) {
  if (typeof want !== 'string') return 'unknown';
  if (known.some((value) => value !== want)) return 'mismatch';
  return complete && known.length ? 'match' : 'unknown';
}

// Repository and target branch only, because consent-ref has no PR field. Repos compare case-insensitively.
function consentScope(reference, scope, forge) {
  if (!scope.resolved) return { repo: 'unknown', branch: 'unknown' };
  const clean = scope.typed !== null && scope.unresolved.length === 0;
  const repos = [...(scope.typed ? [scope.typed.repo] : []), ...scope.prs.map((key) => key.slice(0, key.indexOf('#'))),
    ...(forge.key ? [forge.key.slice(0, forge.key.indexOf('#'))] : [])].map((r) => r.toLowerCase());
  const branches = [...(scope.typed?.ref ? [scope.typed.ref] : []), ...(forge.base ? [forge.base] : [])];
  const want = typeof reference?.repo === 'string' ? reference.repo.toLowerCase() : undefined;
  return {
    repo: axis(repos, clean, want),
    branch: axis(branches, clean && (!forge.applies || forge.base !== null), reference?.target),
  };
}

function consentTerm(consent, holdOut, scope, forge) {
  const decision = holdOut?.decision ?? null;
  const applies = decision !== 'reversible-step' && (holdOut?.holdCode === 'consent' || consent !== undefined);
  if (!applies) return term('consent', 'n/a', decision === 'hold' ? 'not a consent hold' : 'no hold needs consent');
  if (!consent) return term('consent', 'unknown', { missing: 'consent reference read', use: CONSENT_USE });
  const axes = consentScope(consent.reference, scope, forge);
  const t = fromHelper('consent', spawn('consent-ref', ['check', '--input', '-'], consent), { use: CONSENT_USE, scope: axes });
  // Any mismatch fails; consent passes only when repository and branch are both verified and match.
  if (Object.values(axes).includes('mismatch')) t.state = 'fail';
  else if (t.state === 'pass' && !(axes.repo === 'match' && axes.branch === 'match')) t.state = 'unknown';
  return t;
}

function recordTerm(decisions, file) {
  if (!decisions.length) return term('record', 'unknown', { missing: 'no decision to record' });
  const r = spawn('decision-record', ['record', '--file', file, '--input', '-'], { decisions });
  return fromHelper('record', r, { written: r.out?.written ?? false, added: r.out?.added ?? [] });
}

/** Run every applicable check, forge before consent, report them in the fixed order and record the decisions last. */
export function handoff(data, file) {
  const input = parseInput(data);
  const hold = holdTerm(input.hold);
  const scope = deriveScope(input.hold, hold.out);
  const tracker = trackerTerm(input.tracker);
  const forge = forgeCheck(input.forge, scope);
  const consent = consentTerm(input.consent, hold.out, scope, forge);
  const terms = [hold.t, tracker, consent, forge.t, recordTerm(input.decisions, file)];
  return { schemaVersion: 1, tool: 'handoff-check', mode: 'check', terms, grantsAuthority: false };
}

function parseArgs(args) {
  const [mode, ...rest] = args;
  if (mode !== 'check') throw new Usage('pass the check mode; use --help');
  /** @type {{json: boolean, input?: string, decisions?: string}} */
  const o = { json: false };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--json' && !o.json) { o.json = true; continue; }
    const key = { '--input': 'input', '--decisions': 'decisions' }[flag];
    if (!key || o[key] !== undefined || rest[i + 1] === undefined || rest[i + 1].startsWith('--')) {
      throw new Usage('unknown, repeated or valueless argument; use --help');
    }
    o[key] = rest[++i];
  }
  if (o.input === undefined || o.decisions === undefined) throw new Usage('check needs --input and --decisions');
  return o;
}

function readInput(path) {
  let bytes;
  try { bytes = readFileSync(path === '-' ? 0 : path); } catch { throw new Usage('--input could not be read'); }
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('--input is over 6 MiB');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('--input is not JSON'); }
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
