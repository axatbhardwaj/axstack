#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-spend.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// node runtime/allocation/quota.mjs spend: price-weighted T3 turn spend by work type, lab and host from export documents.
import * as fs from 'node:fs';
import { decodeUtf8 } from './lib/strict-input.mjs';

export const FORMAT = 'axstack-spend-export/1';
const RECENT = 'axstack-spend-export/2';
const TOOL = 'axstack-quota-spend';
const FALLBACK = 'Building';
const STALE_MS = 24 * 3600e3;
const SKEW_MS = 5 * 60e3;
const DAYS_MAX = 3650;
const TERMS = ['inputs', 'complete', 'fresh'];

// Generic phrases only, so that no private name or work identifier ships in the default list.
export const DEFAULT_CATEGORIES = Object.freeze([
  ['Status', String.raw`\bstatus\b|\bVOA\b|monitor|cleanup|log sync|decision log|digest|signals|unblocker|rebalance|auto-merger|watch|backstop|load probe|dashboard`],
  ['Follow-up', String.raw`\bdriver\b|orchestrat|follow.?up|^route models|^release|^engineering`],
  ['Reviews', String.raw`\breview\b|review manager|reviewer|review round|first review|^review|diligence|judge|sweeper|verif`],
  ['Planning', String.raw`council|proposal|\bspec\b|\bplan|design|routing`],
  [FALLBACK, String.raw`author|worker|implement|repair|rebase|\bfix|build|wiring|pin\b|retire|integrat|merge main|state backup|capability contract|PR #|final |pipeline|unblock|prepare|migrat`],
  ['Research', String.raw`research|scout|audit|trends|investigat|analy`],
]);

const completion = 'Claude and Google report usage only when the turn ends. The exporter reads no Claude log.';

export const help = `Usage:
  node runtime/allocation/quota.mjs spend report --input FILE [--input FILE ...] [--exclude REGEX]
    [--categories FILE] [--expected-host NAME ...] [--json]

Recent usage: one ${RECENT} file per host from spend-export.mjs.
  Repeat --expected-host NAME to detect missing hosts. Supply equal window
  lengths (1–23 hours, default 3). Snapshots may differ by at most 5 minutes
  and be at most 15 minutes old or 5 minutes ahead. Thread labels refer to
  the first included row in that host's private file, counting from 1.
  Only running threads with a confirmed sign in the last 15 minutes count
  as active. Older signs within the window and missing signs leave activity
  unknown. Signs before the window are omitted. Rank by input plus output
  tokens. Percentages show each share of measured price-weighted usage.
  Large totals use decimal strings to preserve precision.
  Live Codex usage is at least the sum of the answer records available
  since Codex 0.153.0. The final T3 total replaces it and can be lower
  because it excludes completed remote compaction.
  ${completion}
  A missing request count prevents a per-request
  average even when every token is accounted for. IDs stay in the private file.
  Exit 0 if all sources were read, even when some measurements are unknown.
  Exit 2 for missing, stale, malformed, repeated or unreadable sources.
  Exit 1 for invalid arguments, mixed formats or incompatible window lengths.
  Title options apply only to the old format.

Legacy input: one ${FORMAT} JSON document per host, made outside this helper:
  {format:"${FORMAT}", host, days, exportedAt,
   rows:[{title, model, inp, cached, created, outp, tid}]}
  Each row is one completed provider turn: thread title, first model, input,
  cached input, cache-creation and output tokens, and thread id.
report  Merges export files, one per host, and prints price-weighted shares.
        --input FILE       repeatable export file, one per distinct host
        --exclude REGEX    case-insensitive; drops rows whose title matches and
                           reports only the dropped turn count and share
        --categories FILE  JSON array of [name, regex] pairs; first
                           case-insensitive title match wins; default is a
                           generic list (${DEFAULT_CATEGORIES.map(([n]) => n).join(', ')})
        --json             one JSON object instead of text
        Weights: uncached input x1, cache writes x1.25, cache reads x0.1,
        output x5; uncached input = input - cached - created, floored at 0.
        Lab from the model prefix: claude, gpt, gemini-4-neon or
        gemini-4-hydrogen. Google also includes exact gemini-helium
        with an optional -low, -medium, -high or -xhigh suffix.
        Anything else is Other.
        A title that matches no category is ${FALLBACK}.
        Shares are exact: weights sum as integer twentieths of a token (20
        uncached, 25 cache write, 2 cache read, 100 output), so that no share
        depends on row order or on how rows split across inputs. Each share
        is percent of the kept total at one decimal, rounded half to even
        once; the dropped share is percent of kept plus dropped. Rank ties
        break by name. At an exact tie the float baseline script can print
        the neighbouring tenth (6.3 where the exact 6.25 prints 6.2).
        Output holds work, labs, hosts, a Work x lab matrix (percent of
        total), turns, weighted total and the dropped summary. Titles are
        never printed.
        Input schema: format, host (non-empty string), days (integer 1-3650),
        exportedAt (UTC YYYY-MM-DDTHH:mm:ss.sssZ exactly as toISOString
        writes it) and rows of {title, model, tid: string or null; inp,
        cached, created, outp: non-negative safe integers}.
        Terms in order: inputs (each file readable with a valid header and a
        distinct host), complete (every row matches the row schema), fresh
        (exportedAt within 24 hours and at most 5 minutes ahead). A term an
        input could not be assessed for (unreadable file, invalid rows or
        exportedAt) reads unknown, as not assessed; any failure found stays
        fail. Evidence names field paths only, never values.
Exit: 0 every term passes, 1 invalid input or usage, 2 an unreadable,
partial or stale input (terms still printed). Usage errors are fixed
messages that never echo an argument, so that a mistyped private pattern
stays off the terminal.
Side effects: Writes nothing. Reads only the named input and category
files. No database, no network calls, no SSH. Output never grants authority
(grantsAuthority: false).`;

