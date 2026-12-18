// Read-only status screen: emit one six-field screen object (JSON only) from a status line and its
// Wait v2 record, and tell whether its fingerprint (everything but VOLATILE_PATHS) changed.
import { readFileSync } from 'node:fs';
import { parseStatus } from './fleet.js';
import { validateWaitRecord } from './wait-record.js';

// Paths removed before hashing, each with its reason. Everything else in the parsed input is hashed.
const VOLATILE = [
  ['record.runId', 'a restarted run gets a new id for the same wait'],
  ['record.recordedAt', 'rewritten on every save of the record'],
  ['record.lastMeaningfulProgress.at', 'progress time moves while the evidence pointer stays hashed'],
  ['record.lifetime.expiresAt', 'renewing the same wait extends it'],
  ['record.wake.id', 'a schedule or task id rotates when the same wake is re-armed'],
  ['record.nextEligibleCheck', 'its time moves each tick; whether it is null or set stays hashed'],
  ['checkpointAt', 'enters only through the overdue boolean'],
  ['--now', 'enters only through the overdue boolean'],
];
export const VOLATILE_PATHS = Object.freeze(VOLATILE.map(([path]) => path));

const help = `Usage:
  bun skills/axstack/scripts/status-screen.js render --input FILE|- --now ISO [--json]
  bun skills/axstack/scripts/status-screen.js changed --input FILE|- --now ISO --previous FINGERPRINT|- [--json]

Output is JSON only, one object per run: {schemaVersion:1, tool, mode, terms, grantsAuthority:false,
  screen, overdue, fingerprint}, plus {previous, changed} for changed. Every character outside
  printable ASCII is written as \\uXXXX, so that the raw output is safe to print and parses back
  unchanged. Values are not judged for display. Rendering text for people belongs to the caller.
  Callers must escape every value before showing it to people (for example print it JSON-escaped),
  because a parsed value may hold control, bidi or line separator characters.
render emits screen, an object with exactly six fields: work, host, wait, owner, next, link.
changed also emits changed: true when the fingerprint differs from --previous, or when --previous
  is - (no earlier post).

Flags:
  --input FILE|-       JSON input file, or - for stdin
  --now ISO            current time, zoned ISO (for example 2026-12-18T12:00:00Z): a real calendar day,
                       hour 00-23, minute and second 00-59, Z or an offset up to +-23:59, and any
                       number of fractional digits (all kept); anything else is invalid input
  --previous HEX|-     changed only: the last posted fingerprint (64 lowercase hex), or - for none
  --json               accepted for the shared helper CLI shape; output is always JSON

Input (one JSON object; unknown keys, including "", are invalid input and all are named):
  statusLine    axstack-status/1 line, parsed with fleet.js parseStatus unchanged
  record        optional Wait v2 record (validated with wait-record.js validateWaitRecord)
  work          text naming the work
  host          text naming the host
  link          text linking to the run or thread
  Text is a string of 1 to 1024 UTF-16 code units with no lone surrogates (so it survives a UTF-8
  round trip). Nothing else about its characters is judged, because the output is escaped JSON.
  checkpointAt  optional zoned ISO, same rules as --now; overdue is true only when --now is strictly
                after it (equal instants in any offset or with trailing zeros are not overdue)

Screen fields:
  wait   state, hold, each PR as <url>@<sha12> <checks>, each wait URL, the record's waitKind
         (or closed <outcome>), and "overdue" when overdue
  owner  the hold's owner, else the valid record's owner.threadLink
  next   the status line's next, else the valid record's nextAction.action when next is -

Terms, in order (state pass|fail|unknown|n/a):
  status-line  fleet.js parseStatus accepts the line, else fail
  record       absent is n/a; a valid Wait v2 record passes; otherwise fail naming problem fields
  work, host   text, else fail
  wait         built from the status line; fail on a lone surrogate (unknown when the line is unparsed)
  owner, next  text from the sources above, else fail (unknown when the line is unparsed)
  link         text, else fail

Fingerprint (by exclusion): one stable object holds the full parseStatus result, the whole valid
  Wait v2 record (or null), work, host, link and the overdue boolean. The paths below are removed,
  then the domain "status-screen/1" and the canonical JSON (keys sorted at every level, arrays in
  order) are hashed with sha256. The screen is rendered from the same stripped object, so anything
  shown is fingerprinted. Unknown record keys are hashed too. A refused screen has fingerprint null
  and changed null.
Volatile paths (VOLATILE_PATHS) and why each is excluded:
${VOLATILE.map(([path, reason]) => `  ${path.padEnd(34)}${reason}`).join('\n')}

Freshness: no time window. Only overdue compares --now with checkpointAt; record times are not compared.
Side effects: none. Reads only --input (or stdin); writes stdout and stderr only; no network.
Exit codes: 0 when every term passes or is n/a, 1 for invalid input or usage, 2 for any fail or unknown.
Output never grants authority; grantsAuthority is always false.`;

