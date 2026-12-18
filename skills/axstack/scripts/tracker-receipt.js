// Read-only check of a tracker read receipt before an agent asks a tracker question.
import { readFileSync } from 'node:fs';
import { parseTime } from './consent-ref.js';

export const TERMS = ['system', 'account', 'item', 'fresh', 'complete'];
export const DEFAULT_MAX_AGE_SECONDS = 900;
export const MAX_AGE_LIMIT_SECONDS = 86400;
const MAX_INPUT_BYTES = 1024 * 1024;
const SYSTEMS = ['linear', 'notion', 'github'];
const SCOPES = ['work', 'personal'];
// Work tracking lives in Linear or Notion through Executor; personal tracking lives in GitHub through gh.
const ALLOWED = { work: [['linear', 'executor'], ['notion', 'executor']], personal: [['github', 'gh']] };
const HOSTS = { linear: /^linear\.app$/, notion: /^(?:www\.)?notion\.so$|^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.notion\.site$/, github: /^github\.com$/ };
const FLAGS = ['--input', '--expect', '--now', '--max-age-seconds', '--account', '--json'];
const RECEIPT_TYPES = { system: 'string', via: 'string', account: 'string', scope: 'string', item: 'object',
  readAt: 'string', complete: 'boolean', links: 'array' };
const ITEM_TYPES = { id: 'string', url: 'string', updatedAt: 'string' };
const OWNER = '[A-Za-z0-9][A-Za-z0-9-]{0,38}';
const REPO = '[A-Za-z0-9._-]{1,100}';
const NUMBER = '[1-9][0-9]{0,9}';
const WORKSPACE = '[a-z0-9][a-z0-9-]{0,63}';
const KEY = '[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,9}';
const HEX32 = '[0-9a-f]{32}';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
// One anchored grammar per system: the item id sits at a fixed route position and nowhere else.
const PATHS = {
  github: new RegExp(`^/(${OWNER})/(${REPO})/(?:issues|pull|discussions)/(${NUMBER})/?$`),
  linear: new RegExp(`^/(${WORKSPACE})/issue/(${KEY})(?:/[A-Za-z0-9-]+)?/?$`),
  notion: new RegExp(`^(?:/[A-Za-z0-9-]+)?/(?:(${UUID})|(?:[A-Za-z0-9-]*-)?(${HEX32}))/?$`),
};
const EXPECT = {
  github: new RegExp(`^github:(${OWNER})/(${REPO})#(${NUMBER})$`),
  linear: new RegExp(`^linear:(${WORKSPACE})/(${KEY})$`),
  notion: new RegExp(`^notion:(?:(${UUID})|(${HEX32}))$`),
};
const IDS = { github: new RegExp(`^${NUMBER}$`), linear: new RegExp(`^${KEY}$`), notion: new RegExp(`^(?:${UUID}|${HEX32})$`) };