const FLAGS = ['--input', '--exclude', '--categories', '--json', '--expected-host'];

// Messages name only known flags, so that no argument text reaches stderr.
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'report') throw Error('unknown mode; see --help');
  const f = { mode, '--input': [], '--expected-host': [] };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (!FLAGS.includes(flag)) throw Error('unknown argument; see --help');
    if (flag === '--json') {
      if (f[flag]) throw Error('duplicate --json');
      f[flag] = true;
      continue;
    }
    const v = rest[++i];
    if (v === undefined || v === '' || v.startsWith('--')) throw Error(`missing value for ${flag}`);
    if (flag === '--input' || flag === '--expected-host') f[flag].push(v);
    else if (Object.hasOwn(f, flag)) throw Error(`duplicate ${flag}`);
    else f[flag] = v;
  }
  if (f['--input'].length === 0) throw Error('report needs --input');
  if (!f['--expected-host'].every(validHost)) throw Error('invalid --expected-host');
  f.exclude = f['--exclude'] === undefined ? null : regex(f['--exclude'], '--exclude');
  f.categories = f['--categories'] === undefined ? DEFAULT_CATEGORIES : readCategories(f['--categories']);
  return f;
}

function regex(source, label) {
  try { return new RegExp(source, 'i'); } catch { throw Error(`invalid regex in ${label}`); }
}

function readCategories(path) {
  let list;
  try { list = JSON.parse(fs.readFileSync(path, 'utf8')); } catch { throw Error('unreadable --categories'); }
  const ok = Array.isArray(list) && list.length > 0
    && list.every((c) => Array.isArray(c) && c.length === 2 && c.every((s) => typeof s === 'string' && s !== ''));
  if (!ok) throw Error('--categories must hold [name, regex] pairs');
  for (const [, rx] of list) regex(rx, '--categories');
  return list;
}

