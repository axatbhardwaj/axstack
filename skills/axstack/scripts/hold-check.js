// Read-only, deny-by-default hold classifier. The decision is a function of structured fields only: a closed class
// with a typed target, exact grant tokens, a bound undo, the closed Wait v2 enums and a structured authority scope.
// Prose (description, assumption and every prose leaf of the Wait record) never decides. It never grants authority.
import { readFileSync } from 'node:fs';
import { MAX_BLOCK, validateWaitRecord } from './wait-record.js';

// Owner hold codes, copied from fleet.js's hold classification (holdTerm) until fleet exports them.
export const OWNER_HOLD_CODES = ['consent', 'credential', 'irreversible'];
// wait-record.js's waitKind set, pinned here by a parity test; only the first four allow a reversible step.
export const WAIT_KINDS = ['active-worker', 'own-pr-ci-review', 'external-dependency', 'human-approval', 'explicit-pause',
  'failed-interrupted', 'completed-cleanup', 'unknown'];
export const ELIGIBLE_WAIT_KINDS = WAIT_KINDS.slice(0, 4);
export const TERM_IDS = ['pause', 'shape', 'operation', 'authority-source', 'restriction', 'grant', 'undo', 'assumption'];

// ---- One atom grammar for every target string ----------------------------------------------------
// ASCII segments that start and end alphanumeric (a path segment may lead with a dot); no %, \, ~, :, @{, space,
// empty segment or "..", and nothing is decoded. The target is rebuilt from its parts and must byte-equal the input.
// Deny checks run on the case-folded form; allow and grant matching use the exact bytes.
const SEGMENT = /^[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const PATH_SEGMENT = /^\.?[A-Za-z0-9](?:[A-Za-z0-9_.-]*[A-Za-z0-9])?$/;
const NAMESPACES = new Set(['refs', 'heads', 'tags', 'remotes', 'notes', 'replace', 'stash']);
const PSEUDO_REFS = new Set(['head', 'auto_merge', 'shallow']);
const PROTECTED = new Set(['main', 'master', 'trunk', 'dev', 'develop', 'development', 'staging', 'stage', 'production',
  'prod', 'live', 'release', 'releases', 'hotfix', 'gh-pages', 'default']);
const REMOTES = new Set(['origin']);
function segments(value, pattern) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 1024 || value.includes('..')) return null;
  const parts = value.split('/');
  return parts.every((p) => pattern.test(p)) && parts.join('/') === value ? parts : null;
}
const fold = (s) => s.toLowerCase();
const repoOk = (v) => {
  const p = segments(v, SEGMENT);
  return p !== null && p.length === 2 && !fold(p[1]).endsWith('.git');
};
const pathOk = (v) => {
  const p = segments(v, PATH_SEGMENT);
  return p !== null && !p.some((s) => fold(s) === '.git');
};
const refOk = (v) => {
  const p = segments(v, SEGMENT);
  return p !== null && !NAMESPACES.has(fold(p[0])) && !p.some((s) => fold(s).endsWith('.lock') || PSEUDO_REFS.has(fold(s))
    || fold(s).endsWith('_head'));
};
// An own branch: a valid ref with no protected segment.
const branchOk = (v) => refOk(v) && !v.split('/').some((s) => PROTECTED.has(fold(s)));
const idOk = (v) => Number.isSafeInteger(v) && v > 0;
const hasKeys = (o, keys) => o !== null && typeof o === 'object' && !Array.isArray(o) && Object.keys(o).length === keys.length
  && keys.every((k) => Object.hasOwn(o, k));

