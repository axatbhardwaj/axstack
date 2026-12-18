// Read-only check of a tracker read receipt before an agent asks a tracker question.
import { readFileSync } from 'node:fs';

export const TERMS = ['system', 'account', 'item', 'fresh', 'complete'];
export const DEFAULT_MAX_AGE_SECONDS = 900;
const MAX_INPUT_BYTES = 1024 * 1024;
const SCOPES = ['work', 'personal'];
// Work tracking lives in Linear or Notion through Executor; personal tracking lives in GitHub through gh.
const ALLOWED = { work: [['linear', 'executor'], ['notion', 'executor']], personal: [['github', 'gh']] };
const HOSTS = { linear: /^linear\.app$/, notion: /^(?:www\.)?notion\.so$|\.notion\.site$/, github: /^github\.com$/ };

export const HELP = `Usage:
  bun --no-env-file scripts/tracker-receipt.js check --input FILE [--now ISO] [--max-age-seconds N]
      [--account work=ACCOUNT] [--account personal=ACCOUNT] [--json]

check reads one JSON receipt from --input (- for stdin, at most 1 MiB) and checks it before a tracker
question reaches a parent. It reads only that file or stdin, writes nothing and uses no network.
  --input            receipt file path, or - for stdin (required)
  --now              zoned ISO time to judge freshness against (default: the current time)
  --max-age-seconds  positive integer read age limit (default ${DEFAULT_MAX_AGE_SECONDS})
  --account          scope=account, repeatable once per scope (work or personal); the receipt account must
                     equal the declared account for the receipt scope (trimmed, case-insensitive)
  --json             print {schemaVersion:1, tool, mode, now, maxAgeSeconds, terms, grantsAuthority:false}
                     instead of text lines "<term> <state> <evidence JSON>"

Receipt schema:
  {system: linear|notion|github, via: executor|gh, account, scope: work|personal,
   item: {id, url, updatedAt}, readAt, complete: boolean, links: [url]}

Terms, in this order: ${TERMS.join(', ')} ({term, state, evidence}; state pass|fail|unknown|n/a).
  system    work needs linear or notion via executor; personal needs github via gh. Anything else fails.
  account   non-blank, and equal to the declared --account for the receipt scope when one is given.
            A scope with no declaration while another scope is declared is unknown.
  item      item.url is https on the system host (linear.app, notion.so or *.notion.site, github.com) and
            names item.id at the system's own path position (case-insensitive, a leading # ignored; an
            empty id fails): github /<owner>/<repo>/(issues|pull|discussions)/<id>, linear
            /<workspace>/issue/<id>, notion a path segment equal to the id or ending in "-<id>" (a UUID
            matches without dashes). A missing system is unknown.
  fresh     readAt is within --max-age-seconds of --now, not after --now, and not before item.updatedAt.
            Stale, future or pre-update reads fail. A missing or unparseable time is unknown.
  complete  complete is true and links holds at least one http(s) URL.
Missing fields are unknown and present wrong values fail.

Exit 0 only when every applicable term passes, 1 for invalid input or usage, 2 for any fail or unknown.
Output never grants authority: exit 0 only means the receipt shows a fresh complete read.`;

class Usage extends Error {}

const nonblank = value => typeof value === 'string' && value.trim().length > 0;
const missing = value => value === undefined || value === null;
const term = (name, state, evidence) => ({ term: name, state, evidence });

