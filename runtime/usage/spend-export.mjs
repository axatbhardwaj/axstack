#!/usr/bin/env node
import * as fs from 'node:fs';
import { changed, readCodex } from './codex.mjs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { decodeUtf8 } from '../allocation/lib/strict-input.mjs';

const help = `node runtime/usage/spend-export.mjs --host LABEL --out FILE [--hours N] [--db FILE] [--codex-logs DIR ...]

Run once on the host where T3 is running. Keep the output private.
The default database is ~/.t3/userdata/statev2.sqlite.
The window ends at the snapshot and covers 3 hours by default (1 to 23 whole hours).
History stops after 32 consecutive turns started more than 24 hours before
the window. Longer finished turns can be missed. One damaged finished turn
can trigger the warning that T3 changed its format.
The exporter stops above 20,000 turns. Indexed live runs have no age cutoff.
Open turns on ended runs are visible only within the history search.
A renamed run status can escape detection outside the newest 20,000 runs
if the history search does not encounter a turn for that run.
A reading or matching step in the last 15 minutes confirms activity, including
the cutoff. A single Google step can stay silent longer, so activity can go
unconfirmed even while work continues.

Codex reads ~/.codex/sessions and ~/.codex/archived_sessions by default.
Repeat --codex-logs to replace those folders. Choose an output outside them.
The exporter follows links to the selected folders. It never follows links inside them.
The reader works backwards through regular files, up to 256 MiB per file,
1 GiB overall and 8 MiB per line. A cut final line can finish on the next run.
Since Codex 0.153.0, live usage counts distinct answer records for this
thread and turn inside the window. "At least" means missing records can
leave the sum low. A counted request can confirm activity. The final T3
total replaces this sum and can be lower because it excludes completed
remote compaction. Finished request counts and splits at the window
start require readings that add up to the final total.
A missing cache write counter on a finished turn gives legacy-counter.

Private JSON axstack-spend-export/2, replaced on success with permissions 0600
  host, exportedAt (UTC), hours, migration, issues (counts by reason), rows
  Each row has tid, runId, turnId, startedAt, completedAt, lastActivityAt,
  active, model, effort, tier, state, reason, requests and usage.
  usage holds inp (including cached and created), cached, created and outp.
  Null means unknown. A renamed optional field can make its value unknown.
  We assume T3 keeps the meaning of each counter. Separate child turns appear
  only in issues. Each amount covers the main agent alone. T3 records
  Claude's compaction and helper calls separately. This file excludes them.

States and reasons
  unknown   No reliable amount. Some running turns lack a measurement
            (not-measured). A missing total is no-total. Missing counts or
            times are unavailable. Inconsistent counts are contradictory.
            invalid flags rejected identifiers and settings.
            unsplit means the turn crossed the start of the window.
            window-boundary applies to Claude turns that crossed the window
            start or began less than 60 seconds after it. We also apply this
            margin to unrecognized providers. Codex and Google totals count
            from the start of the window.
  pending   Claude and Google report usage only when the turn ends (until-ended).
            The exporter reads no Claude log.
            no-claude-totals warns when T3 shows use but no completed Claude
            turn has a total record. Without a usage reading this loss is invisible.
  incomplete   The amount is known but the request count is unknown
            (requests-unknown).
            partial marks an estimate. subagents flags nested work.

Codex request measurements
  live      The sum can grow (in-progress).
            A partial read can give file-limit, export-limit or broken-log.
  final     Both counts are known and the reason is null.
  overlap and ambiguous flag uncertain attribution. missing-log and
  broken-log flag source problems. file-limit and export-limit flag
  reading limits for a single file or the entire export.
  no-reading counts turns with recorded usage but no matching log reading.
  all-unread flags a host where this affects every Codex turn with usage.
  Missing, packed, damaged and limited logs can also cause all-unread.
  compressed-log and unknown-log-name count sessions with unread compressed
  files or unrecognized filenames, even when T3 supplies a finished total.`;

