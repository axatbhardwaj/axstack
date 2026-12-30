// Adapted from Axstack 12.0.0, scripts/consent-ref.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Read-only check of a standing-consent reference against the owner's saved words. Evidence only.
import { readFileSync } from 'node:fs';

export const TERMS = ['source', 'author', 'quote', 'scope', 'expiry', 'revocation'];
export const ACTIONS = ['merge'];
// Helper-owned templates: a pass needs the whole owner message to equal one rebuilt from the fields.
export const TEMPLATES = [
  { id: 'standing', text: 'You may {action} {repo} into {target} without asking again.' },
  { id: 'direct', text: '{Action} {repo} into {target}.' },
];
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
const FLAGS = ['--input', '--json'];
// Owner-typed creationSource values seen in live t3_thread_read captures (desktop and phone).
export const OWNER_CREATION_SOURCES = ['web', 'mobile'];
const nonemptyString = value => typeof value === 'string' && value.length > 0;
// Every key a cited owner item may carry, taken from a live capture; any other key or value makes the source unknown.
export const SOURCE_ITEM_TABLE = {
  position: value => Number.isSafeInteger(value),
  visibility: value => value === 'local',
  sourceThreadId: (value, threadId) => value === threadId,
  itemId: nonemptyString,
  runId: nonemptyString,
  messageId: nonemptyString,
  createdBy: value => value === 'user',
  creationSource: value => OWNER_CREATION_SOURCES.includes(value),
  type: value => value === 'user_message',
  status: value => value === 'completed',
  title: value => value === null,
  text: value => typeof value === 'string',
  textTruncated: value => value === false,
  nextTextOffset: value => value === null,
  updatedAt: nonemptyString,
};
// T3 omits nextTextOffset when the text is whole, so it is the only key that may be absent.
const OPTIONAL_SOURCE_KEYS = ['nextTextOffset'];
// A later item is skipped only with positive proof that the owner did not write it.
const NON_OWNER = [
  item => ['agent', 'system'].includes(item.createdBy) && ['provider', 'mcp'].includes(item.creationSource),
  item => [undefined, null].includes(item.createdBy) && [undefined, null].includes(item.creationSource),
];
const REQUEST_TYPES = { threadId: 'string', environmentId: 'string', view: 'string', afterPosition: 'integer',
  beforePosition: 'integer', itemId: 'string', textOffset: 'integer', limit: 'integer', maxCharsPerItem: 'integer',
  runLimit: 'integer' };
// These arguments narrow a read to one item, a text suffix or an older window, so the read cannot prove coverage.
const FILTERS = ['itemId', 'textOffset', 'beforePosition'];
const REFERENCE_KEYS = ['action', 'repo', 'target', 'quote', 'source', 'expiresAt'];
const REPO = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/;
const RFC3339 = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(?:Z|([+-])(\d{2}):(\d{2}))$/;

