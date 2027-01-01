import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { defaults, fixture, iso, prefix, run } from './usage-fixture.mjs';

const read = (file) => fs.readFileSync(file, 'utf8');
const format = 'T3 changed its data format. Update the exporter for this version.';
const unavailable = 'Cannot read the T3 database. Make sure T3 is running.';
function preserve(f, message = format, preload) {
  function stop(suffix) {
    const { stdout, stderr } = f.collect({ status: 1, preload });
    assert.equal(stdout, '');
    assert.equal(stderr, 'Usage export failed. ' + message + ' ' + suffix + '\n');
  }
  stop('No file was written.');
  assert.ok(!fs.existsSync(f.out));
  fs.writeFileSync(f.out, 'previous');
  fs.utimesSync(f.out, 1, 1);
  stop('Kept the previous file.');
  assert.equal(read(f.out), 'previous');
  assert.equal(fs.statSync(f.out).mtimeMs, 1000);
}

const c = 'claudeAgent', x = 'codex', g = 'antigravity';
const amount = (inp) => ({ inp, cached: 2, created: 1, outp: 4 });
const total = (inputTokens) => ({
  usageStatus: 'complete', usageScope: 'main_agent', hasSubagents: false, inputTokens,
  cachedInputTokens: 2, cacheCreationTokens: 1, outputTokens: 4, models: [], reasoningTokens: 0,
});
const reading = (min) => ({ usedTokens: 900, maxTokens: 9000, inputTokens: 800,
  cachedInputTokens: 700, outputTokens: 30, updatedAt: iso(min) });
function done(id, provider, n, fields = {}) {
  const { start = -20, end = -18 } = fields;
  return { id, provider, start, end, steps: [end], reading: provider === g ? undefined : reading(end),
    total: total(n), usage: amount(n), reason: 'requests-unknown', ...fields };
}
function live(id, provider, start = -5, sign = -1, fields = {}) {
  return { id, provider, start, end: null, steps: [sign], reading: provider === g ? undefined : reading(sign),
    usage: null, reason: provider === g ? 'until-ended' : 'not-measured', last: sign,
    active: sign !== null && sign >= -15, ...fields };
}
const unknown = (reason) => ({ usage: null, reason });
const absent = { total: undefined, ...unknown('no-total') };
const edge = unknown('window-boundary');
const cross = unknown('unsplit');
const baseline = [
  done('base-c', c, 30, { start: -100, end: -95 }),
  done('base-x', x, 31, { start: -90, end: -85 }),
  done('base-g', g, 32, { start: -80, end: -75 }),
];

function compare(f, records, stop = false) {
  if (stop) return preserve(f);
  const doc = f.collect();
  const expected = records.filter(r => !r.hidden && !r.child);
  assert.equal(doc.rows.length, expected.length);
  assert.equal(doc.issues.subagents ?? 0, records.filter(r => r.child).length);
  for (const r of expected) {
    const row = doc.rows.find(v => v.runId === 'run:' + r.id);
    assert.deepEqual(row, {
      tid: r.thread ?? 'thread-' + r.id, turnId: r.noTurn ? null : r.id, runId: 'run:' + r.id,
      startedAt: iso(r.start), completedAt: iso(r.end), lastActivityAt: iso(r.last ?? null),
      active: r.active ?? false, model: r.provider + '-sample', effort: 'high', tier: 'default',
      ...r.settings, usage: r.usage, requests: null, reason: r.reason,
      state: r.usage ? 'incomplete' : r.reason === 'until-ended' ? 'pending' : 'unknown',
    }, r.id);
  }
  return doc;
}

const forms = [];
function form(name, ...turns) {
  forms.push({ name, turns });
}
form('three completed providers');
form('three open turns', live('rc', c), live('rx', x), live('rg', g));
form('new step during a long turn', live('rg', g, -50, -2));
form('quarter hour inclusive', live('rc', c, -50, -15, { steps: [-20] }), live('rg', g, -50, -15));
form('stale signs', live('rc', c, -60, -16, { steps: [-17] }), live('rx', x, -60, -16), live('rg', g, -60, -16));
form('weeks of silence', live('w', c, -30000, -29990));
const quiet = { reading: undefined, steps: [] };
form('awaiting start', live('p', x, null, null, { ...quiet, status: 'pending', runStatus: 'starting', requested: -0.2 }));
form('open goal', live('goal', null, -1, null, quiet));
form('closed goal', done('goal', null, 0, { start: -3, end: -2, ...quiet, ...absent }));
form('queue entry', live('q', c, null, null, { ...quiet, noTurn: true, runStatus: 'queued', requested: -0.2 }));
form('cancelled', done('x', c, 0, { status: 'cancelled', ...absent }));
const failed = { status: 'failed', total: { usageScope: 'main_agent', usageStatus: 'unavailable', hasSubagents: false },
  ...unknown('unavailable') };
