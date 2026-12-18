// Handoff check: before a run stops with a hold or a question, run the real read-only helpers through their CLIs
// and record the decisions. It composes hold-check, tracker-receipt, consent-ref, forge-collect and decision-record
// and reimplements none of them. A passing consent reference is evidence for the parent. It never grants authority.
import { readFileSync } from 'node:fs';
import { parseExpect } from './tracker-receipt.js';

export const TERMS = ['hold', 'tracker', 'consent', 'forge', 'record'];
const MAX_INPUT_BYTES = 6 * 1024 * 1024;
const TIMEOUT_MS = 120_000;
const INPUT_KEYS = ['hold', 'tracker', 'consent', 'forge', 'decisions'];
const TRACKER_KEYS = ['expect', 'receipt', 'maxAgeSeconds', 'accounts'];
// Only the owner/name shape is checked here, so that evidence never echoes a value; forge-collect judges the rest.
const REPO = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
// A PR watch URL on any host, and the github.com form whose coordinates forge-collect can read.
const PR_WATCH = /^https?:\/\/[^/]+\/[^/]+\/[^/]+\/pull\/[0-9]+$/;
const PR_URL = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})\/pull\/([1-9][0-9]{0,9})$/;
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
           evidence.scope compares reference.repo with step.target.repo and every PR the wait names
           (case-insensitive), and reference.target with a {repo, ref} step's ref, as match, mismatch,
           "not in hold" or "not comparable". Any mismatch fails; a repo that is not a match is never a pass.
           A pass is evidence for the parent, never a grant: evidence.use says so.
  forge    forge-collect.js collect --repo --pr (live) for a PR or forge fact. A structured PR wait always
           applies: record.waitKind own-pr-ci-review, a PR watch URL as record.wake.id, or a step.target with pr.
           Its forge coordinates must equal the one github.com PR it names (owner/name compared case-insensitively),
           else it is unknown: missing ("forge read of <owner/name#n>"), more than one PR, a PR on another host or
           an untyped target, or a mismatch. n/a only with no forge object and no PR wait. evidence.blockers lists
           forge-collect's fail or unknown terms.
  record   decision-record.js record --file <--decisions>. Runs last and runs whatever the other terms say, so
           that decisions are recorded before any hold or question reaches a parent. An empty list is unknown
           ("no decision to record") and writes nothing.
A helper that cannot start, exits 1, times out (${TIMEOUT_MS / 1000} s) or prints no valid output is unknown; a
helper's fail term makes the term fail, else its unknown term makes it unknown. Evidence carries exit codes, term
names, hold codes and identities only: no message text, receipt or reference value is printed.