// Undo templates are comparison data for the agent's proposed argv. hold-check never executes them or spawns
// anything, so that the Git hardening boundary in git-argv.js stays the only place that builds a Git command to run.
const argv = (program, ...args) => [program, ...args];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// An observed object id: a full 40 (SHA-1) or 64 (SHA-256) lowercase hex id, never the all-zero null object id.
const FULL_SHA = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const shaOk = (v) => typeof v === 'string' && FULL_SHA.test(v) && !/^0+$/.test(v);
// Each class: target shapes, canonical key (for grants), token parser (the same validators) and undo template.
// Path classes carry structured facts the agent asserts about the one file the step touches, so that the undo can
// never exceed the grant while the decision still reads no file system.
const pathClass = (facts, undo, undoHelp) => ({
  target: (t) => hasKeys(t, ['repo', 'path', ...Object.keys(facts)]) && repoOk(t.repo) && pathOk(t.path)
    && Object.entries(facts).every(([k, v]) => t[k] === v),
  key: (t) => `${t.repo}:${t.path}`,
  token: (repo, tail) => {
    if (!repoOk(repo)) return null;
    if (tail.endsWith('/')) return pathOk(tail.slice(0, -1)) ? { prefix: true } : null;
    return pathOk(tail) ? { prefix: false } : null;
  },
  targetHelp: `{repo, path, ${Object.entries(facts).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join(', ')}}`, undo, undoHelp,
});
// Every mutating class carries the observed fact its undo restores, and the undo operand must equal it exactly, so
// that no undo is accepted without being bound to the state it restores. Facts are the caller's structured claim.
const branchClass = (keys, shas, undo, undoHelp) => ({
  target: (t) => hasKeys(t, [...keys, ...shas]) && repoOk(t.repo) && branchOk(t.branch)
    && (!keys.includes('remote') || REMOTES.has(t.remote)) && shas.every((k) => shaOk(t[k])),
  key: (t) => `${t.repo}:${t.branch}`, token: (repo, tail) => (repoOk(repo) && branchOk(tail) ? { prefix: false } : null),
  targetHelp: `{${[...keys, ...shas].join(', ')}}`, undo, undoHelp,
});
export const CLASSES = new Map([
  ['edit-worktree-files', pathClass({ kind: 'file', tracked: true, clean: true },
    (t, u) => same(u, argv('git', 'checkout', '--', t.path)), 'git checkout -- <path>')],
  ['write-scratch', pathClass({ kind: 'file', existed: false }, (t, u) => same(u, argv('rm', '--', t.path)), 'rm -- <path>')],
  ['commit', branchClass(['repo', 'branch'], ['headBefore'], (t, u) => same(u, argv('git', 'reset', '--soft', t.headBefore)),
    'git reset --soft <headBefore>')],
  ['rebase-own-branch', branchClass(['repo', 'branch'], ['tipBefore'], (t, u) => same(u, argv('git', 'reset', '--hard', t.tipBefore)),
    'git reset --hard <tipBefore>')],
  ['push-own-branch', branchClass(['repo', 'remote', 'branch'], ['remoteBefore', 'pushed'], (t, u) => same(u,
    argv('git', 'push', `--force-with-lease=${t.branch}:${t.pushed}`, t.remote, `${t.remoteBefore}:${t.branch}`)),
  'git push --force-with-lease=<branch>:<pushed> origin <remoteBefore>:<branch>')],
  ['rerun-ci', {
    // Cancelling cannot undo a publish or deploy, so only a non-deploying pull_request run is reversible.
    target: (t) => hasKeys(t, ['repo', 'runId', 'trigger', 'deploys']) && repoOk(t.repo) && idOk(t.runId)
      && t.trigger === 'pull_request' && t.deploys === false,
    key: (t) => `${t.repo}:runs/${t.runId}`,
    token: (repo, tail) => (repoOk(repo) && /^runs\/[1-9][0-9]*$/.test(tail) && idOk(Number(tail.slice(5))) ? { prefix: false } : null),
    targetHelp: '{repo, runId, trigger: "pull_request", deploys: false}',
    undo: (t, u) => same(u, argv('gh', 'run', 'cancel', String(t.runId), '--repo', t.repo)),
    undoHelp: 'gh run cancel <runId> --repo <repo>' }],
  ['draft-pr', {
    target: (t) => hasKeys(t, ['repo', 'pr']) && repoOk(t.repo) && idOk(t.pr), key: (t) => `${t.repo}#${t.pr}`, token: null,
    targetHelp: '{repo, pr}', undo: (t, u) => same(u, argv('gh', 'pr', 'close', String(t.pr), '--repo', t.repo)),
    undoHelp: 'gh pr close <pr> --repo <repo>' }],
  ['read-only', {
    target: (t) => (hasKeys(t, ['repo', 'path']) && repoOk(t.repo) && pathOk(t.path))
      || (hasKeys(t, ['repo', 'ref']) && repoOk(t.repo) && refOk(t.ref))
      || (hasKeys(t, ['repo', 'pr']) && repoOk(t.repo) && idOk(t.pr))
      || (hasKeys(t, ['repo', 'runId']) && repoOk(t.repo) && idOk(t.runId)),
    key: null, token: null, targetHelp: '{repo, path} | {repo, ref} | {repo, pr} | {repo, runId}',
    undo: (_t, u) => Array.isArray(u) && u.length === 0, undoHelp: '(empty argv: nothing to undo)' }],
]);

