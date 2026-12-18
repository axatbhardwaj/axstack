// Read-only hold classifier for a proposed stop. It can only add holds and never grants authority.
import { readFileSync } from 'node:fs';

// One-way gate words, matched case-insensitively at word edges; a trailing * matches any word ending.
// Each word can only add its category, so that no field text can clear a hold.
export const LEXICON = {
  'people-message': ['messag*', 'dm', 'dms', 'email*', 'e-mail*', 'mail', 'post', 'posts', 'posted', 'posting', 'reply',
    'replies', 'replied', 'replying', 'comment*', 'notif*', 'ping*', 'send*', 'sent', 'slack', 'teams', 'telegram',
    'whatsapp', 'chat', 'announc*', 'invit*', 'request review*', 'review request*', 'reviewer*', 'assign*', 'mention*',
    'ask', 'asks', 'asked', 'asking', 'call', 'meeting*'],
  'staging-or-higher': ['staging', 'stg', 'production', 'prod', 'preprod', 'pre-prod', 'uat', 'mainnet', 'release*',
    'promot*'],
  'live-effect': ['deploy*', 'rollout*', 'roll out', 'rolling out', 'publish*', 'go live', 'live', 'terraform', 'kubectl',
    'helm', 'migrat*', 'infra*', 'dns', 'cdn', 'restart*', 'tag', 'tags', 'tagged', 'tagging'],
  spend: ['buy*', 'bought', 'purchas*', 'pay', 'pays', 'paid', 'paying', 'payment*', 'subscri*', 'billing', 'bill',
    'invoice*', 'charg*', 'spend*', 'spent', 'cost*', 'price*', 'pricing', 'credit card*', 'top up', 'top-up', 'dollar*'],
  irreversible: ['irreversibl*', 'force push*', 'force-push*', 'push --force', 'push -f', '--force', 'reset --hard',
    'rewrite history', 'history rewrite', 'filter-branch', 'destroy*', 'wipe*', 'truncat*', 'overwrit*', 'permanent*',
    'cannot be undone', 'revok*', 'rotat*', 'drop table'],
  credential: ['credential*', 'secret*', 'token*', 'password*', 'passphrase*', 'api key*', 'api-key*', 'ssh key*',
    'private key*', 'keypair*', '2fa', 'mfa', 'otp', 'totp', 'sign in', 'sign-in', 'signin', 'log in', 'login*', 'oauth',
    'pat', 'sudo', 'pin', 'pairing code*', 'vault', 'keychain', 'seed phrase*', 'mnemonic*', 'certificate*', 'cert',
    'certs', 'auth', 'authenticat*'],
  'settings-permissions': ['setting*', 'permission*', 'access', 'role', 'roles', 'ruleset*', 'branch rule*',
    'branch protection*', 'protect*', 'codeowner*', 'admin*', 'collaborator*', 'org var*', 'organization variable*',
    'installation*', 'visibility', 'webhook*', 'policy', 'policies', 'iam', 'acl*', 'member*', 'allowlist*', 'firewall*'],
  deletion: ['delet*', 'remov*', 'prun*', 'purg*', 'eras*', 'clean up', 'clean-up', 'cleanup*', 'clear', 'clears',
    'cleared', 'clearing', 'drop', 'drops', 'dropped', 'dropping', 'rm', 'unlink*', 'clos*', 'archiv*', 'retir*',
    'discard*', 'uninstall*', 'unpublish*', 'kill*', 'abandon*'],
  'others-work': ['another person*', 'another engineer*', 'another owner*', 'another team*', 'another author*',
    'another user*', 'another developer*', 'someone else*', 'someone', "others'", 'other owner*', 'other people',
    'other team*', 'owned by', 'assigned to', 'reassign*', 'take over', 'taking over', 'takeover', 'adopt*', 'peer*',
    'teammate*', 'colleague*', 'their ticket*', 'their pr*', 'their branch*', 'their work', 'not mine', 'not ours'],
};
// Owner hold codes, copied from fleet.js's hold classification (holdTerm) until fleet exports them.
export const OWNER_HOLD_CODES = ['consent', 'credential', 'irreversible'];
export const TERM_IDS = ['action', 'gated', 'authority-source', 'reversible', 'assumption'];