const HEX = /^[0-9a-f]{64}$/;
const INPUT_KEYS = ['statusLine', 'record', 'work', 'host', 'link', 'checkpointAt'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Text: 1-1024 UTF-16 code units and no lone surrogates. Nothing else about the characters is judged,
// because every value leaves as escaped JSON and rendering belongs to the caller.
const text = (v) => typeof v === 'string' && v.length >= 1 && v.length <= 1024 && v.isWellFormed();
// JSON with every character outside printable ASCII as \uXXXX, so that output is safe to print.
const asciiJson = (value) =>
  JSON.stringify(value).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const INSTANT = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?(?:Z|([+-])(\d\d):(\d\d))$/;

// Zoned ISO to {seconds: whole UTC epoch seconds, fraction: every fractional digit}, or null. The
// calendar day must survive a setUTCFullYear round trip, so that 02-30 never rolls over to March.
function parseInstant(v) {
  const match = typeof v === 'string' ? INSTANT.exec(v) : null;
  if (!match) return null;
  const [, year, month, day, hour, minute, second = '0', fraction = '', sign, offsetHour = '0', offsetMinute = '0'] =
    match;
  const n = Number;
  if (n(hour) > 23 || n(minute) > 59 || n(second) > 59 || n(offsetHour) > 23 || n(offsetMinute) > 59) return null;
  const date = new Date(0);
  date.setUTCFullYear(n(year), n(month) - 1, n(day));
  if (date.getUTCFullYear() !== n(year) || date.getUTCMonth() !== n(month) - 1 || date.getUTCDate() !== n(day)) {
    return null;
  }
  const offset = (sign === '-' ? -1 : 1) * (n(offsetHour) * 3600 + n(offsetMinute) * 60);
  return { seconds: date.getTime() / 1000 + n(hour) * 3600 + n(minute) * 60 + n(second) - offset, fraction };
}

// Strictly later: whole seconds first, then fractional digits right-padded to one width.
function later(a, b) {
  if (a.seconds !== b.seconds) return a.seconds > b.seconds;
  const width = Math.max(a.fraction.length, b.fraction.length);
  return a.fraction.padEnd(width, '0') > b.fraction.padEnd(width, '0');
}
const term = (name, state, evidence) => ({ term: name, state, evidence });

function options(mode, args) {
  const required = mode === 'changed' ? ['input', 'now', 'previous'] : ['input', 'now'];
  const values = Object.create(null);
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    const key = flag.startsWith('--') ? flag.slice(2) : '';
    if (![...required, 'json'].includes(key)) throw Error(`unexpected ${flag}`);
    if (key in values) throw Error(`duplicate ${flag}`);
    if (key === 'json') {
      values.json = true;
      continue;
    }
    const value = args[++i];
    if (!text(value) || value.startsWith('--')) throw Error(`invalid ${flag}`);
    values[key] = value;
  }
  for (const key of required) if (!(key in values)) throw Error(`missing --${key}`);
  if (!parseInstant(values.now)) throw Error('invalid --now');
  if (mode === 'changed' && values.previous !== '-' && !HEX.test(values.previous)) throw Error('invalid --previous');
  return values;
}

function readInput(path) {
  let data;
  try {
    data = JSON.parse(readFileSync(path === '-' ? 0 : path, 'utf8'));
  } catch {
    throw Error('input is not readable JSON');
  }
  if (!isObj(data)) throw Error('input must be a JSON object');
  const extra = Object.keys(data).filter((key) => !INPUT_KEYS.includes(key));
  if (extra.length > 0) throw Error(`unknown input keys ${extra.map(asciiJson).join(', ')}`);
  if (data.checkpointAt !== undefined && !parseInstant(data.checkpointAt)) throw Error('invalid checkpointAt');
  return data;
}

function waitText(status, record, overdue) {
  const parts = [`state ${status.state}`];
  if (status.hold !== '-') parts.push(`hold ${status.hold}`);
  for (const pr of status.prs) parts.push(`pr ${pr.url}@${pr.sha.slice(0, 12)} ${pr.checks}`);
  for (const url of status.wait) parts.push(`wait ${url}`);
  if (record?.recordType === 'waiting-turn') parts.push(`kind ${record.waitKind}`);
  if (record?.recordType === 'closing') parts.push(`closed ${record.outcome}`);
  if (overdue) parts.push('overdue');
  return parts.join('; ');
}