// A grant token is <class>:<canonical target>, parsed by the same validators as step.target and rebuilt byte for byte.
export function parseToken(grant) {
  const colon = grant.indexOf(':');
  const cls = CLASSES.get(grant.slice(0, colon));
  if (colon < 1 || cls === undefined || cls.key === null) return null;
  const rest = grant.slice(colon + 1);
  const name = grant.slice(0, colon);
  if (name === 'draft-pr') {
    const [repo, pr, more] = rest.split('#');
    return more === undefined && repoOk(repo) && /^[1-9][0-9]*$/.test(pr ?? '') && idOk(Number(pr)) && `${repo}#${Number(pr)}` === rest
      ? { cls: name, key: rest } : null;
  }
  const at = rest.indexOf(':');
  if (at < 1) return null;
  const ok = cls.token(rest.slice(0, at), rest.slice(at + 1));
  return ok === null ? null : { cls: name, key: rest, prefix: ok.prefix };
}

// ---- Closed record leaf table --------------------------------------------------------------------
const ID = { kind: 'identity' };
const PROSE = { kind: 'prose' };
const enumOf = (...values) => ({ kind: 'enum', values: new Set(values) });
const obj = (entries) => ({ kind: 'object', fields: new Map(entries) });
const WHO = obj([['host', ID], ['environmentId', ID], ['threadId', ID], ['threadLink', ID]]);
const RECORD_TABLE = obj([
  ['schemaVersion', enumOf(2)], ['recordType', enumOf('waiting-turn')], ['runId', ID], ['recordedAt', ID], ['owner', WHO],
  ['conditionId', ID], ['diagnosis', PROSE], ['authority', obj([['scope', { kind: 'scope' }], ['evidence', ID]])],
  ['nextAction', obj([['action', PROSE], ['mode', { kind: 'mode' }], ['evidence', ID]])],
  ['wake', obj([['mechanism', ID], ['id', ID], ['scope', PROSE]])], ['lifetime', obj([['scope', PROSE], ['expiresAt', ID]])],
  ['cleanupOwner', WHO], ['waitKind', enumOf(...ELIGIBLE_WAIT_KINDS)], ['pause', enumOf(false, true)],
  ['dependency', obj([['kind', PROSE], ['id', ID], ['evidence', { kind: 'array', of: ID }]])],
  ['lastMeaningfulProgress', obj([['at', ID], ['evidence', ID]])], ['nextEligibleCheck', ID],
]);
// Visits every leaf: unknown keys and values outside a closed set are shape problems; prose leaves are collected
// as field paths only, so that prose is evidence for the parent and never decides.
function walk(node, value, path, out) {
  if (node.kind === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      out.shape.push(`${path} is not an object`);
      return;
    }
    for (const key of Object.keys(value)) {
      const child = node.fields.get(key);
      if (child === undefined) out.shape.push(`an unknown key under ${path}`);
      else walk(child, value[key], `${path}.${key}`, out);
    }
  } else if (node.kind === 'array') {
    if (!Array.isArray(value)) {
      out.shape.push(`${path} is not an array`);
      return;
    }
    for (const [i, v] of value.entries()) walk(node.of, v, `${path}[${i}]`, out);
  } else if (node.kind === 'prose') out.prose.push(path);
  else if (node.kind === 'enum') {
    if (!node.values.has(value)) out.shape.push(`${path} is outside its closed set`);
  } else if (node.kind === 'mode') out.mode = value;
  else if (node.kind === 'scope') out.scope = value;
}
const INPUT_KEYS = new Set(['record', 'step', 'grants']);
const STEP_KEYS = new Set(['class', 'target', 'undo', 'description', 'assumption']);
const READ_ONLY_SCOPE = 'read-only';

