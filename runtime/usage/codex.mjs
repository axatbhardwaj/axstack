import * as fs from 'node:fs';
import { join } from 'node:path';
import { decodeUtf8 } from '../allocation/lib/strict-input.mjs';

export const changed = Error('Codex changed its data format. Update the exporter for this version.');
export const waiting = Error('No valid Codex request was found. Check --codex-logs or try again after Codex answers.');
const MiB = 1024 ** 2;
const positive = usage => usage && Object.values(usage).some(Boolean);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function discover(groups, dir, depth = 3) {
  try {
    if (fs.realpathSync(dir) !== dir) throw changed;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory() && depth) discover(groups, file, depth - 1);
      if (entry.isDirectory() || entry.name.startsWith('.')) continue;
      const match = /^rollout-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-([^_]+)(_[\w-]+)?\.jsonl(\.zst)?$/.exec(entry.name);
      const group = match && groups.get(match[1]);
      if (!group) {
        // A well-formed UUID for a different thread needs no substring search.
        if (match && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(match[1])) continue;
        for (const [id, g] of groups) {
          if (entry.name.includes(id)) g.warnings.add('unknown-log-name');
        }
      } else if (match[3]) group.warnings.add('compressed-log');
      else if (!entry.isFile()) group.problem = 'broken-log';
      else {
        try { group.files.set(file, { listed: fs.lstatSync(file), branch: match[2] }); }
        catch { group.problem = 'broken-log'; }
      }
    }
  } catch (error) {
    if (depth === 3 && error.code === 'ENOENT') return;
    for (const group of groups.values()) group.problem = 'broken-log';
  }
}

// Assemble one line at a time, retaining the incomplete end only if it parses.
function* backwards(fd, size, budget, group) {
  let position = size, remaining = 256 * MiB;
  let pieces = [], length = 0, tail = true;
  while (position) {
    const n = Math.min(position, MiB, remaining, budget.left);
    if (!n) {
      group.problem = remaining === 0 ? 'file-limit' : 'export-limit';
      return;
    }
    const chunk = Buffer.allocUnsafe(n);
    budget.left -= n;
    remaining -= n;
    position -= n;
    if (fs.readSync(fd, chunk, 0, n, position) !== n) throw Error();
    let end = n;
    while (end) {
      const i = chunk.lastIndexOf(10, end - 1);
      const piece = chunk.subarray(i + 1, end);
      length += piece.length;
      if (length <= 8 * MiB) pieces.push(piece);
      if (i < 0 && position) break;
      if (length > 8 * MiB) group.problem = 'file-limit';
      else if (length) yield { bytes: Buffer.concat(pieces.reverse(), length), tail };
      pieces = [];
      length = 0;
      tail = false;
      end = Math.max(i, 0);
    }
  }
}

function counters(value) {
  if (!object(value)) throw changed;
  const usage = { inp: value.input_tokens, cached: value.cached_input_tokens,
    created: value.cache_write_input_tokens, outp: value.output_tokens };
  if (!Object.values(usage).every(n => typeof n === 'number')) throw changed;
  if (!Object.values(usage).every(n => Number.isSafeInteger(n) && n >= 0)
    || usage.cached + usage.created > usage.inp) return null;
  return usage;
}

function event({ bytes, tail }, group, doc) {
  let value;
  try {
    const decoded = decodeUtf8(bytes);
    if (decoded === null) {
      if (tail) new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
      if (!tail) return { damaged: true };
      return;
    }
    value = JSON.parse(decoded);
  } catch (error) {
    if (!tail || !(error instanceof SyntaxError)) return { damaged: true };
    return;
  }
  if (!object(value) || typeof value.type !== 'string') throw changed;
  let at;
  try { at = doc.time(value.timestamp); } catch { throw changed; }
  if (at === null) throw changed;
  const p = value.payload;
  const reading = value.type === 'event_msg' && p?.type === 'token_count';
  if (!reading && (p?.info?.last_token_usage !== undefined || p?.info?.total_token_usage !== undefined)) throw changed;
  if (value.type === 'session_meta') {
    if (!object(p)) throw changed;
    return { at, origin: !!(p.history_base || p.forked_from_id || p.parent_thread_id) };
  }
  if (value.type === 'event_msg' && (!object(p) || typeof p.type !== 'string')) throw changed;
  if (value.type === 'turn_context' || value.type === 'event_msg' && ['task_started', 'turn_started'].includes(p.type)) {
    if (value.type === 'turn_context' && object(p) && p.turn_id == null) return { at, context: null };
    if (typeof p?.turn_id !== 'string') throw changed;
    return { at, context: p.turn_id };
  }
  if (!reading || p.info === null) return;
  if (at < group.since && [p.info?.last_token_usage, p.info?.total_token_usage]
    .some(block => object(block) && block.cache_write_input_tokens === undefined)) return { at, invalid: true };
  const usage = counters(p.info?.last_token_usage), total = counters(p.info?.total_token_usage);
  if (!usage || !total) return { at, invalid: true };
  return { at, total, usage };
}