function parseTime(value) {
  if (!nonblank(value) || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function httpUrl(value, protocols = ['https:', 'http:']) {
  if (!nonblank(value)) return null;
  try {
    const url = new URL(value);
    return protocols.includes(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

function systemTerm({ system, via, scope }) {
  const evidence = { system, via, scope };
  if (missing(system) || missing(via) || missing(scope)) return term('system', 'unknown', evidence);
  const ok = (Object.hasOwn(ALLOWED, scope) ? ALLOWED[scope] : []).some(([s, v]) => s === system && v === via);
  return term('system', ok ? 'pass' : 'fail', evidence);
}

function accountTerm({ account, scope }, declared) {
  const expected = Object.hasOwn(declared, scope) ? declared[scope] : undefined;
  const evidence = { account, scope, declared: expected ?? null };
  if (missing(account)) return term('account', 'unknown', evidence);
  if (!nonblank(account)) return term('account', 'fail', evidence);
  if (expected === undefined) return term('account', Object.keys(declared).length ? 'unknown' : 'pass', evidence);
  return term('account', account.trim().toLowerCase() === expected ? 'pass' : 'fail', evidence);
}

function idForms(id) {
  const plain = id.trim().replace(/^#/, '').toLowerCase();
  const dashless = plain.replaceAll('-', '');
  if (!plain) return [];
  return /^[0-9a-f]{32}$/.test(dashless) ? [plain, dashless] : [plain];
}

// Each system names its item at a fixed path position, so a look-alike segment elsewhere cannot match.
function namesItem(system, segments, forms) {
  if (system === 'github') {
    return ['issues', 'pull', 'discussions'].includes(segments[2]) && forms.includes(segments[3]);
  }
  if (system === 'linear') return segments[1] === 'issue' && forms.includes(segments[2]);
  return segments.some(s => forms.some(f => s === f || s.endsWith(`-${f}`)));
}

function itemTerm({ system, item }) {
  const evidence = { id: item?.id, url: item?.url };
  if (!item || typeof item !== 'object' || missing(item.id) || missing(item.url) || missing(system)) {
    return term('item', 'unknown', evidence);
  }
  const id = typeof item.id === 'number' ? String(item.id) : item.id;
  const url = httpUrl(item.url, ['https:']);
  const host = Object.hasOwn(HOSTS, system) && url && HOSTS[system].test(url.hostname);
  if (!nonblank(id) || !host) return term('item', 'fail', evidence);
  const segments = url.pathname.split('/').filter(Boolean).map(s => {
    try { return decodeURIComponent(s).toLowerCase(); } catch { return s.toLowerCase(); }
  });
  const ok = namesItem(system, segments, idForms(id));
  return term('item', ok ? 'pass' : 'fail', evidence);
}

function freshTerm({ readAt, item }, now, maxAgeSeconds) {
  const updatedAt = item?.updatedAt;
  const evidence = { readAt, updatedAt, now: new Date(now).toISOString(), maxAgeSeconds };
  const read = parseTime(readAt);
  const updated = parseTime(updatedAt);
  if (read === null || updated === null) return term('fresh', 'unknown', evidence);
  const ok = read <= now && now - read <= maxAgeSeconds * 1000 && read >= updated;
  return term('fresh', ok ? 'pass' : 'fail', { ...evidence, ageSeconds: (now - read) / 1000 });
}

function completeTerm({ complete, links }) {
  const evidence = { complete, links: Array.isArray(links) ? links.length : links };
  if (missing(complete) || missing(links)) return term('complete', 'unknown', evidence);
  const ok = complete === true && Array.isArray(links) && links.some(link => httpUrl(link));
  return term('complete', ok ? 'pass' : 'fail', evidence);
}

export function checkReceipt(receipt, { now, maxAgeSeconds = DEFAULT_MAX_AGE_SECONDS, accounts = {} }) {
  return [
    systemTerm(receipt),
    accountTerm(receipt, accounts),
    itemTerm(receipt),
    freshTerm(receipt, now, maxAgeSeconds),
    completeTerm(receipt),
  ];
}

function parse(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'check') throw new Usage('pass the check mode; use --help');
  const options = { accounts: {}, json: false, maxAgeSeconds: DEFAULT_MAX_AGE_SECONDS, now: Date.now() };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--json') { options.json = true; continue; }
    const value = rest[++i];
    if (value === undefined) throw new Usage(`${flag} needs a value`);
    if (flag === '--input') options.input = value;
    else if (flag === '--now') {
      options.now = parseTime(value);
      if (options.now === null) throw new Usage('--now must be a zoned ISO time');
    } else if (flag === '--max-age-seconds') {
      if (!/^[1-9]\d*$/.test(value)) throw new Usage('--max-age-seconds must be a positive integer');
      options.maxAgeSeconds = Number(value);
    } else if (flag === '--account') {
      const at = value.indexOf('=');
      const scope = value.slice(0, at);
      const account = value.slice(at + 1).trim().toLowerCase();
      if (at < 0 || !SCOPES.includes(scope) || !account || scope in options.accounts) {
        throw new Usage('--account must be work=ACCOUNT or personal=ACCOUNT, once per scope');
      }
      options.accounts[scope] = account;
    } else throw new Usage(`unknown flag ${flag}`);
  }
  if (!options.input) throw new Usage('--input is required');
  return options;
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('input is larger than 1 MiB');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('input is not valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Usage('input must be one JSON object');
  return value;
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if (argv.includes('--help')) { io.stdout(`${HELP}\n`); return 0; }
    const options = parse(argv);
    const terms = checkReceipt(readInput(options.input), options);
    const out = { schemaVersion: 1, tool: 'tracker-receipt', mode: 'check', now: new Date(options.now).toISOString(),
      maxAgeSeconds: options.maxAgeSeconds, terms, grantsAuthority: false };
    io.stdout(options.json ? `${JSON.stringify(out)}\n`
      : `${terms.map(t => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\ngrantsAuthority false\n`);
    return terms.every(t => t.state === 'pass' || t.state === 'n/a') ? 0 : 2;
  } catch (error) {
    io.stderr(`tracker-receipt error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