const help = `Usage:
  bun skills/axstack/scripts/hold-check.js classify --input FILE|- [--json]

classify reads one JSON object from --input (- for stdin, at most 1 MiB) and decides, deny by default, whether a
proposed stop is a hold or an allowlisted reversible step the agent takes instead of asking.
Decisions use structured fields only and prose never decides: no word list, restriction phrase or tokenizer reads
any text.
  {record: <Wait v2 record as in wait-record.js --help; at most MAX_BLOCK (${MAX_BLOCK} bytes) serialized; malformed
            records exit 1 (a non-string authority.scope included), except a blank or missing authority.evidence,
            which authority-source reports>,
   step: {class, target, undo, description?, assumption?}   (exactly these keys; class a string, target an object,
          undo an array of strings, description and assumption strings),
   grants: [string, ...]}
Structured fields read: step.class and step.target; grant tokens; step.undo; record.recordType, record.waitKind,
  record.pause, record.nextAction.mode; record.authority.scope; record.authority.evidence (presence of a pointer) and
  the presence of step.assumption. Prose (step.description, step.assumption text, record.diagnosis,
  record.nextAction.action, record.wake.scope, record.lifetime.scope, record.dependency.kind) is evidence for the
  parent and is reported as field paths only.
authority.scope: a string, as wait-record.js requires, with structure inside it: either exactly "${READ_ONLY_SCOPE}", which
  allows only the read-only class, or one or more grant tokens separated by single spaces, which bounds the step. Each
  token goes through the same atom-grammar token parser as the grants. Any non-token word (free text such as "wait
  for my approval"), an empty segment, a leading or trailing space, a tab, a newline or any other whitespace makes
  restriction fail.
Classes, typed targets and the one undo argv template each, shown space-separated (operands must equal the target):
${[...CLASSES].map(([id, c]) => `  ${id.padEnd(20)}target ${c.targetHelp}\n${' '.repeat(22)}undo ${c.undoHelp}`).join('\n')}
  edit-worktree-files and write-scratch name one file and assert its facts (kind "file"; tracked and clean for an
  edit; existed false for a scratch write); a missing or other value is unknown. A directory-prefix grant may still
  cover the file. The decision reads no file system; the facts are the agent's structured claim.
  Settings, bulk deletion, reviewer or people requests, others' work, spend and credentials have no class, so they
  always hold. Every mutating class carries the observed fact its undo restores, and the undo operand must equal it
  exactly: commit headBefore, rebase-own-branch tipBefore, push-own-branch remoteBefore and pushed (each a full 40 or
  64 lowercase hex id, never the all-zero null id), rerun-ci trigger "pull_request" with deploys false, and the file
  facts above. A missing or malformed fact makes operation unknown, so an initial commit, a branch new on the remote
  and a push, release or dispatch run always hold. Facts are caller claims; hold-check reads no Git or network.
Atom grammar (one parser for step.target, grant tokens and scope tokens): repo is owner/name; paths, branches and refs
  are ASCII segments that start and end alphanumeric (a path segment may lead with a dot) with no %, \\, ~, :, @{,
  space, empty segment or "..". Nothing is decoded and the target must rebuild byte for byte. Deny checks run
  case-folded: a .git path segment, a refs, heads, tags, remotes, notes, replace or stash prefix, a .lock suffix, the
  pseudo-refs head, *_head (orig_head, fetch_head ...), auto_merge and shallow, and for changed branches any protected
  segment. Allow and grant matching use the exact bytes. pr and runId are positive integers; the only remote is origin.
Grant tokens: class:canonical-target, matched by exact class and exact target bytes:
  edit-worktree-files:<repo>:<path>   (or a directory prefix <repo>:<dir>/)
  write-scratch:<repo>:<path>         (or a directory prefix <repo>:<dir>/)
  commit:<repo>:<branch>   rebase-own-branch:<repo>:<branch>   push-own-branch:<repo>:<branch>
  rerun-ci:<repo>:runs/<runId>   draft-pr:<repo>#<pr>
  read-only needs no grant. Any grant string that is not a token holds the step.
Record leaf table: every Wait v2 leaf is identity, prose, the structured scope or a closed enum and is visited; an
  unknown key at any depth, or an unknown top-level input key, holds. recordType must be waiting-turn (closing holds);
  waitKind must be one of ${ELIGIBLE_WAIT_KINDS.join(', ')}; nextAction.mode must be agent, or read-only for a
  read-only step.
Terms, in order (state pass|fail|unknown|n/a):
  pause             fails when record.waitKind is "explicit-pause" or record.pause is true; checked first.
  shape             fails on the record leaf table or an unknown input key.
  operation         step.class is an allowlisted class and step.target has one of its typed shapes; else unknown.
  authority-source  record.authority.evidence must be a non-blank pointer, else unknown.
  restriction       fails when any grant string is not a token or authority.scope is not structured (see above), or
                    when the scope is "${READ_ONLY_SCOPE}" and the step is not read-only.
  grant             a grant token and, unless the scope is "${READ_ONLY_SCOPE}", a token of the scope string both cover
                    the class and canonical target, else fail; n/a for read-only.
  undo              step.undo equals the class template bound to the target, else fail.
  assumption        a non-blank assumption is a structural prerequisite of the proceed path: a missing, empty or
                    whitespace-only step.assumption is unknown (holdCode null); n/a when paused. Only its presence
                    is read and reported, never its text.
Output (--json): {schemaVersion:1, tool:"hold-check", mode:"classify", terms, decision:"hold"|"reversible-step",
  holdCode, operation, targetShape, prose, assumption: {field, present}, grantsAuthority:false}. Text output prints
  one "term state evidence" line per term and a final decision line. No output, held or reversible, echoes a raw input
  value: evidence names field paths and allowlisted classes only, prose and the assumption are reported by field path
  and presence, and usage and file-read errors use fixed diagnostics.
Prose invariance: for valid, non-blank prose, no change to any prose field (text, case, punctuation or added words)
  changes the decision or the hold code. A blank assumption is the one prose-shaped prerequisite (see assumption).
holdCode: irreversible for an unknown operation or a failed undo; else consent for an owner pause, a shape problem,
  missing authority evidence, a restriction or a missing grant; null when only the assumption is missing.
  Owner codes are ${OWNER_HOLD_CODES.join(', ')}; credential is never inferred, because no class touches credentials.
Freshness: none; classify judges only the supplied facts and reads no clock.
Side effects: none. Reads only --input; writes nothing; no network, Git, SSH or T3 calls.
Output never grants authority: exit 0 means an allowlisted, exactly granted, undoable step under a structured
  authority on the supplied facts. The standing proceed-on-reversible instruction is the authority, and every output
  carries grantsAuthority:false.
Exit codes: 0 every applicable term passes (reversible-step), 1 invalid input or usage, 2 any fail or unknown (hold).
`;

