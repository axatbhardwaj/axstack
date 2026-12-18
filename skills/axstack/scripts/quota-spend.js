#!/usr/bin/env bun
// axstack quota spend: read-only, price-weighted T3 turn spend by work type, lab and host.
import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';

export const FORMAT = 'axstack-spend-export/1';
const TOOL = 'axstack-quota-spend';
const FALLBACK = 'Building';
const STALE_MS = 24 * 3600e3;
const SKEW_MS = 5 * 60e3;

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
  axstack quota spend export [--db PATH] [--days N] [--host LABEL] [--json]
  axstack quota spend report --input FILE [--input FILE ...] [--exclude REGEX]
    [--categories FILE] [--json]

export  Opens the local T3 state database read-only (bun:sqlite readonly) and
        prints completed provider turns from the last N days that carry
        turnTokenUsage: title, first model, input, cached input, cache-creation
        and output tokens, and thread id.
        --db PATH     default ~/.t3/userdata/statev2.sqlite
        --days N      positive integer window, default 7
        --host LABEL  host label stored in the export, default /etc/hostname
        Prints one JSON document (indented; --json prints it on one line):
        {format:"${FORMAT}", host, days, exportedAt,
         rows:[{title, model, inp, cached, created, outp, tid}],
         schemaVersion:1, tool, mode, terms, grantsAuthority:false}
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
        Lab from the model prefix: claude, gpt, or the pinned Google
        families gemini-4-neon and gemini-4-hydrogen; anything else is Other.
        A title that matches no category is ${FALLBACK}.
        Shares are percent of the kept weighted total, one decimal; the
        dropped share is percent of kept plus dropped. Output holds work,
        labs, hosts, a work x lab matrix (percent of total), turns, weighted
        total and the dropped summary. Titles are never printed.
        Terms in order: inputs (each file readable, ${FORMAT}, distinct
        host), complete (every row has numeric inp, cached, created, outp),
        fresh (exportedAt within 24 hours and at most 5 minutes ahead).
Exit: 0 every term passes, 1 invalid input or usage, 2 unreadable database
or export, or a partial or stale input (terms still printed).
Side effects: Writes nothing. Reads only the database or the named input and
category files. No network calls, no SSH. Output never grants authority
(grantsAuthority: false).`;

const MODES = { export: ['--db', '--days', '--host', '--json'], report: ['--input', '--exclude', '--categories', '--json'] };

export function parseArgs(argv) {
  const [mode, ...rest] = argv;
  if (!Object.hasOwn(MODES, mode ?? '')) throw Error(`unknown mode ${mode ?? ''}`.trim());
  const f = { mode, '--input': [] };
  for (let i = 0; i < rest.length; i++) {
    const flag = rest[i];
    if (!MODES[mode].includes(flag)) throw Error(`unknown argument ${flag}`);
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
  if (mode === 'export') {
    const days = f['--days'] ?? '7';
    if (!/^[1-9]\d*$/.test(days) || !Number.isSafeInteger(Number(days))) throw Error('--days must be a positive integer');
    f['--days'] = Number(days);
  } else {
    if (f['--input'].length === 0) throw Error('report needs --input');
    f.exclude = f['--exclude'] === undefined ? null : regex(f['--exclude'], '--exclude');
    f.categories = f['--categories'] === undefined ? DEFAULT_CATEGORIES : readCategories(f['--categories']);
  }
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

// Same columns and filter as the saved baseline query, so that exports stay comparable.
const QUERY = `select th.title as title,
 json_extract(t.payload_json,'$.turnTokenUsage.models[0]') as model,
 coalesce(json_extract(t.payload_json,'$.turnTokenUsage.inputTokens'),0) as inp,
 coalesce(json_extract(t.payload_json,'$.turnTokenUsage.cachedInputTokens'),0) as cached,
 coalesce(json_extract(t.payload_json,'$.turnTokenUsage.cacheCreationTokens'),0) as created,
 coalesce(json_extract(t.payload_json,'$.turnTokenUsage.outputTokens'),0) as outp,
 th.thread_id as tid