export const HELP = `Usage:
  node runtime/brief/consent-ref.mjs check --input FILE [--json]
  node runtime/brief/consent-ref.mjs [check] --help   (help only alone or right after check)

check reads one JSON object from --input (- for stdin, at most 4 MiB) and checks a standing-consent
reference against a saved T3 thread read. It reads only that file or stdin, writes nothing and uses no
network. It never creates, stores or widens consent: fleet brief --grant stays the only grant path.
  --input  input file path, or - for stdin (required)
  --json   print {schemaVersion:1, tool, mode, now, terms, grantsAuthority:false}
           instead of text lines "<term> <state> <evidence JSON>"

Input schema (reference and request are closed; read is the unreshaped t3_thread_read output, extra
fields ignored):
  {reference: {action, repo, target, quote, source: {threadId, messageId}, expiresAt?},
   request: {threadId, view?, afterPosition?, beforePosition?, itemId?, textOffset?, limit?, maxCharsPerItem?,
             runLimit?, environmentId?},
   read: {thread: {threadId}, items: [{position, visibility, sourceThreadId, itemId, runId, messageId, createdBy,
          creationSource, type, status, title, text, textTruncated, nextTextOffset?, updatedAt}], hasMore}}
  request    the exact t3_thread_read arguments that produced read. A read's own fields cannot show that it
             was filtered (an itemId read reports hasMore false; a textOffset read returns a suffix with
             textTruncated false), so the caller states them and any filter makes the source unknown.
  action     one of ${ACTIONS.join(', ')}
  repo       owner/name (owner: letters, digits, -; name: letters, digits, ., _, -)
  target     a git refname in a safe subset: letters, digits, ., _, -, / only; no "..", "//", leading or
             trailing "/", trailing ".", component starting with "." or ending in ".lock"
  quote      the WHOLE source message text, character for character
  expiresAt  optional RFC 3339 time; it can only shorten the evidence lifetime
A reference that breaks this schema is invalid input (exit 1); error messages name the field, never its value.

One clock: the helper reads the system clock once, after the whole input is read and decoded, so that
consent expiring while input arrives fails. There is no clock flag: any time flag is an unknown argument (exit 1).

Times are RFC 3339: YYYY-MM-DDTHH:MM:SS[.fff] then Z or +HH:MM/-HH:MM, uppercase T and Z, years
1970-9999, real calendar days (leap years included), seconds 00-59, at most three fraction digits so
that every accepted time compares exactly at millisecond precision.

Supported templates (the owner message must equal one exactly, {Action} is the capitalised action):
${TEMPLATES.map(t => `  ${t.id.padEnd(9)} ${t.text}`).join('\n')}

Terms, in this order: ${TERMS.join(', ')} ({term, state, evidence}; state pass|fail|unknown|n/a).
  source      read.thread.threadId equals reference.source.threadId (else fail). Unknown unless all hold:
              request is present, names the same thread and uses no itemId, textOffset or beforePosition;
              afterPosition, when given, is before the source (without it the read is the newest window,
              which ends at the latest item); hasMore is false; every item has a unique integer position;
              exactly one item has the messageId; and that item fits the closed owner table below.
              Items are ordered by position; id and createdAt are not used.
  Owner table (from a live capture; any other key, a missing key or another value is unknown):
              visibility "local"; sourceThreadId equal to the cited thread; createdBy "user";
              type "user_message"; status "completed"; creationSource ${OWNER_CREATION_SOURCES.map(v => `"${v}"`).join(' or ')}
              (a "server" user item answers a dialog and is never a consent source); title null;
              textTruncated false; nextTextOffset absent or null; position an integer; itemId, runId,
              messageId and updatedAt non-empty strings; text a string.
  author      the source item has createdBy "user" and type "user_message"; otherwise unknown.
  quote       quote equals the source text exactly (no trim or normalisation), else fail.
  scope       the source text equals a supported template rebuilt from action, repo and target.
              Any other wording is unknown: no substring or word search ever decides a pass.
  expiry      absent is n/a; at or before the clock reading fails; later passes.
  revocation  an item after the source by position is skipped only on positive proof that the owner
              did not write it: createdBy "agent" or "system" with creationSource "provider" or "mcp",
              or createdBy and creationSource both absent or null (activity tool items). Any other later
              item, including a user item from "server", "web" or "mobile", makes the term unknown.
              Later owner words are never parsed.

Exit 0 only when every applicable term passes, 1 for invalid input or usage, 2 for any fail or unknown.
Output always carries grantsAuthority:false and never grants authority: exit 0 only means the reference
rebuilds the owner's whole saved message, which the caller cites as evidence.
Evidence holds positions, labels, counts and template ids only; no message text or reference value
(including messageId and expiresAt) is printed on stdout or stderr. Flags form a closed list: an unknown
or repeated flag is refused with a fixed message.`;

class Usage extends Error {}

const term = (name, state, evidence) => ({ term: name, state, evidence });
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonempty = value => typeof value === 'string' && value.length > 0;
const label = (value, known) => (known.includes(value) ? value : value === undefined ? 'missing' : 'other');

export function parseTime(value) {
  const m = typeof value === 'string' ? RFC3339.exec(value) : null;
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  if (y < 1970 || mo < 1 || mo > 12 || d < 1 || d > days[mo - 1] || h > 23 || mi > 59 || s > 59) return null;
  let offset = 0;
  if (m[8]) {
    const [oh, om] = [Number(m[9]), Number(m[10])];
    if (oh > 23 || om > 59) return null;
    offset = (m[8] === '+' ? 1 : -1) * (oh * 60 + om);
  }
  const ms = m[7] ? Number(m[7].slice(0, 3).padEnd(3, '0')) : 0;
  return Date.UTC(y, mo - 1, d, h, mi, s, ms) - offset * 60000;
}