class Usage extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const term = (name, state, evidence) => ({ term: name, state, evidence });

function parseInput(data) {
  if (!isObj(data)) throw new Usage('input must be a JSON object');
  const { record, grants, step } = data;
  if (!isObj(record) || record.schemaVersion !== 2) throw new Usage('record must be a Wait v2 record (schemaVersion 2)');
  if (Buffer.byteLength(JSON.stringify(record)) > MAX_BLOCK) throw new Usage(`record is over MAX_BLOCK (${MAX_BLOCK} bytes)`);
  // A blank or missing authority.evidence is the one shape gap allowed through, so that authority-source reports it.
  const blankEvidence = isObj(record.authority) && (record.authority.evidence === undefined
    || (typeof record.authority.evidence === 'string' && !text(record.authority.evidence)));
  const problems = validateWaitRecord(blankEvidence ? { ...record, authority: { ...record.authority, evidence: 'checked-separately' } } : record);
  if (problems.length) throw new Usage(`record is not a valid Wait v2 record: ${problems.join(', ')}`);
  if (!Array.isArray(grants) || !grants.every((g) => typeof g === 'string')) throw new Usage('grants must be an array of strings');
  if (!isObj(step) || Object.keys(step).some((k) => !STEP_KEYS.has(k))) throw new Usage(`step must be an object with keys ${[...STEP_KEYS].join(', ')}`);
  if (typeof step.class !== 'string' || !isObj(step.target) || !Array.isArray(step.undo) || !step.undo.every((a) => typeof a === 'string')) {
    throw new Usage('step needs class (string), target (object) and undo (array of strings)');
  }
  for (const key of ['description', 'assumption']) {
    if (step[key] !== undefined && typeof step[key] !== 'string') throw new Usage(`step.${key} must be a string`);
  }
  return { record, grants, step, extraKeys: Object.keys(data).filter((k) => !INPUT_KEYS.has(k)) };
}

