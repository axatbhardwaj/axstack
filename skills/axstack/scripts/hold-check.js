// Read-only, deny-by-default hold classifier over structured steps and exact grant tokens; it never grants authority.
import { readFileSync } from 'node:fs';
import { MAX_BLOCK, validateWaitRecord } from './wait-record.js';

// One-way gate words, matched case-insensitively at word edges. A trailing * matches any word ending; a trailing !
// also refuses a following hyphen (so that --force does not match --force-with-lease). Words only add a hold.
export const LEXICON = {
  'people-message': ['messag*', 'dm', 'dms', 'email*', 'e-mail*', 'mail', 'post', 'posts', 'posted', 'posting', 'reply',
    'replies', 'replied', 'replying', 'comment*', 'notif*', 'ping*', 'send*', 'sent', 'slack', 'teams', 'telegram',
    'whatsapp', 'chat', 'announc*', 'invit*', 'request review*', 'review request*', 'reviewer*', 'assign*', 'mention*',
    'ask', 'asks', 'asked', 'asking', 'call', 'meeting*', 'customer*', 'client*', 'stakeholder*', 'vendor*', 'people',
    'person', 'persons', 'share', 'shares', 'shared', 'sharing', 'forward*'],
  'staging-or-higher': ['staging', 'stg', 'production', 'prod', 'preprod', 'pre-prod', 'uat', 'mainnet', 'release*',
    'promot*'],
  'live-effect': ['deploy*', 'rollout*', 'roll out', 'rolling out', 'publish*', 'go live', 'live', 'terraform', 'kubectl',
    'helm', 'migrat*', 'infra*', 'dns', 'cdn', 'restart*', 'tag', 'tags', 'tagged', 'tagging', 'push to main',
    'push to master', 'push origin main', 'push origin master', 'push to the default branch', 'push to default branch',
    'merge to main', 'merge into main', 'merge to master', 'merge into master'],
  spend: ['buy*', 'bought', 'purchas*', 'pay', 'pays', 'paid', 'paying', 'payment*', 'subscri*', 'billing', 'bill',
    'invoice*', 'charg*', 'spend*', 'spent', 'cost*', 'price*', 'pricing', 'credit card*', 'top up', 'top-up', 'dollar*'],
  irreversible: ['irreversibl*', 'force push*', 'force-push*', 'push --force!', 'push -f', '--force!', 'reset --hard',
    'rewrite history', 'history rewrite', 'filter-branch', 'destroy*', 'wipe*', 'truncat*', 'overwrit*', 'permanent*',
    'cannot be undone', 'revok*', 'rotat*', 'drop table', '--mirror', '--all'],
  credential: ['credential*', 'secret*', 'token*', 'password*', 'passphrase*', 'api key*', 'api-key*', 'ssh key*',
    'private key*', 'keypair*', '2fa', 'mfa', 'otp', 'totp', 'sign in', 'sign-in', 'signin', 'log in', 'login*', 'oauth',
    'pat', 'sudo', 'pin', 'pairing code*', 'vault', 'keychain', 'seed phrase*', 'mnemonic*', 'certificate*', 'cert',
    'certs', 'auth', 'authenticat*'],
  'settings-permissions': ['setting*', 'permission*', 'access', 'role', 'roles', 'ruleset*', 'branch rule*',
    'branch protection*', 'protect*', 'codeowner*', 'admin*', 'collaborator*', 'org var*', 'organization variable*',
    'installation*', 'visibility', 'webhook*', 'policy', 'policies', 'iam', 'acl*', 'member*', 'allowlist*', 'firewall*',
    'chmod*', 'chown*', 'chgrp*', 'umask'],
  deletion: ['delet*', 'remov*', 'prun*', 'purg*', 'eras*', 'clean up', 'clean-up', 'cleanup*', 'clear', 'clears',
    'cleared', 'clearing', 'drop', 'drops', 'dropped', 'dropping', 'rm', 'unlink*', 'clos*', 'archiv*', 'retir*',
    'discard*', 'uninstall*', 'unpublish*', 'kill*', 'abandon*', 'branch -d', 'branch --delete', '--delete', 'git clean'],
  'others-work': ['another person*', 'another engineer*', 'another owner*', 'another team*', 'another author*',
    'another user*', 'another developer*', 'someone else*', 'someone', "others'", 'other owner*', 'other people',
    'other team*', 'owned by', 'assigned to', 'reassign*', 'take over', 'taking over', 'takeover', 'adopt*', 'peer*',
    'teammate*', 'colleague*', 'coworker*', 'co-worker*', 'their ticket*', 'their pr*', 'their branch*', 'their work',
    'not mine', 'not ours'],
};
// Owner hold codes, copied from fleet.js's hold classification (holdTerm) until fleet exports them.
export const OWNER_HOLD_CODES = ['consent', 'credential', 'irreversible'];
export const TERM_IDS = ['pause', 'operation', 'gated', 'authority-source', 'restriction', 'grant', 'undo', 'assumption'];