form('failed without counters', done('x', g, 0, failed));
const partial = (n) => ({ ...total(n), usageStatus: 'partial' });
form('interrupted', done('x', x, 33, { status: 'interrupted', total: partial(33), reason: 'partial' }));
form('rollback', done('x', x, 34, { runStatus: 'rolled_back' }));
form('nested work', done('x', c, 35, { total: { ...total(35), hasSubagents: true }, reason: 'subagents' }));
form('session omitted', done('x', c, 36, { noSession: true }));
form('additional driver', done('n', 'nextAgent', 37), live('m', 'nextAgent'));
form('additional switches', done('x', c, 38, { options: [...defaults,
  { id: 'colour', value: { deep: true } }, { id: 'ultracode', value: false }] }));
form('extensions', done('x', c, 39, { extra: { brandNew: { a: 1 }, another: 'text' } }));
form('minute boundary', done('x', c, 40, { start: -179.5, end: -170, ...edge }),
  done('y', c, 41, { start: -179, end: -169 }));
form('spanning turns', ...[c, x, g].map((p, i) => done('xyz'[i], p, 42 + i,
  { start: -185, end: -170, ...i === 0 ? edge : cross })));
form('early Codex', done('x', x, 45, { start: -179.5, end: -170, ...edge }));
form('outside', done('x', c, 46, { start: -300, end: -290, hidden: true }));
form('unrelated steps', live('rg', g, -60, -30, { steps: [-30, { turn: 'somebody', time: iso(-1) },
  { turn: null, time: iso(-1) }] }));
form('step alone', live('rc', c, -5, -1, { reading: undefined }), live('rx', x, -5, -1, { reading: undefined }));
form('no recent reading', live('rc', c, -60, -30, { reading: undefined }), live('rx', x, -60, null, quiet));
form('only totals', done('x', x, 50, { reading: undefined }), done('y', c, 51, { reading: undefined }));
form('minimal reading', live('rc', c, -60, -1, { reading: { usedTokens: 5, updatedAt: iso(-1) }, steps: [-30] }));
for (const [provider, n, missing] of [[c, 52, 'cachedInputTokens'], [x, 53, 'cacheCreationTokens'], [g, 54, 'both']]) {
  const counters = total(n);
  for (const key of missing === 'both' ? ['cachedInputTokens', 'cacheCreationTokens'] : [missing]) delete counters[key];
  form('missing ' + missing, done('x', provider, n, { total: counters, ...unknown('unavailable') }));
}
form('partial input absent', done('x', x, 0, { status: 'failed', total: { ...partial(), inputTokens: undefined },
  ...unknown('unavailable') }));
form('partial output absent', done('x', c, 56, { status: 'interrupted', total: { ...partial(56), outputTokens: undefined },
  ...unknown('unavailable') }));
form('aborted', done('x', x, 0, { status: 'failed', ...absent }), done('y', c, 0, { status: 'interrupted', ...absent }));
form('inherit model', done('x', c, 57, { omitModel: true }));
const blank = { effort: null, tier: null };
form('options omitted', done('x', c, 58, { options: null, settings: blank }));
form('odd setting', done('x', c, 59, { options: [{ id: 'effort', value: 'very much indeed!' }, defaults[1]],
  settings: { effort: null } }));
form('empty native identifier', done('e', c, 70, { nativeId: null }));
for (const p of ['cursor', 'nextAgent']) form(p + ' omits totals', done('k', p, 0, absent));
form('open limit', live('l', c, -5, -1, { reading: { ...reading(-1), maxTokens: null } }));
form('one millisecond early', done('x', c, 72, { start: -179 - 1 / 60000, end: -170, ...edge }));
form('cache exceeds input', done('x', c, 71, { total: { ...total(71), cachedInputTokens: 90 }, ...unknown('contradictory') }));
for (const p of [c, x, g]) form('reject missing total ' + p, done('k', p, 0, absent));
form('reject selective loss', done('k', x, 0, absent), done('m', 'cursor', 0, absent));
form('reject missing status', done('k', 'nextAgent', 73, { total: { ...total(73), usageStatus: undefined } }));

