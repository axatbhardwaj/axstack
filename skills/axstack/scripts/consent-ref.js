// Read-only check of a standing-consent reference against the owner's saved words. Evidence only.
import { readFileSync } from 'node:fs';

export const TERMS = ['source', 'author', 'quote', 'scope', 'expiry', 'revocation'];
const MAX_INPUT_BYTES = 4 * 1024 * 1024;
// One-way list: a match can only make revocation unknown and never clears a hold.
const IGNORED_AUTHORS = ['agent', 'system'];
const REVOKE = /\b(?:revok\w*|stop\w*|no longer|no more|never|halt\w*|paus\w*|hold off|withdr[ae]w\w*|cancel\w*|don'?t|do not)\b/i;

export const HELP = `Usage:
  bun --no-env-file scripts/consent-ref.js check --input FILE [--now ISO] [--json]

check reads one JSON object from --input (- for stdin, at most 4 MiB) and checks a standing-consent
reference against a saved T3 thread read (t3_thread_read items). It reads only that file or stdin,
writes nothing and uses no network. It never creates, stores or widens consent: fleet brief --grant
stays the only grant path.
  --input  input file path, or - for stdin (required)
  --now    zoned ISO time to judge expiry against (default: the current time)
  --json   print {schemaVersion:1, tool, mode, now, terms, grantsAuthority:false}
           instead of text lines "<term> <state> <evidence JSON>"

Input schema:
  {reference: {action, repo, target, quote, expiresAt?, source: {threadId, messageId}},
   thread: {threadId, messages: [{id, createdBy, type, text, createdAt}]}}

Terms, in this order: ${TERMS.join(', ')} ({term, state, evidence}; state pass|fail|unknown|n/a).
  source      reference.source.threadId equals thread.threadId (else fail) and messageId is in the saved
              read (else unknown: the read may be partial). Missing source fields are unknown.
  author      the source message has createdBy "user" and, when type is present, type "user_message".
              T3 relays from agents (type user_message with createdBy "agent"), any other author and
              any other type fail. A missing author or message is unknown.
  quote       reference.quote appears verbatim (case-sensitive) in the source message text as a whole
              name run: it neither starts nor ends inside a longer token (see name boundaries below).
  scope       action (case-insensitive), repo and target (case-sensitive) each appear as whole names
              in the quote and in the source message text. Otherwise the reference is widened.
  Name boundaries: a name is never preceded by a letter, digit, _, -, /, @, : or dot, and never
  followed by a letter, digit, _, -, /, @, : or by a dot that continues the name (a dot then another
  name character, including a second dot). Only a sentence-final dot ends a name.
  expiry      expiresAt (zoned ISO) is after --now; absent is n/a; unparseable is unknown.
  revocation  a message that names a stem of an action word (merge also matches merging) together with
              a revoke, stop, no longer, no more, never, halt, pause, hold off, withdraw, cancel, don't
              or do not word (curly apostrophes count) makes the term unknown, so a negated or later
              withdrawn consent fails closed. Every message counts, the source included, except one placed
              before the source whose createdAt and the source's both parse and are strictly earlier,
              and except an explicit createdBy "agent" or "system". A missing or other createdBy counts
              as possibly the owner and is listed in evidence.unattributed. Without the source message
              or an action word it is unknown.
Missing fields are unknown and present wrong values fail.

Exit 0 only when every applicable term passes, 1 for invalid input or usage, 2 for any fail or unknown.
Output always carries grantsAuthority:false and never grants authority: exit 0 only means the reference
matches the owner's saved words, which the caller cites as evidence.`;

class Usage extends Error {}

const nonblank = value => typeof value === 'string' && value.trim().length > 0;
const missing = value => value === undefined || value === null;
const term = (name, state, evidence) => ({ term: name, state, evidence });
const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const NAME = 'A-Za-z0-9_/@:.-';
// A name ends only at a character that cannot continue it, so a longer name never matches a shorter one.
const wholeWord = (needle, haystack, flags = '') =>
  new RegExp(`(?<![${NAME}])${literal(needle.trim())}(?![A-Za-z0-9_/@:-])(?!\\.[${NAME}])`, flags).test(haystack);
const stems = action => action.split(/[^A-Za-z]+/).filter(w => w.length >= 3)
  .map(w => new RegExp(`(?<![A-Za-z0-9_])${w.length > 4 ? w.replace(/e$/i, '') : w}`, 'i'));

function parseTime(value) {
  if (!nonblank(value) || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function locate(reference, thread) {
  const { threadId, messageId } = reference?.source ?? {};
  const evidence = { threadId, messageId, savedThreadId: thread?.threadId };
  const list = Array.isArray(thread?.messages) ? thread.messages : null;
  if (!nonblank(threadId) || !nonblank(messageId) || !nonblank(thread?.threadId) || !list) {
    return { source: term('source', 'unknown', evidence) };
  }
  if (threadId !== thread.threadId) return { source: term('source', 'fail', evidence) };
  const index = list.findIndex(m => m?.id === messageId);
  if (index < 0) return { source: term('source', 'unknown', { ...evidence, issue: 'message not in saved read' }) };
  return { source: term('source', 'pass', evidence), message: list[index], index, list };
}

function authorTerm(message) {
  if (!message) return term('author', 'unknown', { issue: 'no source message' });
  const evidence = { createdBy: message.createdBy, type: message.type };
  if (missing(message.createdBy)) return term('author', 'unknown', evidence);
  const typed = missing(message.type) || message.type === 'user_message';
  return term('author', message.createdBy === 'user' && typed ? 'pass' : 'fail', evidence);
}

function quoteTerm(message, quote) {
  if (!message || typeof message.text !== 'string' || missing(quote)) return term('quote', 'unknown', { quote });
  return term('quote', nonblank(quote) && wholeWord(quote, message.text) ? 'pass' : 'fail', { quote });
}

function scopeTerm({ action, repo, target, quote }, message) {
  const evidence = { action, repo, target };
  const fields = [action, repo, target];
  if (fields.some(missing) || missing(quote)) return term('scope', 'unknown', evidence);
  const named = text => wholeWord(action, text, 'i') && wholeWord(repo, text) && wholeWord(target, text);
  const text = typeof message?.text === 'string' ? message.text : null;
  const ok = nonblank(quote) && fields.every(f => nonblank(f)) && named(quote) && (text === null || named(text));
  return term('scope', ok ? 'pass' : 'fail', ok ? evidence : { ...evidence, issue: 'widened beyond the quoted words' });
}

function expiryTerm(expiresAt, now) {
  if (missing(expiresAt)) return term('expiry', 'n/a', { expiresAt: null });
  const at = parseTime(expiresAt);
  const evidence = { expiresAt, now: new Date(now).toISOString() };
  if (at === null) return term('expiry', 'unknown', evidence);
  return term('expiry', at > now ? 'pass' : 'fail', evidence);
}

function revocationTerm(found, action) {
  const words = nonblank(action) ? stems(action) : [];
  if (!found.message || !words.length) return term('revocation', 'unknown', { issue: 'no source message or action word' });
  const since = parseTime(found.message.createdAt);
  // Only a provably earlier message is excluded, so an ambiguous order fails closed.
  const earlier = (m, i) => {
    const at = parseTime(m?.createdAt);
    return i < found.index && since !== null && at !== null && at < since;
  };
  const revokes = text => {
    const plain = text.replace(/[\u2018\u2019\u02BC]/g, "'");
    return REVOKE.test(plain) && words.some(word => word.test(plain));
  };
  const hits = found.list.filter((m, i) => !earlier(m, i) && !IGNORED_AUTHORS.includes(m?.createdBy)
    && typeof m?.text === 'string' && revokes(m.text));
  const evidence = { revokedBy: hits.map(m => m.id), unattributed: hits.filter(m => m.createdBy !== 'user').map(m => m.id) };
  return term('revocation', hits.length ? 'unknown' : 'pass', evidence);
}

export function checkReference(input, { now }) {
  const reference = input.reference && typeof input.reference === 'object' ? input.reference : {};
  const found = locate(reference, input.thread);
  return [
    found.source,
    authorTerm(found.message),
    quoteTerm(found.message, reference.quote),
    scopeTerm(reference, found.message),
    expiryTerm(reference.expiresAt, now),
    revocationTerm(found, reference.action),
  ];
}

function parse(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'check') throw new Usage('pass the check mode; use --help');
  const options = { json: false, now: Date.now() };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (flag === '--json') { options.json = true; continue; }
    const value = rest[++i];
    if (value === undefined) throw new Usage(`${flag} needs a value`);
    if (flag === '--input') options.input = value;
    else if (flag === '--now') {
      options.now = parseTime(value);
      if (options.now === null) throw new Usage('--now must be a zoned ISO time');
    } else throw new Usage(`unknown flag ${flag}`);
  }
  if (!options.input) throw new Usage('--input is required');
  return options;
}

function readInput(path) {
  const bytes = readFileSync(path === '-' ? 0 : path);
  if (bytes.length > MAX_INPUT_BYTES) throw new Usage('input is larger than 4 MiB');
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { throw new Usage('input is not valid JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Usage('input must be one JSON object');
  return value;
}

export function main(argv, io = { stdout: (t) => process.stdout.write(t), stderr: (t) => process.stderr.write(t) }) {
  try {
    if (argv.includes('--help')) { io.stdout(`${HELP}\n`); return 0; }
    const options = parse(argv);
    const terms = checkReference(readInput(options.input), options);
    const out = { schemaVersion: 1, tool: 'consent-ref', mode: 'check', now: new Date(options.now).toISOString(),
      terms, grantsAuthority: false };
    io.stdout(options.json ? `${JSON.stringify(out)}\n`
      : `${terms.map(t => `${t.term} ${t.state} ${JSON.stringify(t.evidence)}`).join('\n')}\ngrantsAuthority false\n`);
    return terms.every(t => t.state === 'pass' || t.state === 'n/a') ? 0 : 2;
  } catch (error) {
    io.stderr(`consent-ref error: ${error.message}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