const help = `Usage:
  bun skills/axstack/scripts/hold-check.js classify --input FILE|- [--json]

classify reads one JSON object from --input (- for stdin, at most 1 MiB) and decides whether a proposed
stop is a hold or a reversible step the agent takes instead of asking:
  {record: <Wait v2 record, schemaVersion 2, as in wait-record.js --help>,
   step?: {action, effect, target, undo, assumption?}   (strings; defaults to {action: record.nextAction.action}),
   grants: [string, ...]}                               (the brief's grant entries)
Terms, in order (state pass|fail|unknown|n/a):
  action            step.action non-blank (blank fails) and step.effect named (missing is unknown).
  gated             fails when any gated category matches step.action, step.effect, step.target,
                    record.nextAction.action or record.authority.scope; otherwise pass.
  authority-source  a gated hold must cite non-blank record.authority.evidence, else unknown; n/a when ungated.
  reversible        pass only with a concrete undo command AND a target named inside a grant string.
                    undo: one line, at least two words, first word a lowercase command name (not undo, revert,
                    rollback, restore, manual, none, tbd or similar), no <placeholder> or "...".
                    target: contains /, # or : (a path, ref or URL); missing or vague is unknown. A grant covers it
                    only when the target appears in the grant bounded by start, end, space, quote, bracket, comma,
                    semicolon or a final . or :. Otherwise fail.
  assumption        the proceed path must carry step.assumption text to record, else unknown; n/a when gated.
Gated categories (one-way; words only add a hold, nothing removes one):
  ${Object.keys(LEXICON).join(', ')}
  Word lists are exported as LEXICON from this script.
Output (--json): {schemaVersion:1, tool:"hold-check", mode:"classify", terms, decision:"hold"|"reversible-step",
  holdCode, categories, step, assumption, grantsAuthority:false}. Text output prints one "term state evidence"
  line per term and a final decision line.
holdCode: credential when credential matches; else irreversible when irreversible or deletion matches; else
  consent for any other gated category; null when nothing gated matched (the hold rests on the failing terms,
  which the agent resolves itself). Owner codes are ${OWNER_HOLD_CODES.join(', ')}.
Freshness: none; classify judges only the supplied facts and reads no clock.
Side effects: none. Reads only --input; writes nothing; no network, Git, SSH or T3 calls.
Output never grants authority: exit 0 means no gated term fired on the supplied facts. The standing
  proceed-on-reversible instruction is the authority, and every output carries grantsAuthority:false.
Exit codes: 0 every applicable term passes (reversible-step), 1 invalid input or usage, 2 any fail or unknown (hold).
`;