Freshness: none of its own. tracker-receipt judges the read against the current time (default 900 s age);
consent-ref reads the clock once; forge-collect reads the forge twice now.
Files and services: reads --input; spawns hold-check.js, tracker-receipt.js and consent-ref.js (no writes, no
network), forge-collect.js (two read-only gh api graphql queries, only when forge is given) and decision-record.js,
whose write of --decisions (with its temporary file and PATH.lock) is the only write. No Git, SSH or T3 calls.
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
function spawn(tool, args, input) {
  let r;
  try {
    r = Bun.spawnSync([process.execPath, '--no-env-file', `${import.meta.dir}/${tool}.js`, ...args, '--json'], {
      stdin: input === undefined ? 'ignore' : Buffer.from(JSON.stringify(input)), stdout: 'pipe', stderr: 'pipe', timeout: TIMEOUT_MS,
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
  return { t, decision: r.out?.decision ?? null, holdCode: r.out?.holdCode ?? null };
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

// Compare the reference's repo and target branch with the hold's structured target and PR wait, as labels only.
// The hold carries a branch only as a {repo, ref} step target.
function consentScope(reference, hold, wait) {
  const target = isObject(hold.step?.target) ? hold.step.target : {};
  const repos = new Set(wait.named.map((key) => key.slice(0, key.indexOf('#'))));
  if (typeof target.repo === 'string') repos.add(target.repo.toLowerCase());
  const repo = typeof reference?.repo !== 'string' ? 'not comparable' : !repos.size ? 'not in hold'
    : [...repos].every((r) => r === reference.repo.toLowerCase()) ? 'match' : 'mismatch';
  const ref = typeof target.ref !== 'string' ? 'not in hold' : target.ref === reference?.target ? 'match' : 'mismatch';
  return { repo, target: ref };
}

function consentTerm(consent, { decision, holdCode }, hold, wait) {
  const applies = decision === 'hold' && (holdCode === 'consent' || consent !== undefined);
  if (!applies) return term('consent', 'n/a', decision === 'hold' ? 'not a consent hold' : 'no hold needs consent');
  if (!consent) return term('consent', 'unknown', { missing: 'consent reference read', use: CONSENT_USE });
  const scope = consentScope(consent.reference, hold, wait);
  const t = fromHelper('consent', spawn('consent-ref', ['check', '--input', '-'], consent), { use: CONSENT_USE, scope });
  // Consent for another repository or branch is no evidence for this hold; an uncompared repository proves nothing.
  if (Object.values(scope).includes('mismatch')) t.state = 'fail';
  else if (scope.repo !== 'match' && t.state === 'pass') t.state = 'unknown';
  return t;
}

const prKey = (repo, pr) => `${repo.toLowerCase()}#${pr}`;

// The structured PR wait: the wait kind, a PR watch URL as wake.id or a typed {repo, pr} step target. Each names
// the pull requests it can, as lowercase owner/name#number keys; a PR it names in a form forge-collect cannot read
// (another host, an untyped target) is uncomparable.
export function prWait({ record, step }) {
  const target = isObject(step?.target) ? step.target : {};
  const wakeId = isObject(record?.wake) && typeof record.wake.id === 'string' ? record.wake.id : '';
  const watch = PR_WATCH.test(wakeId);
  const named = new Set();
  let uncomparable = false;
  if (watch) {
    const m = PR_URL.exec(wakeId);
    if (m) named.add(prKey(m[1], Number(m[2]))); else uncomparable = true;
  }
  if ('pr' in target) {
    if (typeof target.repo === 'string' && REPO.test(target.repo) && Number.isInteger(target.pr) && target.pr > 0) {
      named.add(prKey(target.repo, target.pr));
    } else uncomparable = true;
  }
  return { applies: record?.waitKind === 'own-pr-ci-review' || watch || 'pr' in target, named: [...named], uncomparable };
}

function forgeTerm(forge, wait) {
  if (!forge && !wait.applies) return term('forge', 'n/a', 'no PR or forge fact');
  // A PR wait never skips the forge read, and only a read of the very PR it names counts.
  if (wait.applies) {
    if (wait.named.length > 1) return term('forge', 'unknown', { reason: 'the PR wait names more than one pull request' });
    if (!forge) return term('forge', 'unknown', { missing: `forge read of ${wait.named[0] ?? 'the PR wait'}` });
    if (wait.uncomparable || !wait.named.length) {
      return term('forge', 'unknown', { reason: 'the PR wait names no comparable pull request' });
    }
    if (prKey(forge.repo, forge.pr) !== wait.named[0]) {
      return term('forge', 'unknown', { reason: 'forge coordinates do not match the PR wait' });
    }
  }
  const r = spawn('forge-collect', ['collect', '--repo', forge.repo, '--pr', String(forge.pr)]);
  return fromHelper('forge', r, { pr: `${forge.repo}#${forge.pr}`, blockers: r.out?.blockers ?? null });
}

function recordTerm(decisions, file) {
  if (!decisions.length) return term('record', 'unknown', { missing: 'no decision to record' });
  const r = spawn('decision-record', ['record', '--file', file, '--input', '-'], { decisions });
  return fromHelper('record', r, { written: r.out?.written ?? false, added: r.out?.added ?? [] });
}

/** Run every applicable check in the fixed order and record the decisions last. */
export function handoff(data, file) {
  const input = parseInput(data);
  const hold = holdTerm(input.hold);
  const wait = prWait(input.hold);
  const terms = [hold.t, trackerTerm(input.tracker), consentTerm(input.consent, hold, input.hold, wait), forgeTerm(input.forge, wait),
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
