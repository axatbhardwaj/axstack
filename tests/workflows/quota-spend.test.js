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

// Independent oracle written from the ticket's formulas, so that the CLI is checked against the contract.
const CATS = [['Status', /status|monitor/i], ['Reviews', /review/i], ['Planning', /\bplan/i]];
function oracle(docs, exclude) {
  const weight = (r) => Math.max(r.inp - r.cached - r.created, 0) + 1.25 * r.created + 0.1 * r.cached + 5 * r.outp;
  const labOf = (m) => (/^claude/.test(m ?? '') ? 'Claude' : /^gpt/.test(m ?? '') ? 'OpenAI'
    : /^gemini-4-(neon|hydrogen)\b/.test(m ?? '') ? 'Google' : 'Other');
  const kind = (t) => CATS.find(([, rx]) => rx.test(t ?? ''))?.[0] ?? 'Building';
  const sums = { work: new Map(), labs: new Map(), hosts: new Map() };
  const add = (m, k, v) => m.set(k, (m.get(k) ?? 0) + v);
  let total = 0; let dropped = 0; let droppedTurns = 0; let turns = 0;
  for (const d of docs) {
    for (const r of d.rows) {
      const w = weight(r);
      if (exclude?.test(r.title ?? '')) { dropped += w; droppedTurns++; continue; }
      total += w; turns++;
      add(sums.work, kind(r.title), w); add(sums.labs, labOf(r.model), w); add(sums.hosts, d.host, w);
    }
  }
  const pct = (v, t) => Math.round((1000 * v) / t) / 10;
  const shares = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([name, w]) => ({ name, weighted: w, share: pct(w, total) }));
  return { turns, weighted: total, work: shares(sums.work), labs: shares(sums.labs), hosts: shares(sums.hosts),
    dropped: { turns: droppedTurns, weighted: dropped, share: pct(dropped, total + dropped) } };
}

const docsA = () => [
  exportDoc('io', [
    row('Review the parser', 'claude-opus-5-5', 900000, 700000, 50000, 9000),
    row('Status monitor sweep', 'gpt-6.3-astra', 400000, 300000, 0, 3000),
    row('Plan the cache', 'gemini-4-neon', 120000, 20000, 0, 7000),
    row('Implement the cache', 'claude-fable-5-2', 300000, 250000, 60000, 12000),
    row(null, null, 5000, 0, 0, 100),
  ]),
  exportDoc('iobox', [
    row('Second review pass', 'gpt-6.1-terra', 600000, 590000, 0, 2000),
    row('Kitchen recipe chat', 'claude-opus-5-5', 800000, 100000, 0, 40000),
    row('Planning notes', 'other-model', 70000, 0, 0, 1000),
    row('Hydrogen pass', 'gemini-4-hydrogen-medium', 90000, 10000, 0, 500),
  ]),
];
const categories = JSON.stringify(CATS.map(([name, rx]) => [name, rx.source]));