// Weights in twentieths of a token, so that every price is an integer and sums are exact in any order.
export function units(r) {
  const uncached = BigInt(r.inp) - BigInt(r.cached) - BigInt(r.created);
  return 20n * (uncached > 0n ? uncached : 0n) + 25n * BigInt(r.created) + 2n * BigInt(r.cached) + 100n * BigInt(r.outp);
}
// Only the pinned Google families count, so that a retired Google ID never reads as live lab spend.
const LEGACY_GOOGLE = /^(gemini-4-neon|gemini-4-hydrogen)\b/;
const HELIUM = /^gemini-helium(?:-(?:low|medium|high|xhigh))?$/;
export function labOf(model) {
  const m = model ?? '';
  if (m.startsWith('claude')) return 'Claude';
  if (m.startsWith('gpt')) return 'OpenAI';
  return LEGACY_GOOGLE.test(m) || HELIUM.test(m) ? 'Google' : 'Other';
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
// Valid only in the exact form toISOString writes, so that no lenient parse admits or echoes appended text.
export function isWriterTime(v) {
  if (typeof v !== 'string' || !ISO.test(v)) return false;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && new Date(ms).toISOString() === v;
}

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const text0 = (v) => v === null || typeof v === 'string';
const count = (v) => Number.isSafeInteger(v) && v >= 0;
/** @type {[string, (v: any) => boolean][]} */
const ROW = [['title', text0], ['model', text0], ['inp', count], ['cached', count], ['created', count], ['outp', count],
  ['tid', text0]];
/** @type {[string, (v: any) => boolean][]} */
const HEADER = [['format', (v) => v === FORMAT], ['host', (v) => typeof v === 'string' && v !== ''],
  ['days', (v) => Number.isInteger(v) && v >= 1 && v <= DAYS_MAX],
  ['exportedAt', isWriterTime], ['rows', Array.isArray]];

// The first bad field per row, so that evidence names paths and never echoes a value.
function rowProblems(rows) {
  const paths = [];
  rows.forEach((r, i) => {
    const field = isObject(r) ? ROW.find(([k, ok]) => !ok(r[k]))?.[0] : '';
    if (field !== undefined) paths.push(field ? `rows[${i}].${field}` : `rows[${i}]`);
  });
  return paths.length > 3 ? [...paths.slice(0, 3), `+${paths.length - 3} more`] : paths;
}

// One checker for every input document, so that each rule has a single implementation and path-only evidence.
export function documentProblems(doc) {
  if (!isObject(doc)) return { header: ['(root)'], rows: [] };
  return { header: HEADER.filter(([k, ok]) => !ok(doc[k])).map(([k]) => k),
    rows: Array.isArray(doc.rows) ? rowProblems(doc.rows) : [] };
}

function readDocument(path) {
  try {
    const bytes = fs.readFileSync(path);
    const decoded = decodeUtf8(bytes);
    if (decoded !== null) return JSON.parse(decoded);
    // Keep the original decoder only for old files.
    const legacy = JSON.parse(bytes.toString('utf8'));
    return legacy?.format === FORMAT ? legacy : undefined;
  } catch { return undefined; }
}

export function loadInputs(paths, now) {
  return legacyInputs(paths.map(readDocument), now);
}

function legacyInputs(paths, now) {
  const docs = [];
  const found = { inputs: [], complete: [], fresh: [] };
  const skipped = { inputs: [], complete: [], fresh: [] };
  const hosts = new Set();
  paths.forEach((doc, i) => {
    const at = `input ${i + 1}`;
    if (doc === undefined) { found.inputs.push(`${at}: unreadable`); skipped.complete.push(at); skipped.fresh.push(at); return; }
    const { header, rows } = documentProblems(doc);
    const repeated = !header.length && hosts.has(doc.host);
    if (header.length) found.inputs.push(`${at}: ${header.join(', ')}`);
    else if (repeated) found.inputs.push(`${at}: host repeated`);
    else hosts.add(doc.host);
    // Each term is judged on what this input can show, so that an early failure never reads as pass elsewhere.
    if (rows.length) found.complete.push(`${at}: ${rows.join(', ')}`);
    else if (!Array.isArray(doc?.rows)) skipped.complete.push(at);
    if (isObject(doc) && isWriterTime(doc.exportedAt)) {
      const ms = Date.parse(doc.exportedAt);
      if (now - ms > STALE_MS || ms - now > SKEW_MS) found.fresh.push(`${at}: exportedAt stale`);
    } else skipped.fresh.push(at);
    if (!header.length && !repeated) docs.push(doc);
  });
  const terms = TERMS.map((term) => ({ term,
    state: found[term].length ? 'fail' : skipped[term].length ? 'unknown' : 'pass',
    evidence: [...found[term], ...skipped[term].map((at) => `${at}: not assessed`)].join('; ') || `${paths.length} inputs` }));
  return { docs, terms };
}

// One rounding step on exact integers, so that a share never depends on summation order.
export function share(part, total) {
  if (total === 0n) return 0;
  const q = (1000n * part) / total;
  const twice = 2n * ((1000n * part) % total);
  return Number(twice > total || (twice === total && q % 2n === 1n) ? q + 1n : q) / 10;
}
const add = (m, k, v) => m.set(k, (m.get(k) ?? 0n) + v);
// BigInt leaves here as numbers, so that JSON.stringify never meets a BigInt.
const shown = (u) => Number(u) / 20;
const byUnits = ([a, x], [b, y]) => (x === y ? (a < b ? -1 : a > b ? 1 : 0) : x > y ? -1 : 1);
const ranked = (m, total) => [...m].sort(byUnits).map(([name, u]) => ({ name, weighted: shown(u), share: share(u, total) }));

// Integer unit sums by work, lab, host and cell, so that callers can check conservation exactly.
export function tally(docs, { exclude = null, categories = DEFAULT_CATEGORIES } = {}) {
  /** @type {[string, RegExp][]} */
  const cats = categories.map(([name, rx]) => [name, regex(rx, '--categories')]);
  const kind = (title) => cats.find(([, rx]) => rx.test(title))?.[0] ?? FALLBACK;
  const t = { total: 0n, dropped: 0n, turns: 0, droppedTurns: 0, work: new Map(), labs: new Map(), hosts: new Map(), cells: new Map() };
  for (const doc of docs) {
    for (const r of doc.rows) {
      const title = r.title ?? '';
      const u = units(r);
      if (exclude?.test(title)) { t.dropped += u; t.droppedTurns++; continue; }
      const k = kind(title); const lab = labOf(r.model);
      t.total += u; t.turns++;
      add(t.work, k, u); add(t.labs, lab, u); add(t.hosts, doc.host, u);
      if (!t.cells.has(k)) t.cells.set(k, new Map());
      add(t.cells.get(k), lab, u);
    }
  }
  return t;
}

export function report(docs, options = {}) {
  const t = tally(docs, options);
  const matrix = Object.fromEntries([...t.cells].map(([k, m]) => [k, Object.fromEntries([...m].map(([l, u]) => [l, share(u, t.total)]))]));
  return { turns: t.turns, weighted: shown(t.total), work: ranked(t.work, t.total), labs: ranked(t.labs, t.total),
    hosts: ranked(t.hosts, t.total), matrix,
    dropped: { turns: t.droppedTurns, weighted: shown(t.dropped), share: share(t.dropped, t.total + t.dropped) } };
}

const matches = (rx, s) => typeof s === 'string' && rx.test(s);
const validHost = (s) => matches(/^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/, s);
const validId = (s) => s === null || matches(/^[a-zA-Z0-9][a-zA-Z0-9_.:%-]{0,1023}$/, s);
const aboveHigh = new Set(['xhigh', 'extra_high', 'very_high', 'max', 'ultra', 'ultracode', 'ultrathink',
  'persistent', 'highest', 'extreme']);
const efforts = new Set([null, 'none', 'minimal', 'low', 'medium', 'high', 'adaptive', ...aboveHigh]);
const readFailures = ['missing-log', 'broken-log', 'file-limit', 'export-limit'];
const headerFields = ['format', 'host', 'hours', 'exportedAt', 'migration', 'issues', 'rows'];
const logWarnings = ['legacy-counter', 'compressed-log', 'unknown-log-name', 'no-reading'];
const issueKeys = [...readFailures, ...logWarnings, 'all-unread', 'no-claude-totals', 'invalid', 'subagents'];
const unknownReasons = [...readFailures, ...logWarnings, 'invalid', 'ambiguous', 'unavailable', 'partial', 'subagents',
  'unsplit', 'overlap', 'no-total', 'window-boundary',
  'not-measured', 'contradictory'];
const rowFields = ['tid', 'turnId', 'runId', 'model', 'effort', 'tier', 'startedAt', 'completedAt',
  'lastActivityAt', 'active', 'usage', 'requests', 'state', 'reason'];

const ms = 1000000n, minute = 60000n * ms;
function timestamp(value) {
  if (!matches(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/, value)) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || new Date(time).toISOString().slice(0, 19) !== value.slice(0, 19)) return null;
  return BigInt(time) * ms + BigInt(value.slice(23, -1).padEnd(6, '0'));
}

