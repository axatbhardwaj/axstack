#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-spend.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// node runtime/allocation/quota.mjs spend: price-weighted T3 turn spend by work type, lab and host from export documents.
import * as fs from 'node:fs';

export const FORMAT = 'axstack-spend-export/1';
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

export const help = `Usage:
  node runtime/allocation/quota.mjs spend report --input FILE [--input FILE ...] [--exclude REGEX]
    [--categories FILE] [--json]

Input: one ${FORMAT} JSON document per host, made outside this helper:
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

const FLAGS = ['--input', '--exclude', '--categories', '--json'];

// Messages name only known flags, so that no argument text reaches stderr.
export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (mode !== 'report') throw Error('unknown mode; see --help');
  const f = { mode, '--input': [] };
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
    if (flag === '--input') f[flag].push(v);
    else if (Object.hasOwn(f, flag)) throw Error(`duplicate ${flag}`);
    else f[flag] = v;
  }
  if (f['--input'].length === 0) throw Error('report needs --input');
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

// Loads every input and grades it, so that a bad file is reported as a term rather than a crash.
export function loadInputs(paths, now) {
  const docs = [];
  const found = { inputs: [], complete: [], fresh: [] };
  const skipped = { inputs: [], complete: [], fresh: [] };
  const hosts = new Set();
  paths.forEach((path, i) => {
    const at = `input ${i + 1}`;
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path, 'utf8')); }
    catch { found.inputs.push(`${at}: unreadable`); skipped.complete.push(at); skipped.fresh.push(at); return; }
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

function runReport(f) {
  const { docs, terms } = loadInputs(f['--input'], Date.now());
  const base = { schemaVersion: 1, tool: TOOL, mode: 'report', terms, grantsAuthority: false };
  if (terms.some((t) => t.state !== 'pass')) return { code: 2, out: base };
  const inputs = docs.map((d) => ({ host: d.host, days: d.days, exportedAt: d.exportedAt, rows: d.rows.length }));
  return { code: 0, out: { ...base, inputs, ...report(docs, { exclude: f.exclude, categories: f.categories }) } };
}

const line = (label, list) => `${label}\n${list.map((x) => `  ${x.name.padEnd(12)} ${x.share.toFixed(1).padStart(5)}%`).join('\n')}`;
export function text(out) {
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
  let f;
  try { f = parseArgs(argv); }
  catch (error) { console.error(`axstack-quota spend: ${error.message}`); return 1; }
  const { code, out } = runReport(f);
  console.log(f['--json'] ? JSON.stringify(out) : text(out));
  return code;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