// Keep all nine fractional digits when deciding which side of a cutoff a sign falls on.
const millisecond = 1000000n, minute = 60000n * millisecond, hour = 60n * minute;
const layout = Error('T3 changed its data format. Update the exporter for this version.');
const limit = Error('Too many turns. Choose a shorter window.');
const unavailable = Error('Cannot read the T3 database. Make sure T3 is running.');
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string';
const id = /^[a-zA-Z0-9][a-zA-Z0-9_.:%-]{0,1023}$/;
const model = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/;
const effort = /^(?:none|minimal|low|medium|high|xhigh|very_high|extra_high|max|ultra|ultracode|ultrathink|persistent|highest|extreme|adaptive)$/;
const tier = /^[a-z][a-z0-9_-]{0,31}$/;
const host = /^[a-zA-Z0-9](?:[a-zA-Z0-9.-]{0,61}[a-zA-Z0-9])?$/;
function iso(ns) {
  if (ns === null) return null;
  const remainder = (ns % millisecond + millisecond) % millisecond;
  const stamp = new Date(Number((ns - remainder) / millisecond)).toISOString();
  return remainder ? stamp.slice(0, -1) + String(remainder).padStart(6, '0') + 'Z' : stamp;
}

function requireShape(ok) {
  if (!ok) throw layout;
}
function time(value) {
  if (value === null) return null;
  requireShape(text(value) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value));
  const ms = Date.parse(value);
  requireShape(Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === value.slice(0, 19));
  const tail = value.slice(23, -1).padEnd(6, '0');
  return BigInt(ms) * millisecond + BigInt(tail);
}
function payload(bytes) {
  try {
    const value = JSON.parse(decodeUtf8(bytes));
    requireShape(object(value));
    return value;
  } catch { throw layout; }
}
function issue(doc, reason) {
  doc.issues[reason] = (doc.issues[reason] ?? 0) + 1;
  return null;
}
function field(doc, pattern, value) {
  if (value == null) return null;
  return text(value) && pattern.test(value) ? value : issue(doc, 'invalid');
}

function settings(doc, selection, turnModel) {
  requireShape(object(selection) && text(selection.model));
  const options = selection.options ?? [];
  requireShape(Array.isArray(options));
  const efforts = new Set(), tiers = new Set(), fast = new Set();
  for (const option of options) {
    requireShape(object(option) && text(option.id) && Object.hasOwn(option, 'value'));
    const { id, value } = option;
    if (id === 'fastMode') fast.add(typeof value === 'boolean' ? value : issue(doc, 'invalid'));
    if (['effort', 'reasoningEffort', 'thought_level'].includes(id)) efforts.add(field(doc, effort, value));
    if (id === 'serviceTier') tiers.add(field(doc, tier, value));
  }
  const one = set => set.size > 1 ? issue(doc, 'invalid') : [...set][0] ?? null;
  const mode = one(fast);
  return {
    model: field(doc, model, turnModel ?? selection.model),
    effort: one(efforts),
    tier: mode === true ? 'fast' : fast.size && mode === null ? null : one(tiers),
  };
}

function totals(value, required) {
  if (value == null) {
    requireShape(!required);
    return { reason: 'no-total' };
  }
  requireShape(object(value) && ['complete', 'partial', 'unavailable'].includes(value.usageStatus));
  requireShape(typeof value.hasSubagents === 'boolean');
  const { inputTokens: inp, cachedInputTokens: cached, cacheCreationTokens: created, outputTokens: outp } = value;
  const counts = [inp, cached, created, outp];
  requireShape(counts.every(n => n == null || typeof n === 'number'));
  if (value.usageStatus === 'complete') requireShape(inp != null && outp != null);
  if (counts.some(n => n != null && (!Number.isSafeInteger(n) || n < 0))
    || inp != null && (cached ?? 0) + (created ?? 0) > inp) return { reason: 'contradictory' };
  if (value.usageStatus === 'unavailable' || counts.some(n => n == null)) return { reason: 'unavailable' };
  const reason = value.usageStatus === 'partial' ? 'partial' : value.hasSubagents ? 'subagents' : 'requests-unknown';
  return { usage: { inp, cached, created, outp }, reason };
}