function validRecentRow(row) {
  if (!isObject(row) || !Object.keys(row).every((key) => rowFields.includes(key))) return false;
  const { tid, turnId, runId, model, effort, tier, active, usage, requests, state, reason } = row;
  if (!validId(tid ?? null) || !validId(turnId) || !validId(runId) || typeof active !== 'boolean'
    || ![row.startedAt, row.completedAt].every(v => v === null || timestamp(v) !== null)
    || !(model === null || matches(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/, model))
    || !efforts.has(effort)
    || !(tier === null || matches(/^[a-z][a-z0-9_-]{0,31}$/, tier))) return false;
  if (state === 'pending') return row.completedAt === null && usage === null && requests === null && reason === 'until-ended';
  if (state === 'unknown') return usage === null && requests === null && unknownReasons.includes(reason);
  if (!isObject(usage) || Object.keys(usage).length !== 4
    || ![usage.inp, usage.cached, usage.created, usage.outp].every(count)
    || usage.cached + usage.created > usage.inp) return false;
  if (state === 'incomplete') return requests === null && ['partial', 'subagents', 'requests-unknown'].includes(reason)
    && (reason !== 'requests-unknown' || row.completedAt !== null);
  if (!count(requests) || !requests || !row.startedAt) return false;
  if (state === 'live') return ['in-progress', 'file-limit', 'export-limit', 'broken-log'].includes(reason) && row.completedAt === null;
  return state === 'final' && reason === null && row.completedAt !== null;
}

