// Read-only, deny-by-default hold classifier. Permission is built from typed parts and exact tokens, never parsed from
// text; every word check runs through one tokenizer. It never grants authority.
import { readFileSync } from 'node:fs';
import { MAX_BLOCK, validateWaitRecord } from './wait-record.js';

// ---- Word lists (closed Maps) -------------------------------------------------------------------
// Word entries compile through the tokenizer; a trailing * makes the last word a prefix. Entries that start with "-"
// are flags and match only an exact whitespace-delimited token, so that "fix all lint errors" never matches --all.
export const LEXICON = new Map([
  ['people-message', ['messag*', 'dm', 'dms', 'email*', 'e-mail*', 'mail', 'post', 'posts', 'posted', 'posting', 'reply',
    'replies', 'replied', 'replying', 'comment*', 'notif*', 'ping*', 'send*', 'sent', 'slack', 'teams', 'telegram',
    'whatsapp', 'chat', 'announc*', 'invit*', 'request review*', 'review request*', 'reviewer*', 'assign*', 'mention*',
    'ask', 'asks', 'asked', 'asking', 'call', 'meeting*', 'customer*', 'client*', 'stakeholder*', 'vendor*', 'people',
    'person', 'persons', 'share', 'shares', 'shared', 'sharing', 'forward*']],
  ['staging-or-higher', ['staging', 'stg', 'production', 'prod', 'preprod', 'pre-prod', 'uat', 'mainnet', 'release*',
    'promot*']],
  ['live-effect', ['deploy*', 'rollout*', 'roll out', 'rolling out', 'publish*', 'go live', 'live', 'terraform', 'kubectl',
    'helm', 'migrat*', 'infra*', 'dns', 'cdn', 'restart*', 'tag', 'tags', 'tagged', 'tagging', 'push to main',
    'push to master', 'push origin main', 'push origin master', 'push to the default branch', 'push to default branch',
    'merge to main', 'merge into main', 'merge to master', 'merge into master']],
  ['spend', ['buy*', 'bought', 'purchas*', 'pay', 'pays', 'paid', 'paying', 'payment*', 'subscri*', 'billing', 'bill',
    'invoice*', 'charg*', 'spend*', 'spent', 'cost*', 'price*', 'pricing', 'credit card*', 'top up', 'top-up', 'dollar*']],
  ['irreversible', ['irreversibl*', 'force push*', 'force-push*', '--force', '-f', 'reset --hard', 'rewrite history',
    'history rewrite', 'filter-branch', 'destroy*', 'wipe*', 'truncat*', 'overwrit*', 'permanent*', 'cannot be undone',
    'revok*', 'rotat*', 'drop table', '--mirror', '--all']],
  ['credential', ['credential*', 'secret*', 'token*', 'password*', 'passphrase*', 'api key*', 'api-key*', 'ssh key*',
    'private key*', 'keypair*', '2fa', 'mfa', 'otp', 'totp', 'sign in', 'sign-in', 'signin', 'log in', 'login*', 'oauth',
    'pat', 'sudo', 'pin', 'pairing code*', 'vault', 'keychain', 'seed phrase*', 'mnemonic*', 'certificate*', 'cert',
    'certs', 'auth', 'authenticat*']],
  ['settings-permissions', ['setting*', 'permission*', 'access', 'role', 'roles', 'ruleset*', 'branch rule*',
    'branch protection*', 'protect*', 'codeowner*', 'admin*', 'collaborator*', 'org var*', 'organization variable*',
    'installation*', 'visibility', 'webhook*', 'policy', 'policies', 'iam', 'acl*', 'member*', 'allowlist*', 'firewall*',
    'chmod*', 'chown*', 'chgrp*', 'umask']],
  ['deletion', ['delet*', 'remov*', 'prun*', 'purg*', 'eras*', 'clean up', 'clean-up', 'cleanup*', 'clear', 'clears',
    'cleared', 'clearing', 'drop', 'drops', 'dropped', 'dropping', 'rm', 'unlink*', 'clos*', 'archiv*', 'retir*',
    'discard*', 'uninstall*', 'unpublish*', 'kill*', 'abandon*', '-d', '-D', '--delete', 'git clean']],
  ['others-work', ['another person*', 'another engineer*', 'another owner*', 'another team*', 'another author*',
    'another user*', 'another developer*', 'someone else*', 'someone', "others'", 'other owner*', 'other people',
    'other team*', 'owned by', 'assigned to', 'reassign*', 'take over', 'taking over', 'takeover', 'adopt*', 'peer*',
    'teammate*', 'colleague*', 'coworker*', 'co-worker*', 'their ticket*', 'their pr*', 'their branch*', 'their work',
    'not mine', 'not ours']],
]);
// Restriction phrases in the authority scope or evidence hold one-way.
export const RESTRICTIONS = ['read only', 'readonly', 'do not', "don't", 'dont', 'never', 'no', 'not', 'without', 'except*',
  'excluding', 'only', 'unless', 'avoid*', 'refrain*', 'forbid*', 'prohibit*', 'deny*', 'denied', 'cannot', "can't", 'cant',
  "mustn't", 'mustnt', "shouldn't", "won't", 'hold off'];