export function validRefname(name) {
  return typeof name === 'string' && name.length <= 255 && /^[A-Za-z0-9._/-]+$/.test(name) &&
    !name.includes('..') && !name.includes('//') && !name.startsWith('/') && !name.endsWith('/') &&
    !name.endsWith('.') && name.split('/').every(part => !part.startsWith('.') && !part.endsWith('.lock'));
}

function validateReference(reference) {
  if (!isObject(reference)) throw new Usage('reference must be an object');
  if (Object.keys(reference).some(key => !REFERENCE_KEYS.includes(key))) throw new Usage('reference has an unexpected key');
  const { action, repo, target, quote, source, expiresAt } = reference;
  const bad = field => { throw new Usage(`reference.${field} is missing or invalid`); };
  if (!ACTIONS.includes(action)) bad('action');
  if (typeof repo !== 'string' || !REPO.test(repo) || ['.', '..'].includes(repo.split('/')[1])) bad('repo');
  if (!validRefname(target)) bad('target');
  if (typeof quote !== 'string') bad('quote');
  if (!isObject(source) || Object.keys(source).length !== 2 || !nonempty(source.threadId) || !nonempty(source.messageId)) {
    bad('source');
  }
  if (expiresAt !== undefined && parseTime(expiresAt) === null) bad('expiresAt');
  return reference;
}

function validateRequest(request) {
  if (request === undefined) return null;
  if (!isObject(request)) throw new Usage('request must be an object');
  if (Object.keys(request).some(key => !Object.hasOwn(REQUEST_TYPES, key))) throw new Usage('request has an unexpected key');
  for (const [key, type] of Object.entries(REQUEST_TYPES)) {
    const value = request[key];
    if (value === undefined) continue;
    const ok = type === 'integer' ? Number.isSafeInteger(value) : nonempty(value);
    if (!ok) throw new Usage(`request.${key} is invalid`);
  }
  if (!nonempty(request.threadId)) throw new Usage('request.threadId is missing or invalid');
  if (request.view !== undefined && !['messages', 'activity'].includes(request.view)) throw new Usage('request.view is invalid');
  return request;
}

function locate({ source }, read, request) {
  const savedThreadId = read.thread?.threadId;
  if (typeof savedThreadId !== 'string') return { source: term('source', 'unknown', { issue: 'read has no thread id' }) };
  if (savedThreadId !== source.threadId) return { source: term('source', 'fail', { issue: 'thread mismatch' }) };
  const unknown = issue => ({ source: term('source', 'unknown', { issue }) });
  if (!request) return unknown('no request arguments show the read was unfiltered');
  if (request.threadId !== source.threadId) return unknown('request names another thread');
  if (FILTERS.some(key => request[key] !== undefined)) return unknown('read was filtered by itemId, textOffset or beforePosition');
  if (read.hasMore !== false) return unknown('read may be incomplete: hasMore is not false');
  const items = read.items;
  if (!Array.isArray(items) || !items.every(i => isObject(i) && Number.isSafeInteger(i.position))) {
    return unknown('items lack integer positions');
  }
  if (new Set(items.map(i => i.position)).size !== items.length) return unknown('duplicate positions');
  const ordered = [...items].sort((a, b) => a.position - b.position);
  const matches = ordered.filter(i => i.messageId === source.messageId);
  if (matches.length !== 1) return unknown(`${matches.length} items carry the messageId`);
  const [message] = matches;
  if (request.afterPosition !== undefined && request.afterPosition >= message.position) return unknown('read starts after the source');
  const keys = Object.keys(message);
  const unexpectedKeys = keys.filter(key => !Object.hasOwn(SOURCE_ITEM_TABLE, key)).length;
  const mismatchedKeys = Object.entries(SOURCE_ITEM_TABLE).filter(([key, fits]) => (Object.hasOwn(message, key)
    ? !fits(message[key], source.threadId) : !OPTIONAL_SOURCE_KEYS.includes(key))).length;
  if (unexpectedKeys || mismatchedKeys) {
    return { source: term('source', 'unknown', { issue: 'source item does not fit the owner table', unexpectedKeys, mismatchedKeys }) };
  }
  return { source: term('source', 'pass', { position: message.position }), message, ordered };
}