export const HELP = `Usage:
  bun --no-env-file scripts/tracker-receipt.js check --input FILE --expect IDENTITY [--now TIME]
      [--max-age-seconds N] [--account work=ACCOUNT] [--account personal=ACCOUNT] [--json]
  bun --no-env-file scripts/tracker-receipt.js [check] --help   (help only alone or right after check)

check reads one JSON receipt from --input (- for stdin, at most 1 MiB) and checks it before a tracker
question reaches a parent. It reads only that file or stdin, writes nothing and uses no network.
  --input            receipt file path, or - for stdin (required)
  --expect           the item the caller means to have read (required), one of
                       github:<owner>/<repo>#<number>   (owner and repo compared case-insensitively)
                       linear:<workspace>/<TEAM-123>
                       notion:<page id>                 (32 lowercase hex digits, dashed or not)
  --now              RFC 3339 time to judge freshness against (default: the current time)
  --max-age-seconds  read age limit, an integer from 1 to ${MAX_AGE_LIMIT_SECONDS} (default ${DEFAULT_MAX_AGE_SECONDS})
  --account          scope=account, at most once per scope (work or personal); the receipt account must
                     equal the declared account for the receipt scope (case-insensitive)
  --json             print {schemaVersion:1, tool, mode, now, maxAgeSeconds, terms, grantsAuthority:false}
                     instead of text lines "<term> <state> <evidence JSON>"

Receipt schema (closed: no other keys, exact JSON types, no coercion):
  {system: string, via: string, account: string, scope: string,
   item: {id: string, url: string, updatedAt: string}, readAt: string, complete: boolean, links: [string]}
A wrong type or an unexpected key is invalid input (exit 1); errors name the field, never its value.
A missing field makes its term unknown.

Times are RFC 3339: YYYY-MM-DDTHH:MM:SS[.fff] then Z or +HH:MM/-HH:MM, uppercase T and Z, years
1970-9999, real calendar days (leap years included), seconds 00-59, at most three fraction digits so
that every accepted time compares exactly at millisecond precision. Other strings are unknown.

URLs (item.url and every link) must already be canonical: the input string must equal
https://<lowercase host><path> as the WHATWG URL parser rebuilds it, with no port, userinfo, query,
fragment, dot segment, backslash or other rewritten character. Anything else fails and is never printed.
Evidence carries only the derived origin, the grammar-checked path and identities.
Flags form a closed list: an unknown argument or a repeated flag (other than one --account per scope)
is refused with a fixed message that never echoes it.

Terms, in this order: ${TERMS.join(', ')} ({term, state, evidence}; state pass|fail|unknown|n/a).
  system    scope work needs system linear or notion via executor; scope personal needs github via gh.
            Anything else fails.
  account   non-blank, and equal to the declared --account for the receipt scope when one is given.
            A scope with no declaration while another scope is declared is unknown. Evidence holds only
            {present, declared, matches} flags; no account value is printed.
  item      item.url is on the system host (linear.app, notion.so, www.notion.so or <space>.notion.site,
            github.com) and its path fits the system grammar:
              github  /<owner>/<repo>/(issues|pull|discussions)/<positive integer>[/]
              linear  /<workspace>/issue/<TEAM-123>[/<slug>][/]
              notion  [/<workspace>]/<page id> or [/<workspace>]/<slug>-<32 hex>[/]
            item.id is the same id in the same grammar (github digits only, no #), and the identity
            parsed from the URL equals --expect. A missing system or item is unknown.
  fresh     readAt is within --max-age-seconds of --now, not after --now, and not before item.updatedAt.
            Stale, future or pre-update reads fail. A missing or non-RFC 3339 time is unknown.
  complete  complete is true and links holds at least one link, every link a safe https URL.

Exit 0 only when every applicable term passes, 1 for invalid input or usage, 2 for any fail or unknown.
Output never grants authority: exit 0 only means the receipt shows a fresh complete read of --expect.`;

class Usage extends Error {}

const term = (name, state, evidence) => ({ term: name, state, evidence });
const missing = value => value === undefined;
const nonblank = value => typeof value === 'string' && value.trim().length > 0;
const typeOf = value => (Array.isArray(value) ? 'array' : value === null ? 'null' : typeof value);
const label = (value, known) => (known.includes(value) ? value : missing(value) ? 'missing' : 'other');

function checkShape(object, types, prefix) {
  if (Object.keys(object).some(key => !Object.hasOwn(types, key))) throw new Usage(`${prefix} has an unexpected key`);
  for (const [key, type] of Object.entries(types)) {
    if (!missing(object[key]) && typeOf(object[key]) !== type) throw new Usage(`${prefix}.${key} has the wrong type`);
  }
}

export function validateReceipt(receipt) {
  if (typeOf(receipt) !== 'object') throw new Usage('input must be one JSON object');
  checkShape(receipt, RECEIPT_TYPES, 'receipt');
  if (receipt.item) checkShape(receipt.item, ITEM_TYPES, 'receipt.item');
  if (receipt.links?.some(link => typeof link !== 'string')) throw new Usage('receipt.links has the wrong type');
  return receipt;
}