// Owner hold codes, copied from fleet.js's hold classification (holdTerm) until fleet exports them.
export const OWNER_HOLD_CODES = ['consent', 'credential', 'irreversible'];
// wait-record.js's waitKind set, pinned here by a parity test; only the first four allow a reversible step.
export const WAIT_KINDS = ['active-worker', 'own-pr-ci-review', 'external-dependency', 'human-approval', 'explicit-pause',
  'failed-interrupted', 'completed-cleanup', 'unknown'];
export const ELIGIBLE_WAIT_KINDS = WAIT_KINDS.slice(0, 4);
export const TERM_IDS = ['pause', 'shape', 'operation', 'gated', 'authority-source', 'restriction', 'grant', 'undo', 'assumption'];

// ---- One tokenizer -------------------------------------------------------------------------------
// Anything outside printable ASCII (plus tab and newlines) holds, so that no letter, mark, format or bidi character is
// stripped or folded. Otherwise camelCase and letter-digit boundaries split, case folds and every non-alphanumeric run
// separates words, so that "2FA", "2fa" and "v2Token" tokenize the same way as the entries they mean.
const NOT_PLAIN_ASCII = /[^\x20-\x7e\t\n\r]/;
export const tokenize = (text) => text.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
  .replace(/([A-Za-z])([0-9])/g, '$1 $2').replace(/([0-9])([A-Za-z])/g, '$1 $2')
  .toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