// Keep file positions across replacement and filtering. A turnless restart
// shares a run with the previous turn but has no turn identity to replace.
function snapshot(doc) {
  const end = timestamp(doc.exportedAt);
  if (!Object.keys(doc).every(key => headerFields.includes(key)) || doc.format !== RECENT || !count(doc.migration) || end === null
    || !count(doc.hours) || doc.hours < 1 || doc.hours > 23
    || !isObject(doc.issues) || !Object.entries(doc.issues).every(([k, n]) => issueKeys.includes(k) && count(n) && n > 0)
    || !Array.isArray(doc.rows)) return null;
  const from = end - BigInt(doc.hours) * 60n * minute;
  const turns = new Map(), rows = [];
  for (const [i, row] of doc.rows.entries()) {
    if (!validRecentRow(row)) return null;
    const start = timestamp(row.startedAt), finish = timestamp(row.completedAt);
    if (row.usage && (start === null || start > end ||
      finish !== null && (finish < from || finish > end || finish < start))) return null;
    const previous = turns.get(row.turnId);
    if (previous) {
      if (previous.paired || previous.tid !== row.tid || previous.runId !== row.runId
        || !!previous.completedAt === !!row.completedAt) return null;
      previous.paired = row.paired = true;
      if (previous.completedAt) continue;
      previous.replaced = true;
    }
    if (row.turnId !== null) turns.set(row.turnId, row);
    row.position = i + 1;
    rows.push(row);
  }
  return { ...doc, rows: rows.filter(row => !row.replaced), from, end };
}

function coverage(inputs, expected, now) {
  const sources = new Map(), problems = [];
  for (const [i, doc] of inputs.entries()) {
    if (!validHost(doc?.host)) {
      problems.push('input ' + (i + 1) + (doc === undefined ? ' unreadable' : ' malformed'));
      continue;
    }
    const data = snapshot(doc);
    const reason = sources.has(doc.host) ? 'repeated' : !data ? 'malformed' : null;
    sources.set(doc.host, { host: doc.host, doc: data, reason });
  }
  for (const host of expected) if (!sources.has(host)) sources.set(host, { host, reason: 'missing' });
  let hours = null, newest = null;
  const skew = BigInt(SKEW_MS) * ms;
  for (const source of sources.values()) {
    if (source.reason) continue;
    const doc = source.doc;
    if (hours !== null && hours !== doc.hours) throw Error('incompatible reporting windows');
    hours = doc.hours;
    source.time = doc.end;
    if (source.time > now + skew || now - source.time > 15n * minute) source.reason = 'stale';
    else if (newest === null || source.time > newest) newest = source.time;
  }
  for (const source of sources.values()) {
    if (!source.reason && newest - source.time > skew) source.reason = 'stale';
  }
  return { sources, problems, hours };
}

const descriptions = {
  'legacy-counter': 'Codex cache write count missing',
  'until-ended': 'usage unknown until the turn ends', 'in-progress': 'still running',
  'not-measured': 'not measured', contradictory: 'contradictory counters',
  'window-boundary': 'too close to or across the window boundary', 'no-total': 'no final total',
  overlap: 'possible overlap with another turn', unsplit: 'usage on either side of the cutoff cannot be separated',
  subagents: 'child usage excluded', partial: 'partial provider total', unavailable: 'no measurement',
  ambiguous: 'conflicting request records', invalid: 'invalid data',
};
const describe = reason => descriptions[reason] ?? reason;
const missingUse = row => !row.usage || row.reason !== 'requests-unknown' && row.state !== 'final';
const partial = 'at least this much, partial and growing';
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const safeNumber = (n) => n <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(n) : null;

// Aggregate only measured vectors. Missing counts invalidate the denominator
// without hiding a known token amount or inventing a zero.
function summary(rows, missing = [], unavailable = false) {
  const runs = new Set(), flags = new Set(), gaps = new Set(missing);
  let tokens = null, cost = null, requests = 0n, input = 0n, known = true, identified = true;
  for (const row of rows) {
    if (row.runId === null) { identified = false; gaps.add('run unknown'); }
    else runs.add(row.runId);
    if (row.requests === null) known = false;
    else requests += BigInt(row.requests);
    if (row.usage) {
      cost = (cost ?? 0n) + units(row.usage);
      input += BigInt(row.usage.inp);
      tokens = (tokens ?? 0n) + BigInt(row.usage.inp) + BigInt(row.usage.outp);
    }
    if (missingUse(row)) gaps.add(describe(row.reason));
    if (row.tier && row.tier !== 'default') flags.add('tier ' + row.tier);
    if (aboveHigh.has(row.effort)) flags.add('effort ' + row.effort);
    for (const field of ['model', 'effort', 'tier']) if (!row[field]) gaps.add(field + ' unknown');
    if (!row.tid) gaps.add('unidentified');
  }
  const sourceGap = unavailable || missing.some(gap => readFailures.includes(gap) || gap === descriptions.subagents);
  if (!rows.length && !sourceGap) tokens = cost = 0n;
  const n = known && !sourceGap && cost !== null ? safeNumber(requests) : null;
  if (known && !sourceGap && cost !== null && n === null) gaps.add('request overflow');
  const growing = rows.some(row => row.usage && !row.completedAt);
  const incomplete = rows.some(missingUse) || sourceGap;
  return { cost, tokens, requests: n, runs: identified && (rows.length || cost !== null) ? runs.size : null,
    measurement: tokens === null ? 'unknown' : growing ? partial : incomplete ? 'partial' : null,
    averageInput: n && safeNumber(input) !== null ? Number(input) / n : null,
    flags: [...flags].sort(), missing: [...gaps].sort() };
}

