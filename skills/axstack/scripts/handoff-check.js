// Handoff check: before a run stops with a hold or a question, run the real read-only helpers through their CLIs
// and record the decisions. It composes hold-check, tracker-receipt, consent-ref, forge-collect and decision-record
// and reimplements none of them. A consent reference is evidence for the parent with its scope not compared here.
// It never grants authority.
import { readFileSync } from 'node:fs';
import { CLASSES } from './hold-check.js';
import { decodeUtf8, githubPrUrl, repoSlug } from './lib/strict-input.js';
import { parseExpect } from './tracker-receipt.js';
import { validateWaitRecord, validId } from './wait-record.js';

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
  forge    forge-collect.js collect --repo --pr (live). Identity: forge reads only when no leaf is unresolved, at
           most one distinct comparable PR is named across the record, step and tracker, and the explicit forge
           coordinates equal it (owner/name compared case-insensitively). n/a only when every leaf is proven
           non-PR, nothing names a PR, the wait kind is not own-pr-ci-review and no coordinates are given.
           Otherwise unknown with zero gh calls: an unresolved scope, a leaf outside the closed rows
           (evidence.paths lists schema paths), forge.pr past the safe integer range, more than one PR, a missing
           forge object ("forge read of <owner/name#n>"), coordinates with no comparable PR, or a mismatch.
           evidence.blockers lists forge-collect's fail or unknown terms.
  record   decision-record.js record --file <--decisions>. Runs last and runs whatever the other terms say, so
           that decisions are recorded before any hold or question reaches a parent. An empty list is unknown
           ("no decision to record") and writes nothing.
Scope: derived once from the whole surface: every non-prose string leaf of hold.record (prose paths are the ones
  hold-check reports), hold.step.class, hold.step.undo[*], hold.grants[*] and the tracker's expect, item id and URL
  and links[*]. Each is non-PR only when it fully matches one closed row below; a non-string where a string belongs
  is unresolved. The scope is unresolved unless the record is a waiting-turn that wait-record.js validateWaitRecord
  accepts and hold-check's shape and authority-source terms both pass, so that a closing, invalid, unknown-key or
  evidence-less record (authority.evidence missing, empty or blank) makes forge unknown.