const prefix = 'orchestration_v2_projection_';
const live = "status IN ('queued','preparing','starting','running','waiting')";
const finished = ['completed', 'interrupted', 'failed', 'cancelled'];
const runStates = new Set([...finished, 'rolled_back', 'queued', 'preparing', 'starting', 'running', 'waiting']);
const historyLimit = 20000;

function activity(doc, row, steps, reading) {
  let latest = null;
  function observe(at) {
    if (at !== null && at <= doc.now && (latest === null || at > latest)) latest = at;
  }
  observe(reading);
  if (row.status === 'running' && row.runId !== null) {
    for (const step of steps.iterate(row.runId, row.turnId)) {
      requireShape(step.updated_at !== null);
      observe(time(step.updated_at));
    }
  }
  return { lastActivityAt: iso(latest), active: latest !== null && doc.now - latest <= 15n * minute };
}

const openTurn = status => status === 'pending' || status === 'running';

function project(doc, row, steps) {
  const hasTurn = row.turnId !== null;
  const start = time(row.start), end = time(row.end);
  const open = !hasTurn || openTurn(row.status);
  const turn = hasTurn ? payload(row.turnData) : null;
  const ref = turn?.nativeTurnRef;
  const reading = turn?.tokenUsage;
  if (hasTurn) {
    requireShape(open || finished.includes(row.status));
    requireShape(ref === null || object(ref) && text(ref.driver));
    requireShape(reading == null || object(reading) && reading.updatedAt != null);
  }
  const latest = reading == null ? null : time(reading.updatedAt);
  const driver = ref?.driver;
  if (driver === 'codex') requireShape(ref.nativeId === null || text(ref.nativeId));
  const required = row.status === 'completed' && ['codex', 'antigravity'].includes(driver);
  const outside = !open && end !== null && end < doc.from;
  const total = totals(turn?.turnTokenUsage, required && !outside);
  if (outside) return;
  if (hasTurn && row.attempt === null) return issue(doc, 'subagents');

  if (driver === 'claudeAgent' && row.status === 'completed') {
    if (turn.turnTokenUsage != null) doc.hasClaudeTotal = true;
    else if (reading && ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheCreationTokens']
      .some(key => Number.isSafeInteger(reading[key]) && reading[key] > 0)) doc.hasClaudeUse = true;
  }
  const selection = row.runData === null ? null : payload(row.runData).modelSelection;
  const config = row.runData === null ? { model: field(doc, model, turn?.model), effort: null, tier: null }
    : settings(doc, selection, turn?.model);
  const tid = hasTurn && row.runTid !== null && row.runTid !== row.tid ? issue(doc, 'invalid')
    : field(doc, id, hasTurn ? row.tid : row.runTid);
  const result = {
    tid, runId: field(doc, id, row.runId), turnId: field(doc, id, row.turnId),
    startedAt: iso(start), completedAt: open ? null : iso(end), ...config,
    lastActivityAt: null, active: false, requests: null, usage: null, state: 'unknown', reason: total.reason,
  };
  if (open) {
    Object.assign(result, activity(doc, row, steps, latest));
    result.reason = 'not-measured';
    if (driver === 'antigravity' || driver === 'claudeAgent') {
      result.reason = 'until-ended';
      result.state = 'pending';
    }
  } else if (start === null || end === null || start > end || end > doc.now) {
    if (driver !== 'claudeAgent' || total.reason !== 'no-total') result.reason = 'unavailable';
  } else if (total.usage) {
    if (start < doc.from && driver !== 'claudeAgent') result.reason = 'unsplit';
    else if (driver !== 'antigravity' && driver !== 'codex' && start < doc.from + minute) result.reason = 'window-boundary';
    else {
      result.usage = total.usage;
      result.state = 'incomplete';
      if (turn.turnTokenUsage.hasSubagents && result.reason === 'partial') issue(doc, 'subagents');
    }
  }
  if (driver === 'codex') {
    const session = row.attemptData === null ? null : payload(row.attemptData).nativeThreadId;
    const at = open ? latest : end, counters = open ? reading : turn.turnTokenUsage;
    const used = at !== null && at >= doc.from && at <= doc.now && counters != null &&
      ['inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheCreationTokens']
        .some(k => Number.isSafeInteger(counters[k]) && counters[k] > 0);
    doc.codex.push({ row: result, session, native: ref.nativeId, open, start, end, total, used, requests: [] });
  }
  doc.rows.push(result);
}