function groupThreads(doc, now) {
  const groups = new Map(), unknown = [], included = [];
  let oldRows = 0;
  for (const row of doc.rows) {
    const sign = row.completedAt ? null : timestamp(row.lastActivityAt);
    if (sign !== null && sign < doc.from) { oldRows++; continue; }
    row.sign = sign !== null && sign <= doc.end ? sign : null;
    const age = row.sign === null ? null : row.sign > now ? 0n : now - row.sign;
    row.active = row.active && age !== null && age <= 15n * minute;
    included.push(row);
    if (!row.tid) { unknown.push(row); continue; }
    if (!groups.has(row.tid)) groups.set(row.tid, []);
    groups.get(row.tid).push(row);
  }
  const running = new Map(), threads = [];
  for (const rows of groups.values()) {
    // Prefer a confirmed sign, then an open turn, then the latest known sign.
    const current = rows.reduce((a, b) => {
      if (a.active !== b.active) return a.active ? a : b;
      if (!!a.completedAt !== !!b.completedAt) return a.completedAt ? b : a;
      return b.sign !== null && (a.sign === null || b.sign > a.sign) ? b : a;
    });
    const model = current.model ?? 'unknown', effort = current.effort ?? 'unknown';
    if (current.active) {
      const key = model + '/' + effort;
      if (!running.has(key)) running.set(key, { model, effort, count: 0 });
      running.get(key).count++;
    }
    const position = rows[0].position;
    threads.push({ host: doc.host, position, label: 'thread at row ' + position, active: current.active,
      activity: current.active ? 'active' : current.completedAt ? 'ended' : 'unknown',
      lastActivityAt: current.sign === null ? null : current.lastActivityAt,
      model, effort, tier: current.tier ?? 'unknown', ...summary(rows) });
  }
  const counts = [...running.values()].sort((a, b) => b.count - a.count || compare(a.model, b.model) || compare(a.effort, b.effort));
  const identified = !unknown.some(row => !row.completedAt);
  const confirmed = threads.filter(t => t.active).length;
  const unknownActivity = identified ? threads.filter(t => t.activity === 'unknown').length : null;
  return { threads, running: counts, confirmed, unknownActivity, oldRows, included, unknown };
}

function weightedAmount(cost) {
  if (cost === null) return null;
  if (safeNumber(cost) !== null) return shown(cost);
  const fraction = String(cost % 20n * 5n).padStart(2, '0').replace(/0+$/, '');
  return String(cost / 20n) + (fraction ? '.' + fraction : '');
}

function measured(items, total) {
  const order = (a, b) => compare(b.tokens ?? -1n, a.tokens ?? -1n) || compare(a.host, b.host) || a.position - b.position;
  return items.sort(order).map(({ cost, tokens, ...fields }) => ({ ...fields, tokens: exact(tokens),
    weighted: weightedAmount(cost), share: cost === null || total === null ? null : share(cost, total) }));
}

const exact = n => n === null ? null : safeNumber(n) ?? String(n);
function unidentifiedUsage(rows, unavailable) {
  const { tokens, measurement } = summary(rows, [], unavailable);
  return { unidentifiedTokens: exact(tokens), unidentifiedMeasurement: measurement };
}