for (const p of [c, x, g]) {
  for (const ms of [-1, 0, 1]) {
    const sign = -15 + ms / 60000;
    if (p !== g || ms) form(p + ' step ' + ms, live('step', p, -30, sign, { reading: undefined }));
    if (p !== g) form(p + ' reading ' + ms, live('reading', p, -30, sign, { steps: [] }));
  }
}
form('wrong run', live('other', g, -10, null, { steps: [{ run: 'other', time: iso(-1) }] }));
form('future only', live('future', c, -5, null, { steps: [1], reading: reading(1) }));
form('future and past', live('mixed', x, -60, -21, { steps: [-21, 1], reading: reading(1) }));
form('zero', done('zero', c, 0, { total: { ...total(0), cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0 },
  usage: { inp: 0, cached: 0, created: 0, outp: 0 } }));
form('negative', done('neg', x, -1, unknown('contradictory')));
form('different efforts', done('two', x, 10, { options: [...defaults, { id: 'reasoningEffort', value: 'low' }],
  settings: { effort: null } }));
for (const digits of [1, 9]) form('precision ' + digits, live('time', x, -5, -1,
  { steps: [], reading: { updatedAt: iso(-1).replace('000Z', '0'.repeat(digits) + 'Z') } }));
form('long completed turn', done('long', x, 7, { start: -670, end: -10, ...cross }));
form('out of order', done('a', c, 7), done('old', x, 8, { start: -3000, end: -2999, hidden: true }), done('b', g, 9));
form('separate child', done('child', c, 10, { child: true, thread: 'thread-base-c' }));
form('opening instant', done('open', c, 7, { start: -180, ...edge }), done('google', g, 7, { start: -180 }));
for (const { name, turns } of forms) test(name, t => {
  const f = fixture(t), records = [...baseline, ...turns];
  for (const r of records) f.turn(r);
  compare(f, records, name.startsWith('reject '));
});

const replay = [...baseline,
  done('c-new', c, 60), done('c-edge', c, 61, { start: -179.5, end: -170, ...edge }),
  done('c-cross', c, 62, { start: -185, end: -170, ...edge }),
  live('c-live', c, -40), live('c-read', c, -41, -2, { steps: [-30] }), live('c-wait', c, -42, -20, { steps: [-21] }),
  done('x-new', x, 63, { start: -19, end: -17 }), done('x-edge', x, 64, { start: -179.5, end: -170, ...edge }),
  done('x-cross', x, 65, { start: -185, end: -170, ...cross }),
  live('x-live', x, -39), live('x-read', x, -38, -2, { steps: [-30] }),
  done('goal', null, 0, { start: -6, end: -5, ...quiet, ...absent }),
  done('g-new', g, 66, { start: -16, end: -14 }), done('g-cross', g, 67, { start: -185, end: -170, ...cross }),
  live('g-live', g, -37), live('g-wait', g, -36, -20),
  done('u', g, 0, { start: -12, end: -11, ...failed }),
  done('z', c, 0, { start: -4, end: -3, status: 'cancelled', ...absent, options: [...defaults, { id: 'fastMode', value: false }] }),
];

const mutations = {
  turn: ['nativeTurnRef', 'tokenUsage', 'turnTokenUsage'],
  reference: ['driver', 'nativeId'], session: ['nativeThreadId'], reading: ['updatedAt'],
  total: ['usageStatus', 'hasSubagents', 'inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheCreationTokens'],
  run: ['modelSelection'], selection: ['model', 'options'], option: ['id', 'value'],
};
const renameOnly = [c, x, g, 'complete', 'effort', 'run running', 'turn running', 'turn completed', 'turn cancelled'];
function mutate(data, group, key, how) {
  const { turn, run } = data, selection = run.modelSelection;
  if (group === 'name') {
    const [kind, status] = key.split(' ');
    const field = kind === 'run' ? 'runStatus' : 'status';
    if (status && data[field] === status) data[field] = 'changed';
    if (turn.nativeTurnRef?.driver === key) turn.nativeTurnRef.driver = 'another';
    if (turn.turnTokenUsage?.usageStatus === key) turn.turnTokenUsage.usageStatus = 'changed';
    for (const opt of selection.options) if (opt.id === key) opt.id = 'changed';
    return;
  }
  const sources = { ...data, reference: turn.nativeTurnRef, reading: turn.tokenUsage, total: turn.turnTokenUsage, selection };
  for (const obj of group === 'option' ? selection.options : [sources[group]]) {
    if (obj?.[key] === undefined) continue;
    if (how === 'rename') obj.changed = obj[key];
    if (how === 'type') obj[key] = [42];
    else delete obj[key];
  }
}

