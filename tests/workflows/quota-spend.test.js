import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import * as fs from 'node:fs';

const root = `${import.meta.dir}/../..`;
const spend = `${root}/skills/axstack/scripts/quota-spend.js`;
const quota = `${root}/skills/axstack/scripts/quota.js`;

// Every spawn gets a temp HOME, so that no default path can reach the live T3 database.
function withDir(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-spend-`);
  const cli = (...args) => {
    const p = Bun.spawnSync([process.execPath, spend, ...args], { cwd: dir,
      env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR } });
    const out = p.stdout.toString();
    return { code: p.exitCode, out, err: p.stderr.toString(), json: () => JSON.parse(out) };
  };
  const put = (name, value) => {
    fs.writeFileSync(`${dir}/${name}`, typeof value === 'string' ? value : JSON.stringify(value));
    return `${dir}/${name}`;
  };
  try { return run({ dir, cli, put }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const row = (title, model, inp, cached, created, outp, tid = 't') => ({ title, model, inp, cached, created, outp, tid });
const exportDoc = (host, rows, exportedAt = new Date().toISOString()) =>
  ({ format: 'axstack-spend-export/1', host, days: 7, exportedAt, rows });

// Expected numbers come from Python with exact fractions, so that no test re-implements the CLI's arithmetic.
const vectors = JSON.parse(fs.readFileSync(`${import.meta.dir}/fixtures/quota-spend-vectors.json`, 'utf8'));
const vector = (name) => vectors.cases.find((c) => c.name === name);
const pairs = (list) => list.map((x) => [x.name, x.share]);
const shareKeys = (o) => ({ work: o.work, labs: o.labs, hosts: o.hosts, matrix: o.matrix });

// Writes each input of a vector case as a fresh export, so that a case runs through the real CLI.
function runVector(cli, put, c, { text = false } = {}) {
  const files = c.inputs.map((d, i) => put(`${c.name.replace(/\W+/g, '-')}-${i}.json`, exportDoc(d.host, d.rows)));
  const cats = put('vector-cats.json', vectors.categories);
  const args = ['report', ...files.flatMap((f) => ['--input', f]), '--categories', cats];
  if (c.exclude) args.push('--exclude', c.exclude);
  return cli(...args, ...(text ? [] : ['--json']));
}

test('--help documents modes, flags, formats, weights, side effects and exit codes', () => withDir(({ cli }) => {
  const { code, out } = cli('--help');
  expect(code).toBe(0);
  for (const word of ['export', 'report', '--db', '--days', '--host', '--input', '--exclude', '--categories', '--json',
    'axstack-spend-export/1', 'statev2.sqlite', 'read-only', 'x1', 'x1.25', 'x0.1', 'x5', 'Building', 'claude', 'gpt',
    'gemini-4-neon', 'gemini-4-hydrogen', 'Exit', '0', '1', '2', 'grantsAuthority', 'Writes nothing', 'network', '24 hours', 'case-insensitive',
    '1-3650', 'readonly_shm', 'half to even', 'field paths', '-wal', '-shm', 'Work x lab',
    'exact', 'row order', 'neighbouring tenth', 'YYYY-MM-DDTHH:mm:ss.sssZ', 'database, complete',
  ]) expect(out).toContain(word);
  const wired = Bun.spawnSync([process.execPath, quota, 'spend', '--help'], { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect(wired.exitCode).toBe(0);
  expect(wired.stdout.toString()).toBe(out);
  const top = Bun.spawnSync([process.execPath, quota, '--help'], { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect(top.stdout.toString()).toContain('spend export|report');
}));

test('report equals the committed Python vectors exactly, including exact ties', () => withDir(({ cli, put }) => {
  for (const c of vectors.cases) {
    const r = runVector(cli, put, c);
    expect([c.name, r.err, r.code]).toEqual([c.name, '', 0]);
    const got = r.json();
    expect(got).toMatchObject({ schemaVersion: 1, tool: 'axstack-quota-spend', mode: 'report', grantsAuthority: false });
    expect(got.terms.map((t) => [t.term, t.state])).toEqual([['inputs', 'pass'], ['complete', 'pass'], ['fresh', 'pass']]);
    const e = c.expect;
    expect([c.name, got.turns, got.weighted, pairs(got.work), pairs(got.labs), pairs(got.hosts), got.matrix, got.dropped])
      .toEqual([c.name, e.turns, e.weighted, e.work, e.labs, e.hosts, e.matrix, e.dropped]);
  }
  // The float baseline prints the neighbouring tenth at these exact ties, so that the deviation stays recorded.
  expect([vector('cached 1, 3, 44').floatBaseline.Building, vector('cached 1, 3, 44').expect.work])
    .toEqual([6.3, [['Status', 93.8], ['Building', 6.2]]]);
  expect([vector('cached 1, 14, 17').floatBaseline.Status, vector('cached 1, 14, 17').expect.work[0]]).toEqual([56.3, ['Status', 56.2]]);

  // agg-v2's w() by hand: uncached 1000-600-100=300, plus 1.25*100, 0.1*600 and 5*50, totals 735.
  const one = put('one.json', exportDoc('io', [row('x', 'claude-opus-5-5', 1000, 600, 100, 50)]));
  expect(cli('report', '--input', one, '--json').json().weighted).toBe(735);
  // Cache reads and writes above input floor the uncached part at zero: 125 + 60 + 0.
  const floor = put('floor.json', exportDoc('io', [row('x', 'gpt-6', 500, 600, 100, 0)]));
  expect(cli('report', '--input', floor, '--json').json().weighted).toBe(185);

  const text = runVector(cli, put, vector('quarters of 16'), { text: true });
  expect(text.code).toBe(0);
  expect(text.out).toContain('grantsAuthority: false');
  expect(text.out).toMatch(/\n {2}Reviews +18\.8%/);
  expect(text.out).toContain('Work x lab (percent of total)');
  expect(text.out).toMatch(/\n {2}Status +Claude 6\.2%/);
  expect(text.out).toMatch(/\n {2}Planning +Google 31\.2%/);
  expect(text.out).toMatch(/\n {2}Building +Other 43\.8%/);
}));

// A seeded shuffle, so that a failing permutation reproduces.
function shuffled(list, seed) {
  const out = [...list];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

test('shares, ranking and matrix are independent of row order and input split', () => withDir(({ cli, put }) => {
  const cats = put('cats.json', vectors.categories);
  const report = (...docs) => {
    const r = cli('report', ...docs.flatMap((d, i) => ['--input', put(`p${i}.json`, d)]), '--categories', cats, '--json');
    expect(r.code).toBe(0);
    return shareKeys(r.json());
  };
  const tie = vector('cached 1, 3, 44').inputs[0].rows;
  expect(report(exportDoc('io', [tie[0], tie[2], tie[1]]))).toEqual(report(exportDoc('io', tie)));

  const rows = vectors.cases.flatMap((c) => c.inputs.flatMap((d) => d.rows));
  const base = report(exportDoc('io', rows));
  const half = Math.floor(rows.length / 2);
  const split = report(exportDoc('io', rows.slice(0, half)), exportDoc('iobox', rows.slice(half)));
  for (const seed of [1, 7, 42, 99, 2026]) {
    expect(report(exportDoc('io', shuffled(rows, seed)))).toEqual(base);
    const a = exportDoc('io', shuffled(rows.slice(0, half), seed));
    const b = exportDoc('iobox', shuffled(rows.slice(half), seed + 1));
    expect(report(b, a)).toEqual(split);
  }
}));

test('work, lab, host and matrix units each sum to the total in integer twentieths', async () => {
  const { tally } = await import(spend);
  expect(typeof tally).toBe('function');
  for (const c of vectors.cases) {
    const docs = c.inputs.map((d) => exportDoc(d.host, d.rows));
    const t = tally(docs, { categories: vectors.categories, exclude: c.exclude ? new RegExp(c.exclude, 'i') : null });
    const sum = (m) => [...m.values()].reduce((a, b) => a + b, 0n);
    const cells = [...t.cells.values()].reduce((a, m) => a + sum(m), 0n);
    expect([c.name, typeof t.total, sum(t.work), sum(t.labs), sum(t.hosts), cells])
      .toEqual([c.name, 'bigint', t.total, t.total, t.total, t.total]);
    // Twentieths make every weight an integer: 20 uncached, 25 created, 2 cached and 100 output.
    const all = docs.flatMap((d) => d.rows).reduce((a, r) => a + 20n * BigInt(Math.max(r.inp - r.cached - r.created, 0))
      + 25n * BigInt(r.created) + 2n * BigInt(r.cached) + 100n * BigInt(r.outp), 0n);
    expect([c.name, t.total + t.dropped]).toEqual([c.name, all]);
  }
});

// Only the pinned Google families count as Google, so that a retired Google ID is never credited to a live lab.
test('lab mapping credits only pinned Google families and buckets unknown models as Other', () => withDir(({ cli, put }) => {
  const f = put('e.json', exportDoc('io', [row('a', 'gemini-4-neon-high', 100, 0, 0, 0),
    row('b', 'gemini-4-hydrogen-medium', 100, 0, 0, 0), row('c', 'gemini-9-retired', 100, 0, 0, 0)]));
  const labs = cli('report', '--input', f, '--json').json().labs.map((x) => [x.name, x.weighted]);
  expect(labs).toEqual([['Google', 200], ['Other', 100]]);
}));

test('default categories are generic and route unmatched titles to Building', () => withDir(({ cli, put }) => {
  const f = put('e.json', exportDoc('io', [row('Code review round two', 'claude-x', 100, 0, 0, 0),
    row('Something unrelated', 'claude-x', 100, 0, 0, 0)]));
  const got = cli('report', '--input', f, '--json').json();
  expect(got.work.map((w) => w.name).sort()).toEqual(['Building', 'Reviews']);
}));

test('--exclude drops matching titles, reports count and share, and prints no title', () => withDir(({ cli, put }) => {
  const c = vector('mixed with exclude');
  const r = runVector(cli, put, c);
  expect(r.code).toBe(0);
  expect(r.json().dropped).toEqual(c.expect.dropped);
  expect(r.json().dropped.turns).toBe(1);
  const text = runVector(cli, put, c, { text: true });
  expect(text.out).toContain(`dropped 1 turns, ${c.expect.dropped.share}%`);
  const titles = c.inputs.flatMap((d) => d.rows.map((x) => x.title)).filter(Boolean);
  for (const out of [r.out, text.out]) for (const t of titles) expect(out).not.toContain(t);
}));

// Builds the two baseline tables; wal keeps the turns in the -wal file and open leaves the writer connected.
// usages replaces the default turns with one recent turn per stored turnTokenUsage, titled 'LEAKME thread'.
function fixtureDb(path, { wal = false, open = false, usages = null } = {}) {
  const db = new Database(path);
  if (wal) { db.run('pragma journal_mode=wal'); db.run('pragma wal_autocheckpoint=0'); }
  db.run(`create table orchestration_v2_projection_provider_turns (provider_turn_id text primary key,
    thread_id text not null, completed_at text, payload_json text not null)`);
  db.run('create table orchestration_v2_projection_threads (thread_id text primary key, title text not null)');
  const now = Date.now();
  const usage = (i, c, k, o, model) => JSON.stringify({ turnTokenUsage: { models: [model], inputTokens: i,
    cachedInputTokens: c, cacheCreationTokens: k, outputTokens: o } });
  const turn = db.prepare('insert into orchestration_v2_projection_provider_turns values (?, ?, ?, ?)');
  if (usages) {
    for (const [i, u] of usages.entries()) {
      turn.run(`u${i}`, 'th1', new Date(now - 60e3).toISOString(), JSON.stringify({ turnTokenUsage: u }));
    }
    db.run('insert into orchestration_v2_projection_threads values (?, ?)', ['th1', 'LEAKME thread']);
  } else {
    turn.run('p1', 'th1', new Date(now - 3600e3).toISOString(), usage(1000, 600, 100, 50, 'claude-opus-5-5'));
    turn.run('p2', 'th2', new Date(now - 2 * 86400e3).toISOString(), JSON.stringify({ turnTokenUsage: { models: ['gpt-6'] } }));
    turn.run('p3', 'th1', new Date(now - 9 * 86400e3).toISOString(), usage(5, 0, 0, 1, 'claude-opus-5-5'));
    turn.run('p4', 'th1', new Date(now - 60e3).toISOString(), JSON.stringify({ other: 1 }));
    db.run('insert into orchestration_v2_projection_threads values (?, ?)', ['th1', 'Synthetic thread']);
  }
  // A pending statement keeps the connection alive past close, so that WAL sidecars would linger.
  turn.finalize();
  if (!open) { db.close(); return null; }
  // A live T3 server reads after it writes, so that a read mark already covers the last commit.
  db.query('select count(*) from orchestration_v2_projection_provider_turns').get();
  return db;
}

// A writer in its own process, so that reading files from the test process never drops its POSIX locks.
// wal adds one uncheckpointed turn (inp 7) to a closed fixture; exclusive holds BEGIN EXCLUSIVE.
const WRITER = `import { Database } from 'bun:sqlite';
const db = new Database(process.env.DB);
if (process.env.MODE === 'wal') {
  db.run('pragma journal_mode=wal'); db.run('pragma wal_autocheckpoint=0');
  db.run('insert into orchestration_v2_projection_provider_turns values (?, ?, ?, ?)', ['w1', 'th1', new Date().toISOString(),
    JSON.stringify({ turnTokenUsage: { models: ['gpt-6'], inputTokens: 7 } })]);
  db.query('select count(*) from orchestration_v2_projection_provider_turns').get();
} else db.run('begin exclusive');
console.log('ready');
for await (const _ of Bun.stdin.stream()) break;
db.close();`;
async function childWriter(db, mode) {
  const p = Bun.spawn([process.execPath, '-e', WRITER], { stdin: 'pipe', stdout: 'pipe',
    env: { PATH: process.env.PATH, DB: db, MODE: mode } });
  const reader = p.stdout.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toContain('ready');
  return { close: async () => { p.stdin.write('x\n'); p.stdin.end(); await p.exited; } };
}
async function inTemp(run) {
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-spend-`);
  const cli = (...args) => {
    const p = Bun.spawnSync([process.execPath, spend, ...args], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, TMPDIR: process.env.TMPDIR } });
    return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString(), json: () => JSON.parse(p.stdout.toString()) };
  };
  try { await run({ dir, cli }); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Every file in a directory with its bytes and mtime, so that any created or touched file shows.
const snapshot = (dir) => fs.readdirSync(dir).sort().map((f) => [f, fs.statSync(`${dir}/${f}`).mtimeMs,
  Bun.hash(fs.readFileSync(`${dir}/${f}`)).toString()]);

test('export reads the database read-only, leaves bytes and mtime unchanged and feeds report', () => withDir(({ dir, cli }) => {
  // A separate directory, so that Bun's own HOME cache never masks a stray journal file.
  fs.mkdirSync(`${dir}/db`);
  const db = `${dir}/db/state.sqlite`;
  fixtureDb(db);
  const before = fs.readFileSync(db);
  const mtime = fs.statSync(db).mtimeMs;
  const r = cli('export', '--db', db, '--host', 'iobox', '--json');
  expect(r.err).toBe('');
  expect(r.code).toBe(0);
  expect(Buffer.compare(fs.readFileSync(db), before)).toBe(0);
  expect(fs.statSync(db).mtimeMs).toBe(mtime);
  expect(fs.readdirSync(`${dir}/db`)).toEqual(['state.sqlite']);
  const doc = r.json();
  expect(doc).toMatchObject({ format: 'axstack-spend-export/1', host: 'iobox', days: 7, grantsAuthority: false });
  expect(Number.isFinite(Date.parse(doc.exportedAt))).toBe(true);
  // Like the baseline query, tid comes from the thread table, so that an orphan turn has a null title and tid.
  expect(doc.rows.map((x) => [x.title, x.model, x.inp, x.cached, x.created, x.outp, x.tid]).sort((a, b) => b[2] - a[2]))
    .toEqual([['Synthetic thread', 'claude-opus-5-5', 1000, 600, 100, 50, 'th1'], [null, 'gpt-6', 0, 0, 0, 0, null]]);
  expect(cli('export', '--db', db, '--host', 'iobox', '--days', '10', '--json').json().rows).toHaveLength(3);
  expect(cli('export', '--db', db, '--days', '3650', '--json').json().rows).toHaveLength(3);
  for (const days of ['3651', '999999999']) expect([days, cli('export', '--db', db, '--days', days).code]).toEqual([days, 1]);

  fs.writeFileSync(`${dir}/e.json`, r.out);
  const rep = cli('report', '--input', `${dir}/e.json`, '--json');
  expect(rep.code).toBe(0);
  expect(rep.json().weighted).toBe(735);
  expect(rep.json().hosts).toEqual([{ name: 'iobox', weighted: 735, share: 100 }]);
}));

test('invalid input exits 1; unreadable database or export, partial or stale input exits 2', () => withDir(({ dir, cli, put }) => {
  for (const args of [[], ['bogus'], ['report'], ['report', '--input'], ['export', '--days', '0'],
    ['export', '--days', 'x'], ['report', '--input', 'a.json', '--exclude', '('], ['export', '--wat'],
    ['report', '--input', 'a.json', '--categories', put('bad.json', '{"x":1}')],
    ['report', '--input', 'a.json', '--categories', put('badrx.json', '[["A","("]]')],
    ['export', '--host', '']]) {
    const r = cli(...args);
    expect([args, r.code]).toEqual([args, 1]);
  }
  expect(cli('export', '--db', `${dir}/missing.sqlite`).code).toBe(2);
  expect(cli('export', '--db', put('junk.sqlite', 'not a database at all, padded to look real.......')).code).toBe(2);
  const noTables = `${dir}/empty.sqlite`;
  new Database(noTables).close();
  expect(cli('export', '--db', noTables).code).toBe(2);
  // The default path lives under the temp HOME, so that a missing database reads as unreadable.
  expect(cli('export').code).toBe(2);

  const ok = put('ok.json', exportDoc('io', [row('a', 'claude-x', 1, 0, 0, 0)]));
  // Every term not assessed reads unknown, so that no early return can report pass.
  const check = (file) => {
    const r = cli('report', '--input', ok, '--input', file, '--json');
    return [r.code, r.json().terms.filter((t) => t.state !== 'pass').map((t) => [t.term, t.state, t.evidence]), r.json().grantsAuthority];
  };
  const skipped = (...terms) => terms.map((t) => [t, 'unknown', 'input 2: not assessed']);
  const unread = [['inputs', 'fail', 'input 2: unreadable'], ...skipped('complete', 'fresh')];
  expect(check(`${dir}/absent.json`)).toEqual([2, unread, false]);
  expect(check(put('garbled.json', '{nope'))).toEqual([2, unread, false]);
  expect(check(put('wrong.json', { format: 'other/1', host: 'iobox', rows: [] })))
    .toEqual([2, [['inputs', 'fail', 'input 2: format, days, exportedAt'], ...skipped('fresh')], false]);
  expect(check(put('partial.json', exportDoc('iobox', [{ title: 'a', model: 'gpt', inp: 1 }]))))
    .toEqual([2, [['complete', 'fail', 'input 2: rows[0].cached']], false]);
  expect(check(put('stale.json', exportDoc('iobox', [], '2020-01-01T00:00:00.000Z'))))
    .toEqual([2, [['fresh', 'fail', 'input 2: exportedAt stale']], false]);
  expect(check(put('dup.json', exportDoc('io', [])))).toEqual([2, [['inputs', 'fail', 'input 2: host repeated']], false]);
  // A failure found on its own survives beside an unassessed term.
  expect(check(put('both.json', { ...exportDoc('iobox', [{ inp: 1 }]), exportedAt: 'x' }))).toEqual([2,
    [['inputs', 'fail', 'input 2: exportedAt'], ['complete', 'fail', 'input 2: rows[0].title'], ...skipped('fresh')], false]);
}));

test('export refuses a closed WAL database rather than create its -wal and -shm sidecars', () => withDir(({ dir, cli }) => {
  fs.mkdirSync(`${dir}/db`);
  const db = `${dir}/db/state.sqlite`;
  fixtureDb(db, { wal: true });
  const before = snapshot(`${dir}/db`);
  expect(before.map(([f]) => f)).toEqual(['state.sqlite']);
  const r = cli('export', '--db', db, '--json');
  expect(r.code).toBe(2);
  expect(r.json().terms).toEqual([{ term: 'database', state: 'fail',
    evidence: 'WAL database without -wal and -shm sidecars; refusing to create them' }]);
  expect(r.json().grantsAuthority).toBe(false);
  expect(snapshot(`${dir}/db`)).toEqual(before);
}));

test('export reads committed WAL data from an in-use database and changes no file', () => inTemp(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/db`);
  const db = `${dir}/db/state.sqlite`;
  fixtureDb(db);
  const writer = await childWriter(db, 'wal');
  try {
    const before = snapshot(`${dir}/db`);
    expect(before.map(([f]) => f)).toEqual(['state.sqlite', 'state.sqlite-shm', 'state.sqlite-wal']);
    const r = cli('export', '--db', db, '--json');
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.json().rows.map((x) => x.inp).sort((a, b) => a - b)).toEqual([0, 7, 1000]);
    expect(snapshot(`${dir}/db`)).toEqual(before);
  } finally { await writer.close(); }
}));

test('report validates the full export schema and reports field paths without values', () => withDir(({ cli, put }) => {
  const ok = put('ok.json', exportDoc('io', [row('a', 'claude-x', 1, 0, 0, 0)]));
  const good = row('LEAKME title', 'gpt-6', 1, 0, 0, 0, 'LEAKME-tid');
  const cases = [
    ['countsOnly', exportDoc('iobox', [{ inp: 1, cached: 0, created: 0, outp: 0 }]), 'complete', 'rows[0].title'],
    ['numericModel', exportDoc('iobox', [{ ...good, model: 42 }]), 'complete', 'rows[0].model'],
    ['fraction', exportDoc('iobox', [good, { ...good, outp: 1.5 }]), 'complete', 'rows[1].outp'],
    ['negative', exportDoc('iobox', [{ ...good, cached: -1 }]), 'complete', 'rows[0].cached'],
    ['textCount', exportDoc('iobox', [{ ...good, inp: '7' }]), 'complete', 'rows[0].inp'],
    ['numericTid', exportDoc('iobox', [{ ...good, tid: 7 }]), 'complete', 'rows[0].tid'],
    ['objectDays', { ...exportDoc('iobox', [good]), days: { LEAKME: 'LEAKME' } }, 'inputs', 'days'],
    ['bigDays', { ...exportDoc('iobox', [good]), days: 3651 }, 'inputs', 'days'],
    ['badTime', exportDoc('iobox', [good], 'LEAKME'), 'inputs', 'exportedAt', ['fresh']],
    ['noHost', exportDoc('', [good]), 'inputs', 'host'],
    ['rowsObject', { ...exportDoc('iobox', []), rows: { LEAKME: 1 } }, 'inputs', 'rows', ['complete']],
  ];
  for (const [name, doc, term, path, unknown = []] of cases) {
    const r = cli('report', '--input', ok, '--input', put(`${name}.json`, doc), '--json');
    const failed = r.json().terms.filter((t) => t.state !== 'pass').map((t) => [t.term, t.state, t.evidence]);
    const want = [[term, 'fail', `input 2: ${path}`], ...unknown.map((u) => [u, 'unknown', 'input 2: not assessed'])];
    expect([name, r.code, failed]).toEqual([name, 2, want]);
    expect([name, r.out.includes('LEAKME')]).toEqual([name, false]);
  }
}));

// Each stored value reaches export through SQLite and report through a document, so that both doors share one checker.
const HOSTILE = [
  ['model', { models: [42], inputTokens: 1 }, { model: 42 }],
  ['inp', { models: ['gpt-6'], inputTokens: '7' }, { inp: '7' }],
  ['outp', { models: ['gpt-6'], outputTokens: 1.5 }, { outp: 1.5 }],
  ['cached', { models: ['gpt-6'], cachedInputTokens: -3 }, { cached: -3 }],
  ['created', { models: ['gpt-6'], cacheCreationTokens: 2 ** 60 }, { created: 2 ** 60 }],
];

test('every clean export passes report and each malformed projection fails both with one path', () => withDir(({ dir, cli, put }) => {
  for (const [i, usages] of [null, [{ models: ['claude-opus-5-5'], inputTokens: 9, outputTokens: 2 }, { models: [] }]].entries()) {
    fs.mkdirSync(`${dir}/ok${i}`);
    fixtureDb(`${dir}/ok${i}/s.sqlite`, { usages });
    const e = cli('export', '--db', `${dir}/ok${i}/s.sqlite`, '--json');
    expect([i, e.code, e.json().terms.map((t) => [t.term, t.state])]).toEqual([i, 0, [['database', 'pass'], ['complete', 'pass']]]);
    expect([i, cli('report', '--input', put(`ok${i}.json`, e.out), '--json').code]).toEqual([i, 0]);
  }
  for (const [field, usage, value] of HOSTILE) {
    fs.mkdirSync(`${dir}/${field}`);
    const writer = fixtureDb(`${dir}/${field}/s.sqlite`, { wal: true, open: true, usages: [usage] });
    try {
      const before = snapshot(`${dir}/${field}`);
      const e = cli('export', '--db', `${dir}/${field}/s.sqlite`, '--json');
      expect(snapshot(`${dir}/${field}`)).toEqual(before);
      expect([field, e.code, e.json().terms]).toEqual([field, 2, [{ term: 'database', state: 'pass', evidence: '1 turns read-only' },
        { term: 'complete', state: 'fail', evidence: `rows[0].${field}` }]]);
      expect([field, Object.hasOwn(e.json(), 'rows'), `${e.out}${e.err}`.includes('LEAKME')]).toEqual([field, false, false]);
      const doc = exportDoc('io', [{ ...row('LEAKME thread', 'gpt-6', 0, 0, 0, 0, 'th1'), ...value }]);
      const r = cli('report', '--input', put(`${field}.json`, doc), '--json');
      const failed = r.json().terms.filter((t) => t.state !== 'pass');
      expect([field, r.code, failed]).toEqual([field, 2, [{ term: 'complete', state: 'fail', evidence: `input 1: rows[0].${field}` }]]);
      expect([field, `${r.out}${r.err}`.includes('LEAKME')]).toEqual([field, false]);
    } finally { writer.close(); }
  }
}));

test('exportedAt accepts only the writer form and fails hostile timestamps without echo', () => withDir(({ cli, put }) => {
  const ok = put('ok.json', exportDoc('io', [row('a', 'claude-x', 1, 0, 0, 0)]));
  const now = new Date().toISOString();
  const hostile = [`${now} (LEAKME)`, `${now.slice(0, -1)}+00:00`, `${now.slice(0, -1)}z`, '2026-02-30T00:00:00.000Z',
    `+00${now}`, 'NaN', `${now.slice(0, 19)}Z`, 0];
  for (const [i, at] of hostile.entries()) {
    const r = cli('report', '--input', ok, '--input', put(`t${i}.json`, exportDoc('iobox', [], at)), '--json');
    const failed = r.json().terms.filter((t) => t.state !== 'pass');
    expect([at, r.code, failed]).toEqual([at, 2, [{ term: 'inputs', state: 'fail', evidence: 'input 2: exportedAt' },
      { term: 'fresh', state: 'unknown', evidence: 'input 2: not assessed' }]]);
    expect([at, `${r.out}${r.err}`.includes('LEAKME')]).toEqual([at, false]);
  }
}));

// The test owns the writer and the barrier, so that the last-writer close lands exactly between check and open.
test('a last writer closing between the sidecar check and the open leaves no file created or changed', async () => {
  const { exportRows } = await import(spend);
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/quota-spend-`);
  try {
    const db = `${dir}/s.sqlite`;
    const writer = fixtureDb(db, { wal: true, open: true });
    let calls = 0;
    let afterClose = null;
    const rows = exportRows(db, 7, { afterCheck: () => { calls++; writer.close(); afterClose = snapshot(dir); } });
    expect(calls).toBe(1);
    expect(afterClose.map(([f]) => f)).toEqual(['s.sqlite', 's.sqlite-shm', 's.sqlite-wal']);
    expect(snapshot(dir)).toEqual(afterClose);
    expect(rows.map((x) => x.inp).sort((a, b) => a - b)).toEqual([0, 1000]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('export exits 2 with a fixed reason while a writer holds the database exclusively', () => inTemp(async ({ dir, cli }) => {
  fs.mkdirSync(`${dir}/db`);
  const db = `${dir}/db/s.sqlite`;
  fixtureDb(db);
  const before = snapshot(`${dir}/db`);
  const writer = await childWriter(db, 'exclusive');
  try {
    const r = cli('export', '--db', db, '--json');
    expect([r.code, r.json().terms]).toEqual([2, [{ term: 'database', state: 'fail',
      evidence: 'database is locked by a writer; shared lock not taken' }]]);
    expect(snapshot(`${dir}/db`)).toEqual(before);
  } finally { await writer.close(); }
}));