// The structured scope string: {readOnly} for the exact token, {tokens} for grant tokens separated by single spaces,
// else null. Splitting on one space leaves any other whitespace inside a part, where the token parser rejects it.
function structuredScope(scope) {
  if (scope === READ_ONLY_SCOPE) return { readOnly: true, tokens: [] };
  if (typeof scope !== 'string') return null;
  const tokens = scope.split(' ').map((part) => (part === '' ? null : parseToken(part)));
  return tokens.includes(null) ? null : { readOnly: false, tokens };
}
const covers = (tokens, cls, key) => tokens.some((t) => t.cls === cls && (t.key === key || (t.prefix && key.startsWith(t.key))));

// Pure classifier over parsed input; throws Usage on invalid input.
export function classifyInput(data) {
  const { record, grants, step, extraKeys } = parseInput(data);
  const leaves = { shape: extraKeys.length ? ['an unknown input key'] : [], prose: [], mode: undefined, scope: undefined };
  walk(RECORD_TABLE, record, 'record', leaves);
  const cls = CLASSES.get(step.class);
  const known = cls?.target(step.target) === true;
  if (leaves.mode !== 'agent' && !(leaves.mode === 'read-only' && step.class === 'read-only')) {
    leaves.shape.push('record.nextAction.mode does not allow this step class');
  }
  const prose = [...['step.description', 'step.assumption'].filter((p) => text(step[p.slice(5)])), ...leaves.prose];
  const scope = structuredScope(leaves.scope);
  const tokens = grants.map((g) => parseToken(g));
  const restrictions = [];
  if (scope === null) restrictions.push('record.authority.scope is not structured');
  else if (scope.readOnly && step.class !== 'read-only') restrictions.push('record.authority.scope allows only read-only');
  // Fail closed: a grant that is not a token holds, so that free-text authority never widens a decision.
  for (const [i, t] of tokens.entries()) if (t === null) restrictions.push(`non-token grant ${i + 1}`);
  const paused = record.waitKind === 'explicit-pause' || record.pause === true;
  const key = known && cls.key ? cls.key(step.target) : null;
  const granted = key !== null && covers(tokens.filter((t) => t !== null), step.class, key)
    && (scope === null || scope.readOnly || covers(scope.tokens, step.class, key));
  const evidence = text(record.authority.evidence);
  const undone = known && cls.undo(step.target, step.undo);
  const terms = [
    paused ? term('pause', 'fail', 'the owner paused this run') : term('pause', 'pass', 'no owner pause'),
    leaves.shape.length ? term('shape', 'fail', leaves.shape.join('; ')) : term('shape', 'pass', 'closed leaf table'),
    known ? term('operation', 'pass', step.class)
      : term('operation', 'unknown', cls ? `target does not have a ${step.class} shape ${cls.targetHelp}` : 'class is not allowlisted'),
    evidence ? term('authority-source', 'pass', 'record.authority.evidence cited')
      : term('authority-source', 'unknown', 'no record.authority.evidence'),
    restrictions.length ? term('restriction', 'fail', restrictions.join('; ')) : term('restriction', 'pass', 'structured authority'),
    !known ? term('grant', 'unknown', 'no allowlisted operation') : cls.key === null ? term('grant', 'n/a', 'read-only needs no grant')
      : granted ? term('grant', 'pass', 'a grant token and the scope cover the class and target')
        : term('grant', 'fail', 'no grant token and scope token cover the class and target'),
    !known ? term('undo', 'unknown', 'no allowlisted operation')
      : undone ? term('undo', 'pass', `matches ${cls.undoHelp}`) : term('undo', 'fail', `expected ${cls.undoHelp}`),
    paused ? term('assumption', 'n/a', 'paused; no proceed path')
      : text(step.assumption) ? term('assumption', 'pass', 'assumption present')
        : term('assumption', 'unknown', 'proceed path lacks step.assumption'),
  ];
  const proceed = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  const consent = paused || leaves.shape.length > 0 || !evidence || restrictions.length > 0 || terms[5].state === 'fail';
  const holdCode = proceed ? null : !known || !undone ? 'irreversible' : consent ? 'consent' : null;
  // No raw input value leaves the tool: only the class, the target shape, field paths and fixed evidence.
  return { schemaVersion: 1, tool: 'hold-check', mode: 'classify', terms, decision: proceed ? 'reversible-step' : 'hold',
    holdCode, operation: known ? step.class : null, targetShape: known ? Object.keys(step.target).sort() : null, prose,
    assumption: { field: 'step.assumption', present: text(step.assumption) }, grantsAuthority: false };
}