from orchestration_v2_projection_provider_turns t
left join orchestration_v2_projection_threads th on th.thread_id=t.thread_id
where t.completed_at >= strftime('%Y-%m-%dT%H:%M:%fZ','now',?)
  and json_extract(t.payload_json,'$.turnTokenUsage') is not null`;

function defaultHost() {
  try { return fs.readFileSync('/etc/hostname', 'utf8').trim() || 'local'; } catch { return 'local'; }
}

export function exportRows(path, days) {
  const db = new Database(path, { readonly: true });
  try { return db.query(QUERY).all(`-${days} days`); } finally { db.close(); }
}

function runExport(f) {
  const base = { schemaVersion: 1, tool: TOOL, mode: 'export', grantsAuthority: false };
  const path = f['--db'] ?? `${process.env.HOME}/.t3/userdata/statev2.sqlite`;
  let rows;
  try { rows = exportRows(path, f['--days']); }
  catch {
    return { code: 2, out: { ...base, terms: [{ term: 'database', state: 'fail', evidence: 'database unreadable' }] } };
  }
  return { code: 0, out: { format: FORMAT, host: f['--host'] ?? defaultHost(), days: f['--days'],
    exportedAt: new Date().toISOString(), rows, ...base,
    terms: [{ term: 'database', state: 'pass', evidence: `${rows.length} turns read-only` }] } };
}

export const weight = (r) => Math.max(r.inp - r.cached - r.created, 0) + 1.25 * r.created + 0.1 * r.cached + 5 * r.outp;
// Only the pinned Google families count, so that a retired Google ID never reads as live lab spend.
const GOOGLE = /^(gemini-4-neon|gemini-4-hydrogen)\b/;
export function labOf(model) {
  const m = model ?? '';
  return m.startsWith('claude') ? 'Claude' : m.startsWith('gpt') ? 'OpenAI' : GOOGLE.test(m) ? 'Google' : 'Other';
}

const counts = (r) => ['inp', 'cached', 'created', 'outp'].every((k) => typeof r?.[k] === 'number' && Number.isFinite(r[k]) && r[k] >= 0);

// Loads every input and grades it, so that a bad file is reported as a term rather than a crash.
export function loadInputs(paths, now) {
  const docs = [];
  const bad = { inputs: [], complete: [], fresh: [] };
  const hosts = new Set();
  paths.forEach((path, i) => {
    let doc;
    try { doc = JSON.parse(fs.readFileSync(path, 'utf8')); } catch { bad.inputs.push(`input ${i + 1} unreadable`); return; }
    if (doc?.format !== FORMAT || typeof doc.host !== 'string' || !doc.host || !Array.isArray(doc.rows)) {
      bad.inputs.push(`input ${i + 1} is not ${FORMAT}`);
      return;
    }
    if (hosts.has(doc.host)) { bad.inputs.push(`input ${i + 1} repeats a host`); return; }
    hosts.add(doc.host);
    if (!doc.rows.every(counts)) bad.complete.push(`input ${i + 1} has rows without token counts`);
    const at = Date.parse(doc.exportedAt);
    if (!Number.isFinite(at) || now - at > STALE_MS || at - now > SKEW_MS) bad.fresh.push(`input ${i + 1} exportedAt stale or invalid`);
    docs.push(doc);
  });
  const terms = ['inputs', 'complete', 'fresh'].map((term) => ({ term, state: bad[term].length ? 'fail' : 'pass',
    evidence: bad[term].length ? bad[term].join('; ') : `${paths.length} inputs` }));
  return { docs, terms };
}

const pct = (v, total) => (total > 0 ? Number(((100 * v) / total).toFixed(1)) : 0);
const ranked = (m, total) => [...m].sort((a, b) => b[1] - a[1]).map(([name, w]) => ({ name, weighted: w, share: pct(w, total) }));
const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);

export function report(docs, { exclude = null, categories = DEFAULT_CATEGORIES } = {}) {
  /** @type {[string, RegExp][]} */
  const cats = categories.map(([name, rx]) => [name, regex(rx, '--categories')]);
  const kind = (title) => cats.find(([, rx]) => rx.test(title))?.[0] ?? FALLBACK;
  const work = new Map(); const labs = new Map(); const hosts = new Map(); const cells = new Map();
  let weighted = 0; let turns = 0; let droppedW = 0; let droppedTurns = 0;
  for (const doc of docs) {
    for (const r of doc.rows) {
      const title = r.title ?? '';
      const w = weight(r);
      if (exclude?.test(title)) { droppedW += w; droppedTurns++; continue; }
      const k = kind(title); const lab = labOf(r.model);
      weighted += w; turns++;
      add(work, k, w); add(labs, lab, w); add(hosts, doc.host, w);
      if (!cells.has(k)) cells.set(k, new Map());
      add(cells.get(k), lab, w);
    }
  }
  const matrix = Object.fromEntries([...cells].map(([k, m]) => [k, Object.fromEntries([...m].map(([l, w]) => [l, pct(w, weighted)]))]));
  return { turns, weighted, work: ranked(work, weighted), labs: ranked(labs, weighted), hosts: ranked(hosts, weighted), matrix,
    dropped: { turns: droppedTurns, weighted: droppedW, share: pct(droppedW, weighted + droppedW) } };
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
  if (out.mode !== 'report' || out.work === undefined) return `${terms}\ngrantsAuthority: false`;
  const d = out.dropped;
  return [`Spend report: ${out.turns} turns, weighted ${(out.weighted / 1e6).toFixed(1)}M`,
    `dropped ${d.turns} turns, ${d.share}% of weighted spend (--exclude)`,
    line('Work', out.work), line('Labs', out.labs), line('Hosts', out.hosts), terms, 'grantsAuthority: false'].join('\n');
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
  const { code, out } = f.mode === 'export' ? runExport(f) : runReport(f);
  if (f['--json']) console.log(JSON.stringify(out));
  else if (f.mode === 'export' && code === 0) console.log(JSON.stringify(out, null, 1));
  else console.log(text(out));
  return code;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