const rawTokens = (text) => text.split(/\s+/).map((w) => w.replace(/^[("'`[]+|[)"'`\],;.:!?]+$/g, '')).filter(Boolean);
// The one phrase compiler. Loose entries (the lexicon) let articles and determiners sit between phrase words and match
// each word's inflections (-s, -es, -d, -ed, -ing, a dropped e, a doubled consonant, y to ies or ied), so that "request
// a review" and "cleaning up" keep their category. Restriction entries are compiled strict, because inflecting function
// words makes other words ("not" to "notes").
export const DETERMINERS = new Set(['a', 'an', 'the', 'some', 'any', 'all', 'both', 'each', 'every', 'several', 'many', 'few',
  'one', 'two', 'three', 'four', 'five', 'our', 'their', 'my', 'your', 'his', 'her', 'its', 'this', 'that', 'these', 'those']);
const isDeterminer = (w) => DETERMINERS.has(w) || /^[0-9]+$/.test(w);
export function inflectionOf(token, base) {
  if (token === base) return true;
  const last = base.at(-1);
  const forms = [`${base}s`, `${base}es`, `${base}d`, `${base}ed`, `${base}ing`, `${base}${last}ed`, `${base}${last}ing`];
  if (base.endsWith('e')) forms.push(`${base.slice(0, -1)}ing`, `${base.slice(0, -1)}ed`);
  if (base.endsWith('y')) forms.push(`${base.slice(0, -1)}ies`, `${base.slice(0, -1)}ied`);
  return forms.includes(token);
}
const compileEntry = (entry, loose) => {
  if (entry.startsWith('-')) return { entry, flag: entry };
  const stem = entry.endsWith('*');
  return { entry, words: tokenize(stem ? entry.slice(0, -1) : entry), stem, loose };
};
function wordMatches(c, j, token) {
  if (token === undefined) return false;
  const base = c.words[j];
  if (c.stem && j === c.words.length - 1) return token.startsWith(base);
  return c.loose ? inflectionOf(token, base) : token === base;
}
function entryMatches(c, words, raw) {
  if (c.flag) return raw.includes(c.flag);
  for (let i = 0; i < words.length; i++) {
    if (!wordMatches(c, 0, words[i])) continue;
    let at = i + 1;
    let j = 1;
    while (j < c.words.length && at < words.length) {
      if (wordMatches(c, j, words[at])) { j++; at++; }
      else if (c.loose && isDeterminer(words[at])) at++;
      else break;
    }
    if (j === c.words.length) return true;
  }
  return false;
}
const LEXICON_ENTRIES = new Map([...LEXICON].map(([category, list]) => [category, list.map((e) => compileEntry(e, true))]));
const RESTRICTION_ENTRIES = RESTRICTIONS.map((e) => compileEntry(e, false));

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
// A previous commit id: 7 to 40 hex (SHA-1) or 64 hex (SHA-256), never the all-zero null object id.
const SHA = /^(?:[0-9a-f]{7,40}|[0-9a-f]{64})$/;
const shaOk = (v) => SHA.test(v) && !/^0+$/.test(v);
// Each class: target shapes, canonical key (for grants), token parser (the same validators) and undo template.
const pathClass = (undo, undoHelp) => ({
  target: (t) => hasKeys(t, ['repo', 'path']) && repoOk(t.repo) && pathOk(t.path), key: (t) => `${t.repo}:${t.path}`,
  token: (repo, tail) => {
    if (!repoOk(repo)) return null;
    if (tail.endsWith('/')) return pathOk(tail.slice(0, -1)) ? { prefix: true } : null;
    return pathOk(tail) ? { prefix: false } : null;
  },
  targetHelp: '{repo, path}', undo, undoHelp,
});
const branchClass = (keys, undo, undoHelp) => ({
  target: (t) => hasKeys(t, keys) && repoOk(t.repo) && branchOk(t.branch) && (!keys.includes('remote') || REMOTES.has(t.remote)),
  key: (t) => `${t.repo}:${t.branch}`, token: (repo, tail) => (repoOk(repo) && branchOk(tail) ? { prefix: false } : null),
  targetHelp: `{${keys.join(', ')}}`, undo, undoHelp,
});
export const CLASSES = new Map([
  ['edit-worktree-files', pathClass((t, u) => same(u, argv('git', 'checkout', '--', t.path)), 'git checkout -- <path>')],
  ['write-scratch', pathClass((t, u) => same(u, argv('rm', '--', t.path)), 'rm -- <path>')],
  ['commit', branchClass(['repo', 'branch'], (_t, u) => same(u, argv('git', 'reset', '--soft', 'HEAD~1')),
    'git reset --soft HEAD~1')],
  ['rebase-own-branch', branchClass(['repo', 'branch'], (t, u) => same(u, argv('git', 'reset', '--hard', `${t.branch}@{1}`)),
    'git reset --hard <branch>@{1}')],
  ['push-own-branch', branchClass(['repo', 'remote', 'branch'], (t, u) => Array.isArray(u) && u.length === 5
    && same(u.slice(0, 4), argv('git', 'push', '--force-with-lease', t.remote)) && shaOk(u[4].split(':')[0])
    && u[4] === `${u[4].split(':')[0]}:${t.branch}`, 'git push --force-with-lease origin <previous sha>:<branch>')],
  ['rerun-ci', {
    target: (t) => hasKeys(t, ['repo', 'runId']) && repoOk(t.repo) && idOk(t.runId), key: (t) => `${t.repo}:runs/${t.runId}`,
    token: (repo, tail) => (repoOk(repo) && /^runs\/[1-9][0-9]*$/.test(tail) && idOk(Number(tail.slice(5))) ? { prefix: false } : null),
    targetHelp: '{repo, runId}', undo: (t, u) => same(u, argv('gh', 'run', 'cancel', String(t.runId), '--repo', t.repo)),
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
  ['conditionId', ID], ['diagnosis', PROSE], ['authority', obj([['scope', PROSE], ['evidence', PROSE]])],
  ['nextAction', obj([['action', PROSE], ['mode', { kind: 'mode' }], ['evidence', ID]])],
  ['wake', obj([['mechanism', ID], ['id', ID], ['scope', PROSE]])], ['lifetime', obj([['scope', PROSE], ['expiresAt', ID]])],
  ['cleanupOwner', WHO], ['waitKind', enumOf(...ELIGIBLE_WAIT_KINDS)], ['pause', enumOf(false, true)],
  ['dependency', obj([['kind', PROSE], ['id', ID], ['evidence', { kind: 'array', of: ID }]])],
  ['lastMeaningfulProgress', obj([['at', ID], ['evidence', ID]])], ['nextEligibleCheck', ID],
]);
// Visits every leaf: unknown keys and values outside a closed set are shape problems; prose leaves are collected.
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
  } else if (node.kind === 'prose') out.prose.push([path, value]);
  else if (node.kind === 'enum') {
    if (!node.values.has(value)) out.shape.push(`${path} is outside its closed set`);
  } else if (node.kind === 'mode') out.mode = value;
}
const INPUT_KEYS = new Set(['record', 'step', 'grants']);
const AUTHORITY_FIELDS = new Set(['record.authority.scope', 'record.authority.evidence']);
const STEP_KEYS = new Set(['class', 'target', 'undo', 'description', 'assumption']);

const help = `Usage:
  bun skills/axstack/scripts/hold-check.js classify --input FILE|- [--json]

classify reads one JSON object from --input (- for stdin, at most 1 MiB) and decides, deny by default, whether a
proposed stop is a hold or an allowlisted reversible step the agent takes instead of asking. Permission is built from
typed parts and exact grant tokens, never parsed from text:
  {record: <Wait v2 record as in wait-record.js --help; at most MAX_BLOCK (${MAX_BLOCK} bytes) serialized; malformed
            records exit 1, except a blank or missing authority.evidence, which the authority-source term reports>,
   step: {class, target, undo, description?, assumption?}   (exactly these keys; class a string, target an object,
          undo an array of strings, description and assumption strings),
   grants: [string, ...]}
Classes, typed targets and the one undo argv template each, shown space-separated (operands must equal the target):
${[...CLASSES].map(([id, c]) => `  ${id.padEnd(20)}target ${c.targetHelp}\n${' '.repeat(22)}undo ${c.undoHelp}`).join('\n')}
Atom grammar (one parser for step.target and grant tokens): repo is owner/name; paths, branches and refs are ASCII
  segments that start and end alphanumeric (a path segment may lead with a dot) with no %, \\, ~, :, @{, space, empty
  segment or "..". Nothing is decoded and the target must rebuild byte for byte. Deny checks run case-folded: a .git
  path segment, a refs, heads, tags, remotes, notes, replace or stash prefix, a .lock suffix, the pseudo-refs head,
  *_head (orig_head, fetch_head ...), auto_merge and shallow, and for changed branches any protected segment
  (${[...PROTECTED].join(', ')}). Allow and grant matching use the exact bytes, so feat/DEF-123 keeps working.
  pr and runId are positive integers; the only remote is ${[...REMOTES].join(', ')}. read-only has no URL targets.
Grant tokens: class:canonical-target, matched by exact class and exact target bytes:
  edit-worktree-files:<repo>:<path>   (or a directory prefix <repo>:<dir>/)
  write-scratch:<repo>:<path>         (or a directory prefix <repo>:<dir>/)
  commit:<repo>:<branch>   rebase-own-branch:<repo>:<branch>   push-own-branch:<repo>:<branch>
  rerun-ci:<repo>:runs/<runId>   draft-pr:<repo>#<pr>
  read-only needs no grant. Any grant string that is not a token holds the step, whatever it says.
Record leaf table: every Wait v2 leaf is identity, prose or a closed enum and is visited; an unknown key at any depth,
  or an unknown top-level input key, holds. recordType must be waiting-turn (closing holds); waitKind must be one of
  ${ELIGIBLE_WAIT_KINDS.join(', ')}; nextAction.mode must be agent, or read-only for a read-only step.
Word checks: one tokenizer. Text with any character outside printable ASCII (non-ASCII letters, combining marks, format
  or bidi characters) holds and is never stripped. Otherwise camelCase and letter-digit boundaries split, case folds
  and every other non-alphanumeric run separates words; lexicon and restriction phrases compile through the same
  function. Lexicon phrases are loose: articles and determiners (${[...DETERMINERS].join(', ')} and numbers) may sit
  between words, and each word matches its inflections (-s, -es, -d, -ed, -ing, dropped e, doubled consonant, -ies,
  -ied). Restriction phrases are strict. Flag entries (--force, -f, --mirror, --all, -d, -D, --delete) match only exact
  whitespace-delimited tokens.
Terms, in order (state pass|fail|unknown|n/a):
  pause             fails when record.waitKind is "explicit-pause" or record.pause is true; checked first.
  shape             fails on the record leaf table, an unknown input key or text outside printable ASCII.
  operation         step.class is an allowlisted class and step.target has one of its typed shapes; else unknown.
  gated             fails when a gated category matches step.description, step.assumption, any step.target value or a
                    Wait record prose leaf, even for an allowlisted class. The word list only adds holds.
  authority-source  record.authority.evidence must be non-blank, else unknown.
  restriction       fails when any grant string is not a token, or, for any class but read-only, when a prose field
                    (step.description, step.assumption or any Wait record prose leaf: diagnosis, authority.scope,
                    authority.evidence, nextAction.action, wake.scope, lifetime.scope, dependency.kind) contains a
                    restriction phrase (${RESTRICTIONS.join(', ')}). For read-only, the authority scope and evidence
                    keep the check, except a scope whose only words are "read only" (any case or separator).
  grant             a token covers the class and canonical target, else fail; n/a for read-only.
  undo              step.undo equals the class template bound to the target, else fail. A previous SHA is 7 to 40 or 64
                    hex digits and never the all-zero null object id.
  assumption        the proceed path must carry step.assumption text to record, else unknown; n/a when gated or paused.
Gated categories (one-way; words only add a hold, nothing removes one):
  ${[...LEXICON.keys()].join(', ')}
  Word lists are exported as LEXICON and RESTRICTIONS (Maps and arrays); classes as CLASSES (a Map).
Output (--json): {schemaVersion:1, tool:"hold-check", mode:"classify", terms, decision:"hold"|"reversible-step",
  holdCode, operation, targetShape, categories, assumption, grantsAuthority:false}. Text output prints one
  "term state evidence" line per term and a final decision line. Output never echoes a raw input value: term evidence
  names field paths, classes from the allowlist, word-list entries and categories only; assumption is echoed only on a
  reversible-step, and usage errors name fields, never values.
holdCode: credential when credential matches; else irreversible when irreversible or deletion matches; else consent
  for any other gated category, an owner pause, a shape problem, an unknown operation, a restriction, a missing grant
  or missing authority evidence; null only when only the undo or the assumption is missing.
  Owner codes are ${OWNER_HOLD_CODES.join(', ')}.
Freshness: none; classify judges only the supplied facts and reads no clock.
Side effects: none. Reads only --input; writes nothing; no network, Git, SSH or T3 calls.
Output never grants authority: exit 0 means an allowlisted, exactly granted, undoable step with no gated term or
  restriction on the supplied facts. The standing proceed-on-reversible instruction is the authority, and every
  output carries grantsAuthority:false.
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

// Pure classifier over parsed input; throws Usage on invalid input.
export function classifyInput(data) {
  const { record, grants, step, extraKeys } = parseInput(data);
  const leaves = { shape: extraKeys.length ? ['an unknown input key'] : [], prose: [], mode: undefined };
  walk(RECORD_TABLE, record, 'record', leaves);
  const cls = CLASSES.get(step.class);
  const known = cls?.target(step.target) === true;
  if (leaves.mode !== 'agent' && !(leaves.mode === 'read-only' && step.class === 'read-only')) {
    leaves.shape.push('record.nextAction.mode does not allow this step class');
  }
  const fields = [['step.description', step.description], ['step.assumption', step.assumption], ...leaves.prose,
    ...Object.values(step.target).map((v) => ['step.target', typeof v === 'string' ? v : String(v)])]
    .filter(([, v]) => typeof v === 'string');
  // Every prose field gets the restriction check for a mutating step. A read-only step keeps it on the authority scope
  // and evidence, except a scope that says only "read only", so that a read may run under a read-only record.
  const restrictable = (field, words) => (step.class !== 'read-only' ? field !== 'step.target'
    : AUTHORITY_FIELDS.has(field) && !(words.join(' ') === 'read only' || words.join(' ') === 'readonly'));
  const hits = [];
  const restrictions = [];
  for (const [field, value] of fields) {
    if (NOT_PLAIN_ASCII.test(value)) { leaves.shape.push(`${field} has a character outside printable ASCII`); continue; }
    const words = tokenize(value);
    const raw = rawTokens(value);
    for (const [category, entries] of LEXICON_ENTRIES) {
      const hit = entries.find((c) => entryMatches(c, words, raw));
      if (hit) hits.push({ category, field, word: hit.entry });
    }
    if (restrictable(field, words) && RESTRICTION_ENTRIES.some((c) => entryMatches(c, words, raw))) {
      restrictions.push(field);
    }
  }
  const tokens = grants.map((g) => parseToken(g));
  // Fail closed: a grant that is not a token holds whatever its wording, so that no negation list has to be complete.
  for (const [i, t] of tokens.entries()) if (t === null) restrictions.push(`non-token grant ${i + 1}`);
  const categories = [...LEXICON.keys()].filter((c) => hits.some((h) => h.category === c));
  const gated = categories.length > 0;
  const paused = record.waitKind === 'explicit-pause' || record.pause === true;
  const key = known && cls.key ? cls.key(step.target) : null;
  const covered = key !== null && tokens.some((t) => t !== null && t.cls === step.class
    && (t.key === key || (t.prefix && key.startsWith(t.key))));
  const evidence = text(record.authority.evidence);
  const terms = [
    paused ? term('pause', 'fail', 'the owner paused this run') : term('pause', 'pass', 'no owner pause'),
    leaves.shape.length ? term('shape', 'fail', leaves.shape.join('; ')) : term('shape', 'pass', 'closed leaf table; plain ASCII text'),
    known ? term('operation', 'pass', step.class)
      : term('operation', 'unknown', cls ? `target does not have a ${step.class} shape ${cls.targetHelp}` : 'class is not allowlisted'),
    gated ? term('gated', 'fail', hits.map((h) => `${h.category} (${h.field}: ${h.word})`).join('; '))
      : term('gated', 'pass', 'no gated category matched'),
    evidence ? term('authority-source', 'pass', 'record.authority.evidence cited')
      : term('authority-source', 'unknown', 'no record.authority.evidence'),
    restrictions.length ? term('restriction', 'fail', `restriction in ${restrictions.join(', ')}`) : term('restriction', 'pass', 'no restriction'),
    !known ? term('grant', 'unknown', 'no allowlisted operation') : cls.key === null ? term('grant', 'n/a', 'read-only needs no grant')
      : covered ? term('grant', 'pass', 'a token covers the class and target') : term('grant', 'fail', 'no token covers the class and target'),
    !known ? term('undo', 'unknown', 'no allowlisted operation')
      : cls.undo(step.target, step.undo) ? term('undo', 'pass', `matches ${cls.undoHelp}`) : term('undo', 'fail', `expected ${cls.undoHelp}`),
    gated || paused ? term('assumption', 'n/a', 'gated or paused; no proceed path')
      : text(step.assumption) ? term('assumption', 'pass', 'assumption text present')
        : term('assumption', 'unknown', 'proceed path lacks step.assumption'),
  ];
  const proceed = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  const owner = gated || paused || leaves.shape.length > 0 || !known || !evidence || restrictions.length > 0
    || terms[6].state === 'fail';
  const holdCode = proceed ? null : categories.includes('credential') ? 'credential'
    : categories.includes('irreversible') || categories.includes('deletion') ? 'irreversible' : owner ? 'consent' : null;
  // No raw input value leaves the tool on a hold: only the class, the target shape, field paths and categories.
  return { schemaVersion: 1, tool: 'hold-check', mode: 'classify', terms, decision: proceed ? 'reversible-step' : 'hold',
    holdCode, operation: known ? step.class : null, targetShape: known ? Object.keys(step.target).sort() : null, categories,
    assumption: proceed ? step.assumption : null, grantsAuthority: false };
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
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