test('--help documents modes, flags, formats, weights, side effects and exit codes', () => withDir(({ cli }) => {
  const { code, out } = cli('--help');
  expect(code).toBe(0);
  for (const word of ['export', 'report', '--db', '--days', '--host', '--input', '--exclude', '--categories', '--json',
    'axstack-spend-export/1', 'statev2.sqlite', 'read-only', 'x1', 'x1.25', 'x0.1', 'x5', 'Building', 'claude', 'gpt',
    'gemini-4-neon', 'gemini-4-hydrogen', 'Exit', '0', '1', '2', 'grantsAuthority', 'Writes nothing', 'network', '24 hours', 'case-insensitive',
  ]) expect(out).toContain(word);
  const wired = Bun.spawnSync([process.execPath, quota, 'spend', '--help'], { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect(wired.exitCode).toBe(0);
  expect(wired.stdout.toString()).toBe(out);
  const top = Bun.spawnSync([process.execPath, quota, '--help'], { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect(top.stdout.toString()).toContain('spend export|report');
}));

test('report matches the independent oracle exactly and pins the weight formula', () => withDir(({ cli, put }) => {
  const docs = docsA();
  const files = docs.map((d, i) => put(`e${i}.json`, d));
  const cats = put('cats.json', categories);
  const r = cli('report', '--input', files[0], '--input', files[1], '--categories', cats, '--json');
  expect(r.err).toBe('');
  expect(r.code).toBe(0);
  const got = r.json();
  const want = oracle(docs, null);
  expect(got).toMatchObject({ schemaVersion: 1, tool: 'axstack-quota-spend', mode: 'report', grantsAuthority: false });
  expect(got.terms.map((t) => [t.term, t.state])).toEqual([['inputs', 'pass'], ['complete', 'pass'], ['fresh', 'pass']]);
  for (const k of ['turns', 'weighted', 'work', 'labs', 'hosts', 'dropped']) expect(got[k]).toEqual(want[k]);
  expect(Object.keys(got.matrix.Reviews).sort()).toEqual(['Claude', 'OpenAI']);

  // agg-v2's w() by hand: uncached 1000-600-100=300, plus 1.25*100, 0.1*600 and 5*50, totals 735.
  const one = put('one.json', exportDoc('io', [row('x', 'claude-opus-5-5', 1000, 600, 100, 50)]));
  expect(cli('report', '--input', one, '--json').json().weighted).toBe(735);
  // Cache reads and writes above input floor the uncached part at zero: 125 + 60 + 0.
  const floor = put('floor.json', exportDoc('io', [row('x', 'gpt-6', 500, 600, 100, 0)]));
  expect(cli('report', '--input', floor, '--json').json().weighted).toBe(185);

  const text = cli('report', '--input', files[0], '--input', files[1], '--categories', cats);
  expect(text.code).toBe(0);
  expect(text.out).toContain('grantsAuthority: false');
  expect(text.out).toMatch(/Reviews\s+\d+\.\d%/);
}));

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
  const docs = docsA();
  const files = docs.map((d, i) => put(`e${i}.json`, d));
  const cats = put('cats.json', categories);
  const args = ['report', '--input', files[0], '--input', files[1], '--categories', cats, '--exclude', 'KITCHEN|recipe'];
  const r = cli(...args, '--json');
  expect(r.code).toBe(0);
  const want = oracle(docs, /KITCHEN|recipe/i);
  expect(r.json().dropped).toEqual(want.dropped);
  expect(r.json().dropped.turns).toBe(1);
  expect(r.json().work).toEqual(want.work);
  const text = cli(...args);
  expect(text.out).toContain(`dropped 1 turns, ${want.dropped.share}%`);
  const titles = docs.flatMap((d) => d.rows.map((x) => x.title)).filter(Boolean);
  for (const out of [r.out, text.out]) for (const t of titles) expect(out).not.toContain(t);
}));

function fixtureDb(path) {
  const db = new Database(path);
  db.run(`create table orchestration_v2_projection_provider_turns (provider_turn_id text primary key,
    thread_id text not null, completed_at text, payload_json text not null)`);
  db.run('create table orchestration_v2_projection_threads (thread_id text primary key, title text not null)');
  const now = Date.now();
  const usage = (i, c, k, o, model) => JSON.stringify({ turnTokenUsage: { models: [model], inputTokens: i,
    cachedInputTokens: c, cacheCreationTokens: k, outputTokens: o } });
  const turn = db.prepare('insert into orchestration_v2_projection_provider_turns values (?, ?, ?, ?)');
  turn.run('p1', 'th1', new Date(now - 3600e3).toISOString(), usage(1000, 600, 100, 50, 'claude-opus-5-5'));
  turn.run('p2', 'th2', new Date(now - 2 * 86400e3).toISOString(), JSON.stringify({ turnTokenUsage: { models: ['gpt-6'] } }));
  turn.run('p3', 'th1', new Date(now - 9 * 86400e3).toISOString(), usage(5, 0, 0, 1, 'claude-opus-5-5'));
  turn.run('p4', 'th1', new Date(now - 60e3).toISOString(), JSON.stringify({ other: 1 }));
  db.prepare('insert into orchestration_v2_projection_threads values (?, ?)').run('th1', 'Synthetic thread');
  db.close();
}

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
  const check = (file) => {
    const r = cli('report', '--input', ok, '--input', file, '--json');
    return [r.code, r.json().terms.filter((t) => t.state !== 'pass').map((t) => t.term), r.json().grantsAuthority];
  };
  expect(check(`${dir}/absent.json`)).toEqual([2, ['inputs'], false]);
  expect(check(put('garbled.json', '{nope'))).toEqual([2, ['inputs'], false]);
  expect(check(put('wrong.json', { format: 'other/1', host: 'iobox', rows: [] }))).toEqual([2, ['inputs'], false]);
  expect(check(put('partial.json', exportDoc('iobox', [{ title: 'a', model: 'gpt', inp: 1 }])))).toEqual([2, ['complete'], false]);
  expect(check(put('stale.json', exportDoc('iobox', [], '2020-01-01T00:00:00.000Z')))).toEqual([2, ['fresh'], false]);
  expect(check(put('dup.json', exportDoc('io', [])))).toEqual([2, ['inputs'], false]);
}));