class Usage extends Error {}
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v) => typeof v === 'string' && v.trim().length > 0;
const term = (name, state, evidence) => ({ term: name, state, evidence });
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const compile = (word) => {
  const stem = word.endsWith('*');
  const body = escapeRe(stem ? word.slice(0, -1) : word).replace(/ /g, '\\s+');
  return new RegExp(`(?<![A-Za-z0-9])${body}${stem ? '[A-Za-z0-9]*' : ''}(?![A-Za-z0-9])`, 'i');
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

const VAGUE_UNDO = new Set(['undo', 'revert', 'reverts', 'rollback', 'roll', 'restore', 'reopen', 'recreate', 'redo', 'fix',
  'manual', 'manually', 'just', 'simply', 'we', 'i', 'you', 'the', 'a', 'if', 'none', 'n/a', 'tbd', 'ask', 'see', 'can',
  'could', 'should', 'will', 'probably', 'maybe', 'not', 'no', 'easy', 'trivial']);
export function concreteUndo(undo) {
  if (!text(undo) || /[\r\n]/.test(undo) || /<[^>]*>|\.\.\.|…/.test(undo)) return false;
  const words = undo.trim().split(/\s+/);
  return words.length >= 2 && /^[a-z][a-z0-9._-]*$/.test(words[0]) && !VAGUE_UNDO.has(words[0]);
}
const specificTarget = (target) => text(target) && /[/#:]/.test(target);
export function grantCovers(grant, target) {
  const t = target.trim();
  const re = new RegExp(`(?:^|[\\s"'\`(\\[])${escapeRe(t)}(?=$|[\\s"'\`)\\],;]|[.:](?:$|\\s))`);
  return typeof grant === 'string' && re.test(grant);
}

function reversibleTerm(step, grants) {
  const unknown = [];
  const fail = [];
  if (!concreteUndo(step.undo)) unknown.push('undo is not a concrete command');
  if (!specificTarget(step.target)) unknown.push('target is missing or not a path, ref or URL');
  else if (!grants.some((g) => grantCovers(g, step.target))) fail.push('no grant names the target');
  if (fail.length) return term('reversible', 'fail', [...fail, ...unknown].join('; '));
  if (unknown.length) return term('reversible', 'unknown', unknown.join('; '));
  return term('reversible', 'pass', 'concrete undo; target named in a grant');
}

function parseInput(data) {
  if (!isObj(data)) throw new Usage('input must be a JSON object');
  const { record, grants } = data;
  if (!isObj(record) || record.schemaVersion !== 2) throw new Usage('record must be a Wait v2 record (schemaVersion 2)');
  if (!Array.isArray(grants) || !grants.every((g) => typeof g === 'string')) throw new Usage('grants must be an array of strings');
  if ('step' in data && !isObj(data.step)) throw new Usage('step must be an object');
  const step = data.step ?? { action: isObj(record.nextAction) ? record.nextAction.action : undefined };
  for (const key of ['action', 'effect', 'target', 'undo', 'assumption']) {
    if (step[key] !== undefined && typeof step[key] !== 'string') throw new Usage(`step.${key} must be a string`);
  }
  return { record, grants, step };
}

// Pure classifier over parsed input; throws Usage on invalid input.
export function classifyInput(data) {
  const { record, grants, step } = parseInput(data);
  const hits = gatedMatches([['step.action', step.action], ['step.effect', step.effect], ['step.target', step.target],
    ['record.nextAction.action', record.nextAction?.action], ['record.authority.scope', record.authority?.scope]]);
  const categories = Object.keys(LEXICON).filter((c) => hits.some((h) => h.category === c));
  const gated = categories.length > 0;
  const terms = [
    !text(step.action) ? term('action', 'fail', 'step.action is blank')
      : !text(step.effect) ? term('action', 'unknown', 'step.effect is not named') : term('action', 'pass', 'action and effect named'),
    gated ? term('gated', 'fail', hits.map((h) => `${h.category} (${h.field}: ${h.word})`).join('; '))
      : term('gated', 'pass', 'no gated category matched'),
    !gated ? term('authority-source', 'n/a', 'not gated')
      : text(record.authority?.evidence) ? term('authority-source', 'pass', 'record.authority.evidence cited')
        : term('authority-source', 'unknown', 'gated hold without record.authority.evidence'),
    reversibleTerm(step, grants),
    gated ? term('assumption', 'n/a', 'gated; no proceed path')
      : text(step.assumption) ? term('assumption', 'pass', 'assumption text present')
        : term('assumption', 'unknown', 'proceed path lacks step.assumption'),
  ];
  const proceed = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  const holdCode = !gated ? null : categories.includes('credential') ? 'credential'
    : categories.includes('irreversible') || categories.includes('deletion') ? 'irreversible' : 'consent';
  return { schemaVersion: 1, tool: 'hold-check', mode: 'classify', terms, decision: proceed ? 'reversible-step' : 'hold',
    holdCode, categories, step: { action: step.action, effect: step.effect, target: step.target, undo: step.undo },
    assumption: !gated && text(step.assumption) ? step.assumption : null, grantsAuthority: false };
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