// Only the canonical form passes so that a port, dot segment, backslash, userinfo, query or fragment cannot hide.
function safeUrl(value) {
  let url;
  try { url = new URL(value); } catch { return { reason: 'not a URL' }; }
  if (url.protocol !== 'https:' || url.port !== '' || value !== `${url.origin}${url.pathname}`) {
    return { reason: 'not a canonical https URL' };
  }
  return { origin: url.origin, hostname: url.hostname, path: url.pathname };
}

export function parseExpect(value) {
  const system = SYSTEMS.find(s => value.startsWith(`${s}:`));
  const m = system && EXPECT[system].exec(value);
  if (!m || (system === 'github' && ['.', '..'].includes(m[2]))) {
    throw new Usage('--expect must be github:<owner>/<repo>#<number>, linear:<workspace>/<TEAM-123> or notion:<page id>');
  }
  return identity(system, m.slice(1));
}

function identity(system, [a, b, c]) {
  if (system === 'github') return `github:${a.toLowerCase()}/${b.toLowerCase()}#${c}`;
  if (system === 'linear') return `linear:${a}/${b}`;
  return `notion:${(a ?? b).replaceAll('-', '')}`;
}

function urlId(system, groups) {
  if (system === 'github') return groups[2];
  if (system === 'linear') return groups[1];
  return (groups[0] ?? groups[1]).replaceAll('-', '');
}

function systemTerm({ system, via, scope }) {
  const evidence = { system: label(system, SYSTEMS), via: label(via, ['executor', 'gh']), scope: label(scope, SCOPES) };
  if (missing(system) || missing(via) || missing(scope)) return term('system', 'unknown', evidence);
  const ok = (Object.hasOwn(ALLOWED, scope) ? ALLOWED[scope] : []).some(([s, v]) => s === system && v === via);
  return term('system', ok ? 'pass' : 'fail', evidence);
}

// Evidence carries presence and match flags only, because an account value can hold a secret.
function accountTerm({ account, scope }, declared) {
  const expected = Object.hasOwn(declared, scope) ? declared[scope] : undefined;
  const matches = nonblank(account) && expected !== undefined ? account.toLowerCase() === expected : null;
  const evidence = { present: nonblank(account), declared: expected !== undefined, matches };
  if (missing(account)) return term('account', 'unknown', evidence);
  if (!nonblank(account)) return term('account', 'fail', evidence);
  if (expected === undefined) return term('account', Object.keys(declared).length ? 'unknown' : 'pass', evidence);
  return term('account', matches ? 'pass' : 'fail', evidence);
}

function itemTerm({ system, item }, expected) {
  if (missing(system) || !item || missing(item.id) || missing(item.url)) {
    return term('item', 'unknown', { expected, issue: 'missing system, item, id or url' });
  }
  if (!SYSTEMS.includes(system)) return term('item', 'fail', { expected, issue: 'unsupported system' });
  const url = safeUrl(item.url);
  if (!url.path) return term('item', 'fail', { expected, issue: `url rejected: ${url.reason}` });
  if (!HOSTS[system].test(url.hostname)) return term('item', 'fail', { expected, origin: url.origin, issue: 'host is not the system host' });
  const m = PATHS[system].exec(url.path);
  if (!m) return term('item', 'fail', { expected, origin: url.origin, issue: 'path does not fit the system grammar' });
  const parsed = identity(system, m.slice(1));
  const evidence = { expected, origin: url.origin, path: url.path, identity: parsed };
  const id = system === 'notion' ? item.id.replaceAll('-', '') : item.id;
  const idOk = IDS[system].test(item.id) && id === urlId(system, m.slice(1));
  if (!idOk) return term('item', 'fail', { ...evidence, issue: 'item.id does not equal the URL id' });
  return term('item', parsed === expected ? 'pass' : 'fail', parsed === expected ? evidence : { ...evidence, issue: 'not the expected item' });
}

