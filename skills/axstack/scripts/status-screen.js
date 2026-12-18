// Read-only status screen: render one six-field screen from a status line and its Wait v2 record,
// and tell whether its timestamp-free fingerprint changed.
import { readFileSync } from 'node:fs';
import { parseStatus } from './fleet.js';
import { validateWaitRecord } from './wait-record.js';

const help = `Usage:
  bun skills/axstack/scripts/status-screen.js render --input FILE|- --now ISO [--json]
  bun skills/axstack/scripts/status-screen.js changed --input FILE|- --now ISO --previous FINGERPRINT|- [--json]

render prints one screen with exactly six labelled lines: work, host, wait, owner, next, link.
changed prints "changed true|false" and "fingerprint <hex>": true when the fingerprint differs from
  --previous, or when --previous is - (no earlier post).

Flags:
  --input FILE|-       JSON input file, or - for stdin
  --now ISO            current time, zoned ISO (for example 2026-12-18T12:00:00Z): a real calendar day,
                       hour 00-23, minute and second 00-59, Z or an offset up to +-23:59, and any
                       number of fractional digits (all kept); anything else is invalid input
  --previous HEX|-     changed only: the last posted fingerprint (64 lowercase hex), or - for none
  --json               print {schemaVersion:1, tool, mode, terms, grantsAuthority:false, screen, overdue,
                       fingerprint} plus {previous, changed} for changed

Input (one JSON object; unknown keys, including "", are invalid input and all are named):
  statusLine    axstack-status/1 line, parsed with fleet.js parseStatus unchanged
  record        optional Wait v2 record (validated with wait-record.js validateWaitRecord)
  work          single-line text naming the work
  host          single-line host name
  link          single-line link to the run or thread
  Single-line text has no control characters and no U+2028 or U+2029.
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
  work, host   present single-line text, else fail
  wait         pass when the status line parsed, else unknown
  owner, next  present single-line text from the sources above, else fail (unknown when the line is unparsed)
  link         present single-line text, else fail

Fingerprint: sha256 of canonical JSON of the six screen fields, the parsed status (spec id and
  revision, state, every PR url, full head SHA and checks, wait URLs, hold, next) and the overdue
  boolean. No timestamp enters it: recordedAt, progress times, --now and checkpointAt only matter
  through overdue, so the first overdue tick changes it once and a restart with the same content does
  not. A refused screen has fingerprint null and changed null.

Freshness: no time window. Only overdue compares --now with checkpointAt; record times are not compared.
Side effects: none. Reads only --input (or stdin); writes stdout and stderr only; no network.
Exit codes: 0 when every term passes or is n/a, 1 for invalid input or usage, 2 for any fail or unknown.
Output never grants authority; grantsAuthority is always false.`;

const HEX = /^[0-9a-f]{64}$/;
const INPUT_KEYS = ['statusLine', 'record', 'work', 'host', 'link', 'checkpointAt'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// Single-line text: no control characters (\p{Cc} covers CR, LF, ESC, VT and NUL) and no line or
// paragraph separators, so that no field can forge or hide another screen line.
const line = (v) => typeof v === 'string' && v.trim().length > 0 && !/[\p{Cc}\u2028\u2029]/u.test(v);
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
    if (!line(value) || value.startsWith('--')) throw Error(`invalid ${flag}`);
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
  if (extra.length > 0) throw Error(`unknown input keys ${extra.map((key) => JSON.stringify(key)).join(', ')}`);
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

const fieldTerm = (name, value, source) =>
  line(value) ? term(name, 'pass', source) : term(name, 'fail', 'missing, empty, multi-line or control characters');

// Pure: returns {terms, screen, overdue, fingerprint}; screen and fingerprint are null unless every
// term passes or is n/a.
export function evaluate(data, now) {
  const status = parseStatus(data.statusLine);
  const problems = data.record === undefined ? null : validateWaitRecord(data.record);
  const record = problems?.length === 0 ? data.record : null;
  const overdue = data.checkpointAt !== undefined && later(parseInstant(now), parseInstant(data.checkpointAt));
  const holdOwner = status && status.hold !== '-' ? status.hold.slice(status.hold.indexOf(':') + 1) : null;
  const fields = {
    work: data.work,
    host: data.host,
    wait: status ? waitText(status, record, overdue) : null,
    owner: holdOwner ?? record?.owner.threadLink,
    next: status && status.next !== '-' ? status.next : record?.nextAction.action,
    link: data.link,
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
    status ? term('wait', 'pass', 'status line') : unparsed('wait'),
    status ? fieldTerm('owner', fields.owner, holdOwner ? 'hold owner' : 'record owner') : unparsed('owner'),
    status ? fieldTerm('next', fields.next, status.next !== '-' ? 'status line' : 'record next action') : unparsed('next'),
    fieldTerm('link', fields.link, 'input'),
  ];
  const ok = terms.every((t) => t.state === 'pass' || t.state === 'n/a');
  if (!ok) return { terms, screen: null, overdue, fingerprint: null };
  const { id, rev, state, prs, wait, hold, next } = status;
  const canonical = JSON.stringify({ screen: fields, status: { id, rev, state, prs, wait, hold, next }, overdue });
  const fingerprint = new Bun.CryptoHasher('sha256').update(`status-screen/1\n${canonical}`).digest('hex');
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
  if (opts.json) console.log(JSON.stringify(out));
  else if (result.screen && mode === 'changed') console.log(`changed ${out.changed}\nfingerprint ${out.fingerprint}`);
  else if (result.screen) for (const [key, value] of Object.entries(result.screen)) console.log(`${key}: ${value}`);
  else for (const t of result.terms) if (t.state !== 'pass' && t.state !== 'n/a') console.log(`${t.term} ${t.state}: ${t.evidence}`);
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