function expected(r, key) {
  if (key === 'tokenUsage' && r.reading && r.end === null) {
    const last = Math.max(...r.steps);
    return { ...r, last, active: last >= -15 };
  }
  if (['cachedInputTokens', 'cacheCreationTokens'].includes(key) && r.usage) return { ...r, ...unknown('unavailable') };
  if (key === 'options' || key === 'value') return { ...r, settings: blank };
  if (key === 'effort') return { ...r, settings: { effort: null } };
  if (key === g && r.end === null && r.provider === g) return { ...r, reason: 'not-measured' };
  return r;
}
for (const [group, keys] of Object.entries({ ...mutations, name: renameOnly })) {
  for (const key of keys) for (const how of group === 'name' ? ['rename'] : ['rename', 'remove', 'type']) {
    const allowed = ['nativeId', 'nativeThreadId', c, x, g, 'effort', ...how === 'type' ? ['value']
      : ['tokenUsage', 'cachedInputTokens', 'cacheCreationTokens', 'options']];
    for (const recent of [false, true]) test([how, key, recent ? 'recent' : 'all'].join(' '), t => {
      const f = fixture(t);
      const records = structuredClone(replay).map(r => {
        const change = !recent || r.start >= -60;
        f.turn(structuredClone(r), change ? data => mutate(data, group, key, how) : undefined);
        return change ? expected(r, key) : r;
      });
      compare(f, records, !allowed.includes(key));
    });
  }
}
const changes = ['ALTER TABLE @turn_items DROP COLUMN updated_at',
  'DROP INDEX @turn_items_run_ordinal_idx; ALTER TABLE @turn_items DROP COLUMN run_id',
  'ALTER TABLE @turn_items DROP COLUMN provider_turn_id', 'DROP TABLE @turn_items'];
for (const time of ['7', "'private-marker-bad-time'", "''"]) {
  for (const where of ['', ' WHERE rowid=(SELECT max(rowid) FROM @turn_items WHERE run_id=\'run:g-live\')']) {
    changes.push('UPDATE @turn_items SET updated_at=' + time + where);
  }
}
for (const change of changes) test(change, t => {
  const f = fixture(t);
  for (const r of replay) f.turn(r);
  f.sql(change);
  compare(f, replay, true);
});

const hook = code => `import fs from 'node:fs'; import { syncBuiltinESMExports } from 'node:module';
  ${code}
  syncBuiltinESMExports();`;

// Interleave a writer once the reader owns a snapshot.
function duringRead(f, action) {
  return `import { DatabaseSync } from 'node:sqlite';
    import * as fs from 'node:fs';
    const path = ${JSON.stringify(f.path)}, prepare = DatabaseSync.prototype.prepare;
    let fired = false;
    DatabaseSync.prototype.prepare = function(sql, ...args) {
      if (!fired && this.isTransaction && prepare.call(this, 'PRAGMA query_only').get().query_only) {
        const before = prepare.call(this, 'SELECT count(*) n FROM effect_sql_migrations').get().n;
        fired = true;
        ${action}
        fs.writeFileSync(path + '.observed', String(before));
      }
      return prepare.call(this, sql, ...args);
    };`;
}

test('a concurrent commit leaves the read view stable', t => {
  const f = fixture(t);
  f.turn(live('first', x));
  const content = () => ['runs', 'run_attempts', 'provider_turns', 'turn_items'].map(name =>
    f.db.prepare('SELECT * FROM ' + prefix + name).all()).concat(f.db.prepare('PRAGMA integrity_check').all());
  const before = content();
  const doc = f.collect({ preload: duringRead(f, `
    const writer = new DatabaseSync(path);
    writer.exec("INSERT INTO effect_sql_migrations VALUES(29,NULL,'concurrent')");
    writer.close();`) });
  assert.equal(doc.migration, 28);
  assert.equal(read(f.path + '.observed'), '2');
  assert.equal(f.db.prepare('SELECT max(migration_id) m FROM effect_sql_migrations').get().m, 29);
  assert.deepEqual(content(), before);
  const bytes = () => [f.path, f.path + '-wal'].map(file => fs.readFileSync(file));
  const original = bytes();
  f.collect();
  for (const suffix of ['', '-wal', '-shm']) f.collect({ file: f.path + suffix, status: 1 });
  assert.deepEqual(bytes(), original);
  assert.deepEqual(content(), before);
});