Allow list: digits only in named slots. A digit run appears only in a fixed slot (fixed-length hex, a UUID, an ISO
  instant, a YYYYMMDD- date, step-N, aN, ordinal:N or a tracker key); every other character of every row is
  digit-free, so a free digit run, which any PR number needs, holds. There is no deny list and no decoding.
    token          [a-z][a-z-]* with one optional ":" and the same again (wait-record.js closed enums)
    phrase         [a-z][a-z -]* digit-free free text such as authority.scope (Wait v2 producer fixtures)
    uuid           lowercase UUID (launch-check.js t3-thread://v2/<environment>/<thread>)
    launch id      mcp:launch:<64 hex> (producer fixtures)
    T3 link        t3-thread://<token>[/<token>] (wait-record.js threadLink) or t3-thread://v2/<uuid>/<uuid or
                   launch id> (launch-check.js)
    instant        exactly what wait-record.js's instant predicate accepts (RFC 3339 with a finite date)
    run id         run:thread:<uuid | mcp%3Alaunch%3A<64 hex> | encoded delegated-task thread>:ordinal:N that is also
                   a wait-record.js validId (fixtures)
    label          step request labels: YYYYMMDD-<token>, <token>, step-N and aN segments joined by : (fixtures)
    node id        node:delegated-task:command%3Amcp%3A<uuid>%3A(delegate-task|thread-send)%3A<uuid or label
                   joined by %253A> (launch-check.test.js delegated-task:command%3Amcp%3A<parent>%3A...<child>)
    scheduled id   scheduled-task:command:mcp:<uuid>:schedule-task:<label joined by %3A> (fixtures)
    evidence path  <token> or <token>-step-N segments, a dotted token extension and an optional #token anchor
                   (progress.md#next, evidence/driver/record-step-35.json in the fixtures)
    commit id      40 lowercase hex (pr-digest.js oid, race-evidence.js COMMIT)
  The only comparable PR leaf is a githubPrUrl (owner/name#n, case-folded). step.target is typed only by hold-check's
  four read shapes (CLASSES read-only target), whatever the operation term, so a mutating hold keeps its target:
  {repo, pr} is a comparable PR; {repo, runId} keeps its number in the run id slot; {repo, ref} and {repo, path} are
  non-PR when repo is token/token, ref token segments and path token segments with dotted token extensions,
  because a slug or refname such as pull/8/head can carry a PR. Any other target is unresolved at step.target.
  Tracker: a githubPrUrl item or link is a comparable PR. On a verified Linear or Notion receipt the expect, item
  and links are non-PR only on that tracker's canonical rows (linear:<token>/<KEY>, https://linear.app/<token>/issue/
  <KEY>[/<token>], notion:<page id>, notion.so or <token>.notion.site page URLs; KEY and page id as in
  tracker-receipt.js). On a verified GitHub receipt tracker-receipt binds the expect and id to the item URL, which
  decides. On an unverified tracker every leaf but a githubPrUrl is unresolved.
Strict input: lib/strict-input.js supplies these rows; none trims, case-folds, percent-decodes or normalizes.
    decodeUtf8   --input is decoded with a fatal UTF-8 decoder; invalid UTF-8 or a BOM is invalid input (exit 1)
    repoSlug     owner/name with GitHub's rules (owner 1-39 alphanumerics with single inner hyphens; name
                 [A-Za-z0-9._-]{1,100} but not . or ..); forge.repo
    githubPrUrl  exactly https://github.com/<owner>/<name>/pull/<n> with a repoSlug pair and n 1 to 15 digits with
                 no leading zero, kept a string
Over-holding is accepted: a free digit run anywhere but a named slot (a GitHub Actions run URL, an issue number, a
  bare number, a percent-encoded value), any URL other than a githubPrUrl or a verified tracker's canonical URL,
  slugs or refs with case, digits or dots, a mutating step whose undo argv holds a flag, and every tracker leaf of
  an unverified tracker hold forge unknown, because only a closed row can prove a leaf names no pull request.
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

// ---- Closed grammars: a leaf is non-PR only when it fully matches one row. A digit run appears only in a named slot:
// fixed-length hex, a UUID, an ISO instant, a YYYYMMDD- date, step-N, aN, ordinal:N or a tracker key. Everything else
// in every row is digit-free, so a free digit run, which any PR number needs, always holds. Rows and sources:
//   token          enums and plain ids (wait-record.js closed enums; the brief's token grammar)
//   phrase         digit-free free text such as authority.scope (Wait v2 producer fixtures)
//   uuid           environment and thread ids (launch-check.js t3-thread://v2/<environment>/<thread>)
//   launch id      mcp:launch:<64 hex> (producer fixtures)
//   T3 link        wait-record.js threadLink with token ids, or launch-check.js v2 with UUID or launch ids
//   instant        wait-record.js instant
//   run id         run:thread:<uuid | launch | delegated-task thread>:ordinal:N (producer fixtures)
//   label          step request labels: dated run, token, step-N and aN segments joined by : (producer fixtures)
//   node id        node:delegated-task:command%3Amcp%3A<uuid>%3A<verb>%3A<uuid | label> (launch-check.test.js,
//                  producer fixtures)
//   scheduled id   scheduled-task:command:mcp:<uuid>:schedule-task:<label> (producer fixtures)
//   evidence path  token or <token>-step-N segments, a dotted token extension, an optional #token anchor (fixtures)
//   commit id      40 lowercase hex (pr-digest.js oid, race-evidence.js COMMIT)
const TOKEN = '[a-z][a-z-]*';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const LAUNCH = 'mcp:launch:[0-9a-f]{64}';
const SEG = `(?:[0-9]{8}-${TOKEN}|${TOKEN}|step-[0-9]+|a[0-9]+)`;
const label = (sep) => `${SEG}(?:${sep}${SEG})*`;
const VERB = '(?:delegate-task|thread-send)';
const PATH_SEG = `(?:(?:${TOKEN}-)?step-[0-9]+|${TOKEN})`;
const ROWS = [
  `${TOKEN}(?::${TOKEN})?`,
  '[a-z][a-z -]*',
  UUID,
  LAUNCH,
  `t3-thread://(?:v2/${UUID}/(?:${UUID}|${LAUNCH})|${TOKEN}(?::${TOKEN})?(?:/${TOKEN}(?::${TOKEN})?)?)`,
  label(':'),
  `node:delegated-task:command%3Amcp%3A${UUID}%3A${VERB}%3A(?:${UUID}|${label('%253A')})`,
  `scheduled-task:command:mcp:${UUID}:schedule-task:${label('%3A')}`,
  `(?:${PATH_SEG}/)*${PATH_SEG}(?:\\.${TOKEN})+(?:#${TOKEN})?`,
  '[0-9a-f]{40}',
];
const NON_PR = new RegExp(`^(?:${ROWS.join('|')})$`);
// Rows naming a form an owner already validates also pass the owner's own check, so that this helper never accepts
// a value its owner rejects: an instant is exactly what wait-record.js's instant predicate accepts (validateWaitRecord
// names recordedAt precisely when it rejects the value), and a run id must also be a wait-record.js validId.
const ownerInstant = (value) => !validateWaitRecord({ recordedAt: value }).includes('recordedAt');
const RUN_ID = new RegExp(`^run:thread:(?:${UUID}|mcp%3Alaunch%3A[0-9a-f]{64}|thread%3Adelegated-task%3Acommand%253Amcp%253A`
  + `${UUID}%253A${VERB}%253A(?:${UUID}|${label('%25253A')})):ordinal:[0-9]+$`);

// comparable: only a githubPrUrl, its digits kept as a string. other: a full match of one row. Else unresolved.
export function classifyPointer(value) {
  const pr = githubPrUrl(value);
  if (pr) return { kind: 'pr', key: prKey(`${pr.repo.owner}/${pr.repo.name}`, pr.pr) };
  // The year prefilter only narrows: the owner's predicate alone decides which instants pass.
  const other = NON_PR.test(value) || (/^[0-9]{4}-/.test(value) && ownerInstant(value)) || (RUN_ID.test(value) && validId(value));
  return { kind: other ? 'other' : 'unresolved' };
}

// Tracker rows, used only on a receipt tracker-receipt verified against --expect, so that a Linear or Notion item is
// non-PR only on its canonical host. The key and page id slots follow tracker-receipt.js's grammars.
const LINEAR_KEY = '[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,9}';
const NOTION_ID = `(?:${UUID}|[0-9a-f]{32})`;
const NOTION_SLUG = '[A-Za-z][A-Za-z-]*';
const NOTION_URL = `https://(?:(?:www\\.)?notion\\.so|${TOKEN}\\.notion\\.site)/(?:${NOTION_SLUG}/)?(?:${NOTION_SLUG}-)?${NOTION_ID}/?`;
const TRACKER_ROWS = {
  linear: { expect: new RegExp(`^linear:${TOKEN}/${LINEAR_KEY}$`), id: new RegExp(`^${LINEAR_KEY}$`),
    url: new RegExp(`^https://linear\\.app/${TOKEN}/issue/${LINEAR_KEY}(?:/${TOKEN})?/?$`) },
  notion: { expect: new RegExp(`^notion:${NOTION_ID}$`), id: new RegExp(`^${NOTION_ID}$`), url: new RegExp(`^${NOTION_URL}$`) },
};

// Typed {repo, path} and {repo, ref} fields stay digit-free, because a slug or refname such as pull/8/head can carry a
// PR; {repo, runId} keeps its number in the run id slot and {repo, pr} is the comparable PR.
const TARGET_FIELDS = {
  repo: new RegExp(`^${TOKEN}/${TOKEN}$`),
  ref: new RegExp(`^${TOKEN}(?:/${TOKEN})*$`),
  path: new RegExp(`^${TOKEN}(?:\\.${TOKEN})*(?:/${TOKEN}(?:\\.${TOKEN})*)*$`),
};
const readTarget = CLASSES.get('read-only').target;

// An explicit stack, so that no input depth can overflow the call stack; children are pushed in reverse to keep
// document order.
function stringLeaves(root, rootPath) {
  const out = [];
  for (const stack = [[root, rootPath]]; stack.length;) {
    const [value, path] = stack.pop();
    if (typeof value === 'string') out.push([path, value]);
    else if (Array.isArray(value)) for (let i = value.length - 1; i >= 0; i--) stack.push([value[i], `${path}[${i}]`]);
    else if (isObject(value)) {
      const entries = Object.entries(value);
      for (let i = entries.length - 1; i >= 0; i--) stack.push([entries[i][1], `${path}.${entries[i][0]}`]);
    }
  }
  return out;
}

/**
 * One scope from the whole surface: every non-prose string leaf of the record, step.class, step.undo, grants and the
 * tracker's expect, item and links is classified by the closed rows; step.target only by hold-check's four read
 * shapes, whatever the operation. The scope resolves only for a waiting-turn record that validateWaitRecord accepts
 * and whose hold-check shape and authority-source terms pass. Paths are schema names and indexes only.
 */
export function deriveScope(input, holdOut, trackerVerified) {
  const { hold } = input;
  const state = (name) => (Array.isArray(holdOut?.terms) ? holdOut.terms.find((t) => t.term === name)?.state : undefined);
  const resolved = validateWaitRecord(hold.record).length === 0 && hold.record.recordType === 'waiting-turn'
    && state('shape') === 'pass' && state('authority-source') === 'pass';
  // An unresolved scope is unknown whatever its leaves hold, so they are never walked.
  if (!resolved) return { resolved, prs: [], unresolved: [], prWait: true };
  const prose = new Set(Array.isArray(holdOut?.prose) ? holdOut.prose : []);
  const prs = new Set();
  const unresolved = [];
  const see = (path, value) => {
    if (typeof value !== 'string') return unresolved.push(path);
    const pointer = classifyPointer(value);
    if (pointer.kind === 'pr') prs.add(pointer.key);
    else if (pointer.kind === 'unresolved') unresolved.push(path);
  };
  for (const [path, value] of stringLeaves(hold.record, 'record')) if (!prose.has(path)) see(path, value);
  const step = isObject(hold.step) ? hold.step : {};
  see('step.class', step.class);
  for (const [i, value] of (Array.isArray(step.undo) ? step.undo : []).entries()) see(`step.undo[${i}]`, value);
  for (const [i, value] of (Array.isArray(hold.grants) ? hold.grants : []).entries()) see(`grants[${i}]`, value);
  const target = step.target;
  if (!readTarget(target)) unresolved.push('step.target');
  else if ('pr' in target) prs.add(prKey(target.repo, target.pr));
  else for (const field of ['repo', 'ref', 'path']) {
    if (field in target && !TARGET_FIELDS[field].test(target[field])) unresolved.push(`step.target.${field}`);
  }
  trackerScope(input.tracker, trackerVerified, see, unresolved);
  const prWait = hold.record?.waitKind === 'own-pr-ci-review' || prs.size > 0 || unresolved.length > 0;
  return { resolved, prs: [...prs], unresolved: [...new Set(unresolved)], prWait };
}

// A githubPrUrl item or link is a comparable PR. On a verified Linear or Notion receipt, the expect, item and links are
// non-PR only when they match that tracker's canonical rows; on a verified GitHub receipt tracker-receipt binds the
// expect and id to the item URL, which decides. An unverified tracker counts only githubPrUrl leaves.
function trackerScope(tracker, verified, see, unresolved) {
  if (!tracker) return;
  const receipt = isObject(tracker.receipt) ? tracker.receipt : undefined;
  const leaves = [['tracker.expect', tracker.expect, 'expect']];
  if (receipt) {
    const item = isObject(receipt.item) ? receipt.item : {};
    leaves.push(['tracker.receipt.item.id', item.id, 'id'], ['tracker.receipt.item.url', item.url, 'url']);
    if (Array.isArray(receipt.links)) for (const [i, link] of receipt.links.entries()) leaves.push([`tracker.receipt.links[${i}]`, link, 'url']);
    else unresolved.push('tracker.receipt.links');
  }
  const system = typeof tracker.expect === 'string' ? tracker.expect.slice(0, tracker.expect.indexOf(':')) : '';
  for (const [path, value, field] of leaves) {
    if (typeof value === 'string' && githubPrUrl(value)) see(path, value);
    else if (verified && system === 'github' && field !== 'url') continue;
    else if (!(verified && typeof value === 'string' && TRACKER_ROWS[system]?.[field].test(value))) unresolved.push(path);
  }
}

// Identity: forge reads only when no leaf is unresolved, at most one distinct comparable PR is named and the explicit
// coordinates equal it. n/a only when every leaf is proven non-PR, nothing names a PR and no coordinates are given.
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
  const key = scope.prs[0];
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
  return forgeTerm(input.forge, deriveScope(input, holdOut, trackerVerified), read);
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