function scan(file, { listed, branch }, group, doc, budget) {
  if (fs.realpathSync(file) !== file) throw Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || listed.dev !== stat.dev || listed.ino !== stat.ino
      || fs.realpathSync(file) !== file || fs.lstatSync(file).ino !== stat.ino) throw Error();
    const key = stat.dev + ':' + stat.ino;
    if (budget.read.has(key)) return;
    budget.read.add(key);
    const events = [];
    let header = false;
    let prior;
    for (const line of backwards(fd, stat.size, budget, group)) {
      const e = event(line, group, doc);
      if (!e || e.at > doc.now && e.context === undefined && e.origin === undefined) continue;
      if (e.origin !== undefined) { header = e.origin; continue; }
      // Evidence of a response survives a later read failure or limit.
      // Only a complete scan can establish the amount for a turn.
      if (positive(e.usage) || positive(e.total)) budget.recognized = true;
      events.push(e);
      // Include a preceding counter and its context to catch a resume that
      // starts by replaying the previous turn's final measurement.
      if (e.context != null) {
        if (prior && !group.byId.has(e.context)) break;
        if (prior && prior.at < doc.from && group.onlyLive) break;
        prior = null;
      } else if (e.total && e.at < group.from) prior = e;
    }
    if (group.problem === 'file-limit' || group.problem === 'export-limit') return;
    const occurrences = new Map();
    let native, last, first, earlier = false;
    for (const e of events.reverse()) {
      if (e.context !== undefined) {
        if (e.context !== null && native !== e.context) {
          earlier = native !== undefined;
          first = true;
        }
        native = e.context ?? native ?? null;
        continue;
      }
      if (e.damaged) {
        if (native) group.bad.set(native, 'broken-log');
        else group.problem = 'broken-log';
        continue;
      }
      if (native === undefined && !group.problem) throw changed;
      const before = last;
      last = e;
      if (native == null) continue;
      if (e.invalid || before?.invalid) { group.bad.set(native, 'contradictory'); continue; }
      group.seen.add(native);
      const fields = Object.keys(e.total);
      const rising = before && fields.every(k => e.total[k] >= before.total[k]);
      const delta = rising ? Object.fromEntries(fields.map(k => [k, e.total[k] - before.total[k]])) : e.total;
      const differs = fields.some(k => delta[k] !== e.usage[k]);
      // A replay anchors the turn. A first rise can include a lost final response.
      const uncertain = before ? rising && positive(delta) && positive(e.usage) && differs
        : branch || header || earlier || differs;
      const unexplainedDrop = before && !rising && positive(delta) && differs && !group.bad.has(native);
      if (unexplainedDrop || first && uncertain) {
        if (e.at >= doc.from || group.byId.get(native)?.some(turn => !turn.open)) group.bad.set(native, 'ambiguous');
      }
      first = false;
      if (rising) e.usage = delta;
      if (e.usage.cached + e.usage.created > e.usage.inp) group.bad.set(native, 'contradictory');
      if (!positive(e.usage)) continue;
      // A reset may revisit an earlier vector. Match copies by occurrence within the turn.
      const vector = JSON.stringify([native, e.total]);
      const n = (occurrences.get(vector) ?? 0) + 1;
      occurrences.set(vector, n);
      const key = vector + ':' + n, previous = group.events.get(key);
      if (!previous || e.at < previous.at) group.events.set(key, { ...e, key, native });
      if (previous && JSON.stringify(e.usage) !== JSON.stringify(previous.usage)) group.bad.set(native, 'ambiguous');
    }
  } finally { fs.closeSync(fd); }
}