function authorTerm(message) {
  if (!message) return term('author', 'unknown', { issue: 'no source message' });
  const evidence = { createdBy: label(message.createdBy, ['user', 'agent', 'system']),
    type: label(message.type, ['user_message', 'assistant_message']) };
  return term('author', message.createdBy === 'user' && message.type === 'user_message' ? 'pass' : 'unknown', evidence);
}

function quoteTerm(message, quote) {
  if (!message) return term('quote', 'unknown', { issue: 'no source message' });
  return term('quote', quote === message.text ? 'pass' : 'fail', { quoteLength: quote.length, textLength: message.text.length });
}

function fill(template, { action, repo, target }) {
  const parts = { '{action}': action, '{Action}': action[0].toUpperCase() + action.slice(1), '{repo}': repo, '{target}': target };
  return template.split(/(\{[A-Za-z]+\})/).map(part => parts[part] ?? part).join('');
}

function scopeTerm(message, reference) {
  if (!message) return term('scope', 'unknown', { issue: 'no source message' });
  const match = TEMPLATES.find(t => fill(t.text, reference) === message.text);
  return match ? term('scope', 'pass', { template: match.id })
    : term('scope', 'unknown', { template: null, issue: 'source text is not a supported template for these fields' });
}

function expiryTerm(expiresAt, now) {
  if (expiresAt === undefined) return term('expiry', 'n/a', { expiry: 'absent' });
  const future = parseTime(expiresAt) > now;
  return term('expiry', future ? 'pass' : 'fail', { expiry: future ? 'future' : 'past' });
}

function revocationTerm(found) {
  if (!found.message) return term('revocation', 'unknown', { issue: 'no source message' });
  const later = found.ordered.filter(i => i.position > found.message.position && !NON_OWNER.some(proof => proof(i)));
  return term('revocation', later.length ? 'unknown' : 'pass', { laterPossibleOwnerPositions: later.map(i => i.position) });
}

export function checkReference(input, { now }) {
  if (!isObject(input)) throw new Usage('input must be one JSON object');
  const reference = validateReference(input.reference);
  const request = validateRequest(input.request);
  if (!isObject(input.read)) throw new Usage('read must be the saved t3_thread_read object');
  const found = locate(reference, input.read, request);
  return [
    found.source,
    authorTerm(found.message),
    quoteTerm(found.message, reference.quote),
    scopeTerm(found.message, reference),
    expiryTerm(reference.expiresAt, now),
    revocationTerm(found),
  ];
}

function parse(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'check') throw new Usage('pass the check mode; use --help');
  const options = { json: false };
  const seen = new Set();
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    // Check the closed flag list before reading a value so that no unknown argument is echoed.
    if (!FLAGS.includes(flag)) throw new Usage('unknown argument; use --help');
    if (seen.has(flag)) throw new Usage(`${flag} given twice`);
    seen.add(flag);
    if (flag === '--json') { options.json = true; continue; }
    const value = rest[++i];
    if (value === undefined) throw new Usage(`${flag} needs a value`);
    options.input = value;
  }
  if (!options.input) throw new Usage('--input is required');
  return options;
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('input is larger than 4 MiB');
  try { return JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('input is not valid JSON'); }
}

// io.now replaces the system clock in tests; it is read exactly once, after the input decodes.
export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    const help = argv.length === 1 ? argv[0] === '--help' : argv.length === 2 && argv[0] === 'check' && argv[1] === '--help';
    if (help) { io.stdout(`${HELP}\n`); return 0; }
    const options = parse(argv);
    const input = readInput(options.input);
    const now = (io.now ?? Date.now)();
    const terms = checkReference(input, { now });
    const out = { schemaVersion: 1, tool: 'consent-ref', mode: 'check', now: new Date(now).toISOString(),
      terms, grantsAuthority: false };
    io.stdout(options.json ? `${JSON.stringify(out)}\n`
      : `${terms.map(t => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\ngrantsAuthority false\n`);
    return terms.every(t => t.state === 'pass' || t.state === 'n/a') ? 0 : 2;
  } catch (error) {
    io.stderr(`consent-ref error: ${error instanceof Usage ? error.message : 'could not read input'}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