function readInput(path) {
  let bytes;
  try { bytes = readFileSync(path === '-' ? 0 : path); } catch { throw new Usage('--input could not be read'); }
  if (bytes.length > 1024 * 1024) throw new Usage('--input is over 1 MiB');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('--input is not JSON'); }
}
function parseArgs(args) {
  const [mode, ...rest] = args;
  if (mode !== 'classify') throw new Usage('pass classify; use --help');
  const o = { json: false };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json') o.json = true;
    else if (rest[i] === '--input' && o.input === undefined && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) o.input = rest[++i];
    else throw new Usage('unexpected argument; use --help');
  }
  if (o.input === undefined) throw new Usage('classify needs --input FILE|-');
  return o;
}

export function main(args, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if (args.includes('--help')) { io.stdout(help); return 0; }
    const o = parseArgs(args);
    const out = classifyInput(readInput(o.input));
    if (o.json) io.stdout(`${JSON.stringify(out)}\n`);
    else {
      const lines = out.terms.map((t) => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`);
      lines.push(`decision ${out.decision} holdCode ${out.holdCode ?? '-'} grantsAuthority false`);
      io.stdout(`${lines.join('\n')}\n`);
    }
    return out.decision === 'reversible-step' ? 0 : 2;
  } catch (error) {
    // Usage messages are fixed or name fields; any other error gets a fixed diagnostic, so that no input value echoes.
    io.stderr(`hold-check error: ${error instanceof Usage ? error.message : 'unexpected failure'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