function projections(db, doc) {
  for (const table of ['runs', 'provider_turns', 'turn_items', 'run_attempts']) {
    const columns = db.prepare('SELECT name, type FROM pragma_table_info(?)').all(prefix + table);
    for (const { name, type } of columns) {
      if (['status', 'started_at', 'completed_at', 'updated_at', 'payload_json', 'thread_id',
        'run_id', 'run_attempt_id', 'attempt_id', 'provider_turn_id'].includes(name)) requireShape(/^TEXT$/i.test(type));
    }
  }
  // Check even turnless runs, with the limit applied before testing the status.
  const recent = db.prepare(`SELECT status FROM ${prefix}runs ORDER BY rowid DESC LIMIT ${historyLimit}`);
  for (const run of recent.iterate()) requireShape(runStates.has(run.status));
  const steps = db.prepare(`SELECT updated_at FROM ${prefix}turn_items INDEXED BY ${prefix}turn_items_run_ordinal_idx
    WHERE run_id=? AND provider_turn_id=?`);
  const columns = `t.provider_turn_id turnId, t.thread_id tid, t.run_attempt_id attempt, t.status,
    CAST(a.payload_json AS BLOB) attemptData, t.started_at start, t.completed_at end, CAST(t.payload_json AS BLOB) turnData,
    r.run_id runId, r.thread_id runTid, r.status runStatus, CAST(r.payload_json AS BLOB) runData`;
  const current = db.prepare(`SELECT ${columns} FROM ${prefix}runs r INDEXED BY ${prefix}runs_recovery_idx
    LEFT JOIN ${prefix}run_attempts a INDEXED BY ${prefix}run_attempts_run_ordinal_idx ON a.run_id=r.run_id
    LEFT JOIN ${prefix}provider_turns t INDEXED BY ${prefix}provider_turns_attempt_idx ON t.run_attempt_id=a.attempt_id
    WHERE r.${live}`);
  const joined = `SELECT ${columns} FROM ${prefix}provider_turns t
    LEFT JOIN ${prefix}run_attempts a ON a.attempt_id=t.run_attempt_id
    LEFT JOIN ${prefix}runs r ON r.run_id=a.run_id`;
  // One extra row detects overflow without silently truncating the result.
  const history = db.prepare(joined + ` ORDER BY t.rowid DESC LIMIT ${historyLimit + 1}`);
  const seen = new Set(), pending = new Map();
  function include(row) {
    if (row.runId !== null) requireShape(runStates.has(row.runStatus));
    if (seen.has(row.turnId)) return;
    seen.add(row.turnId);
    if (seen.size > historyLimit) throw limit;
    project(doc, row, steps);
  }
  // A retry can leave only ended turns on a live run. An open turn on any
  // attempt represents that run, regardless of the order of the joined rows.
  for (const row of current.iterate()) {
    if (openTurn(row.status)) pending.set(row.runId, null);
    else if (!pending.has(row.runId)) pending.set(row.runId, row);
    if (row.turnId !== null) include(row);
  }
  let old = 0;
  for (const row of history.iterate()) {
    const start = time(row.start);
    old = start !== null && start < doc.from - 24n * hour ? old + 1 : 0;
    include(row);
    if (old >= 32) break;
  }
  for (const row of pending.values()) {
    if (!row) continue;
    const { runId, runTid, runData } = row;
    project(doc, { runId, runTid, runData, turnId: null, start: null, end: null }, steps);
  }
}

function identity(file) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile()) throw unavailable;
  return stat.dev + ':' + stat.ino;
}

