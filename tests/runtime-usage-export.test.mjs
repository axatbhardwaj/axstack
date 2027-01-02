import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { append, codex, context, defaults, fixture, iso, prefix, record, rollout, run } from './usage-fixture.mjs';

const read = (file) => fs.readFileSync(file, 'utf8');
const format = 'T3 changed its data format. Update the exporter for this version.';
const unavailable = 'Cannot read the T3 database. Make sure T3 is running.';
function preserve(source, message = format, preload) {
  for (const previous of [false, true]) {
    const f = typeof source === 'function' ? source() : source;
    if (previous) {
      fs.writeFileSync(f.out, 'previous');
      fs.utimesSync(f.out, 1, 1);
    }
    const { stdout, stderr } = f.collect({ status: 1, preload: f.preload ?? preload });
    const suffix = previous ? 'Kept the previous file.' : 'No file was written.';
    assert.equal(stdout, '');
    assert.equal(stderr, 'Usage export failed. ' + message + ' ' + suffix + '\n');
    if (previous) {
      assert.equal(read(f.out), 'previous');
      assert.equal(fs.statSync(f.out).mtimeMs, 1000);
    } else assert.ok(!fs.existsSync(f.out));
    f.verify?.();
  }
}

// A flat snapshot proves the layout without supplying any requests.
function projection(t) {
  const f = fixture(t), insert = f.turn;
  f.turn = (r, change) => {
    insert(r, change);
    if (r.provider !== x) return;
    const at = r.end ?? -2;
    append(rollout(f, r.session ?? 'private-marker-session'),
      context('earlier', at), codex(10, at), context(r.id, at), codex(10, at));
  };
  return f;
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
  const use = 'reading' in fields ? fields.reading : reading(sign);
  const pending = !fields.noTurn && (provider === c || provider === g);
  const missing = use?.inputTokens && use.updatedAt <= iso() ? 'no-reading' : 'unavailable';
  return { id, provider, start, end: null, steps: [sign], reading: provider === g ? undefined : reading(sign),
    usage: null, reason: pending ? 'until-ended' : provider === x ? missing : 'not-measured', last: sign,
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
  assert.equal(doc.issues.subagents ?? 0, records.filter(r => r.child || r.partialWithChildren).length);
  for (const r of expected) {
    const runId = r.runId ?? 'run:' + r.id, turnId = r.noTurn ? null : r.id;
    const row = doc.rows.find(v => v.runId === runId && v.turnId === turnId);
    assert.deepEqual(row, {
      tid: r.runThread ? null : r.thread ?? 'thread-' + r.id, turnId, runId,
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
form('early Codex', done('x', x, 45, { start: -179.5, end: -170 }));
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
form('missing total claudeAgent', done('k', c, 0, absent));
form('Claude missing total despite reversed times', done('k', c, 0, { ...absent, start: -10, end: -11 }));
form('reject malformed Claude total', done('k', c, 7, { total: { ...total(7), inputTokens: 'private-marker' } }));
for (const p of [x, g]) form('reject missing total ' + p, done('k', p, 0, absent));
form('reject selective loss', done('k', x, 0, absent), done('m', 'cursor', 0, absent));
form('reject missing status', done('k', 'nextAgent', 73, { total: { ...total(73), usageStatus: undefined }, ...unknown('unavailable') }));

for (const p of [c, x, g]) {
  for (const ms of [-1, 0, 1]) {
    const sign = -15 + ms / 60000;
    if (p !== g || ms) form(p + ' step ' + ms, live('step', p, -30, sign, { reading: undefined }));
    if (p !== g) form(p + ' reading ' + ms, live('reading', p, -30, sign, { steps: [] }));
  }
}
form('wrong run', live('other', g, -10, null, { steps: [{ run: 'other', time: iso(-1) }] }));
form('later within the same millisecond', live('ahead', x, -5, null, { steps: [],
  reading: { updatedAt: iso().replace('000Z', '000000001Z') } }));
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
form('empty readings', live('empty', c, -20, null, { reading: null, steps: [], total: null }));
form('wait for input', live('waiting', c, -10, -1, { runStatus: 'waiting' }));
form('fast setting', live('fast', x, -10, -1, { options: [...defaults, { id: 'fastMode', value: true }], settings: { tier: 'fast' } }));
form('no final timestamp', done('missing', c, 10, { status: 'completed', end: null, ...quiet, ...unknown('unavailable') }));
form('safe integer overflow', done('huge', c, 2 ** 53, unknown('contradictory')));

form('old Codex without a total', done('old', x, 0, { start: -57601, end: -57600, hidden: true, ...absent }));
form('future end', done('future', c, 10, { end: 1, ...unknown('unavailable') }));
form('reversed times', done('backwards', x, 10, { start: -10, end: -11, ...unknown('unavailable') }));
form('different threads', done('split', g, 10, { runThread: 'other-thread' }));
form('partial with children', done('nested', c, 10, {
  total: { ...partial(10), hasSubagents: true }, reason: 'partial', partialWithChildren: true,
}));
form('Codex at window start', done('at-start', x, 10, { start: -180 }));

const restart = { runId: 'run:shared', thread: 'thread-shared' };
const interrupted = done('first', g, 12, { ...restart, status: 'interrupted' });
const starting = live('second', g, null, null, {
  ...restart, ...quiet, requested: -17, runStatus: 'starting', noTurn: true, attempt: true, reason: 'not-measured',
});
form('restart between turns', interrupted, starting);
form('restart before a new attempt', interrupted, { ...starting, attempt: false });
form('restart after old work', done('first', g, 12, {
  ...restart, status: 'interrupted', start: -200, end: -190, hidden: true,
}), starting);
form('restart now running', interrupted, live('second', g, -17, -1, restart));
form('restart now pending', interrupted, live('second', g, null, null, {
  ...restart, ...quiet, status: 'pending', requested: -17, runStatus: 'starting',
}));
form('restart finished', interrupted, done('second', g, 14, { ...restart, start: -17, end: -2 }));
for (const { name, turns } of forms) test(name, t => {
  const f = projection(t), records = [...baseline, ...turns];
  for (const r of records) f.turn(r);
  compare(f, records, name.startsWith('reject '));
});

const replay = [...baseline,
  done('c-new', c, 60), done('c-edge', c, 61, { start: -179.5, end: -170, ...edge }),
  done('c-cross', c, 62, { start: -185, end: -170, ...edge }),
  live('c-live', c, -40), live('c-read', c, -41, -2, { steps: [-30] }), live('c-wait', c, -42, -20, { steps: [-21] }),
  done('x-new', x, 63, { start: -19, end: -17 }), done('x-edge', x, 64, { start: -179.5, end: -170 }),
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
    return { ...r, last, active: last >= -15, reason: r.provider === x ? 'unavailable' : r.reason };
  }
  if (['cachedInputTokens', 'cacheCreationTokens'].includes(key) && r.total?.usageStatus === 'complete') return { ...r, ...unknown('unavailable') };
  if (key === 'options' || key === 'value') return { ...r, settings: blank };
  if (key === 'effort') return { ...r, settings: { effort: null } };
  if (key === x && r.id === 'x-edge') return { ...r, ...edge };
  if (key === c && r.id === 'c-cross') return { ...r, ...cross };
  if (key === x && r.provider === x && r.end === null) return { ...r, reason: 'not-measured' };
  if ([c, g].includes(key) && r.end === null && r.provider === key) return { ...r, reason: 'not-measured' };
  return r;
}
for (const [group, keys] of Object.entries({ ...mutations, name: renameOnly })) {
  for (const key of keys) for (const how of group === 'name' ? ['rename'] : ['rename', 'remove', 'type']) {
    const allowed = ['nativeThreadId', c, x, g, 'effort', ...how === 'type' ? ['value']
      : ['tokenUsage', 'cachedInputTokens', 'cacheCreationTokens', 'options']];
    for (const recent of [false, true]) test([how, key, recent ? 'recent' : 'all'].join(' '), t => {
      const f = projection(t);
      const records = structuredClone(replay).map(r => {
        const change = !recent || r.start >= -60;
        f.turn(structuredClone(r), change ? data => mutate(data, group, key, how) : undefined);
        return change ? expected(r, key) : r;
      });
      if (key === 'nativeThreadId') {
        const witness = done('witness', x, 12, { session: 'witness' });
        f.turn(witness);
        records.push(witness);
        for (const r of records) if (r.provider === x && !r.usage && (!recent || r.start >= -60)) r.reason = 'missing-log';
      }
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
  const f = projection(t);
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
  const f = projection(t);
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
    preserve(() => {
      const f = fixture(t);
      f.preload = duringRead(f, `
        const file = path + '${suffix}';
        fs.renameSync(file, file + '.old');
        if (${replace}) fs.copyFileSync(file + '.old', file);`);
      f.verify = () => assert.equal(read(f.path + '.observed'), '2');
      return f;
    }, unavailable);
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
  preserve(f, unavailable, preload);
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
  "DELETE FROM @provider_turns; UPDATE @runs SET status='changed'",
  "UPDATE @provider_turns SET status='changed'",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.nativeTurnRef.driver')",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.turnTokenUsage.hasSubagents')",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.turnTokenUsage.inputTokens')",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.turnTokenUsage.outputTokens')",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.turnTokenUsage.usageStatus')",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.nativeTurnRef')",
  "UPDATE @provider_turns SET payload_json=json_remove(payload_json,'$.tokenUsage.updatedAt')",
  "UPDATE @runs SET payload_json=json_remove(payload_json,'$.modelSelection.model')",
  "UPDATE @runs SET payload_json=json_remove(payload_json,'$.modelSelection.options[0].value')",
  "UPDATE @runs SET payload_json=json_remove(payload_json,'$.modelSelection.options[0].id')",
  'DROP TABLE effect_sql_migrations', "UPDATE effect_sql_migrations SET migration_id='bad'",
  'DROP INDEX @run_attempts_run_ordinal_idx', 'DROP INDEX @provider_turns_attempt_idx',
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
  f.turn(done('cancel', c, 0, { status: 'cancelled', ...absent }));
  f.turn(done('after', c, 30, { thread: 'thread-cancel', start: -17, end: -15 }));
  f.sql(change);
  preserve(f);
});

test('only classified columns and payload properties are read', t => {
  const f = projection(t);
  for (const r of replay) f.turn(r);
  append(rollout(f, 'private-marker-session'), meta({}));
  append(rollout(f), record('a', -1));
  f.turn(start());
  const trace = join(f.home, 'access');
  f.collect({ preload: `import { DatabaseSync, constants } from 'node:sqlite';
    import { appendFileSync } from 'node:fs';
    const log = line => appendFileSync(${JSON.stringify(trace)}, line + '\\n');
    const prepare = DatabaseSync.prototype.prepare;
    let installed = false;
    DatabaseSync.prototype.prepare = function(...args) {
      if (!installed) {
        this.setAuthorizer((action, table, column) => {
          if (action === constants.SQLITE_READ && column) log(table.replace('${prefix}', '') + '.' + column);
          return constants.SQLITE_OK;
        });
        installed = true;
      }
      return prepare.apply(this, args);
    };
    const parse = JSON.parse;
    function trace(obj, path) {
      if (!obj || typeof obj !== 'object') return obj;
      if (Array.isArray(obj)) return obj.map(v => trace(v, path));
      return new Proxy(obj, { get(target, key) {
        log(path + '.' + String(key));
        return trace(target[key], path + '.' + String(key));
      } });
    }
    JSON.parse = (...args) => {
      const obj = parse(...args);
      return trace(obj, obj.modelSelection ? 'run' : obj.timestamp ? 'log' : obj.nativeThreadId ? 'attempt' : 'turn');
    };` });
  const classified = {
    pragma_table_info: 'name type', effect_sql_migrations: 'migration_id ROWID',
    runs: 'run_id thread_id status payload_json ROWID',
    run_attempts: 'run_id attempt_id payload_json', attempt: 'nativeThreadId',
    provider_turns: 'provider_turn_id thread_id run_attempt_id status started_at completed_at payload_json ROWID',
    turn_items: 'provider_turn_id run_id updated_at',
    run: 'modelSelection', 'run.modelSelection': 'model options', 'run.modelSelection.options': 'id value',
    turn: 'nativeTurnRef tokenUsage turnTokenUsage model', 'turn.nativeTurnRef': 'driver nativeId',
    log: 'type timestamp payload', 'log.payload.info': 'last_token_usage total_token_usage',
    'log.payload': 'type turn_id info history_base forked_from_id parent_thread_id thread_id response_id usage turn_token_usage',
    ...Object.fromEntries(['usage', 'turn_token_usage'].map(k => ['log.payload.' + k,
      'input_tokens cached_input_tokens cache_write_input_tokens output_tokens total_tokens reasoning_output_tokens'])),
    ...Object.fromEntries(['last', 'total'].map(k => ['log.payload.info.' + k + '_token_usage',
      'input_tokens cached_input_tokens cache_write_input_tokens output_tokens'])),
    'turn.tokenUsage': 'updatedAt inputTokens outputTokens cachedInputTokens cacheCreationTokens', 'turn.turnTokenUsage': mutations.total.join(' '),
  };
  const allowed = Object.entries(classified).flatMap(([path, names]) => names.split(' ').map(key => path + '.' + key));
  const accesses = new Set(read(trace).trim().split('\n'));
  assert.deepEqual([...accesses].filter(key => !allowed.includes(key)), []);
  assert.ok(accesses.has('log.payload.response_id'));
  for (const key of ['log.payload.history_base', 'log.payload.info.last_token_usage.input_tokens', 'turn.nativeTurnRef.driver', 'turn_items.updated_at', 'run.modelSelection.options.value']) {
    assert.ok(accesses.has(key), key);
  }
});

const states = 'final live pending unknown incomplete';
const reasons = 'invalid unavailable subagents partial requests-unknown no-total not-measured until-ended ' +
  'legacy-counter window-boundary unsplit contradictory in-progress overlap ambiguous missing-log broken-log no-reading compressed-log unknown-log-name file-limit export-limit';
test('the private schema is closed and the hand tally excludes uncertain rows', t => {
  const f = projection(t);
  for (const r of replay) f.turn(r);
  const doc = compare(f, replay);
  assert.deepEqual(Object.keys(doc).sort(), ['exportedAt', 'format', 'host', 'hours', 'issues', 'migration', 'rows']);
  for (const key of Object.keys(doc)) assert.equal(read(f.out).split('"' + key + '":').length, 2);
  assert.deepEqual([doc.format, doc.hours, doc.host, doc.exportedAt], ['axstack-spend-export/2', 3, 'alpha', iso()]);
  assert.equal(doc.rows.reduce((sum, row) => sum + (row.usage?.inp ?? 0), 0), 346);
  for (const key of Object.keys(doc.issues)) assert.ok(reasons.split(' ').includes(key));
  for (const row of doc.rows) {
    assert.ok(states.split(' ').includes(row.state));
    assert.ok(reasons.split(' ').includes(row.reason));
    for (const id of [row.runId, row.tid, row.turnId]) assert.match(id, /^[a-zA-Z0-9][a-zA-Z0-9_.:%-]{0,1023}$/);
  }
});

test('unexpected settings and identifiers stay private', t => {
  const f = projection(t);
  f.turn(live('../private-marker-id', x, -5, -1, { model: 'private-marker-model!',
    options: [{ id: 'effort', value: 'private-marker-effort' }, { id: 'serviceTier', value: '../private-marker-tier' }] }));
  const [r] = f.collect().rows;
  assert.deepEqual([r.model, r.effort, r.tier, r.tid, r.turnId, r.runId], Array(6).fill(null));
});

test('refuse unsafe destinations and leave no partial writes', t => {
  const f = fixture(t);
  f.collect();
  assert.equal(fs.statSync(f.out).mode & 0o777, 0o600);
  const copy = read(f.out);
  const link = join(f.home, 'link'), alias = join(f.home, 'alias');
  fs.symlinkSync(f.out, link);
  fs.linkSync(f.path, alias);
  for (const file of [link, alias, f.home]) f.collect({ status: 1, file });
  const before = fs.readdirSync(f.home);
  const preload = hook(`fs.renameSync = () => { throw Error('private-marker-failure') };`);
  f.collect({ status: 1, preload });
  assert.deepEqual(fs.readdirSync(f.home), before);
  assert.equal(read(f.out), copy);
});

test('arguments and the default database location', t => {
  const f = fixture(t);
  f.collect({ status: 1, host: '../private-marker-host' });
  for (const args of [['--hours', '0'], ['--hours', '24'], ['--hours', '1.5'], ['--private-marker-argument']]) {
    f.collect({ status: 1, args });
    assert.ok(!fs.existsSync(f.out));
  }
  fs.mkdirSync(join(f.home, '.t3/userdata'), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) fs.linkSync(f.path + suffix, join(f.home, '.t3/userdata/statev2.sqlite' + suffix));
  run(f.home, ['--out', f.out, '--host', 'local', '--hours', '2'], 0);
  assert.equal(JSON.parse(read(f.out)).hours, 2);
});

test('help identifies every state, limitation and reason', t => {
  const { stdout } = run(fixture(t).home, ['--help'], 0);
  assert.match(stdout, /Claude and Google.*turn ends/);
  assert.match(stdout, /reads no Claude log/);
  for (const word of (states + ' ' + reasons).split(' ')) assert.ok(stdout.split(/[^a-z-]+/).includes(word), word);
  for (const phrase of ['axstack-spend-export/2', '15 minutes', '3 hours', '24 hours', '60 seconds', 'Google', '20,000']) {
    assert.ok(stdout.includes(phrase), phrase);
  }
});

for (const provider of [c, x, g]) test(provider + ' completion replaces live measurements exactly once', t => {
  const f = projection(t);
  const first = live('first', provider, -20);
  f.turn(first);
  assert.deepEqual(compare(f, [first]), f.collect());
  const finished = done('first', provider, 75, { end: -1 });
  const next = live('next', provider, -1, -1, { thread: 'thread-first' });
  f.turn(finished);
  f.turn(next);
  compare(f, [finished, next]);
});

test('query plans restrict history to newest rows and use indexes for live work', t => {
  const f = fixture(t);
  f.turn(live('ancient', g, -30000));
  f.turn(done('ended', c, 10, { start: -29000, end: -28990 }));
  f.sql(`WITH RECURSIVE seq(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM seq WHERE i<20000)
    INSERT INTO @runs SELECT 'past-'||i, 'thread', 'completed', NULL, NULL, '{}' FROM seq;
    INSERT INTO @provider_turns SELECT run_id, thread_id, NULL, 'completed', '${iso(-2000)}',
      '${iso(-1999)}', '{"nativeTurnRef":null}' FROM @runs WHERE run_id LIKE 'past-%';`);
  const trace = join(f.home, 'plans');
  const doc = f.collect({ preload: `import { DatabaseSync } from 'node:sqlite';
    import { appendFileSync } from 'node:fs';
    const prepare = DatabaseSync.prototype.prepare;
    DatabaseSync.prototype.prepare = function(sql) {
      if (sql.includes('${prefix}') || sql.includes('effect_sql_migrations')) {
        const plan = prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all().map(row => row.detail);
        appendFileSync(${JSON.stringify(trace)}, JSON.stringify({ sql, plan }) + '\\n');
      }
      return prepare.call(this, sql);
    };` });
  assert.deepEqual(doc.rows.map(row => [row.turnId, row.active]), [['ancient', true]]);
  const plans = read(trace).trim().split('\n').map(line => JSON.parse(line));
  const scans = [];
  for (const { sql, plan } of plans) {
    for (const detail of plan) {
      assert.doesNotMatch(detail, /AUTOMATIC|TEMP B-TREE/);
      if (!detail.startsWith('SCAN ')) continue;
      const newest = /ORDER BY (?:\w+\.)?rowid DESC LIMIT (\d+)/i.exec(sql);
      if (!newest || Number(newest[1]) > 20001 || /\bWHERE\b/i.test(sql)) scans.push(detail);
    }
  }
  assert.deepEqual(scans, []);
  const details = plans.flatMap(query => query.plan).join('\n');
  assert.match(details, /SEARCH .*runs_recovery_idx/);
  assert.match(details, /SEARCH .*turn_items_run_ordinal_idx/);
  assert.match(details, /SEARCH .*\(run_attempt_id=\?\)/);
  assert.match(details, /SEARCH .*\(run_id=\?\)/);
  f.sql("UPDATE @runs SET status='legacy' WHERE run_id='run:ended'");
  assert.deepEqual(f.collect(), doc);
});

test('history stops after exactly 32 consecutive old starts', t => {
  const f = fixture(t);
  f.turn(done('visible', c, 10));
  for (let i = 0; i < 32; i++) {
    f.turn(done('old' + i, c, 10, { start: -2000, end: -1999 }));
    if (i >= 30) assert.equal(f.collect().rows.length, 31 - i);
  }
  assert.match(run(f.home, ['--help'], 0).stdout, /32/);
});

const start = (id = 'one', session = 's') => live(id, x, -200, null, { session, ...quiet });
const finish = (input = 30) => done('one', x, input, { start: -200, end: -5, session: 's',
  total: { ...total(input), cachedInputTokens: 6, cacheCreationTokens: 3, outputTokens: 12 } });
test('Codex split includes the opening instant and requires full agreement', t => {
  const f = fixture(t);
  append(rollout(f), context('one', -200), codex(10, -190), codex(20, -180), codex(30, -100));
  append(rollout(f), record('a', -190), record('b', -180, 2), record('c', -100, 3));
  for (const [turn, state] of [[start(), 'live'], [finish(), 'final'], [finish(40), 'unknown']]) {
    f.turn(turn);
    const [row] = f.collect().rows;
    assert.equal(row.state, state);
    if (state === 'unknown') assert.deepEqual([row.reason, row.usage, row.requests], ['unsplit', null, null]);
    else assert.deepEqual([row.usage, row.requests], [{ inp: 20, cached: 4, created: 2, outp: 8 }, 2]);
  }
});

test('Codex activity uses only available signs through the snapshot', t => {
  const f = fixture(t);
  f.turn({ ...start('missing', 'none'), steps: [-5] });
  for (const age of [14, 15, 16]) {
    const id = 'turn' + age;
    f.turn(start(id, id));
    append(rollout(f, id), record('a', -age, 1, id, id), record('b', 1, 2, id, id));
  }
  for (const r of f.collect().rows) {
    if (r.turnId === 'missing') assert.deepEqual([r.usage, r.reason, r.lastActivityAt], [null, 'missing-log', iso(-5)]);
    else {
      const age = Number(r.turnId.slice(4));
      assert.deepEqual([r.requests, r.active, r.lastActivityAt], [1, age <= 15, iso(-age)]);
    }
  }
});

const changed = 'Codex changed its data format. Update the exporter for this version.';
for (const open of [false, true]) test('Codex flags missing request evidence, open=' + open, t => {
  const f = fixture(t);
  f.turn(open ? { ...start(), reading: reading(-1) } : { ...finish(), start: -30 });
  append(rollout(f));
  assert.deepEqual(f.collect().issues, { 'no-reading': 1, 'all-unread': 1 });
  append(rollout(f), context('one', -30), codex(10, -10), codex(20, -8), codex(30, -5));
  if (open) append(rollout(f), record('a', -10), record('b', -8, 2), record('c', -5, 3));
  assert.equal(f.collect().rows[0].requests, 3);
});

test('neither a quiet host nor a late reading for an expired turn waits', t => {
  const f = fixture(t);
  f.turn(done('c', c, 10));
  f.turn(done('g', g, 20));
  const before = f.collect();
  f.turn({ ...finish(), end: -181 });
  append(rollout(f), context('one', -200), codex(10, -180));
  assert.deepEqual(f.collect(), before);
});

test('Codex conflicts and invalid counts never yield a smaller amount', t => {
  const f = fixture(t);
  for (const id of ['a', 'b']) {
    f.turn({ ...start(id, id), nativeId: 'one' }, d => { d.turn.nativeTurnRef.nativeId = 'one'; });
    append(rollout(f, id), record('a', -10, 2, 'one', id), record('a', -9, 2, 'one', id, 11));
  }
  f.turn(start('bad', 'bad'));
  append(rollout(f, 'bad'), record('bad', -1, 1, 'bad', 'bad', 1));
  for (const row of f.collect().rows) {
    assert.equal(row.usage, null);
    assert.equal(row.reason, row.turnId === 'bad' ? 'contradictory' : 'ambiguous');
  }
});

test('each byte of an unfinished Codex record preserves earlier answers', t => {
  const f = fixture(t), line = JSON.stringify(record('last', -1, 21, 'cut0000', 'cut0000'));
  for (let i = 0; i <= line.length; i++) {
    const id = 'cut' + String(i).padStart(4, '0');
    f.turn({ ...start(id, id), start: -30 });
    append(rollout(f, id), ...Array.from({ length: 20 }, (_, j) => record(String(j), j - 25, j + 1, id, id)));
    fs.appendFileSync(rollout(f, id), line.replaceAll('cut0000', id).slice(0, i));
  }
  const doc = f.collect();
  assert.equal(doc.rows.length, line.length + 1);
  for (const r of doc.rows) assert.equal(r.requests, Number(r.turnId.slice(3)) === line.length ? 21 : 20);
});

const task = { type: 'event_msg', timestamp: iso(-30), payload: { type: 'task_started', turn_id: 'one' } };
const counterFields = ['input_tokens', 'cached_input_tokens', 'cache_write_input_tokens', 'output_tokens'];
const logFields = ['type', 'timestamp', 'payload', 'payload.type', 'payload.info',
  ...['last_token_usage', 'total_token_usage'].flatMap(block =>
    ['', ...counterFields.map(key => '.' + key)].map(tail => 'payload.info.' + block + tail))];
for (const recent of [true, false]) for (const cancelled of [true, false]) {
  test('Codex layout changes, recent=' + recent + ', cancelled=' + cancelled, t => {
    const f = fixture(t), file = rollout(f);
    f.turn({ ...finish(), start: -30 });
    if (cancelled) f.turn(done('cancel', x, 0, { session: 's', status: 'cancelled', start: -4, end: -1, ...absent }));
    const probe = lines => {
      fs.rmSync(f.out, { force: true });
      fs.rmSync(file, { force: true });
      append(file, ...recent ? [context('old', -100), codex(10, -95)] : [], ...lines);
      const bytes = [file, f.path, f.path + '-wal'].map(path => fs.readFileSync(path));
      f.verify = () => assert.deepEqual([file, f.path, f.path + '-wal'].map(path => fs.readFileSync(path)), bytes);
      preserve(f, changed);
    };
    for (const [record, paths] of [[codex(20, -8), logFields], [task, ['payload.turn_id', 'payload.type']],
      [context('one', -30), ['payload.turn_id', 'type']]]) {
      for (const path of paths) for (const mode of ['remove', 'rename', 'type']) {
        if (record.type === 'turn_context' && mode !== 'type' && (path === 'payload.turn_id' || recent)) continue;
        const copy = structuredClone(record), parts = path.split('.'), key = parts.pop();
        const obj = parts.reduce((v, k) => v[k], copy);
        if (mode === 'rename') obj.changed = obj[key];
        if (mode === 'type') obj[key] = ['private-marker-value'];
        else delete obj[key];
        if (key === 'cache_write_input_tokens' && mode !== 'type') {
          fs.rmSync(file, { force: true });
          append(file, task, copy);
          assert.equal(f.collect().issues['legacy-counter'], 1);
          continue;
        }
        probe(record.payload.info ? [task, copy] : [copy, codex(20, -8)]);
      }
    }
    for (const field of ['type', 'payload']) {
      const reading = codex(20, -8);
      (field === 'type' ? reading : reading.payload).type = 'new-kind';
      probe([task, reading]);
    }
    if (!recent) probe([{ ...task, payload: { ...task.payload, type: 'new-kind' } }, codex(20, -8)]);
    if (!recent) probe([{ ...context('one', -30), type: 'new-kind' }, codex(20, -8)]);
    probe([42]);
    if (!recent) probe([codex(20, -8)]);
    probe([task, { ...codex(20, -8), timestamp: 'invalid' }]);
  });
}

test('Codex damage and links cannot publish a smaller sum', t => {
  const f = fixture(t), folder = join(f.home, 'logs'), file = rollout(f, 's', folder);
  const args = ['--codex-logs', folder, '--codex-logs', join(f.home, 'more')];
  f.turn(start());
  append(file, task, codex(10, -12));
  fs.appendFileSync(file, 'private-marker-command\n');
  append(file, codex(20, -2));
  const check = () => {
    const [row] = f.collect({ args }).rows;
    assert.equal(row.usage, null);
    assert.match(row.reason, /broken-log|missing-log/);
  };
  check();
  f.collect({ args, file: join(folder, 'output'), status: 1 });
  const alias = join(f.home, 'alias');
  fs.symlinkSync(folder, alias);
  f.collect({ args: ['--codex-logs', alias], file: join(folder, 'output'), status: 1 });
  const outside = join(f.home, 'private-marker-copy');
  fs.renameSync(file, outside);
  append(outside, task, codex(30, -1));
  fs.symlinkSync(outside, file);
  check();
  fs.unlinkSync(file);
  append(file, record('a', -5));
  const bytes = () => [file, f.path, f.path + '-wal'].map(path => fs.readFileSync(path));
  const before = bytes();
  assert.equal(f.collect({ args }).rows[0].requests, 1);
  assert.deepEqual(bytes(), before);
});

test('file and export limits erase dependent live amounts', t => {
  const f = fixture(t);
  for (let i = 0; i < 5; i++) {
    const id = 'large' + i, file = rollout(f, id);
    f.turn({ ...start(id, id), reading: reading(-1) });
    append(file, context(id, -90));
    fs.truncateSync(file, 257 * 1024 ** 2);
    fs.appendFileSync(file, '\n');
    append(file, record('a', -1, 1, id, id));
  }
  const { rows } = f.collect();
  assert.deepEqual([...new Set(rows.map(r => r.reason))].sort(), ['export-limit', 'file-limit']);
  assert.ok(rows.every(r => r.usage === null && r.requests === null));
});

test('flat totals with changed last usage cannot prove a live answer', t => {
  const f = fixture(t), original = codex(10, -10), conflict = structuredClone(original);
  f.turn(start());
  conflict.payload.info.last_token_usage.input_tokens = 9;
  append(rollout(f), task, original, conflict);
  const [row] = f.collect().rows;
  assert.deepEqual([row.usage, row.requests], [null, null]);
});

test('a missing native reference affects only the dependent Codex measurement', t => {
  const f = fixture(t);
  f.turn({ ...start(), nativeId: null });
  f.turn({ ...finish(), id: 'two', start: -30, nativeId: null });
  append(rollout(f), task, codex(10, -10));
  const result = f.collect().rows;
  assert.deepEqual(result.map(r => [r.usage?.inp, r.requests]), [[undefined, null], [30, null]]);
});

test('a failed second file in a Codex session cannot hide use', t => {
  const f = fixture(t), other = rollout(f, 's', join(f.home, '.codex/archived_sessions'));
  f.turn(start());
  append(rollout(f), record('a', -10));
  append(other, record('b', -1, 2));
  assert.equal(f.collect().rows[0].requests, 2);
  const preload = hook(`const open = fs.openSync;
    fs.openSync = (file, ...args) => {
      if (file === ${JSON.stringify(other)}) throw Error('private-marker-failure');
      return open(file, ...args);
    };`);
  const [row] = f.collect({ preload }).rows;
  assert.deepEqual([row.usage, row.reason], [null, 'broken-log']);

  f.turn(finish());
  append(rollout(f), context('one', -200), codex(10, -190), codex(20, -10), codex(30, -5));
  const roots = ['.codex/sessions', 'middle', '.codex/archived_sessions'].map(dir => join(f.home, dir));
  append(rollout(f, 's', roots[1]), 'x'.repeat(9 * 1024 ** 2));
  const args = roots.flatMap(dir => ['--codex-logs', dir]);
  assert.equal(f.collect({ args, preload }).rows[0].reason, 'broken-log');
});

test('zero Codex readings followed by a rise prove no live answers', t => {
  const f = fixture(t), zero = codex(100, -5);
  f.turn(start());
  for (const key of counterFields) zero.payload.info.last_token_usage[key] = 0;
  append(rollout(f), context('old', -210), codex(100, -209), task, zero);
  assert.equal(f.collect().rows[0].usage, null);
  append(rollout(f), codex(100, -4), codex(110, -2));
  assert.equal(f.collect().rows[0].reason, 'unavailable');
});

test('partial and nested T3 amounts keep their marks even with matching requests', t => {
  const f = fixture(t);
  for (const [id, extra] of [['partial', { usageStatus: 'partial' }], ['subagents', { hasSubagents: true }]]) {
    f.turn(done(id, x, 10, { session: id, total: { ...total(10), ...extra } }));
    append(rollout(f, id), context(id, -20), codex(10, -18 + 0.9 / 60));
  }
  for (const row of f.collect().rows) assert.deepEqual([row.reason, row.requests, row.usage], [row.turnId, null, amount(10)]);
});

test('positive T3 input still requires a Codex request when a cache count is absent', t => {
  const f = fixture(t);
  f.turn(done('one', x, 10, { session: 's', total: { ...total(10), cachedInputTokens: undefined } }));
  append(rollout(f));
  assert.equal(f.collect().issues['no-reading'], 1);
});

test('an oversized line alone provides no request evidence', t => {
  const f = fixture(t);
  f.turn({ ...start(), reading: reading(-1) });
  append(rollout(f), task, { type: 'image', timestamp: iso(-5), payload: 'x'.repeat(9 * 1024 ** 2) });
  assert.equal(f.collect().rows[0].reason, 'file-limit');
});

for (const mode of ['home link', 'root link', 'alias', 'hard link', 'dangling']) test('Codex folder ' + mode, t => {
  const f = fixture(t), root = join(f.home, 'logs'), link = join(f.home, '.codex');
  const folder = mode === 'home link' ? join(root, 'sessions') : root;
  const args = mode === 'home link' ? [] : ['--codex-logs', link];
  f.turn(mode === 'dangling' ? start() : { ...start(), reading: reading(-1) });
  const file = rollout(f, 's', folder);
  append(file, record('a', -5));
  if (mode === 'hard link') {
    fs.mkdirSync(link);
    fs.linkSync(file, rollout(f, 's', link));
  } else fs.symlinkSync(mode === 'dangling' ? root + '-missing' : root, link);
  if (mode === 'alias' || mode === 'hard link') args.push('--codex-logs', root);
  const preload = hook(`const read = fs.readSync; let calls = 0;
    fs.readSync = (...args) => {
      if (args[4] === 0 && ++calls > 1) throw Error('repeated file read');
      return read(...args);
    };`);
  const doc = f.collect({ args, preload });
  assert.deepEqual(doc.issues, {});
  const row = doc.rows[0];
  if (mode === 'dangling') return assert.equal(row.reason, 'missing-log');
  assert.deepEqual([row.requests, row.usage], [1, amount(10)]);
  if (mode === 'root link') for (const dir of [link, root]) f.collect({ args, file: join(dir, 'out'), status: 1 });
});

const meta = payload => ({ type: 'session_meta', timestamp: iso(-250), payload });
function mixed(t) {
  const f = fixture(t);
  f.turn(done('claude', c, 10));
  f.row = (options, id = 'one') => f.collect(options).rows.find(r => r.turnId === id);
  return f;
}

for (const origin of ['rollback', 'history_base', 'parent_thread_id', 'forked_from_id', 'copy']) {
  test('Codex inherited history via ' + origin, t => {
    const f = mixed(t), rollback = origin === 'rollback', copy = origin === 'copy';
    const file = rollout(f, rollback ? 's_branch' : 's');
    if (rollback) append(rollout(f), context('kept', -90), codex(10, -85), context('removed', -70), codex(20, -65));
    append(file, meta(rollback ? {} : { [copy ? 'forked_from_id' : origin]: origin === 'history_base' ? {} : 'parent' }));
    if (copy) append(file, meta({}), context('parent', -31), codex(10, -31));
    append(file, task, codex(copy ? 20 : 10, -29));
    f.turn({ ...start(), start: -30, reading: reading(-1) });
    assert.deepEqual([f.row().reason, f.row().usage], ['no-reading', null]);
    if (!rollback) return;
    append(file, codex(20, -28), codex(30, -27));
    assert.equal(f.row().usage, null);
    f.turn({ ...finish(20), start: -30, end: -26, total: { ...total(20), outputTokens: 8, cachedInputTokens: 4, cacheCreationTokens: 2 } });
    f.turn({ ...start('next'), start: -25 });
    append(file, context('next', -25), codex(40, -20), codex(50, -10));
    assert.deepEqual([f.row().usage.inp, f.row().usage.outp, f.row().requests], [20, 8, null]);
    const next = f.row({}, 'next');
    assert.deepEqual([next.requests, next.usage], [null, null]);
  });
}

for (const mode of ['crash', 'old', 'deleted', 'copy time']) test('Codex history after ' + mode, t => {
  const f = mixed(t), file = rollout(f);
  f.turn({ ...start(), start: mode === 'copy time' ? -200 : -30 });
  if (mode === 'copy time') {
    append(file, record('a', -10));
    append(rollout(f, 's', join(f.home, '.codex/archived_sessions')), record('a', -181));
    return assert.equal(f.row().usage, null);
  }
  const old = codex(10, -60);
  if (mode === 'old') delete old.payload.info.total_token_usage.cache_write_input_tokens;
  append(file, context('old', -80), old);
  f.turn(done('old', x, 10, { start: -80, end: -55, session: 's' }));
  if (mode === 'deleted') {
    f.turn({ ...finish(), start: -30 });
    return assert.deepEqual([f.row().usage.inp, f.row().requests], [30, null]);
  }
  if (mode === 'crash') fs.appendFileSync(file, '{"type":\n');
  else f.turn({ ...start('old', 'other'), start: -80 });
  append(file, task, codex(20, -10));
  assert.equal(f.row().reason, 'unavailable');
  if (mode === 'crash') assert.deepEqual([f.row({}, 'old').usage.inp, f.row({}, 'old').requests], [10, null]);
});

for (const mode of ['link', 'replace', 'archive']) test('Codex file at open ' + mode, t => {
  const f = mixed(t), file = rollout(f), other = join(f.home, 'other');
  f.turn({ ...start(), reading: reading(-1) });
  append(file, task, codex(10, -10));
  const preload = hook(`const open = fs.openSync;
    fs.openSync = (path, ...args) => {
      if (path !== ${JSON.stringify(file)}) return open(path, ...args);
      const target = ${JSON.stringify(other)};
      fs.renameSync(path, target);
      if ('${mode}' === 'replace') fs.copyFileSync(target, path);
      if ('${mode}' === 'link') fs.symlinkSync(target, path);
      const fd = open(path, ...args);
      if ('${mode}' === 'link') process.exit(77);
      return fd;
    };`);
  assert.equal(f.row({ preload }).reason, 'broken-log');
});

for (const mode of ['missing', 'empty', 'file', 'loop', 'denied']) test('Codex source folder ' + mode, t => {
  const f = mixed(t), dir = join(f.home, 'root');
  if (mode === 'file') fs.writeFileSync(dir, '');
  if (mode === 'loop') fs.symlinkSync(dir, dir);
  if (['denied', 'empty'].includes(mode)) fs.mkdirSync(dir);
  const preload = mode === 'denied' ? hook('fs.readdirSync = () => { throw Error() };') : '';
  const options = { args: ['--codex-logs', dir], preload };
  assert.equal(f.collect(options).rows.length, 1);
  f.turn({ ...start(), reading: reading(-1) });
  f.turn(done('end', x, 10, { session: 's' }));
  assert.equal(f.row(options).reason, ['missing', 'empty'].includes(mode) ? 'missing-log' : 'broken-log');
  assert.equal(f.row(options, 'end').usage.inp, 10);
});

test('a compressed Codex sibling explains missing readings', t => {
  const f = mixed(t), file = rollout(f);
  f.turn({ ...finish(), start: -30 });
  append(file + '.zst', 42);
  append(file, context('old', -60), codex(10, -55), task);
  assert.deepEqual(f.collect().issues, { 'compressed-log': 1, 'all-unread': 1 });
});

test('an unrelated readable session cannot cause a wait for a missing Codex log', t => {
  const f = mixed(t);
  f.turn({ ...start(), reading: reading(-1) });
  f.turn(start('other', 'other'));
  append(rollout(f, 'other'), context('other', -50));
  assert.equal(f.row().reason, 'missing-log');
});

test('readable Codex turns coexist with renamed logs and migration drafts', t => {
  const f = mixed(t), file = rollout(f, 'session-uuid');
  f.turn(start('one', 'session-uuid'));
  f.turn(start('two', 'session-uuid'));
  append(file, record('a', -5, 1, 'one', 'session-uuid'));
  append(file.replace('/rollout-', '/.rollout-') + '.rewrite.tmp', 42);
  assert.deepEqual(f.collect().issues, {});
  append(file.replace('.jsonl', '-extra.jsonl'), 42);
  assert.deepEqual([f.row().usage, f.row().reason], [null, 'unknown-log-name']);
  assert.equal(f.row({}, 'two').reason, 'unknown-log-name');
});

for (const origin of ['fork', 'rollback']) for (const [first, earlier, finished] of [
  [-200, false, false], [-200, true, false],
  [-180, false, false], [-170, false, false], [-200, false, true],
]) test(`long Codex ${origin} first=${first} earlier=${earlier} finished=${finished}`, t => {
  const f = mixed(t), file = rollout(f, origin === 'rollback' ? 's_branch' : 's');
  append(file, meta(origin === 'fork' ? { forked_from_id: 'parent' } : {}));
  if (earlier) {
    f.turn(done('prior', x, 40, { session: 's', start: -240, end: -220 }));
    append(file, context('prior', -240), codex(40, -220));
  }
  f.turn({ ...start(), start: -210, end: finished ? -5 : null,
    total: finished ? { ...total(20), outputTokens: 8, cachedInputTokens: 4, cacheCreationTokens: 2 } : undefined });
  append(file, context('one', -210), codex(50, first), codex(60, -100));
  const row = f.row();
  assert.deepEqual([row.usage, row.requests], [null, null]);
});

test('a full Codex context alone never makes the host wait', t => {
  const f = mixed(t);
  f.turn({ ...start(), reading: { updatedAt: iso(-1), usedTokens: 100, inputTokens: 0, outputTokens: 0 } });
  append(rollout(f), task, codex(0, -1, 0, 0));
  assert.equal(f.row().usage, null);
});

test('generated Codex histories preserve bookings across starts, endings and log edits', t => {
  const f = mixed(t), checks = [], successors = [];
  let seed = 49217;
  const random = n => Math.floor((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) * n / 2 ** 32);
  for (const kind of ['new', 'resume', 'fork', 'copy', 'rollback'])
    for (const ending of ['normal', 'incomplete', 'refused', 'interrupted', 'compact', 'full', 'lost'])
      for (const replay of [false, true]) for (const edit of ['intact', 'repeat', 'remove', 'move', 'empty']) {
        const id = 'id' + checks.length, file = rollout(f, id + (kind === 'rollback' ? '_new' : ''));
        const partial = ['refused', 'interrupted', 'lost'].includes(ending);
        const calls = partial ? [10] : [5 + random(100), 5 + random(100), 5 + random(100)];
        const sum = calls.reduce((a, b) => a + b), n = calls.length, open = !partial && random(2);
        const begin = partial ? -30 : [-190, -180, -179.5, -50][random(4)];
        const status = ({ lost: 'cancelled', refused: 'failed', interrupted: 'interrupted' })[ending] ?? 'completed';
        f.turn(open ? { ...start(id, id), start: begin } : done(id, x, sum, { session: id, start: begin, end: -1, status,
          total: { ...total(sum), cachedInputTokens: 2 * n, cacheCreationTokens: n, outputTokens: 4 * n, usageStatus: partial ? 'partial' : 'complete' } }));
        const inherited = kind !== 'new', local = kind === 'resume' || kind === 'copy';
        let cumulative = inherited ? 10 : 0, count = inherited ? 1 : 0;
        append(file, meta(['fork', 'copy'].includes(kind) ? { forked_from_id: 'p' } : {}));
        if (local) append(file, context('prior', -240), codex(10, -230));
        append(file, context(id, begin));
        if (replay && inherited && edit !== 'empty') append(file, codex(10, begin));
        if (ending === 'full') { cumulative = count = 0; append(file, codex(0, begin, 0, 0)); }
        const records = calls.map((v, i) => codex(cumulative += v, [begin, -4, -1][i],
          ending === 'compact' && !i ? 0 : ending === 'incomplete' && i === 1 ? calls[0] : v, ++count));
        if (!partial && edit !== 'empty') {
          if (edit === 'remove') records.splice(1, 1);
          if (edit === 'move') records.reverse();
          for (const r of records) append(file, ...edit === 'repeat' ? [r, r] : [r]);
        }
        if (ending === 'lost') {
          const next = id + '-next';
          f.turn({ ...start(next, id), start: -1 });
          append(file, context(next, -1), codex(cumulative + 20, 0, 20, count + 1));
          successors.push(next);
        }
        checks.push(row => {
          const label = [kind, ending, replay, edit, id].join(' ');
          if (!open && begin >= -180) assert.deepEqual(row.usage, { inp: sum, outp: 4 * n, cached: 2 * n, created: n }, label);
          if (partial) assert.equal(row.reason, 'partial', label);
          if (open) return assert.deepEqual([row.usage, row.reason], [null, 'unavailable'], label);
          if (!partial && ['intact', 'repeat'].includes(edit) && local) assert.ok(row.usage, label);
          if (!row.usage) return assert.equal(row.requests, null, label);
          assert.ok(row.usage.inp > 0, label);
          if (partial || !['intact', 'repeat'].includes(edit)) return;
          const skip = Number(begin < -180);
          assert.equal(row.usage.inp, sum - (skip ? calls[0] : 0), label);
          if (local || row.requests !== null || row.state === 'live') assert.equal(row.requests, n - skip, label);
        });
      }
  const doc = f.collect(), rows = new Map(doc.rows.map(row => [row.turnId, row]));
  checks.forEach((check, i) => check(rows.get('id' + i)));
  for (const id of successors) assert.deepEqual([rows.get(id).usage, rows.get(id).reason], [null, 'unavailable'], id);
});

test('a resumed Codex turn with only a replay leaves a partial booking unchanged', t => {
  const f = mixed(t);
  f.turn(done('one', x, 10, { start: -30, session: 's', status: 'interrupted', total: { ...total(10), usageStatus: 'partial' } }));
  append(rollout(f), context('prior', -60), codex(10, -55), task, codex(10, -29));
  assert.deepEqual(f.collect().issues, {});
  assert.deepEqual([f.row().usage, f.row().reason], [amount(10), 'partial']);
});

for (const [begin, end] of [[-200, null], [-200, -1], [-60, -1]]) {
  test(`Codex fall with unexplained spending, ${begin} to ${end}`, t => {
    const f = mixed(t), file = rollout(f);
    f.turn({ ...finish(120), start: begin, end });
    append(file, context('one', begin), codex(10, begin + 5), codex(100, -40, 90, 2), codex(50, -10, 20, 1));
    const row = f.row();
    if (begin === -60) assert.deepEqual([row.usage.inp, row.requests], [120, null]);
    else assert.deepEqual([row.usage, row.requests, row.reason], [null, null, end ? 'ambiguous' : 'no-reading']);
  });
}

test('Codex never credits a lost prior answer to a refused turn', t => {
  const f = mixed(t), file = rollout(f);
  f.turn({ ...start(), start: -30, reading: reading(-1) });
  append(file, context('old', -60), codex(60, -55, 60, 1), task, codex(80, -10, 20, 2));
  assert.deepEqual([f.row().reason, f.row().usage], ['no-reading', null]);
  append(file, codex(100, -5), context(7, -290), context(undefined, -4), meta(null), codex(20, -3),
    { type: 'compacted', timestamp: iso(-1), payload: { latest_token_usage_record: record('copy', -1).payload } });
  assert.equal(f.row().usage, null);
});

test('Codex checks record types only when relevant and preserves the last export', t => {
  const f = fixture(t), file = rollout(f);
  f.turn(start());
  for (const key of ['thread_id', 'turn_id', 'response_id', 'usage', 'turn_token_usage',
    ...['usage', 'turn_token_usage'].flatMap(b => Object.keys(record('a', -1).payload.usage).map(k => b + '.' + k))]) {
    const bad = record('a', -900), [block, field] = key.split('.');
    if (field) bad.payload[block][field] = '10';
    else delete bad.payload[block];
    fs.rmSync(file, { force: true });
    append(file, bad, record('b', -1));
    assert.equal(f.collect().rows[0].usage.inp, 10);
    fs.unlinkSync(f.out);
    append(file, { ...bad, timestamp: iso(-1) });
    preserve(f, changed);
  }
});

for (const fault of ['negative', 'fraction', 'cached', 'total', 'conflict']) test('Codex record ' + fault, t => {
  const f = mixed(t), a = record('a', -190), b = record('b', -10, 2);
  f.turn(start());
  if (fault === 'negative') b.payload.usage.output_tokens = -1;
  if (fault === 'fraction') b.payload.usage.input_tokens = 1.5;
  if (fault === 'cached') b.payload.usage.cached_input_tokens = 10;
  if (fault === 'total') b.payload.turn_token_usage.output_tokens--;
  append(rollout(f), b, a);
  if (fault === 'conflict') append(rollout(f, 's_copy'), record('b', -5, 2, 'one', 's', 9));
  assert.deepEqual([f.row().reason, f.row().usage], [fault === 'conflict' ? 'ambiguous' : 'contradictory', null]);
});

test('seeded Codex answer histories never exceed true usage', t => {
  const f = fixture(t), histories = new Map();
  let seed = 91753;
  const random = n => Math.floor((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) * n / 2 ** 32);
  for (let i = 0; i < 250; i++) {
    const id = 'run' + i, file = rollout(f, id), fork = rollout(f, id + '_branch');
    const truth = [-181, -180, -10, 0, 1].map((at, j) => ({ at, key: 'id' + j, input: 5 + random(30) }));
    const log = truth.map(({ at, key, input }) => record(key, at, 100, id, id, input));
    const faults = truth.map(() => random(5)), kept = [];
    f.turn({ ...start(id, id), start: i % 2 ? -180 : -200 });
    append(file, record('other', -1, 100, 'other', id), record('child', -2, 100, id, 'child'));
    append(fork, meta({ forked_from_id: 'p' }), context('old', -290), codex(10, -290));
    for (const j of [3, 0, 2, 4, 1]) {
      const line = log[j], fault = faults[j];
      if (!fault) continue;
      if (fault === 1) { fs.appendFileSync(file, '{"type":\n'); continue; }
      append(fault === 2 ? fork : file, line);
      if (fault === 3) append(file, line);
      if (fault === 4) append(fork, { ...line, payload: { ...line.payload, session_id: 'resumed' } });
      if (truth[j].at >= -180 && truth[j].at <= 0) kept.push(truth[j]);
    }
    histories.set(id, { truth, faults, kept, crossing: i % 2 === 0 });
  }
  const rows = f.collect().rows;
  assert.equal(rows.length, histories.size);
  for (const row of rows) {
    const history = histories.get(row.turnId), n = history.faults.includes(1) && history.crossing ? 0 : history.kept.length;
    const inp = history.kept.reduce((sum, a) => sum + a.input, 0);
    const expected = n ? { inp, cached: n * 2, created: n, outp: n * 4 } : null;
    assert.deepEqual([row.usage, row.requests], [expected, n || null], JSON.stringify(history));
  }
});

test('Codex scans past an old turn and ignores markers and clock setbacks', t => {
  const f = mixed(t), file = rollout(f);
  f.turn(done('prior', x, 10, { start: -50, end: -40, session: 's' }));
  append(file, record('a', -10), context('old', -300), codex(10, -290), context('prior', -50), codex(20, -40),
    task, codex(30, -10), codex(10, -200), record('b', -15, 2));
  const before = f.row({}, 'prior');
  f.turn(start());
  assert.deepEqual([f.row().usage.inp, f.row().requests], [20, 2]);
  assert.deepEqual(f.row({}, 'prior'), before);
});

test('Codex keeps answers across unreadable markers and divergent reading copies', t => {
  const f = mixed(t), file = rollout(f);
  f.turn({ ...start(), start: -30 });
  append(file, codex(10, -20), context(7, -15), codex(20, -10), record('a', -10));
  fs.appendFileSync(file, 'damaged\n');
  append(rollout(f, 's_copy'), meta({ forked_from_id: 'p' }), task, codex(10, -20), codex(25, -10, 15, 2), record('a', -5));
  assert.deepEqual([f.row().usage, f.row().requests], [amount(10), 1]);
});

test('Codex live records require both cache write counters', t => {
  const f = fixture(t), file = rollout(f);
  f.turn(start());
  for (const block of ['usage', 'turn_token_usage']) {
    const bad = record('a', -1);
    delete bad.payload[block].cache_write_input_tokens;
    fs.rmSync(file, { force: true });
    fs.rmSync(f.out, { force: true });
    append(file, bad);
    preserve(f, changed);
  }
});

test('one Codex response cannot belong to two running turns of a session', t => {
  const f = fixture(t);
  f.turn(start());
  f.turn(start('two'));
  append(rollout(f), record('a', -3), record('a', -2, 1, 'two'));
  for (const row of f.collect().rows) assert.deepEqual([row.reason, row.usage], ['ambiguous', null]);
});

const mib = 1024 ** 2;
function paddedLog(file, size, lines) {
  append(file, ...lines);
  const tail = read(file);
  fs.truncateSync(file, 0);
  const fd = fs.openSync(file, 'r+'), bytes = size - Buffer.byteLength(tail);
  for (let i = 0; i < bytes; i += 4 * mib) fs.writeSync(fd, '\n', Math.min(bytes, i + 4 * mib) - 1);
  fs.closeSync(fd);
  fs.appendFileSync(file, tail);
}

for (const kind of ['line', 'file', 'export', 'damage', 'waiting', 'inside', 'early', 'marker', 'five']) {
  for (const delta of ['line', 'file', 'export'].includes(kind) ? [-1, 0, 1] : [0]) {
    test(`Codex finished rows survive live scans at ${kind} ${delta}`, t => {
      const f = fixture(t), crossing = !['inside', 'early'].includes(kind), file = rollout(f);
      const old = kind === 'early' ? [context('old', -90), codex(10, -85)] : [context('old', -300), codex(10, -290)];
      f.turn({ ...finish(20), start: crossing ? -200 : -30,
        total: { ...total(20), cachedInputTokens: 4, cacheCreationTokens: 2, outputTokens: 8 } });
      const lines = [...old, context('one', crossing ? -200 : -30), codex(20, crossing ? -190 : -20),
        codex(30, -10), record('a', -2, 1, 'live')];
      if (kind === 'file') paddedLog(file, 256 * mib + delta, lines);
      else {
        append(file);
        if (!['export', 'five'].includes(kind)) fs.appendFileSync(file, 'x'.repeat(kind === 'damage' ? 7 : kind === 'line' ? 8 * mib + delta : 9 * mib) + '\n');
        append(file, ...lines);
      }
      const [before] = f.collect().rows;
      assert.deepEqual([before.state, before.usage.inp, before.requests], ['final', crossing ? 10 : 20, crossing ? 1 : 2]);
      if (kind === 'export' || kind === 'five') {
        for (let i = 0; i < 5; i++) {
          const id = 'other' + i;
          paddedLog(rollout(f, id), kind === 'five' ? 240 * mib : i ? 200 * mib : 224 * mib + delta - fs.statSync(file).size,
            [...old, record('answer', -1, 1, id, id)]);
          f.turn(start(id, id));
        }
      } else if (kind === 'waiting') f.turn({ ...start('live'), nativeId: null });
      else f.turn(start(kind === 'marker' ? 'old' : 'live'));
      const rows = f.collect().rows;
      assert.deepEqual(rows.find(row => row.turnId === 'one'), before);
      if (kind === 'export') assert.equal(rows.some(row => row.reason === 'export-limit'), delta > 0);
    });
  }
}

test('Codex uses the earliest original before T3 starts and checks its usage', t => {
  const f = mixed(t), file = rollout(f);
  f.turn({ ...start(), start: -30 });
  append(file, record('first', -300, 1, 'one', 's', 100), record('first', -15, 1, 'one', 's', 100),
    record('second', -10, 20, 'one', 's', 7));
  assert.deepEqual([f.row().usage.inp, f.row().requests], [7, 1]);
  append(file, record('first', -400, 1, 'one', 's', 99));
  assert.equal(f.row().reason, 'ambiguous');
});

test('Codex keeps conflicting finished claims separate from live answers', t => {
  const f = mixed(t);
  f.turn(finish());
  f.turn(start('second', 'other'), data => { data.turn.nativeTurnRef.nativeId = 'one'; });
  for (const id of ['s', 'other']) append(rollout(f, id), context('one', -200), codex(10, -190), codex(20, -10), codex(30, -5));
  append(rollout(f, 'other'), record('a', -1, 1, 'one', 'other'));
  assert.equal(f.row().reason, 'ambiguous');
  assert.equal(f.row({}, 'second').usage.inp, 10);
});

test('Codex pending turns validate records from the window edge', t => {
  const f = fixture(t), file = rollout(f);
  f.turn({ ...start(), start: null, requested: -1, status: 'pending', runStatus: 'starting' });
  append(file, { ...record('a', -181), payload: false });
  assert.equal(f.collect().rows[0].usage, null);
  fs.unlinkSync(f.out);
  append(file, { ...record('a', -180), payload: false });
  preserve(f, changed);
});

test('Claude waits for a provider turn to start and ignores unrelated steps', t => {
  const f = fixture(t);
  const records = [
    live('ready', c, null, null, { ...quiet, requested: -2, status: 'pending', runStatus: 'starting' }),
    live('silent', c, -40, null, { reading: undefined, steps: [
      { run: 'other', time: iso(-1) },
      { turn: 'other', time: iso(-1) },
    ] }),
  ];
  for (const r of records) f.turn(r);
  compare(f, records);
});

test('Claude uses a late total after an unavailable or cancelled turn', t => {
  for (const fields of [absent, { ...absent, total: null }, { ...failed, status: 'completed' }, { ...absent, status: 'cancelled' }]) {
    const f = fixture(t);
    const neighbour = done('neighbour', c, 33);
    f.turn(neighbour);
    const missing = done('late', c, 7, fields);
    f.turn(missing);
    compare(f, [missing, neighbour]);
    const supplied = done('late', c, 7);
    f.turn(supplied);
    compare(f, [supplied, neighbour]);
  }
});

test('Claude copied history cannot turn 7 into 207 or supply activity', t => {
  const f = fixture(t);
  const thread = 'copied';
  const open = live('current', c, -30, -16, { thread, session: thread, steps: [] });
  f.turn(open);
  compare(f, [open]);
  const original = fs.readFileSync(f.out);
  const root = join(f.home, '.claude');
  const project = join(root, 'projects', '-example');
  const answer = (id, input_tokens) => ({
    type: 'assistant', sessionId: thread, timestamp: iso(-1),
    message: { id, usage: { input_tokens, output_tokens: 4 } },
  });
  const old = answer('old', 200);
  const mark = { type: 'user', sessionId: thread, timestamp: iso(-2) };
  append(join(project, 'original.jsonl'), mark, old);
  append(join(project, 'copied.jsonl'), old, answer('new', 7));
  append(join(project, thread, 'subagents', 'agent-test.jsonl'), answer('bad', 'private-marker'));
  const preload = `
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    for (const api of [fs, fs.promises]) {
      for (const key of Object.keys(api)) {
        const method = api[key];
        if (typeof method !== 'function' || !/^[a-z]/.test(key)) continue;
        api[key] = new Proxy(method, {
          apply(target, receiver, args) {
            if (args.some(arg => String(arg).includes('/.claude'))) process.exit(83);
            return Reflect.apply(target, receiver, args);
          }
        });
      }
    }
    syncBuiltinESMExports();
  `;
  function repeat() {
    f.collect({ preload });
    assert.deepEqual(fs.readFileSync(f.out), original);
  }
  repeat();
  fs.chmodSync(root, 0);
  try {
    repeat();
  } finally {
    fs.chmodSync(root, 0o700);
  }
  const finished = done('current', c, 7, { thread, session: thread, start: -30, end: -2 });
  const next = live('next', c, -2, -1, { thread, session: thread });
  f.turn(finished);
  f.turn(next);
  f.collect({ preload });
  compare(f, [finished, next]);
});