// Removes VOLATILE_PATHS in place; nextEligibleCheck keeps only whether it is set.
function strip(stable) {
  for (const path of VOLATILE_PATHS) {
    const keys = path.split('.');
    const leaf = keys.pop();
    const parent = keys.reduce((value, key) => (isObj(value) ? value[key] : undefined), stable);
    if (!isObj(parent) || !Object.hasOwn(parent, leaf)) continue;
    if (path === 'record.nextEligibleCheck') parent[leaf] = parent[leaf] !== null;
    else delete parent[leaf];
  }
  return stable;
}

// Canonical JSON: object keys sorted at every level, arrays kept in order.
const canonical = (value) =>
  Array.isArray(value)
    ? `[${value.map(canonical).join(',')}]`
    : isObj(value)
      ? `{${Object.keys(value)
          .sort()
          .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
          .join(',')}}`
      : JSON.stringify(value);

const fieldTerm = (name, value, source) =>
  text(value) ? term(name, 'pass', source) : term(name, 'fail', 'missing, empty, over 1024 or lone surrogate');

// Pure: returns {terms, screen, overdue, fingerprint}; screen and fingerprint are null unless every
// term passes or is n/a. The screen and the fingerprint come from one stripped stable object.
export function evaluate(data, now) {
  const problems = data.record === undefined ? null : validateWaitRecord(data.record);
  const overdue = data.checkpointAt !== undefined && later(parseInstant(now), parseInstant(data.checkpointAt));
  const stable = strip({
    status: parseStatus(data.statusLine),
    record: problems?.length === 0 ? structuredClone(data.record) : null,
    work: data.work,
    host: data.host,
    link: data.link,
    overdue,
  });
  const { status, record } = stable;
  const holdOwner = status && status.hold !== '-' ? status.hold.slice(status.hold.indexOf(':') + 1) : null;
  const fields = {
    work: stable.work,
    host: stable.host,
    wait: status ? waitText(status, record, overdue) : null,
    owner: holdOwner ?? record?.owner.threadLink,
    next: status && status.next !== '-' ? status.next : record?.nextAction.action,
    link: stable.link,
  };
  const unparsed = (name) => term(name, 'unknown', 'status line unparsed');
  const terms = [
    status ? term('status-line', 'pass', 'parsed by fleet.js parseStatus') : term('status-line', 'fail', 'unparseable'),
    problems === null
      ? term('record', 'n/a', 'no record')
      : problems.length
        ? term('record', 'fail', `invalid: ${problems.join(', ')}`)
        : term('record', 'pass', 'valid Wait v2 record'),
    fieldTerm('work', fields.work, 'input'),
    fieldTerm('host', fields.host, 'input'),
    !status
      ? unparsed('wait')
      : fields.wait.isWellFormed()
        ? term('wait', 'pass', 'status line')
        : term('wait', 'fail', 'lone surrogate'),
    status ? fieldTerm('owner', fields.owner, holdOwner ? 'hold owner' : 'record owner') : unparsed('owner'),
    status ? fieldTerm('next', fields.next, status.next !== '-' ? 'status line' : 'record next action') : unparsed('next'),
    fieldTerm('link', fields.link, 'input'),
  ];
  const ok = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  if (!ok) return { terms, screen: null, overdue, fingerprint: null };
  const fingerprint = new Bun.CryptoHasher('sha256').update(`status-screen/1\n${canonical(stable)}`).digest('hex');
  return { terms, screen: fields, overdue, fingerprint };
}

function report(mode, opts) {
  const result = evaluate(readInput(opts.input), opts.now);
  const out = { schemaVersion: 1, tool: 'status-screen', mode, terms: result.terms, grantsAuthority: false };
  Object.assign(out, { screen: result.screen, overdue: result.overdue, fingerprint: result.fingerprint });
  if (mode === 'changed') {
    out.previous = opts.previous === '-' ? null : opts.previous;
    out.changed = result.fingerprint ? result.fingerprint !== out.previous : null;
  }
  console.log(asciiJson(out));
  return result.screen ? 0 : 2;
}

export function main(argv) {
  const [mode, ...args] = argv;
  try {
    const known = mode === 'render' || mode === 'changed';
    if ((mode === '--help' && !args.length) || (known && args.length === 1 && args[0] === '--help')) {
      console.log(help);
      return 0;
    }
    if (known) return report(mode, options(mode, args));
    throw Error('expected render or changed');
  } catch (error) {
    console.error(`status-screen: ${error.message}`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
