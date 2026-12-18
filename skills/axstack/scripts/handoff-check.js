// Handoff check: before a run stops with a hold or a question, run the real read-only helpers through their CLIs
// and record the decisions. It composes hold-check, tracker-receipt, consent-ref, forge-collect and decision-record
// and reimplements none of them. A consent reference is evidence for the parent with its scope not compared here.
// It never grants authority.
import { readFileSync } from 'node:fs';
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
  --decisions  the decision store decision-record.js writes (*.json; see its --help for the file rules)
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
Scope: derived once from the whole hold. Every string leaf of hold.record (array entries included) is a pointer,
  except the prose paths hold-check reports (diagnosis, nextAction.action, wake.scope, lifetime.scope,
  dependency.kind). The scope is unresolved unless the record is a waiting-turn that wait-record.js
  validateWaitRecord accepts and hold-check's shape and authority-source terms both pass, so that a closing,
  invalid, unknown-key or evidence-less record (authority.evidence missing, empty or blank) makes forge unknown.
Allow list: a pointer is non-PR only when it fully matches one of these closed grammars; there is no deny list.
    token          [a-z][a-z-]* with one optional ":" and the same again (no digit, case, =, #, !, /, %, _)
    T3 thread link t3-thread://ID or t3-thread://ID/ID, bare or in angle brackets (wait-record.js threadLink, as
                   in wait-record.test.js t3-thread://thr-1), each ID a token, so t3-thread://thr-1 itself and
                   t3-thread://github.com/pull-8 are unresolved
    instant        wait-record.js RFC 3339 instant, as in wait-record.test.js 2026-12-11T10:00:00Z
  The only comparable PR pointer is a githubPrUrl (owner/name#n, case-folded). Everything else is unresolved and
  never discarded because another pointer matched. A typed step target is one small shape check whose fields are
  its grammar, and then its leaves are not pointers: {repo, ref}, {repo, pr} with a safe positive integer pr, or
  {repo, path}, where repo is a repoSlug and ref a branchName. A typed field counts as non-PR only when it also fully
  matches its token grammar (repo token/token, ref token segments joined by /, path token segments with dotted
  token extensions), because a slug or refname such as pull/8 or pull/8/head can carry a PR; otherwise it is
  unresolved. Any other target shape is untyped and its string leaves are pointers; a pr key in it is unresolved.
  Prose is never read.
Strict input: a local section keeps the agreed lib/strict-input.js rows under the same names until that module
  merges. None trims, case-folds, percent-decodes or normalizes.
    decodeUtf8   --input is decoded with a fatal UTF-8 decoder; invalid UTF-8 or a BOM is invalid input (exit 1)
    repoSlug     owner/name, each [A-Za-z0-9][A-Za-z0-9._-]{0,99} and neither . nor ..; also forge.repo
    branchName   ^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$ with no .., //, @{, trailing / or ., or .lock suffix
    githubPrUrl  exactly https://github.com/<owner>/<name>/pull/<n>, n 1 to 15 digits with no leading zero, kept
                 a string; no query, fragment, port, userinfo, percent-escape or trailing slash
Over-holding is accepted: ids with digits (run-1, a UUID, a commit SHA or a T3 link to one), file names such as
  progress.md, slugs or refs with case, digits or dots, any URL other than a githubPrUrl and free-text scopes are
  unresolved and hold forge unknown, because only an allow-listed grammar can prove a pointer names no pull request.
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

// ---- strict input: the agreed rows of lib/strict-input.js (draft strict-input.md), kept local until it merges ----
// Same names and results, so that a follow-up can swap in the import. None trims, case-folds, percent-decodes or
// normalizes, so that the value a caller sees is the value that was checked. Each returns null for unknown.
const SLUG_PART = '[A-Za-z0-9][A-Za-z0-9._-]{0,99}';
const SLUG = new RegExp(`^(${SLUG_PART})/(${SLUG_PART})$`);
const PR_URL = new RegExp(`^https://github\\.com/(${SLUG_PART}/${SLUG_PART})/pull/([1-9][0-9]{0,14})$`);

/** Valid UTF-8 with no BOM, decoded fatally; else null. */
export function decodeUtf8(bytes) {
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { return null; }
  return text.startsWith('\ufeff') ? null : text;
}

/** owner/name, each part [A-Za-z0-9][A-Za-z0-9._-]{0,99} and neither . nor ..; else null. */
export function repoSlug(s) {
  const m = typeof s === 'string' ? SLUG.exec(s) : null;
  if (!m || [m[1], m[2]].some((part) => part === '.' || part === '..')) return null;
  return { owner: m[1], name: m[2] };
}

/** An ASCII git refname subset with no .., //, @{, leading or trailing / or ., or .lock suffix; else null. */
export function branchName(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(s)) return null;
  if (['..', '//', '@{'].some((bad) => s.includes(bad)) || /[/.]$/.test(s) || s.endsWith('.lock')) return null;
  return s;
}

/** Exactly https://github.com/<owner>/<name>/pull/<n>, n 1 to 15 digits with no leading zero; digits stay a string. */
export function githubPrUrl(s) {
  const m = typeof s === 'string' ? PR_URL.exec(s) : null;
  const repo = m && repoSlug(m[1]);
  return repo && Number.isSafeInteger(Number(m[2])) ? { repo, pr: m[2] } : null;
}

// ---- The allow list: a pointer is non-PR only when it fully matches one of these closed grammars ----
// token: lowercase letters and dashes, with one optional colon and the same again. No digit, case, =, #, !, /, %
// or _ can appear, so that no token can carry a PR number.
const TOKEN = '[a-z][a-z-]*';
const TOKEN_POINTER = new RegExp(`^${TOKEN}(?::${TOKEN})?$`);
// T3 thread link: wait-record.js threadLink's scheme and forms (t3-thread://, bare or in angle brackets, as in
// wait-record.test.js 't3-thread://thr-1') with one or two token ids, because an id with digits or dots, such as
// t3-thread://github.com/pull-8, could carry a PR.
const T3_ID = `${TOKEN}(?::${TOKEN})?`;
const T3_LINK = new RegExp(`^(?:t3-thread://${T3_ID}(?:/${T3_ID})?|<t3-thread://${T3_ID}(?:/${T3_ID})?>)$`);
// RFC 3339 instant: wait-record.js instant, as in wait-record.test.js recordedAt '2026-12-11T10:00:00Z'.
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/;
// Typed target fields: repoSlug and branchName type the target, but a field counts as non-PR only when it also
// fully matches these token grammars, because a slug or refname such as pull/8/head (GitHub's PR ref) can carry a PR.
const SEGMENT = `${TOKEN}(?:\\.${TOKEN})*`;
const TARGET_FIELDS = {
  repo: new RegExp(`^${TOKEN}/${TOKEN}$`),
  ref: new RegExp(`^${TOKEN}(?:/${TOKEN})*$`),
  path: new RegExp(`^${SEGMENT}(?:/${SEGMENT})*$`),
};

// comparable: only a githubPrUrl, its digits kept as a string. other: a full match of the token, T3 thread link or
// instant grammar. Everything else is unresolved.
export function classifyPointer(value) {
  const pr = githubPrUrl(value);
  if (pr) return { kind: 'pr', key: prKey(`${pr.repo.owner}/${pr.repo.name}`, pr.pr) };
  const allowed = TOKEN_POINTER.test(value) || INSTANT.test(value) || T3_LINK.test(value);
  return { kind: allowed ? 'other' : 'unresolved' };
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
export function deriveScope(hold, holdOut) {
  const target = isObject(hold.step) ? hold.step.target : undefined;
  const typed = typedTarget(target);
  const state = (name) => (Array.isArray(holdOut?.terms) ? holdOut.terms.find((t) => t.term === name)?.state : undefined);
  const resolved = validateWaitRecord(hold.record).length === 0 && hold.record.recordType === 'waiting-turn'
    && state('shape') === 'pass' && state('authority-source') === 'pass';
  const prose = new Set(Array.isArray(holdOut?.prose) ? holdOut.prose : []);
  const pointers = [...stringLeaves(hold.record, 'record', []), ...(typed ? [] : stringLeaves(target, 'step.target', []))];
  const prs = new Set();
  // A typed field outside its token grammar is unresolved, so that it never names a PR the forge check skips.
  const unresolved = typed ? Object.keys(TARGET_FIELDS).filter((field) => typeof typed[field] === 'string'
    && !TARGET_FIELDS[field].test(typed[field])).map((field) => `step.target.${field}`) : [];
  for (const [path, value] of pointers) {
    if (prose.has(path)) continue;
    const pointer = classifyPointer(value);
    if (pointer.kind === 'pr') prs.add(pointer.key);
    else if (pointer.kind === 'unresolved') unresolved.push(path);
  }
  const prTarget = isObject(target) && 'pr' in target;
  if (typed?.pr !== undefined) prs.add(prKey(typed.repo, typed.pr));
  else if (prTarget) unresolved.push('step.target.pr');
  const prWait = hold.record?.waitKind === 'own-pr-ci-review' || prs.size > 0 || unresolved.length > 0 || prTarget;
  return { resolved, prs: [...prs], unresolved, prWait };
}

// Identity: exactly one distinct PR, and the forge coordinates match it before any read. No read without forge input.
function forgeTerm(forge, scope) {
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
  const r = spawn('forge-collect', ['collect', '--repo', forge.repo, '--pr', String(forge.pr)], undefined, githubEnv());
  return fromHelper('forge', r, { pr: key, blockers: r.out?.blockers ?? null });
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

/** Run every applicable check, report them in the fixed order and record the decisions last. */
export function handoff(data, file) {
  const input = parseInput(data);
  const hold = holdTerm(input.hold);
  const scope = deriveScope(input.hold, hold.out);
  const terms = [hold.t, trackerTerm(input.tracker), consentTerm(input.consent, hold.out), forgeTerm(input.forge, scope),
    recordTerm(input.decisions, file)];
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