// ---- Structured targets ------------------------------------------------------------------------
const PROTECTED = new Set(['main', 'master', 'trunk', 'dev', 'develop', 'development', 'staging', 'stage', 'production',
  'prod', 'live', 'release', 'releases', 'hotfix', 'gh-pages', 'default', 'head']);
const REMOTES = new Set(['origin']);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const repoOk = (v) => typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._-]*\/[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(v)
  && !v.split('/').some((s) => s === '.' || s === '..');
// A canonical own branch: Git refname rules, no refs/ prefix, no protected first segment or name.
const REF_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
export const ownBranch = (v) => typeof v === 'string' && !v.startsWith('refs/') && v.split('/').every((s) => REF_SEGMENT.test(s)
  && !s.endsWith('.lock') && !PROTECTED.has(s.toLowerCase())) && !v.includes('..');
const refOk = (v) => typeof v === 'string' && v.split('/').every((s) => REF_SEGMENT.test(s) && !s.endsWith('.lock')) && !v.includes('..');
// A relative path inside the repo: plain segments, no "." or "..", no .git, nothing dash-led.
const pathOk = (v) => typeof v === 'string' && v.length <= 1024 && v.split('/').every((s) => /^[A-Za-z0-9_.@+][A-Za-z0-9._@+-]*$/.test(s)
  && s !== '.' && s !== '..' && s !== '.git');
const idOk = (v) => Number.isSafeInteger(v) && v > 0;
// A read-only URL stays on the target repository: github.com/<repo>/... or api.github.com/repos/<repo>/...
const urlOk = (v, repo) => typeof v === 'string' && repoOk(repo) && [`https://github.com/${repo}`, `https://api.github.com/repos/${repo}`]
  .some((base) => v === base || (v.startsWith(`${base}/`) && /^[A-Za-z0-9._~%/-]*$/.test(v.slice(base.length + 1))
    && !v.slice(base.length + 1).split('/').includes('..')));
const exactKeys = (o, keys) => isObj(o) && Object.keys(o).sort().join() === [...keys].sort().join();
const SHA = /^[0-9a-f]{7,40}$/;

// Undo templates are comparison data for the agent's proposed argv. hold-check never executes them or spawns anything, so
// that the Git hardening boundary in git-argv.js stays the only place that builds a Git command to run.
const argv = (program, ...args) => [program, ...args];
// Each class: target shape, canonical target string for grant tokens, and the one undo argv template bound to the target.
export const CLASSES = {
  'edit-worktree-files': {
    target: (t) => exactKeys(t, ['repo', 'path']) && repoOk(t.repo) && pathOk(t.path), key: (t) => `${t.repo}:${t.path}`, prefix: true,
    undo: (t, u) => same(u, argv('git', 'checkout', '--', t.path)), undoHelp: 'git checkout -- <path>',
    targetHelp: '{repo:"owner/name", path:"relative/path"}' },
  'write-scratch': {
    target: (t) => exactKeys(t, ['repo', 'path']) && repoOk(t.repo) && pathOk(t.path), key: (t) => `${t.repo}:${t.path}`, prefix: true,
    undo: (t, u) => same(u, argv('rm', '--', t.path)), undoHelp: 'rm -- <path>', targetHelp: '{repo, path}' },
  commit: {
    target: (t) => exactKeys(t, ['repo', 'branch']) && repoOk(t.repo) && ownBranch(t.branch), key: (t) => `${t.repo}:${t.branch}`,
    undo: (_t, u) => same(u, argv('git', 'reset', '--soft', 'HEAD~1')), undoHelp: 'git reset --soft HEAD~1',
    targetHelp: '{repo, branch}' },
  'rebase-own-branch': {
    target: (t) => exactKeys(t, ['repo', 'branch']) && repoOk(t.repo) && ownBranch(t.branch), key: (t) => `${t.repo}:${t.branch}`,
    undo: (t, u) => same(u, argv('git', 'reset', '--hard', `${t.branch}@{1}`)), undoHelp: 'git reset --hard <branch>@{1}',
    targetHelp: '{repo, branch}' },
  'push-own-branch': {
    target: (t) => exactKeys(t, ['repo', 'remote', 'branch']) && repoOk(t.repo) && REMOTES.has(t.remote) && ownBranch(t.branch),
    key: (t) => `${t.repo}:${t.branch}`,
    undo: (t, u) => Array.isArray(u) && u.length === 5 && same(u.slice(0, 4), argv('git', 'push', '--force-with-lease', t.remote))
      && typeof u[4] === 'string' && u[4].includes(':') && SHA.test(u[4].split(':')[0]) && u[4].slice(u[4].indexOf(':') + 1) === t.branch,
    undoHelp: 'git push --force-with-lease <remote> <previous sha>:<branch>', targetHelp: '{repo, remote:"origin", branch}' },
  'rerun-ci': {
    target: (t) => exactKeys(t, ['repo', 'runId']) && repoOk(t.repo) && idOk(t.runId), key: (t) => `${t.repo}:runs/${t.runId}`,
    undo: (t, u) => same(u, argv('gh', 'run', 'cancel', String(t.runId), '--repo', t.repo)),
    undoHelp: 'gh run cancel <runId> --repo <repo>', targetHelp: '{repo, runId: positive integer}' },
  'draft-pr': {
    target: (t) => exactKeys(t, ['repo', 'pr']) && repoOk(t.repo) && idOk(t.pr), key: (t) => `${t.repo}#${t.pr}`,
    undo: (t, u) => same(u, argv('gh', 'pr', 'close', String(t.pr), '--repo', t.repo)),
    undoHelp: 'gh pr close <pr> --repo <repo>', targetHelp: '{repo, pr: positive integer}' },
  'read-only': {
    target: (t) => (exactKeys(t, ['repo', 'path']) && repoOk(t.repo) && pathOk(t.path))
      || (exactKeys(t, ['repo', 'ref']) && repoOk(t.repo) && refOk(t.ref)) || (exactKeys(t, ['repo', 'url']) && urlOk(t.url, t.repo)),
    key: null, undo: (_t, u) => Array.isArray(u) && u.length === 0, undoHelp: '(empty argv: nothing to undo)',
    targetHelp: '{repo, path} | {repo, ref} | {repo, url: https://github.com/<repo>/... or https://api.github.com/repos/<repo>/...}' },
};
function same(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

// ---- Grant tokens and restrictions -------------------------------------------------------------
// A grant token is <class>:<canonical target>; edit and write-scratch also accept a directory prefix ending in "/".
export function parseToken(grant) {
  const at = grant.indexOf(':');
  const cls = grant.slice(0, at);
  if (at < 0 || !CLASSES[cls] || CLASSES[cls].key === null) return null;
  const rest = grant.slice(at + 1);
  const m = /^([^:#]+)(?::(.+)|#(\d+))$/.exec(rest);
  if (!m || !repoOk(m[1])) return null;
  if (cls === 'draft-pr') return m[3] && idOk(Number(m[3])) && String(Number(m[3])) === m[3] ? { cls, key: rest } : null;
  if (m[3] !== undefined) return null;
  const tail = m[2];
  if (cls === 'rerun-ci') return /^runs\/[1-9]\d*$/.test(tail) ? { cls, key: rest } : null;
  if (CLASSES[cls].prefix) {
    if (tail.endsWith('/') && pathOk(tail.slice(0, -1))) return { cls, key: rest, prefix: true };
    return pathOk(tail) ? { cls, key: rest } : null;
  }
  return ownBranch(tail) ? { cls, key: rest } : null;
}
// Restriction words hold one-way wherever they appear outside a grant token, so that no prose can widen a grant.
const RESTRICTION = /\b(?:read[- ]?only|readonly|do not|don't|dont|never|no|not|without|except|only|unless|avoid\w*|refrain\w*|forbid\w*|prohibit\w*|deny\w*|cannot|can't|cant|mustn't|shouldn't|won't|hold off)\b/i;
const normalizeQuotes = (s) => s.replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'");
const restricted = (s) => typeof s === 'string' && RESTRICTION.test(normalizeQuotes(s));

// ---- Lexicon matching ----------------------------------------------------------------------------
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const compile = (word) => {
  const strict = word.endsWith('!');
  const stem = word.endsWith('*');
  const body = escapeRe(stem || strict ? word.slice(0, -1) : word).replace(/ /g, '\\s+');
  return new RegExp(`(?<![A-Za-z0-9])${body}${stem ? '[A-Za-z0-9]*' : ''}(?![A-Za-z0-9${strict ? '-' : ''}])`, 'i');
};
const MATCHERS = Object.entries(LEXICON).map(([category, words]) => ({
  category, words: words.map((word) => ({ word, re: compile(word) })),
}));
function gatedMatches(fields) {
  const hits = [];
  for (const { category, words } of MATCHERS) {
    for (const [field, value] of fields) {
      const hit = typeof value === 'string' && words.find(({ re }) => re.test(value));
      if (hit) hits.push({ category, field, word: hit.word });
    }
  }
  return hits;
}

const help = `Usage:
  bun skills/axstack/scripts/hold-check.js classify --input FILE|- [--json]

classify reads one JSON object from --input (- for stdin, at most 1 MiB) and decides, deny by default, whether a
proposed stop is a hold or an allowlisted reversible step the agent takes instead of asking. Permission never comes
from English text; it comes only from the structured step and exact grant tokens:
  {record: <Wait v2 record as in wait-record.js --help; at most MAX_BLOCK (${MAX_BLOCK} bytes) serialized; malformed
            records exit 1, except a blank or missing authority.evidence, which the authority-source term reports>,
   step: {class, target, undo, description?, assumption?}   (exactly these keys; class a string, target an object,
          undo an array of strings, description and assumption strings),
   grants: [string, ...]}
Classes, target objects and the one undo argv template each, shown space-separated (step.undo is the same words as an
argv array; operands must equal the target; nothing extra):
${Object.entries(CLASSES).map(([id, c]) => `  ${id.padEnd(20)}target ${c.targetHelp}\n${' '.repeat(22)}undo ${c.undoHelp}`).join('\n')}
  repo is owner/name; a path is relative with plain segments (no ".", "..", ".git" or leading "-"); a branch follows
  Git refname rules, never starts with refs/ and no segment is protected (${[...PROTECTED].join(', ')}); the only remote is
  ${[...REMOTES].join(', ')}. An unknown class or a target off its shape holds as unknown.
Grant tokens: class:canonical-target, matched by exact class equality and exact target equality:
  edit-worktree-files:<repo>:<path>   (or a directory prefix <repo>:<dir>/)
  write-scratch:<repo>:<path>         (or a directory prefix <repo>:<dir>/)
  commit:<repo>:<branch>   rebase-own-branch:<repo>:<branch>   push-own-branch:<repo>:<branch>
  rerun-ci:<repo>:runs/<runId>   draft-pr:<repo>#<pr>
  read-only needs no grant. Any grant string that is not a token holds the step (restriction fails), whatever it says.
Terms, in order (state pass|fail|unknown|n/a):
  pause             fails when record.waitKind is "explicit-pause" or record.pause is true; checked first.
  operation         step.class is one of the classes above and step.target has its shape; else unknown.
  gated             fails when any gated category matches step.description, step.assumption, any step.target value
                    or the Wait record text (diagnosis, authority.scope, nextAction.action, wake.scope, lifetime.scope,
                    dependency.kind), even for an allowlisted class. The word list only adds holds.
  authority-source  a gated hold must cite non-blank record.authority.evidence, else unknown; n/a when ungated.
  restriction       fails when any grant string is not a token (fail closed, whatever its wording), or when
                    record.authority.scope or record.authority.evidence contains a restriction (read only, do not,
                    don't, never, no, not, without, except, only, unless, avoid, refrain, forbid, prohibit, deny,
                    cannot, hold off ...; curly apostrophes count). A prohibition beside a permission therefore holds.
  grant             a token covers the class and canonical target, else fail; n/a for read-only.
  undo              step.undo equals the class template bound to the target, else fail.
  assumption        the proceed path must carry step.assumption text to record, else unknown; n/a when gated or paused.
Gated categories (one-way; words only add a hold, nothing removes one):
  ${Object.keys(LEXICON).join(', ')}
  Word lists are exported as LEXICON; classes as CLASSES.
Output (--json): {schemaVersion:1, tool:"hold-check", mode:"classify", terms, decision:"hold"|"reversible-step",
  holdCode, operation, categories, step, assumption, grantsAuthority:false}. Text output prints one
  "term state evidence" line per term and a final decision line.
holdCode: credential when credential matches; else irreversible when irreversible or deletion matches; else consent
  for any other gated category, an owner pause, an unknown operation, a restriction or a missing grant; null only for
  an allowlisted, granted step that lacks facts the agent supplies itself (undo, assumption).
  Owner codes are ${OWNER_HOLD_CODES.join(', ')}.
Freshness: none; classify judges only the supplied facts and reads no clock.
Side effects: none. Reads only --input; writes nothing; no network, Git, SSH or T3 calls.
Output never grants authority: exit 0 means an allowlisted, exactly granted, undoable step with no gated term or
  restriction on the supplied facts. The standing proceed-on-reversible instruction is the authority, and every
  output carries grantsAuthority:false.
Exit codes: 0 every applicable term passes (reversible-step), 1 invalid input or usage, 2 any fail or unknown (hold).
`;

class Usage extends Error {}
const term = (name, state, evidence) => ({ term: name, state, evidence });
const STEP_KEYS = ['class', 'target', 'undo', 'description', 'assumption'];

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
  if (!isObj(step) || Object.keys(step).some((k) => !STEP_KEYS.includes(k))) throw new Usage(`step must be an object with keys ${STEP_KEYS.join(', ')}`);
  if (typeof step.class !== 'string' || !isObj(step.target) || !Array.isArray(step.undo) || !step.undo.every((a) => typeof a === 'string')) {
    throw new Usage('step needs class (string), target (object) and undo (array of strings)');
  }
  for (const key of ['description', 'assumption']) {
    if (step[key] !== undefined && typeof step[key] !== 'string') throw new Usage(`step.${key} must be a string`);
  }
  return { record, grants, step };
}

// Pure classifier over parsed input; throws Usage on invalid input.
export function classifyInput(data) {
  const { record, grants, step } = parseInput(data);
  const paused = record.waitKind === 'explicit-pause' || record.pause === true;
  const cls = Object.hasOwn(CLASSES, step.class) ? CLASSES[step.class] : null;
  const known = cls?.target(step.target) === true;
  const hits = gatedMatches([['step.description', step.description], ['step.assumption', step.assumption],
    ['record.diagnosis', record.diagnosis], ['record.authority.scope', record.authority.scope],
    ['record.nextAction.action', record.nextAction.action], ['record.wake.scope', record.wake.scope],
    ['record.lifetime.scope', record.lifetime.scope], ['record.dependency.kind', record.dependency?.kind],
    ...Object.entries(step.target).map(([k, v]) => [`step.target.${k}`, typeof v === 'number' ? String(v) : v])]);
  const categories = Object.keys(LEXICON).filter((c) => hits.some((h) => h.category === c));
  const gated = categories.length > 0;
  const tokens = grants.map((g) => ({ g, t: parseToken(g) }));
  const restrictions = [['record.authority.scope', record.authority.scope], ['record.authority.evidence', record.authority.evidence],
  ].filter(([, v]) => restricted(v)).map(([k]) => k);
  // Fail closed: a grant that is not a token holds whatever its wording, so that no negation list has to be complete.
  restrictions.push(...tokens.map(({ t }, i) => (t ? null : `non-token grant ${i + 1}`)).filter(Boolean));
  const key = known && cls.key ? cls.key(step.target) : null;
  const covered = key !== null && tokens.some(({ t }) => t && t.cls === step.class
    && (t.key === key || (t.prefix && key.startsWith(t.key))));
  const terms = [
    paused ? term('pause', 'fail', 'the owner paused this run') : term('pause', 'pass', 'no owner pause'),
    known ? term('operation', 'pass', step.class)
      : term('operation', 'unknown', cls ? `target does not have the ${step.class} shape ${cls.targetHelp}` : `class "${step.class}" is not allowlisted`),
    gated ? term('gated', 'fail', hits.map((h) => `${h.category} (${h.field}: ${h.word})`).join('; '))
      : term('gated', 'pass', 'no gated category matched'),
    !gated ? term('authority-source', 'n/a', 'not gated')
      : text(record.authority.evidence) ? term('authority-source', 'pass', 'record.authority.evidence cited')
        : term('authority-source', 'unknown', 'gated hold without record.authority.evidence'),
    restrictions.length ? term('restriction', 'fail', `restriction in ${restrictions.join(', ')}`) : term('restriction', 'pass', 'no restriction'),
    !known ? term('grant', 'unknown', 'no allowlisted operation') : cls.key === null ? term('grant', 'n/a', 'read-only needs no grant')
      : covered ? term('grant', 'pass', `a token covers ${step.class}:${key}`) : term('grant', 'fail', `no token ${step.class}:${key}`),
    !known ? term('undo', 'unknown', 'no allowlisted operation')
      : cls.undo(step.target, step.undo) ? term('undo', 'pass', `matches ${cls.undoHelp}`) : term('undo', 'fail', `expected ${cls.undoHelp}`),
    gated || paused ? term('assumption', 'n/a', 'gated or paused; no proceed path')
      : text(step.assumption) ? term('assumption', 'pass', 'assumption text present')
        : term('assumption', 'unknown', 'proceed path lacks step.assumption'),
  ];
  const proceed = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  const owner = gated || paused || !known || restrictions.length > 0 || terms[5].state === 'fail';
  const holdCode = proceed ? null : categories.includes('credential') ? 'credential'
    : categories.includes('irreversible') || categories.includes('deletion') ? 'irreversible' : owner ? 'consent' : null;
  return { schemaVersion: 1, tool: 'hold-check', mode: 'classify', terms, decision: proceed ? 'reversible-step' : 'hold',
    holdCode, operation: known ? step.class : null, categories, step,
    assumption: !gated && !paused && text(step.assumption) ? step.assumption : null, grantsAuthority: false };
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > 1024 * 1024) throw new Usage('--input is over 1 MiB');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('--input is not JSON'); }
}
function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'classify') throw new Usage('pass classify; use --help');
  const o = { json: false };
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--json') o.json = true;
    else if (rest[i] === '--input' && o.input === undefined && rest[i + 1] !== undefined && !rest[i + 1].startsWith('--')) o.input = rest[++i];
    else throw new Usage(`unexpected argument ${rest[i]}; use --help`);
  }
  if (o.input === undefined) throw new Usage('classify needs --input FILE|-');
  return o;
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if (argv.includes('--help')) { io.stdout(help); return 0; }
    const o = parseArgs(argv);
    const out = classifyInput(readInput(o.input));
    if (o.json) io.stdout(`${JSON.stringify(out)}\n`);
    else {
      const lines = out.terms.map((t) => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`);
      lines.push(`decision ${out.decision} holdCode ${out.holdCode ?? '-'} categories ${out.categories.join(',') || '-'} grantsAuthority false`);
      io.stdout(`${lines.join('\n')}\n`);
    }
    return out.decision === 'reversible-step' ? 0 : 2;
  } catch (error) {
    io.stderr(`hold-check error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
