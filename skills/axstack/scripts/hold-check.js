// Read-only, deny-by-default hold classifier for a proposed stop. It only adds holds and never grants authority.
import { readFileSync } from 'node:fs';
import { validateWaitRecord } from './wait-record.js';

// One-way gate words, matched case-insensitively at word edges. A trailing * matches any word ending; a trailing !
// also refuses a following hyphen (so that --force does not match --force-with-lease). Words only add a hold.
export const LEXICON = {
  'people-message': ['messag*', 'dm', 'dms', 'email*', 'e-mail*', 'mail', 'post', 'posts', 'posted', 'posting', 'reply',
    'replies', 'replied', 'replying', 'comment*', 'notif*', 'ping*', 'send*', 'sent', 'slack', 'teams', 'telegram',
    'whatsapp', 'chat', 'announc*', 'invit*', 'request review*', 'review request*', 'reviewer*', 'assign*', 'mention*',
    'ask', 'asks', 'asked', 'asking', 'call', 'meeting*'],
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
export const TERM_IDS = ['pause', 'action', 'operation', 'gated', 'authority-source', 'reversible', 'assumption'];

// ---- Allowlist of reversible operation classes (deny by default) ---------------------------------
const SEG = '[A-Za-z0-9._@+][A-Za-z0-9._@+-]*';
const PATHS = `${SEG}(?:/${SEG})*(?: ${SEG}(?:/${SEG})*)*`;
const REV = '(?:[0-9a-f]{7,40}|HEAD(?:~\\d+|\\^)?|ORIG_HEAD|HEAD@\\{\\d+\\})';
const PROTECTED = new Set(['main', 'master', 'trunk', 'dev', 'develop', 'development', 'staging', 'stage', 'production',
  'prod', 'live', 'release', 'releases', 'hotfix', 'gh-pages', 'default', 'head']);
const COMPOUND = /[;&|,]|\b(?:and|then|also|plus|afterwards)\b/i;
// <repo>:<relative path> inside the run's own worktree or run directory.
const pathTarget = (t) => /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)?:[A-Za-z0-9._@+-][A-Za-z0-9._@+/-]*$/.test(t)
  && !t.split(':')[1].split('/').some((s) => s === '..' || s === '.git');
// <owner>/<repo>:<branch> where the branch is not a shared or protected one.
// Branch names follow Git refname rules: no segment starts with . or -, none ends with .lock, no "..", empty or trailing segment.
const REF_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._-]*$/;
const validRef = (ref) => ref.split('/').every((seg) => REF_SEGMENT.test(seg) && !seg.endsWith('.lock')) && !ref.includes('..');
const branchOf = (t) => {
  const ref = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+:([A-Za-z0-9._/-]+)$/.exec(t)?.[1];
  return ref && validRef(ref) ? ref : null;
};
const ownBranch = (t) => {
  const ref = branchOf(t)?.toLowerCase();
  return !!ref && !PROTECTED.has(ref) && !PROTECTED.has(ref.split('/')[0]) && !ref.split('/').includes('..');
};
const prTarget = (t) => /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+#[1-9]\d*$/.test(t);
const EDIT_OBJECT_EXCLUDED = /\b(?:pull requests?|prs?|tickets?|issues?|branch(?:es)?|remotes?|ci|jobs?|workflows?|releases?|tags?|settings|scratch|run file)\b/i;