function freshTerm({ readAt, item }, now, maxAgeSeconds) {
  const read = parseTime(readAt);
  const updated = parseTime(item?.updatedAt);
  const show = (value, parsed) => (parsed !== null ? value : missing(value) ? 'missing' : 'invalid');
  const evidence = { readAt: show(readAt, read), updatedAt: show(item?.updatedAt, updated), now: new Date(now).toISOString(), maxAgeSeconds };
  if (read === null || updated === null) return term('fresh', 'unknown', evidence);
  const ok = read <= now && now - read <= maxAgeSeconds * 1000 && read >= updated;
  return term('fresh', ok ? 'pass' : 'fail', { ...evidence, ageSeconds: (now - read) / 1000 });
}

function completeTerm({ complete, links }) {
  if (missing(complete) || missing(links)) return term('complete', 'unknown', { complete: label(complete, [true, false]) });
  const unsafe = links.filter(link => !safeUrl(link).path).length;
  const ok = complete === true && links.length > 0 && unsafe === 0;
  return term('complete', ok ? 'pass' : 'fail', { complete, links: links.length, unsafeLinks: unsafe });
}

export function checkReceipt(receipt, { now, expected, maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS, accounts = {} }) {
  validateReceipt(receipt);
  return [
    systemTerm(receipt),
    accountTerm(receipt, accounts),
    itemTerm(receipt, expected),
    freshTerm(receipt, now, maxAgeSeconds),
    completeTerm(receipt),
  ];
}

function parse(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'check') throw new Usage('pass the check mode; use --help');
  const options = { accounts: {}, expected: '', json: false, maxAgeSeconds: DEFAULT_MAX_AGE_SECONDS, now: Date.now() };
  const seen = new Set();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    // Check the closed flag list before reading a value so that no unknown argument is echoed.
    if (!FLAGS.includes(flag)) throw new Usage('unknown argument; use --help');
    if (flag !== '--account' && seen.has(flag)) throw new Usage(`${flag} given twice`);
    seen.add(flag);
    if (flag === '--json') { options.json = true; continue; }
    const value = rest[++i];
    if (value === undefined) throw new Usage(`${flag} needs a value`);
    if (flag === '--input') options.input = value;
    else if (flag === '--expect') options.expected = parseExpect(value);
    else if (flag === '--now') {
      options.now = parseTime(value);
      if (options.now === null) throw new Usage('--now must be an RFC 3339 time');
    } else if (flag === '--max-age-seconds') {
      if (!/^[1-9][0-9]{0,4}$/.test(value) || Number(value) > MAX_AGE_LIMIT_SECONDS) {
        throw new Usage(`--max-age-seconds must be an integer from 1 to ${MAX_AGE_LIMIT_SECONDS}`);
      }
      options.maxAgeSeconds = Number(value);
    } else {
      const at = value.indexOf('=');
      const scope = value.slice(0, at);
      const account = value.slice(at + 1).trim().toLowerCase();
      if (at < 0 || !SCOPES.includes(scope) || !account || scope in options.accounts) {
        throw new Usage('--account must be work=ACCOUNT or personal=ACCOUNT, once per scope');
      }
      options.accounts[scope] = account;
    }
  }
  if (!options.input) throw new Usage('--input is required');
  if (!options.expected) throw new Usage('--expect is required');
  return options;
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('input is larger than 1 MiB');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('input is not valid JSON'); }
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    const help = argv.length === 1 ? argv[0] === '--help' : argv.length === 2 && argv[0] === 'check' && argv[1] === '--help';
    if (help) { io.stdout(`${HELP}\n`); return 0; }
    const options = parse(argv);
    const terms = checkReceipt(readInput(options.input), options);
    const out = { schemaVersion: 1, tool: 'tracker-receipt', mode: 'check', now: new Date(options.now).toISOString(),
      maxAgeSeconds: options.maxAgeSeconds, terms, grantsAuthority: false };
    io.stdout(options.json ? `${JSON.stringify(out)}\n`
      : `${terms.map(t => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\ngrantsAuthority false\n`);
    return terms.every(t => t.state === 'pass' || t.state === 'n/a') ? 0 : 2;
  } catch (error) {
    io.stderr(`tracker-receipt error: ${error instanceof Usage ? error.message : 'could not read input'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