const scope = "Amounts cover only the main agent and exclude Claude's compaction and helper calls. " + completion;
const activityNote = 'More threads may be working. A long Google step can go quiet for over 15 minutes.';
function recentReport(inputs, expected, now) {
  const { sources, problems, hours } = coverage(inputs, expected, now);
  const hosts = [], threads = [], affectedTurns = [], unidentified = [];
  let failed = problems.length > 0, total = null, tokens = null, missingCounts = false;
  let oldRows = 0, excludedChildren = 0;
  for (const { host, doc, reason } of sources.values()) {
    if (reason) {
      failed = true;
      hosts.push({ host, ...summary([], [reason], true), exportedAt: reason === 'stale' ? doc.exportedAt : null,
        ...unidentifiedUsage([], true),
        running: null, confirmed: null, unknownActivity: null, range: null });
      continue;
    }
    const group = groupThreads(doc, now);
    oldRows += group.oldRows;
    // A partial total with nested work also increments the header counter.
    // Only the excess over all possible matches proves additional turns.
    const nested = doc.issues.subagents ?? 0;
    const partialRows = group.included.filter(row => row.reason === 'partial').length;
    const possibleOverlap = Math.min(nested, partialRows);
    const children = nested - possibleOverlap;
    excludedChildren += children;
    for (const row of group.included) {
      if (row.usage && row.requests === null) missingCounts = true;
      if (missingUse(row)) affectedTurns.push({ host, position: row.position,
        measurement: !row.usage ? 'unknown' : row.completedAt ? 'partial' : partial, reason: describe(row.reason) });
    }
    if (doc.issues['all-unread']) problems.push('Codex may have changed its log format or be older than 0.153.0. No recorded use matched on ' + host + '.');
    if (doc.issues['no-claude-totals']) {
      problems.push('T3 may have changed how it stores totals. No completed Claude turn on ' + host + ' has one.');
    }
    const gaps = Object.keys(doc.issues).filter(k => k !== 'all-unread' && k !== 'no-claude-totals');
    const stats = summary(group.included, gaps.map(describe));
    if (stats.tokens !== null && group.included.length) {
      tokens = (tokens ?? 0n) + stats.tokens;
      total = (total ?? 0n) + stats.cost;
    }
    if (stats.missing.some(gap => readFailures.includes(gap)) ||
      group.included.some(row => logWarnings.includes(row.reason))) failed = true;
    for (const row of group.unknown) unidentified.push(row);
    for (const thread of group.threads) threads.push(thread);
    const { confirmed, unknownActivity } = group;
    hosts.push({ host, ...stats, exportedAt: doc.exportedAt, running: group.running,
      confirmed, unknownActivity, range: [confirmed, unknownActivity === null ? null : confirmed + unknownActivity],
      oldRows: group.oldRows, possibleOverlap, excludedChildren: children, ...unidentifiedUsage(group.unknown, false) });
  }
  const affectedCount = affectedTurns.length + excludedChildren;
  const affectedCountIsMinimum = hosts.some(host => host.possibleOverlap > 0);
  const incomplete = failed || affectedCount > 0;
  if (!incomplete && tokens === null) tokens = total = 0n;
  const countNote = missingCounts ? 'Request count unknown for some turns. Their average input cannot be calculated.' : null;
  const code = failed ? 2 : 0;
  const ranked = measured(threads, total);
  return { code, out: { schemaVersion: 2, tool: TOOL, mode: 'report', grantsAuthority: false, exitCode: code,
    hours, work: 'unknown', coverage: incomplete ? 'incomplete coverage' : 'complete coverage', problems,
    tokens: exact(tokens), ranking: incomplete ? 'incomplete' : 'complete', countNote, scope, activityNote,
    affectedTurns, affectedCount, affectedCountIsMinimum, excludedChildren, oldRows,
    measurement: tokens === null ? 'unknown' : hosts.some(h => h.measurement === partial) ? partial : incomplete ? 'partial' : null,
    shareBasis: 'Shares cover measured usage weighted by price.', weighted: weightedAmount(total),
    ...unidentifiedUsage(unidentified, failed),
    hosts: measured(hosts, total), threads: ranked, activeThreads: ranked.filter(t => t.active) } };
}

function runReport(f) {
  const now = Date.now(), documents = f['--input'].map(readDocument);
  if (documents.some((doc) => doc?.format === RECENT) || f['--expected-host'].length) {
    if (documents.some((doc) => doc?.format === FORMAT)) throw Error('mixed formats or legacy input with --expected-host');
    if (f.exclude || f['--categories']) throw Error('recent files have no titles to filter');
    return recentReport(documents, f['--expected-host'], BigInt(now) * ms);
  }
  const { docs, terms } = legacyInputs(documents, now);
  const base = { schemaVersion: 1, tool: TOOL, mode: 'report', terms, grantsAuthority: false };
  if (terms.some((t) => t.state !== 'pass')) return { code: 2, out: base };
  const inputs = docs.map((d) => ({ host: d.host, days: d.days, exportedAt: d.exportedAt, rows: d.rows.length }));
  return { code: 0, out: { ...base, inputs, ...report(docs, { exclude: f.exclude, categories: f.categories }) } };
}