test('missing files stay absent', t => {
  for (const suffix of ['', '-shm', '-wal']) {
    const f = fixture(t);
    fs.renameSync(f.path + suffix, f.path + '.moved');
    preserve(f, unavailable);
    assert.ok(!fs.existsSync(f.path + suffix));
  }
});

test('a locked store keeps the previous result', t => {
  const f = fixture(t);
  f.db.close();
  const writer = new DatabaseSync(f.path);
  try {
    writer.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE; DELETE FROM effect_sql_migrations');
    if (!fs.existsSync(f.path + '-shm')) fs.writeFileSync(f.path + '-shm', '');
    preserve(f, unavailable);
  } finally { writer.close(); }
});

for (const suffix of ['', '-wal', '-shm']) for (const replace of [false, true]) {
  test((replace ? 'replace ' : 'lose ') + 'database file ' + suffix, t => {
    for (const prior of [true, false]) {
      const f = fixture(t);
      if (prior) fs.writeFileSync(f.out, 'previous');
      const preload = duringRead(f, `
        const file = path + '${suffix}';
        fs.renameSync(file, file + '.old');
        if (${replace}) fs.copyFileSync(file + '.old', file);`);
      const before = fs.statSync(f.out, { throwIfNoEntry: false })?.mtimeMs;
      const result = f.collect({ status: 1, preload });
      assert.equal(read(f.path + '.observed'), '2');
      assert.ok(result.stderr.includes(unavailable));
      assert.equal(fs.statSync(f.out, { throwIfNoEntry: false })?.mtimeMs, before);
      if (prior) assert.equal(read(f.out), 'previous');
    }
  });
}

test('shutdown during preflight cannot create a new WAL', t => {
  const f = fixture(t);
  const preload = hook(`const stat = fs.lstatSync; let once = true;
    fs.lstatSync = (path, ...args) => {
      const result = stat(path, ...args);
      if (once && path.endsWith('-shm')) {
        once = false;
        for (const file of [path, path.slice(0, -4) + '-wal']) fs.renameSync(file, file + '.saved');
      }
      return result;
    };`);
  assert.ok(f.collect({ status: 1, preload }).stderr.includes(unavailable));
  assert.ok(!fs.existsSync(f.out));
  for (const suffix of ['-shm', '-wal']) {
    assert.ok(fs.existsSync(f.path + suffix + '.saved'));
    assert.ok(!fs.existsSync(f.path + suffix));
  }
});

test('history has a hard limit', t => {
  const f = fixture(t);
  f.sql(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<20001)
    INSERT INTO @provider_turns SELECT 't'||i, 'thread', NULL, 'completed', '${iso(-20)}', '${iso(-10)}',
    '{"nativeTurnRef":null}' FROM seq`);
  preserve(f, 'Too many turns. Choose a shorter window.');
});

for (const change of [
  'DROP TABLE effect_sql_migrations', "UPDATE effect_sql_migrations SET migration_id='bad'",
  'DROP TABLE @run_attempts', 'DROP INDEX @runs_recovery_idx', 'DROP INDEX @turn_items_run_ordinal_idx',
  'ALTER TABLE @provider_turns DROP COLUMN started_at',
  'ALTER TABLE @provider_turns ADD COLUMN new_time INTEGER; ALTER TABLE @provider_turns DROP COLUMN completed_at; ALTER TABLE @provider_turns RENAME COLUMN new_time TO completed_at',
  "UPDATE @provider_turns SET payload_json=CAST(x'FF' AS TEXT)",
  "UPDATE @provider_turns SET started_at='2026-02-31T12:00:00Z'",
  "UPDATE @provider_turns SET completed_at='private-marker-time'",
  "UPDATE @provider_turns SET payload_json=json_set(payload_json,'$.tokenUsage.updatedAt',7)",
  "UPDATE @runs SET payload_json='private-marker-malformed'",
]) test('layout guard ' + change, t => {
  const f = fixture(t);
  f.turn(baseline[0]);
  f.sql(change);
  preserve(f);
});