function sum(events) {
  const result = { inp: 0, cached: 0, created: 0, outp: 0 };
  for (const { usage } of events) {
    for (const key of Object.keys(result)) {
      result[key] += usage[key];
      if (!Number.isSafeInteger(result[key])) return null;
    }
  }
  return result;
}

function reconcile(doc, turn) {
  const { row, open, start, requests, total, problem } = turn;
  const inside = requests.filter(e => e.at >= doc.from);
  if (!open) {
    if (row.reason !== 'unsplit' && row.reason !== 'requests-unknown') return;
    if (total.reason !== 'requests-unknown' || problem || !requests.length) {
      if (!row.usage && problem) row.reason = problem;
      return;
    }
    const all = sum(requests);
    if (!all || Object.keys(all).some(k => all[k] !== total.usage[k])) return;
    const counted = row.usage ? requests : inside;
    if (counted.length) Object.assign(row, { state: 'final', reason: null, usage: sum(counted), requests: counted.length });
    return;
  }
  row.reason = problem ?? 'unavailable';
  if (problem || !inside.length || start === null || start > doc.now) return;
  const usage = sum(inside);
  if (!usage) { row.reason = 'contradictory'; return; }
  const last = inside.reduce((a, e) => a > e.at ? a : e.at, doc.from);
  if (!row.lastActivityAt || last > doc.time(row.lastActivityAt)) {
    row.lastActivityAt = doc.iso(last);
    row.active = doc.now - last <= 15n * doc.minute;
  }
  Object.assign(row, { state: 'live', reason: 'in-progress', usage, requests: inside.length });
}

export function readCodex(doc, roots) {
  const groups = new Map(), claims = new Map(), budget = { left: 1024 * MiB, read: new Set() };
  let required = false;
  for (const turn of doc.codex) {
    const { session, native, start, open, used } = turn;
    if (!session || typeof session !== 'string') { turn.problem = 'missing-log'; continue; }
    if (!groups.has(session)) groups.set(session, { files: new Map(), warnings: new Set(), byId: new Map(), events: new Map(),
      onlyLive: true, seen: new Set(), bad: new Map(), from: doc.now, since: doc.now });
    const group = groups.get(session);
    if (used) group.used = true;
    if (!native) { turn.problem = 'missing-log'; continue; }
    if (!group.byId.has(native)) group.byId.set(native, []);
    group.byId.get(native).push(turn);
    if (!open) group.onlyLive = false;
    if (start !== null && start < group.since) group.since = start;
    const since = start === null || open && start < doc.from ? doc.from : start - doc.minute;
    if (since < group.from) group.from = since;
  }
  const resolved = new Set();
  if (groups.size) for (const root of roots) {
    try { resolved.add(fs.realpathSync(root)); }
    catch (error) {
      if (error.code !== 'ENOENT') for (const group of groups.values()) group.problem = 'broken-log';
    }
  }
  for (const dir of resolved) discover(groups, dir);
  for (const group of groups.values()) {
    for (const warning of group.warnings) doc.issues[warning] = (doc.issues[warning] ?? 0) + 1;
    const warning = group.warnings.values().next().value;
    if (!group.files.size) group.problem ??= warning ?? 'missing-log';
    for (const [file, info] of group.files) {
      try {
        scan(file, info, group, doc, budget);
        if (group.used) required = true;
      } catch (error) {
        if (error === changed) throw error;
        group.problem = 'broken-log';
      }
    }
    for (const e of group.events.values()) {
      const turns = group.byId.get(e.native);
      if (!turns) continue;
      const previous = claims.get(e.key);
      if (previous || turns.length > 1) {
        for (const t of turns) t.problem = 'ambiguous';
        if (previous) previous.problem = 'ambiguous';
      } else {
        claims.set(e.key, turns[0]);
        turns[0].requests.push(e);
      }
    }
    for (const [native, turns] of group.byId) {
      for (const turn of turns) {
        turn.problem ??= group.problem ?? group.bad.get(native) ?? (turn.requests.length ? null : warning);
        if (!turn.problem && turn.used && !group.seen.has(native)) {
          turn.problem = 'no-reading';
          doc.issues['no-reading'] = (doc.issues['no-reading'] ?? 0) + 1;
        }
      }
    }
  }
  if (required && !budget.recognized) throw waiting;
  if (doc.issues['no-reading'] === doc.codex.filter(t => t.used).length) doc.issues['all-unread'] = 1;
  for (const turn of doc.codex) reconcile(doc, turn);
  return resolved;
}
