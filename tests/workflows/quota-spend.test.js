import { expect, test } from 'bun:test';
import * as fs from 'node:fs';

const root = `${import.meta.dir}/../..`;
const spend = `${root}/skills/axstack/scripts/quota-spend.js`;
const quota = `${root}/skills/axstack/scripts/quota.js`;

// Every spawn gets a temp HOME, so that no default path can reach live configuration.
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

test('--help documents the report, its input format, weights, side effects and exit codes', () => withDir(({ cli }) => {
  const { code, out } = cli('--help');
  expect(code).toBe(0);
  for (const word of ['report', '--input', '--exclude', '--categories', '--json', 'axstack-spend-export/1',
    'rows:[{title, model, inp, cached, created, outp, tid}]', 'x1', 'x1.25', 'x0.1', 'x5', 'Building', 'claude', 'gpt',
    'gemini-4-neon', 'gemini-4-hydrogen', 'gemini-helium',
    'low', 'medium', 'high', 'xhigh', 'Exit', '0', '1', '2',
    'grantsAuthority', 'Writes nothing', 'network', '24 hours',
    'case-insensitive', '1-3650', 'half to even', 'field paths', 'Work x lab', 'exact', 'row order', 'neighbouring tenth',
    'YYYY-MM-DDTHH:mm:ss.sssZ', 'not assessed', 'never echo',
  ]) expect(out).toContain(word);
  // Export moved to its own ticket, so that this helper opens no database.
  for (const gone of ['spend export', '--db', '--days', '--host', 'readonly_shm', 'bun:ffi', 'statev2.sqlite']) expect(out).not.toContain(gone);
  const wired = Bun.spawnSync([process.execPath, quota, 'spend', '--help'], { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect(wired.exitCode).toBe(0);
  expect(wired.stdout.toString()).toBe(out);
  const top = Bun.spawnSync([process.execPath, quota, '--help'], { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect(top.stdout.toString()).toContain('spend report');
  expect(top.stdout.toString()).not.toContain('spend export');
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
  const one = put('one.json', exportDoc('io', [row('x', 'claude-opus-5-6', 1000, 600, 100, 50)]));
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

test('Google spend accepts only exact Helium IDs and T3 efforts',
  () => withDir(({ cli, put }) => {
    const google = [
      'gemini-helium', 'gemini-helium-low', 'gemini-helium-medium',
      'gemini-helium-high', 'gemini-helium-xhigh',
    ];
    const other = [
      'gemini-4-helium', 'helium', 'gemini-helium-max',
      'gemini-helium-high-extra', 'gemini-helium2', 'gemini-helium.',
      'prefix-gemini-helium', 'gemini-helium-',
    ];
    const groups = [['Google', google], ['Other', other]];
    for (const [lab, models] of groups) {
      const rows = models.map((m) => row(m, m, 1, 0, 0, 0));
      const file = put('models.json', exportDoc('io', rows));
      const report = cli('report', '--input', file, '--json').json();
      expect(pairs(report.labs)).toEqual([[lab, 100]]);
    }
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

test('invalid input exits 1; unreadable, partial or stale input exits 2', () => withDir(({ dir, cli, put }) => {
  for (const args of [[], ['bogus'], ['export'], ['report'], ['report', '--input'], ['report', '--input', 'a.json', '--exclude', '('],
    ['report', '--input', 'a.json', '--days', '7'], ['report', '--input', 'a.json', '--json', '--json'],
    ['report', '--input', 'a.json', '--categories', put('bad.json', '{"x":1}')],
    ['report', '--input', 'a.json', '--categories', put('badrx.json', '[["A","("]]')]]) {
    const r = cli(...args);
    expect([args, r.code]).toEqual([args, 1]);
  }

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

// Each hostile value sits in an otherwise valid row, so that report names exactly its field path.
const HOSTILE = [['title', { title: 7 }], ['model', { model: 42 }], ['inp', { inp: '7' }], ['cached', { cached: -3 }],
  ['created', { created: 2 ** 60 }], ['outp', { outp: 1.5 }], ['tid', { tid: { LEAKME: 1 } }]];

test('clean documents pass report and each malformed row fails it with one field path and no echo', () => withDir(({ cli, put }) => {
  const clean = exportDoc('io', [row('LEAKME thread', 'claude-opus-5-6', 9, 0, 0, 2, 'th1'), row(null, null, 0, 0, 0, 0, null)]);
  const ok = cli('report', '--input', put('clean.json', clean), '--json');
  expect([ok.code, ok.json().terms.map((t) => t.state), `${ok.out}${ok.err}`.includes('LEAKME')]).toEqual([0, ['pass', 'pass', 'pass'], false]);
  for (const [field, value] of HOSTILE) {
    const doc = exportDoc('io', [{ ...row('LEAKME thread', 'gpt-6', 0, 0, 0, 0, 'th1'), ...value }]);
    const r = cli('report', '--input', put(`${field}.json`, doc), '--json');
    const failed = r.json().terms.filter((t) => t.state !== 'pass');
    expect([field, r.code, failed]).toEqual([field, 2, [{ term: 'complete', state: 'fail', evidence: `input 1: rows[0].${field}` }]]);
    expect([field, `${r.out}${r.err}`.includes('LEAKME')]).toEqual([field, false]);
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

// Diagnostics are fixed strings, so that a mistyped private pattern never reaches a terminal or log.
test('unknown modes and arguments exit 1 with fixed diagnostics that echo no input', () => withDir(({ cli, put }) => {
  const ok = put('ok.json', exportDoc('io', [row('a', 'claude-x', 1, 0, 0, 0)]));
  const cases = [['LEAKME'], ['export', '--db', 'LEAKME'], ['report', '--exclude=LEAKME'], ['report', '--input', ok, '--exclude=LEAKME'],
    ['report', '--input', ok, '--LEAKME'], ['report', '--input', ok, 'LEAKME'], ['report', '--json', '--input=LEAKME']];
  for (const args of cases) {
    const r = cli(...args);
    expect([args, r.code, r.out, r.err.includes('LEAKME')]).toEqual([args, 1, '', false]);
    expect([args, /^axstack-quota spend: unknown (mode|argument); see --help\n$/.test(r.err)]).toEqual([args, true]);
  }
  const wired = Bun.spawnSync([process.execPath, quota, 'spend', 'report', '--input', ok, '--exclude=LEAKME'],
    { env: { PATH: process.env.PATH, HOME: '/nonexistent' } });
  expect([wired.exitCode, `${wired.stdout}${wired.stderr}`.includes('LEAKME')]).toEqual([1, false]);
}));