function snapshot(path, hours) {
  const files = [path, path + '-wal', path + '-shm'];
  const identities = files.map(identity);
  const verify = () => files.forEach((file, i) => {
    if (identity(file) !== identities[i]) throw unavailable;
  });
  // SQLite needs existing WAL side files even for read-only access.
  verify();
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    verify();
    db.exec('PRAGMA busy_timeout=200; PRAGMA query_only=ON; BEGIN');
    // T3 defines migration_id as INTEGER PRIMARY KEY, the rowid alias.
    const migration = db.prepare('SELECT migration_id FROM effect_sql_migrations ORDER BY rowid DESC LIMIT 1')
      .get()?.migration_id;
    requireShape(Number.isSafeInteger(migration) && migration >= 0);
    const now = BigInt(Date.now()) * millisecond;
    const doc = { migration, now, from: now - BigInt(hours) * hour, issues: {}, rows: [], codex: [], time, iso, minute };
    projections(db, doc);
    if (doc.hasClaudeUse && !doc.hasClaudeTotal) issue(doc, 'no-claude-totals');
    verify();
    db.exec('COMMIT');
    return { doc, identities, verify };
  } catch (error) {
    if (error === limit) throw limit;
    if (error === layout || error.errcode === 1) throw layout;
    throw unavailable;
  } finally { db.close(); verify(); }
}

function options(argv) {
  const string = { type: 'string' };
  const { values: v } = parseArgs({ args: argv, options: { host: string, out: string, hours: string, db: string,
    'codex-logs': { ...string, multiple: true } } });
  const hours = v.hours ?? '3';
  if (!v.host || !host.test(v.host) || !v.out || !/^(?:[1-9]|1\d|2[0-3])$/.test(hours)) throw unavailable;
  const roots = v['codex-logs'] ?? [join(homedir(), '.codex/sessions'), join(homedir(), '.codex/archived_sessions')];
  if (roots.includes('')) throw unavailable;
  return { roots: roots.map(path => resolve(path)), host: v.host, hours: Number(hours), out: resolve(v.out),
    db: resolve(v.db ?? join(homedir(), '.t3/userdata/statev2.sqlite')) };
}

function publish(out, source, value, roots) {
  const dir = dirname(out);
  function check() {
    const inside = root => out === root || out.startsWith(join(root, '/'));
    for (const root of roots) {
      if (inside(root)) throw unavailable;
      try { if (inside(fs.realpathSync(root))) throw unavailable; }
      catch (error) { if (error === unavailable) throw error; }
    }
    if (fs.realpathSync(dir) !== dir) throw unavailable;
    const stat = fs.lstatSync(out, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || source.identities.includes(identity(out)))) throw unavailable;
    source.verify();
  }
  check();
  const temp = join(dir, '.spend-' + randomUUID());
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.fchmodSync(fd, 0o600);
      fs.writeFileSync(fd, JSON.stringify(value) + '\n');
    } finally { fs.closeSync(fd); }
    check();
    fs.renameSync(temp, out);
  } finally { fs.rmSync(temp, { force: true }); }
}

function main(argv) {
  if (argv.length === 1 && argv[0] === '--help') {
    console.log(help);
    return 0;
  }
  let message = 'Check the arguments with --help.';
  let previous = false;
  try {
    const { host, hours, out, db, roots } = options(argv);
    previous = fs.existsSync(out);
    message = unavailable.message;
    const source = snapshot(db, hours);
    const resolved = readCodex(source.doc, roots);
    const { now, migration, issues, rows } = source.doc;
    message = 'Choose a writable private destination.';
    publish(out, source, { format: 'axstack-spend-export/2', host, hours, exportedAt: iso(now), migration, issues, rows }, [...roots, ...resolved]);
    return 0;
  } catch (error) {
    if ([layout, limit, changed].includes(error)) message = error.message;
    const result = previous ? 'Kept the previous file.' : 'No file was written.';
    console.error('Usage export failed. ' + message + ' ' + result);
    return 1;
  }
}

if (import.meta.main) process.exitCode = main(process.argv.slice(2));
