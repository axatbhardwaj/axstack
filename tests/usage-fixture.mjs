import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export const now = Date.parse('2026-03-08T12:00:00Z');
export const iso = (m = 0) => m === null ? null : new Date(now + m * 60000).toISOString();
export const prefix = 'orchestration_v2_projection_';
export const command = 'runtime/usage/spend-export.mjs';
export const defaults = [{ id: 'effort', value: 'high' }, { id: 'serviceTier', value: 'default' }];
const privateText = /private-marker/;

export function run(home, args, status, preload = '') {
  const script = 'Date.now = () => ' + now + ';\n' + preload;
  const result = spawnSync(process.execPath, ['--no-warnings', '--import=data:text/javascript,' +
    encodeURIComponent(script), command, ...args], {
    encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH }, timeout: 30000,
  });
  assert.doesNotMatch(result.stdout + result.stderr, privateText);
  assert.equal(result.status, status, result.error?.message ?? result.stderr + result.stdout);
  return result;
}

export function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'private-marker-folder-'));
  const path = join(home, 'store'), out = join(home, 'export');
  const db = new DatabaseSync(path);
  t.after(() => {
    if (db.isOpen) db.close();
    fs.rmSync(home, { recursive: true, force: true });
  });
  const sql = (s) => db.exec(s.replaceAll('@', prefix));
  sql(`PRAGMA journal_mode=WAL;
    CREATE TABLE effect_sql_migrations(migration_id INTEGER, created_at, name TEXT);
    INSERT INTO effect_sql_migrations VALUES(27,NULL,'test'),(28,NULL,'test');
    CREATE TABLE @runs(run_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT, requested_at TEXT, completed_at TEXT, payload_json TEXT);
    CREATE INDEX @runs_recovery_idx ON @runs(status) WHERE status IN ('queued','preparing','starting','running','waiting');
    CREATE TABLE @run_attempts(attempt_id TEXT PRIMARY KEY, run_id TEXT, payload_json TEXT);
    CREATE INDEX @run_attempts_run_ordinal_idx ON @run_attempts(run_id);
    CREATE TABLE @provider_turns(provider_turn_id TEXT PRIMARY KEY, thread_id TEXT, run_attempt_id TEXT,
      status TEXT, started_at TEXT, completed_at TEXT, payload_json TEXT);
    CREATE INDEX @provider_turns_attempt_idx ON @provider_turns(run_attempt_id);
    CREATE TABLE @turn_items(run_id TEXT, provider_turn_id TEXT, ordinal INTEGER, updated_at TEXT);
    CREATE INDEX @turn_items_run_ordinal_idx ON @turn_items(run_id, ordinal);`);
  function insert(table, ...values) {
    const params = values.map(() => '?').join(',');
    db.prepare(`INSERT OR REPLACE INTO ${prefix}${table} VALUES(${params})`).run(...values);
  }
  function turn(record, change = () => {}) {
    const { id, provider, start, end, steps = [], options = structuredClone(defaults), thread = 'thread-' + id } = record;
    const runId = record.runId ?? 'run:' + id, attempt = 'attempt-' + id;
    const model = record.model ?? provider + '-sample';
    const run = { modelSelection: { model, options: options ?? undefined }, title: 'private-marker-title' };
    const turn = {
      nativeTurnRef: provider === null ? null : { driver: provider, nativeId: record.nativeId === null ? null : id },
      turnTokenUsage: record.total, tokenUsage: record.reading, model: record.omitModel ? undefined : model,
      message: 'private-marker-message', command: 'private-marker-command', content: 'private-marker-file',
      ...record.extra,
    };
    const session = { nativeThreadId: record.noSession ? undefined : record.session ?? 'private-marker-session' };
    const status = record.status ?? (end === null ? 'running' : 'completed');
    const data = { run, turn, session, status, runStatus: record.runStatus ?? status };
    change(data);
    if (!record.child) {
      insert('runs', runId, record.runThread ?? thread, data.runStatus, iso(record.requested ?? start), iso(end), JSON.stringify(run));
      if (!record.noTurn || record.attempt) insert('run_attempts', attempt, runId, JSON.stringify(session));
      if (record.noTurn) return;
    }
    insert('provider_turns', id, thread, record.child ? null : attempt, data.status, iso(start), iso(end), JSON.stringify(turn));
    for (const [i, step] of steps.entries()) {
      if (typeof step === 'number') insert('turn_items', runId, id, i, iso(step));
      else insert('turn_items', step.run ?? runId, 'turn' in step ? step.turn : id, i, step.time);
    }
  }
  function collect({ status = 0, host = 'alpha', file = out, args = [], preload } = {}) {
    const result = run(home, ['--host', host, '--out', file, '--db', path, ...args], status, preload);
    if (status) return result;
    assert.equal(result.stdout + result.stderr, '');
    const body = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(body, privateText);
    return JSON.parse(body);
  }
  return { home, path, db, sql, out, turn, collect };
}

export const context = (turn, at) => ({ type: 'turn_context', timestamp: iso(at), payload: { turn_id: turn } });
export function codex(total, at, input = 10, n = Math.max(1, Math.floor(total / 10))) {
  const usage = { input_tokens: input, cached_input_tokens: input ? 2 : 0, cache_write_input_tokens: input ? 1 : 0, output_tokens: input ? 4 : 0 };
  return { type: 'event_msg', timestamp: iso(at), payload: { type: 'token_count',
    info: { last_token_usage: usage, total_token_usage: { input_tokens: total, cached_input_tokens: 2 * n,
      cache_write_input_tokens: n, output_tokens: 4 * n } } } };
}
export const rollout = (f, session = 's', root = join(f.home, '.codex/sessions/2026/03/08')) =>
  join(root, 'rollout-2026-03-08T11-00-00-' + session + '.jsonl');
export function append(file, ...records) {
  fs.mkdirSync(dirname(file), { recursive: true });
  fs.appendFileSync(file, records.map(r => JSON.stringify(r) + '\n').join(''));
}

export function record(id, at, n = 1, turn = 'one', thread = 's', input = 10) {
  const block = (count, value) => ({ input_tokens: value, cached_input_tokens: 2 * count,
    cache_write_input_tokens: count, output_tokens: 4 * count, reasoning_output_tokens: count, total_tokens: value + 4 * count });
  return { type: 'token_usage_record', timestamp: iso(at), payload: {
    response_id: id, turn_id: turn, thread_id: thread, root_turn_id: turn, session_id: 'resume',
    usage: block(1, input), turn_token_usage: block(n, input * n), thread_token_usage: block(n + 5, input * (n + 5)),
  } };
}