const line = (label, list) => `${label}\n${list.map((x) => `  ${x.name.padEnd(12)} ${x.share.toFixed(1).padStart(5)}%`).join('\n')}`;
function recentText(out) {
  const value = v => v ?? 'unknown';
  const unidentified = r => 'unidentified ' + value(r.unidentifiedTokens) + ' tokens' +
    (r.unidentifiedTokens !== null && r.unidentifiedMeasurement ? ' (' + r.unidentifiedMeasurement + ')' : '');
  const usage = r => [
    'tokens ' + value(r.tokens) + (r.measurement && r.tokens !== null ? ' (' + r.measurement + ')' : ''),
    'weighted ' + value(r.weighted), r.share === null ? 'share unknown' : r.share.toFixed(1) + '%',
    'requests ' + value(r.requests), 'runs ' + value(r.runs), 'average input ' + value(r.averageInput),
    ...r.flags, ...r.missing,
  ].join('  ');
  const lines = [
    `Recent spend · ${value(out.hours)} hours · work type unknown · exit ${out.exitCode}`,
    `${out.ranking === 'complete' ? 'Complete coverage' : 'Incomplete coverage'} · ranking ${out.ranking}`,
    `Tokens ${value(out.tokens)}${out.measurement && out.tokens !== null ? ' (' + out.measurement + ')' : ''} · weighted ${value(out.weighted)} · ${unidentified(out)}`,
    out.shareBasis, out.scope, ...(out.countNote ? [out.countNote] : []),
    ...out.problems, 'Running threads by host',
  ];
  for (const host of out.hosts) {
    if (!host.range) {
      lines.push(`  ${host.host}  working count unknown  ${host.missing[0]}`);
    } else if (host.range[1] === null) {
      lines.push(`  ${host.host}  ${host.confirmed} confirmed  upper bound unknown due to unidentified open work`);
    } else {
      const range = host.range.join(' to ');
      lines.push(`  ${host.host}  ${host.confirmed} confirmed  ${host.unknownActivity} with activity unknown  working ${range}`);
    }
    for (const { count, model, effort } of host.running ?? []) lines.push(`    ${count}  ${model}  ${effort}`);
  }
  lines.push(out.activityNote);
  for (const active of [true, false]) {
    lines.push(active ? 'Active threads' : 'Other threads in the window');
    if (!out.threads.some(r => r.active === active)) lines.push('  No matching rows in the available files.');
    for (const r of out.threads) {
      if (r.active !== active) continue;
      const sign = r.activity === 'unknown' ? 'activity unknown, ' + (r.lastActivityAt ?? 'time unknown') : r.activity;
      lines.push(`  ${r.host}  ${r.label}  ${sign}  ${r.model}  ${r.effort}  tier ${r.tier}  ${usage(r)}`);
    }
  }
  lines.push('Hosts');
  for (const host of out.hosts) {
    lines.push(`  ${host.host}  ${usage(host)}  ${unidentified(host)}  snapshot ${value(host.exportedAt)}`);
  }
  if (out.affectedCount) {
    const prefix = out.affectedCountIsMinimum ? 'At least ' : '';
    lines.push(`${prefix}${out.affectedCount} ${out.affectedCount === 1 ? 'turn' : 'turns'} with missing or partial usage`);
    for (const r of out.affectedTurns) lines.push(`  ${r.host}  row ${r.position}  ${r.measurement}  ${r.reason}`);
    for (const h of out.hosts) {
      if (h.excludedChildren) lines.push(`  ${h.host}  ${h.excludedChildren} excluded child ${h.excludedChildren === 1 ? 'turn' : 'turns'}`);
      if (h.possibleOverlap) lines.push(`  ${h.host}  Nested work may overlap with partial turns already listed (up to ${h.possibleOverlap}).`);
    }
  }
  if (out.oldRows) lines.push(`${out.oldRows} old running ${out.oldRows === 1 ? 'row' : 'rows'} omitted`);
  return [...lines, 'grantsAuthority: false'].join('\n');
}

export function text(out) {
  if (out.schemaVersion === 2) return recentText(out);
  const terms = out.terms.map((t) => `${t.term} ${t.state}: ${t.evidence}`).join('\n');
  if (out.work === undefined) return `${terms}\ngrantsAuthority: false`;
  const d = out.dropped;
  const cells = (work) => out.labs.filter((l) => out.matrix[work]?.[l.name] !== undefined)
    .map((l) => `${l.name} ${out.matrix[work][l.name].toFixed(1)}%`).join('  ');
  const matrix = `Work x lab (percent of total)\n${out.work.map((w) => `  ${w.name.padEnd(12)} ${cells(w.name)}`).join('\n')}`;
  return [`Spend report: ${out.turns} turns, weighted ${(out.weighted / 1e6).toFixed(1)}M`,
    `dropped ${d.turns} turns, ${d.share}% of weighted spend (--exclude)`,
    line('Work', out.work), line('Labs', out.labs), line('Hosts', out.hosts), matrix, terms, 'grantsAuthority: false'].join('\n');
}

export async function main(argv) {
  if (argv.length === 0 || argv.includes('--help')) {
    if (argv.length === 0) { console.error(help); return 1; }
    console.log(help);
    return 0;
  }
  let f, result;
  try { f = parseArgs(argv); result = runReport(f); }
  catch (error) { console.error(`axstack-quota spend: ${error.message}`); return 1; }
  const { code, out } = result;
  console.log(f['--json'] ? JSON.stringify(out) : text(out));
  return code;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