// Strict positional push grammar: after the verb, every word is a filler, the one remote "origin" at most once,
// --force-with-lease at most once, and the target's own branch exactly once. Anything else is not allowlisted.
const PUSH_FILLERS = new Set(['the', 'own', 'feature', 'branch', 'to', 'with', 'of']);
function pushGrammar(action, target) {
  const branch = branchOf(target ?? '');
  const seen = { remote: 0, lease: 0, branch: 0 };
  const words = action.split(/\s+/).slice(1).map((raw) => raw.replace(/^[("'`]+|[)"'`.]+$/g, ''));
  const ok = words.every((w) => {
    if (PUSH_FILLERS.has(w.toLowerCase())) return true;
    if (w === 'origin') return ++seen.remote === 1;
    if (w.startsWith('-')) return /^--force-with-lease(?:=[A-Za-z0-9._/-]+)?$/.test(w) && ++seen.lease === 1;
    if (branch !== null && w === branch) return ++seen.branch === 1;
    return false;
  });
  return ok && seen.branch === 1;
}

export const OPERATIONS = [
  { id: 'edit-worktree-files', help: 'edit, fix, update, add, rename, refactor, format, regenerate, bump, change or write files',
    verbs: ['edit', 'fix', 'update', 'add', 'rename', 'refactor', 'format', 'regenerate', 'bump', 'change', 'write'],
    object: (a) => !EDIT_OBJECT_EXCLUDED.test(a), target: pathTarget, targetHelp: '<repo>:<relative path>',
    undo: new RegExp(`^(?:git (?:checkout -- ${PATHS}|restore (?:--staged )?${PATHS}|revert (?:--no-edit )?${REV}|reset --(?:hard|keep) ${REV})|(?:git )?rm (?:-f )?${PATHS})$`),
    undoHelp: 'git checkout -- <paths> | git restore <paths> | git revert <rev> | git reset --hard|--keep <rev> | rm <paths>',
    grant: /\b(?:edit|edits|editing|fix|fixes|fixing|implement|modify|change files|code changes|write code)\b/i },
  { id: 'commit', help: 'commit local work on an own feature branch', verbs: ['commit'], object: () => true,
    target: ownBranch, targetHelp: '<owner>/<repo>:<own branch>',
    undo: new RegExp(`^git (?:reset --(?:soft|keep|hard) ${REV}|revert (?:--no-edit )?${REV})$`),
    undoHelp: 'git reset --soft|--keep|--hard <rev> | git revert <rev>', grant: /\bcommit(?:s|ting)?\b/i },
  { id: 'rebase-own-branch', help: 'rebase or amend an own feature branch', verbs: ['rebase', 'amend'], object: () => true,
    target: ownBranch, targetHelp: '<owner>/<repo>:<own branch>',
    undo: new RegExp(`^git (?:reset --(?:hard|keep) ${REV}|rebase --abort)$`),
    undoHelp: 'git reset --hard|--keep <rev> | git rebase --abort', grant: /\b(?:rebase|rebasing|amend|amending)\b/i },
  { id: 'push-own-branch', help: 'push an own feature branch, forced only with --force-with-lease', verbs: ['push'],
    object: pushGrammar, target: ownBranch,
    targetHelp: '<owner>/<repo>:<own branch>',
    undo: new RegExp(`^git push --force-with-lease(?:=\\S+)? ${SEG} [0-9a-f]{7,40}:(?:refs/heads/)?([A-Za-z0-9._/-]+)$`),
    undoHelp: 'git push --force-with-lease <remote> <sha>:<same branch>', grant: /\bpush(?:es|ing)?\b/i },
  { id: 'rerun-ci', help: 'rerun or retry a CI job, check or workflow run', verbs: ['rerun', 're-run', 'retry'],
    object: (a) => /\b(?:ci|jobs?|workflows?|checks?)\b/i.test(a), target: prTarget, targetHelp: '<owner>/<repo>#<pr>',
    undo: /^gh run cancel \d+$/, undoHelp: 'gh run cancel <run id>', grant: /\b(?:rerun|re-run|retry|retrying)\b/i },
  { id: 'draft-pr', help: 'open or update a draft pull request on an own branch', verbs: ['open', 'create', 'update'],
    object: (a) => /\bdraft (?:pull requests?|prs?)\b/i.test(a), target: (t) => prTarget(t) || ownBranch(t),
    targetHelp: '<owner>/<repo>#<pr> | <owner>/<repo>:<own branch>',
    undo: /^gh pr (?:close \d+|ready \d+ --undo|edit \d+ --(?:title|body-file) \S+)$/,
    undoHelp: 'gh pr close <n> | gh pr ready <n> --undo | gh pr edit <n> --title|--body-file <value>',
    grant: /\bdraft (?:pull requests?|prs?)\b/i },
  { id: 'read-only', help: 'run tests, lint, typecheck or a named check; read, inspect, view, list, show or diff',
    verbs: ['run', 'read', 'inspect', 'view', 'list', 'show', 'diff'],
    object: (a) => !/^run\b/i.test(a) || /^run (?:the )?(?:[a-z0-9-]+ )?(?:tests?|test suite|lint|linter|typecheck|[a-z0-9-]+ check)(?: locally)?$/i.test(a),
    target: (t) => /[/#:]/.test(t), targetHelp: 'any path, ref or URL', undo: null, undoHelp: 'none (blank, absent or "none")',
    grant: /\b(?:read|reads|reading|read-only|inspect|inspection|view|tests?|checks?|lint)\b/i },
  { id: 'write-scratch', help: 'write a private scratch or run file', verbs: ['write', 'save', 'record'],
    object: (a) => /\b(?:scratch|run file|progress file|notes)\b/i.test(a), target: pathTarget,
    targetHelp: '<repo or run>:<relative path>', undo: new RegExp(`^(?:rm|git checkout --|git restore) ${PATHS}$`),
    undoHelp: 'rm <paths> | git checkout -- <paths> | git restore <paths>',
    grant: /\b(?:scratch|run file|run-file|progress file|notes)\b/i },
];
const MUTATION_GRANT = new RegExp(OPERATIONS.filter((o) => o.id !== 'read-only').map((o) => o.grant.source).join('|'), 'i');
// A grant that reads as read-only or as a prohibition covers only the read-only class.
// Fail closed: a grant covers a mutation only when every word is the target, an operation word or a filler, so that
// any negation, exception or condition (whatever its wording) leaves the mutation uncovered.
export const GRANT_VOCABULARY = new Set(['edit', 'edits', 'fix', 'fixes', 'implement', 'modify', 'change', 'changes', 'code',
  'write', 'commit', 'commits', 'rebase', 'amend', 'push', 'rerun', 're-run', 'retry', 'ci', 'open', 'update', 'draft',
  'pr', 'prs', 'pull', 'request', 'requests', 'scratch', 'run', 'file', 'files', 'run-file', 'progress', 'notes',
  'a', 'an', 'the', 'and', 'to', 'on', 'in', 'of', 'from', 'for', 'own', 'feature', 'branch', 'branches']);
const normalizeQuotes = (s) => s.replace(/[\u2018\u2019\u02BC\u2032\uFF07]/g, "'");
const plainGrant = (grant, target) => normalizeQuotes(grant).split(/\s+/).filter(Boolean)
  .map((w) => w.replace(/^[("'`[]+|[)"'`\],;]+$|[.:]$/g, ''))
  .every((w) => w === target.trim() || GRANT_VOCABULARY.has(w.toLowerCase()));

const help = `Usage:
  bun skills/axstack/scripts/hold-check.js classify --input FILE|- [--json]

classify reads one JSON object from --input (- for stdin, at most 1 MiB) and decides, deny by default, whether a
proposed stop is a hold or an allowlisted reversible step the agent takes instead of asking:
  {record: <Wait v2 record as in wait-record.js --help; malformed records exit 1, except a blank or missing
            authority.evidence, which the authority-source term reports>,
   step?: {action, effect, target, undo, assumption?}   (strings; defaults to {action: record.nextAction.action}),
   grants: [string, ...]}                               (the brief's grant entries)
Terms, in order (state pass|fail|unknown|n/a):
  pause             fails when record.waitKind is "explicit-pause" or record.pause is true; checked first.
  action            step.action non-blank (blank fails) and step.effect named (missing is unknown).
  operation         step.action must parse as one allowlisted operation (verb + object, one operation per step:
                    no comma, semicolon, &, |, and, then, also, plus) with a target of the class's form; else unknown.
  gated             fails when any gated category matches step.action, step.effect, step.target,
                    record.nextAction.action or record.authority.scope, even for an allowlisted operation.
  authority-source  a gated hold must cite non-blank record.authority.evidence, else unknown; n/a when ungated.
  reversible        pass only when step.undo parses as an undo command of the same operation class (one line, no
                    <placeholder>, "..." or ".." segment) AND one grant names both the operation class and the target.
                    The target must appear in the grant bounded by start, end, space, quote, bracket, comma,
                    semicolon or a final . or :. No grant naming the target fails. Fail closed: for a mutation, the
                    grant must name the class and consist only of the target and these words:
                    ${[...GRANT_VOCABULARY].join(', ')}.
                    Any other word (read-only, a negation, exception or condition) leaves it unknown. The read-only
                    class is covered by any grant naming the target with a read or operation word.
  assumption        the proceed path must carry step.assumption text to record, else unknown; n/a when gated or paused.
Allowlisted operation classes (anything else holds as unknown):
${OPERATIONS.map((o) => `  ${o.id.padEnd(20)}${o.help}.\n${' '.repeat(22)}verbs: ${o.verbs.join(', ')}; target ${o.targetHelp}\n${' '.repeat(22)}undo: ${o.undoHelp}`).join('\n')}
  Protected refs never count as own branches: ${[...PROTECTED].join(', ')}.
  push grammar: after "push", only the target's own branch (exactly once), "origin" (at most once),
  --force-with-lease[=<ref>] (at most once) and the fillers ${[...PUSH_FILLERS].join(', ')}. Any refspec, other remote,
  other flag (--force, --mirror, --all, --tags, --prune, --delete, ...), other branch or extra word is not allowlisted.
Gated categories (one-way; words only add a hold, nothing removes one):
  ${Object.keys(LEXICON).join(', ')}
  Word lists are exported as LEXICON; operation classes as OPERATIONS.
Output (--json): {schemaVersion:1, tool:"hold-check", mode:"classify", terms, decision:"hold"|"reversible-step",
  holdCode, operation, categories, step, assumption, grantsAuthority:false}. Text output prints one
  "term state evidence" line per term and a final decision line.
holdCode: credential when credential matches; else irreversible when irreversible or deletion matches; else consent
  for any other gated category, an owner pause or an operation off the allowlist; null only for an allowlisted
  operation that lacks facts the agent supplies itself (effect, undo, grant, assumption).
  Owner codes are ${OWNER_HOLD_CODES.join(', ')}.
Freshness: none; classify judges only the supplied facts and reads no clock.
Side effects: none. Reads only --input; writes nothing; no network, Git, SSH or T3 calls.
Output never grants authority: exit 0 means an allowlisted operation with no gated term on the supplied facts. The
  standing proceed-on-reversible instruction is the authority, and every output carries grantsAuthority:false.
Exit codes: 0 every applicable term passes (reversible-step), 1 invalid input or usage, 2 any fail or unknown (hold).
`;

class Usage extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const term = (name, state, evidence) => ({ term: name, state, evidence });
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

// Every matched (category, field, word); a category stays matched while any one field still names it.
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

// The one allowlisted class step.action and step.target parse as, or a reason it does not.
export function parseOperation(step) {
  if (!text(step.action)) return { why: 'no action' };
  const action = step.action.trim().replace(/\.$/, '');
  if (COMPOUND.test(action)) return { why: 'compound action; classify one operation per step' };
  const verb = action.split(/\s+/)[0].toLowerCase();
  const matches = OPERATIONS.filter((o) => o.verbs.includes(verb) && o.object(action, step.target));
  if (matches.length !== 1) return { why: matches.length ? 'ambiguous operation' : `"${verb}" is not an allowlisted operation` };
  const [op] = matches;
  if (!text(step.target) || !op.target(step.target.trim())) return { why: `${op.id} needs a target of the form ${op.targetHelp}` };
  return { op };
}

function undoMatches(op, step) {
  if (op.undo === null) return !text(step.undo) || step.undo.trim().toLowerCase() === 'none';
  const undo = step.undo;
  if (!text(undo) || /[\r\n]/.test(undo) || /<[^>]*>|\.\.\.|…/.test(undo) || /(?:^|[\s/:])\.\.(?:$|[\s/])/.test(undo)) return false;
  const m = op.undo.exec(undo.trim());
  if (!m) return false;
  return op.id !== 'push-own-branch' || m[1] === branchOf(step.target.trim());
}
export function grantCovers(grant, target) {
  const re = new RegExp(`(?:^|[\\s"'\`(\\[])${escapeRe(target.trim())}(?=$|[\\s"'\`)\\],;]|[.:](?:$|\\s))`);
  return typeof grant === 'string' && re.test(grant);
}
function coverage(op, grants, target) {
  const naming = grants.filter((g) => grantCovers(g, target));
  if (!naming.length) return ['fail', 'no grant names the target'];
  const covers = (g) => (op.id === 'read-only' ? op.grant.test(g) || MUTATION_GRANT.test(g)
    : op.grant.test(g) && plainGrant(g, target));
  if (naming.some(covers)) return ['pass', `a grant names ${op.id} and the target`];
  return ['unknown', `no grant naming the target plainly grants ${op.id}`];
}
function reversibleTerm(parsed, step, grants) {
  if (!parsed.op) return term('reversible', 'unknown', `no allowlisted operation: ${parsed.why}`);
  const { op } = parsed;
  const [cover, why] = coverage(op, grants, step.target);
  const undoOk = undoMatches(op, step);
  if (cover === 'fail') return term('reversible', 'fail', undoOk ? why : `${why}; undo is not a ${op.id} command`);
  if (!undoOk) return term('reversible', 'unknown', `undo is not a ${op.id} command`);
  if (cover === 'unknown') return term('reversible', 'unknown', why);
  return term('reversible', 'pass', `${op.id} undo; ${why}`);
}

function parseInput(data) {
  if (!isObj(data)) throw new Usage('input must be a JSON object');
  const { record, grants } = data;
  if (!isObj(record) || record.schemaVersion !== 2) throw new Usage('record must be a Wait v2 record (schemaVersion 2)');
  // A blank or missing authority.evidence is the one shape gap allowed through, so that authority-source reports it.
  const evidence = isObj(record.authority) && (record.authority.evidence === undefined || (typeof record.authority.evidence === 'string'
    && !text(record.authority.evidence))) ? { ...record, authority: { ...record.authority, evidence: 'checked-separately' } } : record;
  const problems = validateWaitRecord(evidence);
  if (problems.length) throw new Usage(`record is not a valid Wait v2 record: ${problems.join(', ')}`);
  if (!Array.isArray(grants) || !grants.every((g) => typeof g === 'string')) throw new Usage('grants must be an array of strings');
  if ('step' in data && !isObj(data.step)) throw new Usage('step must be an object');
  const step = data.step ?? { action: record.nextAction.action };
  for (const key of ['action', 'effect', 'target', 'undo', 'assumption']) {
    if (step[key] !== undefined && typeof step[key] !== 'string') throw new Usage(`step.${key} must be a string`);
  }
  return { record, grants, step };
}

// Pure classifier over parsed input; throws Usage on invalid input.
export function classifyInput(data) {
  const { record, grants, step } = parseInput(data);
  const paused = record.waitKind === 'explicit-pause' || record.pause === true;
  const parsed = parseOperation(step);
  const hits = gatedMatches([['step.action', step.action], ['step.effect', step.effect], ['step.target', step.target],
    ['record.nextAction.action', record.nextAction.action], ['record.authority.scope', record.authority.scope]]);
  const categories = Object.keys(LEXICON).filter((c) => hits.some((h) => h.category === c));
  const gated = categories.length > 0;
  const terms = [
    paused ? term('pause', 'fail', 'the owner paused this run') : term('pause', 'pass', 'no owner pause'),
    !text(step.action) ? term('action', 'fail', 'step.action is blank')
      : !text(step.effect) ? term('action', 'unknown', 'step.effect is not named') : term('action', 'pass', 'action and effect named'),
    parsed.op ? term('operation', 'pass', parsed.op.id) : term('operation', 'unknown', parsed.why),
    gated ? term('gated', 'fail', hits.map((h) => `${h.category} (${h.field}: ${h.word})`).join('; '))
      : term('gated', 'pass', 'no gated category matched'),
    !gated ? term('authority-source', 'n/a', 'not gated')
      : text(record.authority.evidence) ? term('authority-source', 'pass', 'record.authority.evidence cited')
        : term('authority-source', 'unknown', 'gated hold without record.authority.evidence'),
    reversibleTerm(parsed, step, grants),
    gated || paused ? term('assumption', 'n/a', 'gated or paused; no proceed path')
      : text(step.assumption) ? term('assumption', 'pass', 'assumption text present')
        : term('assumption', 'unknown', 'proceed path lacks step.assumption'),
  ];
  const proceed = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  const holdCode = categories.includes('credential') ? 'credential'
    : categories.includes('irreversible') || categories.includes('deletion') ? 'irreversible'
      : gated || paused || !parsed.op ? 'consent' : null;
  return { schemaVersion: 1, tool: 'hold-check', mode: 'classify', terms, decision: proceed ? 'reversible-step' : 'hold',
    holdCode: proceed ? null : holdCode, operation: parsed.op?.id ?? null, categories,
    step: { action: step.action, effect: step.effect, target: step.target, undo: step.undo },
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
    else if (rest[i] === '--input' && o.input === undefined && rest[i + 1] !== undefined) o.input = rest[++i];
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
