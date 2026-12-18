import { expect, test } from 'bun:test';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, utimesSync,
  writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/decision-record.js`;
const TERMS = ['file-safety', 'file-structure', 'settled-source', 'heads', 'settlement'];

const dir = () => makeTempDir(join(process.env.TMPDIR ?? '/tmp', 'axstack-decision-record-'));
function run(argv, { stdin = '', cwd = repo } = {}) {
  const r = Bun.spawnSync(argv, { cwd, stdin: Buffer.from(stdin), stdout: 'pipe', stderr: 'pipe' });
  const out = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  return { code: r.exitCode, out, err: r.stderr.toString(), json };
}
const cli = (args, stdin = '', cwd = repo) => run([process.execPath, '--no-env-file', script, ...args], { stdin, cwd });
const record = (file, decisions) => cli(['record', '--file', file, '--input', '-', '--json'], JSON.stringify({ decisions }));
const resume = (file, previous) => cli(['resume', '--file', file, '--previous', previous, '--json']);
const state = (res, name) => res.json?.terms?.find((t) => t.term === name)?.state;

const d = (id, fields = {}) => ({ id, state: 'open', summary: `Decide ${id}`, source: '', scope: 'example/widgets run',
  revision: '1', ...fields });
const settledBy = (id, source, extra = {}) => d(id, { state: 'settled', source, revision: '2', supersedes: '1', ...extra });
// The stored form: fixed key order with grantsAuthority:false on every record.
const stored = (r) => {
  const out = { id: r.id, state: r.state, summary: r.summary, source: r.source ?? '', scope: r.scope, revision: r.revision };
  if (r.supersedes !== undefined) out.supersedes = r.supersedes;
  if (r.quote !== undefined) out.quote = r.quote;
  return { ...out, grantsAuthority: false };
};
const canonical = (decisions) => `${JSON.stringify({ schemaVersion: 1, decisions: decisions.map(stored) }, null, 2)}\n`;
// A hand-written or foreign store, created owner-only.
const writeStore = (file, decisions) => { writeFileSync(file, canonical(decisions), { mode: 0o600 }); chmodSync(file, 0o600); };
const ids = (list) => list.map((x) => x.id);
const go = 't3-thread://env-1/thr-0';

// ---- record: format and file rules ----
test('record creates an owner-only canonical JSON file and grants no authority', () => {
  const file = join(dir(), 'decisions.json');
  const res = record(file, [d('rebase-first'), d('fixture-size', { state: 'proposed' })]);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'decision-record', mode: 'record', grantsAuthority: false,
    written: true, added: ['rebase-first', 'fixture-size'] });
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  expect(readFileSync(file, 'utf8')).toBe(canonical([d('rebase-first'), d('fixture-size', { state: 'proposed' })]));
});

test('record refuses a file name that does not end in .json and creates nothing', () => {
  const root = dir();
  for (const name of ['progress.md', 'decisions', 'decisions.json.bak']) {
    const res = record(join(root, name), [d('rebase-first')]);
    expect([name, res.code]).toEqual([name, 1]);
  }
  expect(readdirSync(root)).toEqual([]);
});

test('recording the same decision twice is idempotent', () => {
  const file = join(dir(), 'decisions.json');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const again = record(file, [d('rebase-first')]);
  expect([again.code, again.json.added, again.json.written]).toEqual([0, [], false]);
  expect(readFileSync(file, 'utf8')).toBe(canonical([d('rebase-first')]));
});

test('record refuses unsafe paths: symlink, loose modes and unsafe parents', () => {
  const root = dir();
  const real = join(root, 'real.json');
  writeStore(real, []);
  const link = join(root, 'link.json');
  symlinkSync(real, link);
  const cases = [link];
  for (const mode of [0o620, 0o644, 0o400, 0o700]) {
    const f = join(root, `mode-${mode.toString(8)}.json`);
    writeStore(f, []);
    chmodSync(f, mode);
    cases.push(f);
  }
  const open = join(root, 'open');
  mkdirSync(open);
  chmodSync(open, 0o777);
  cases.push(join(open, 'decisions.json'));
  const linkedDir = join(root, 'linked-dir');
  symlinkSync(root, linkedDir);
  cases.push(join(linkedDir, 'inside.json'));
  for (const f of cases) {
    const res = record(f, [d('rebase-first')]);
    expect([f, res.code, state(res, 'file-safety'), res.json?.grantsAuthority]).toEqual([f, 2, 'fail', false]);
  }
  expect(readFileSync(real, 'utf8')).toBe(canonical([]));
  expect(existsSync(join(open, 'decisions.json'))).toBe(false);
  expect(existsSync(join(root, 'inside.json'))).toBe(false);
});

test('round 4 finding 2: --file and --previous must be normal paths, so a symlinked parent cannot hide', () => {
  const root = dir();
  const linkedDir = join(root, 'linked-dir');
  symlinkSync(root, linkedDir);
  mkdirSync(join(root, 'sub'), { mode: 0o700 });
  // join() would normalise these, so they are spelled out.
  const odd = (name) => [`${linkedDir}//${name}`, `${linkedDir}/./${name}`, `${linkedDir}/.//${name}`,
    `${root}/sub/../${name}`, `${root}/./${name}`, `${root}//${name}`];
  for (const f of odd('inside.json')) {
    const res = record(f, [d('rebase-first')]);
    expect([f, res.code, state(res, 'file-safety'), res.json?.written]).toEqual([f, 2, 'fail', false]);
  }
  expect(readdirSync(root).sort()).toEqual(['linked-dir', 'sub']);
  const file = join(root, 'decisions.json');
  writeStore(file, [d('rebase-first')]);
  writeStore(join(root, 'previous.json'), []);
  for (const f of odd('decisions.json')) {
    const res = resume(f, join(root, 'previous.json'));
    expect([f, res.code, state(res, 'file-safety'), res.json?.changed]).toEqual([f, 2, 'fail', []]);
  }
  for (const p of odd('previous.json')) {
    const res = resume(file, p);
    expect([p, res.code, state(res, 'file-safety'), res.json?.changed]).toEqual([p, 2, 'fail', []]);
  }
  expect(resume(file, join(root, 'previous.json')).code).toBe(0);
});

test('finding 9: a read-only directory gives exit 2 with JSON terms, not a crash', () => {
  const root = dir();
  const locked = join(root, 'locked');
  mkdirSync(locked);
  chmodSync(locked, 0o500);
  const res = record(join(locked, 'decisions.json'), [d('rebase-first')]);
  chmodSync(locked, 0o700);
  expect([res.code, state(res, 'file-safety'), res.json?.grantsAuthority, res.json?.written]).toEqual([2, 'fail', false, false]);
  expect(readdirSync(locked)).toEqual([]);
});

test('finding 9: a held or stale lock is unknown, never stolen', () => {
  const file = join(dir(), 'decisions.json');
  writeStore(file, [d('rebase-first')]);
  writeFileSync(`${file}.lock`, '', { mode: 0o600 });
  const held = record(file, [d('fixture-size')]);
  expect([held.code, state(held, 'file-safety'), held.json.written]).toEqual([2, 'unknown', false]);
  const old = Date.now() / 1000 - 120;
  utimesSync(`${file}.lock`, old, old);
  const stale = record(file, [d('fixture-size')]);
  expect([stale.code, state(stale, 'file-safety')]).toEqual([2, 'unknown']);
  expect(stale.json.terms[0].evidence).toContain('stale');
  expect(existsSync(`${file}.lock`)).toBe(true);
  expect(readFileSync(file, 'utf8')).toBe(canonical([d('rebase-first')]));
});

test('finding 1: a short write leaves the original file untouched and exits 2', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  writeStore(file, [d('rebase-first')]);
  const before = readFileSync(file, 'utf8');
  const big = Array.from({ length: 20 }, (_, i) => d(`item-${i}`, { summary: 'x'.repeat(900) }));
  // RLIMIT_FSIZE of 4 x 512 bytes makes the temporary file write short, then fail with EFBIG; SIGXFSZ is ignored.
  const res = run(['sh', '-c', 'trap "" XFSZ; ulimit -f 4; exec "$0" "$@"', process.execPath, '--no-env-file', script,
    'record', '--file', file, '--input', '-', '--json'], { stdin: JSON.stringify({ decisions: big }) });
  expect([res.code, state(res, 'file-safety'), res.json?.written, res.json?.grantsAuthority]).toEqual([2, 'fail', false, false]);
  expect(readFileSync(file, 'utf8')).toBe(before);
  expect(readdirSync(root)).toEqual(['decisions.json']);
});

test('record leaves no temporary or lock files behind', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  record(file, [d('rebase-first')]);
  record(file, [d('rebase-first', { revision: '2' })]);
  expect(readdirSync(root)).toEqual(['decisions.json']);
});

test('a malformed store is unknown and nothing is written', () => {
  const file = join(dir(), 'decisions.json');
  const bad = ['not json', '[]', JSON.stringify({ schemaVersion: 2, decisions: [] }), JSON.stringify({ schemaVersion: 1 }),
    JSON.stringify({ schemaVersion: 1, decisions: [], extra: 1 }),
    JSON.stringify({ schemaVersion: 1, decisions: [{ ...stored(d('a')), grantsAuthority: true }] }),
    JSON.stringify({ schemaVersion: 1, decisions: [{ id: 'a' }] })];
  for (const text of bad) {
    writeFileSync(file, text, { mode: 0o600 });
    const res = record(file, [d('rebase-first')]);
    expect([text, res.code, state(res, 'file-structure')]).toEqual([text, 2, 'unknown']);
    expect(readFileSync(file, 'utf8')).toBe(text);
  }
  writeFileSync(file, Buffer.from([0x7b, 0xff, 0xfe, 0x7d]));
  expect(state(record(file, [d('rebase-first')]), 'file-structure')).toBe('unknown');
});

test('a write over the 1 MiB read limit is refused and the file kept', () => {
  const file = join(dir(), 'decisions.json');
  const many = Array.from({ length: 850 }, (_, i) => d(`item-${i}`, { summary: 'x'.repeat(1000) }));
  writeStore(file, many);
  expect(statSync(file).size).toBeLessThan(1024 * 1024);
  const before = readFileSync(file, 'utf8');
  const res = record(file, Array.from({ length: 60 }, (_, i) => d(`more-${i}`, { summary: 'y'.repeat(1000) })));
  expect([res.code, state(res, 'file-structure'), res.json.written]).toEqual([2, 'fail', false]);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

// ---- record: rules ----
test('settled needs a non-blank source; nothing is written', () => {
  const file = join(dir(), 'decisions.json');
  const res = record(file, [d('rebase-first', { state: 'settled', source: ' ' })]);
  expect([res.code, state(res, 'settled-source'), res.json.written, res.json.grantsAuthority]).toEqual([2, 'fail', false, false]);
  expect(existsSync(file)).toBe(false);
});

test('an unsupported settlement already in the file blocks the next write', () => {
  const file = join(dir(), 'decisions.json');
  writeStore(file, [d('rebase-first', { state: 'settled', source: '' })]);
  const before = readFileSync(file, 'utf8');
  const res = record(file, [d('fixture-size')]);
  expect([res.code, state(res, 'settled-source'), res.json.written]).toEqual([2, 'fail', false]);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('conflicting heads exit 2 and leave the file unchanged', () => {
  const file = join(dir(), 'decisions.json');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const before = readFileSync(file, 'utf8');
  for (const conflict of [[d('rebase-first', { revision: '2', summary: 'Other words' })],
    [d('rebase-first', { summary: 'Same revision, other words' })], [d('rebase-first', { revision: '3', supersedes: '9' })],
    [d('rebase-first', { revision: '2', supersedes: '1' }), d('rebase-first', { revision: '3', supersedes: '1', summary: 'x' })]]) {
    const res = record(file, conflict);
    expect([res.code, state(res, 'heads'), res.json.written]).toEqual([2, 'fail', false]);
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
});

test('a supersedes chain moves the head', () => {
  const file = join(dir(), 'decisions.json');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  expect(record(file, [settledBy('rebase-first', `${go}#m3`)]).code).toBe(0);
  expect(readFileSync(file, 'utf8')).toBe(canonical([d('rebase-first'), settledBy('rebase-first', `${go}#m3`)]));
});

test('a terse reply cannot settle two open items in one write; distinct quotes can', () => {
  const file = join(dir(), 'decisions.json');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  const before = readFileSync(file, 'utf8');
  for (const pair of [[settledBy('rebase-first', go), settledBy('fixture-size', go)],
    [settledBy('rebase-first', go, { quote: 'go' }), settledBy('fixture-size', go, { quote: 'go' })],
    [settledBy('rebase-first', go, { quote: 'rebase first' }), settledBy('fixture-size', go)]]) {
    const res = record(file, pair);
    expect([res.code, state(res, 'settlement'), res.json.written]).toEqual([2, 'unknown', false]);
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
  expect(record(file, [settledBy('rebase-first', go, { quote: 'rebase first' }),
    settledBy('fixture-size', go, { quote: 'use the small fixtures' })]).code).toBe(0);
});

test('one settlement from a source needs no quote', () => {
  const file = join(dir(), 'decisions.json');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  expect(record(file, [settledBy('rebase-first', `${go}#m1`)]).code).toBe(0);
});

test('one terse source cannot settle two items across separate writes', () => {
  const file = join(dir(), 'decisions.json');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  expect(record(file, [settledBy('rebase-first', go)]).code).toBe(0);
  const before = readFileSync(file, 'utf8');
  const second = record(file, [settledBy('fixture-size', go)]);
  expect([second.code, state(second, 'settlement'), second.json.written]).toEqual([2, 'unknown', false]);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('finding 3: bare and angle-bracketed T3 links are one source across writes', () => {
  for (const [first, second] of [[go, `<${go}>`], [`<${go}>`, ` ${go} `]]) {
    const file = join(dir(), 'decisions.json');
    expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
    expect(record(file, [settledBy('rebase-first', first)]).code).toBe(0);
    const before = readFileSync(file, 'utf8');
    const res = record(file, [settledBy('fixture-size', second)]);
    expect([first, res.code, state(res, 'settlement'), res.json.written]).toEqual([first, 2, 'unknown', false]);
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
});

// ---- usage ----
test('invalid input exits 1 and writes nothing', () => {
  const file = join(dir(), 'decisions.json');
  for (const bad of ['not json', '{}', JSON.stringify({ decisions: [] }), JSON.stringify({ decisions: [d('a', { state: 'done' })] }),
    JSON.stringify({ decisions: [d('a', { summary: ' ' })] }), JSON.stringify({ decisions: [d('a', { extra: 1 })] }),
    JSON.stringify({ decisions: [d('a', { grantsAuthority: true })] }), JSON.stringify({ decisions: [d('bad id!')] }),
    JSON.stringify({ decisions: [d('a', { revision: 2 })] }), JSON.stringify({ decisions: [d('a', { summary: 'x'.repeat(1025) })] }),
    JSON.stringify({ decisions: Array.from({ length: 501 }, (_, i) => d(`a${i}`)) })]) {
    expect(cli(['record', '--file', file, '--input', '-'], bad).code).toBe(1);
  }
  expect(existsSync(file)).toBe(false);
  expect(cli(['record', '--input', '-'], '{}').code).toBe(1);
  expect(cli(['resume', '--file', file]).code).toBe(1);
  expect(cli(['settle', '--file', file]).code).toBe(1);
});

test('finding 7: a recognised flag in a value position exits 1 and creates no file', () => {
  const cwd = dir();
  const body = JSON.stringify({ decisions: [d('rebase-first')] });
  for (const args of [['record', '--file', '--json', '--input', '-'], ['record', '--file', 'x.json', '--input', '--json'],
    ['record', '--input', '-', '--file', '--input'], ['resume', '--file', 'x.json', '--previous', '--json']]) {
    const res = cli(args, body, cwd);
    expect([args.join(' '), res.code]).toEqual([args.join(' '), 1]);
  }
  expect(readdirSync(cwd)).toEqual([]);
});

test('round 3 finding 4 and every flag in every value position exit 1 and create no file', () => {
  const cwd = dir();
  const body = JSON.stringify({ decisions: [d('rebase-first')] });
  const flags = ['--file', '--input', '--previous', '--json', '--help'];
  const cases = [['record', '--file', '--help', '--input', '-'], ['--help', 'record'], ['record', '--file', 'x.json', '--help'],
    ['--help', '--json'], ['resume', '--help', '--json']];
  for (const f of flags) {
    cases.push(['record', '--file', f, '--input', '-'], ['record', '--file', 'x.json', '--input', f],
      ['record', '--input', '-', '--file', f, '--json'], ['resume', '--file', f, '--previous', 'p.json'],
      ['resume', '--file', 'x.json', '--previous', f], ['resume', '--previous', 'p.json', '--file', f, '--json']);
  }
  for (const args of cases) {
    const res = cli(args, body, cwd);
    expect([args.join(' '), res.code, res.out.includes('Usage:')]).toEqual([args.join(' '), 1, false]);
  }
  expect(readdirSync(cwd)).toEqual([]);
  for (const args of [['--help'], ['record', '--help'], ['resume', '--help']]) {
    const res = cli(args, '', cwd);
    expect([args.join(' '), res.code, res.out.includes('Usage:')]).toEqual([args.join(' '), 0, true]);
  }
});

// ---- decoding and strings ----
const rawRecord = (bytes) => run([process.execPath, '--no-env-file', script, 'record', '--file', join(dir(), 'decisions.json'),
  '--input', '-', '--json'], { stdin: bytes });
test('round 3 finding 3: an invalid UTF-8 byte in --input exits 1 and writes nothing', () => {
  const [head, tail] = JSON.stringify({ decisions: [d('alpha', { state: 'settled', source: 'MARK' })] }).split('MARK');
  const res = rawRecord(Buffer.concat([Buffer.from(head), Buffer.from([0xff]), Buffer.from(tail)]));
  expect([res.code, res.json]).toEqual([1, null]);
  expect(rawRecord(Buffer.from(`{"decisions":[${JSON.stringify(d('alpha'))}]}x`)).code).toBe(1);
  expect(rawRecord(Buffer.from(`{"decisions":[${'x'.repeat(1024 * 1024)}]}`)).code).toBe(1);
});

test('sources: U+FFFD, lone surrogates and NUL are invalid; U+200B alone cannot settle', () => {
  for (const source of ['\uFFFD', 'src\uD800', '\uDC00', 'src\u0000']) {
    const file = join(dir(), 'decisions.json');
    const res = record(file, [d('alpha', { state: 'settled', source })]);
    expect([JSON.stringify(source), res.code, existsSync(file)]).toEqual([JSON.stringify(source), 1, false]);
    writeStore(file, [d('alpha', { state: 'settled', source })]);
    const back = resume(file, join(dir(), 'absent.json'));
    expect([JSON.stringify(source), back.code, state(back, 'file-structure')]).toEqual([JSON.stringify(source), 2, 'unknown']);
  }
  for (const source of ['\u200B', ' \u200B\u2060 ', '<>', '#']) {
    const file = join(dir(), 'decisions.json');
    const res = record(file, [d('alpha', { state: 'settled', source })]);
    expect([JSON.stringify(source), res.code, state(res, 'settled-source'), existsSync(file)])
      .toEqual([JSON.stringify(source), 2, 'fail', false]);
  }
});

test('required text needs a letter or digit and control characters are refused outside quote line breaks', () => {
  const file = join(dir(), 'decisions.json');
  for (const bad of [d('alpha', { summary: '...' }), d('alpha', { scope: '\u200B' }), d('alpha', { revision: '-' }),
    d('alpha', { summary: 'line\nbreak' }), d('alpha', { scope: 'tab\there' }), d('alpha', { quote: 'bell\u0007' }),
    d('alpha', { quote: 'nul\u0000' }), d('alpha', { summary: 'Decide \uFFFD' }), d('alpha', { quote: '\uD800' })]) {
    const res = record(file, [bad]);
    expect([JSON.stringify(bad), res.code]).toEqual([JSON.stringify(bad), 1]);
  }
  expect(existsSync(file)).toBe(false);
  const quoted = settledBy('alpha', 'thr#m1', { quote: 'line one\r\nline two\tend' });
  expect(record(file, [d('alpha'), quoted]).code).toBe(0);
  expect(readFileSync(file, 'utf8')).toBe(canonical([d('alpha'), quoted]));
});

test('a store must byte-equal its canonical rendering', () => {
  const good = canonical([d('alpha')]);
  const variants = [good.replace('"state": "open",', '"state": "open",\n      "state": "open",'),
    good.replace('"schemaVersion": 1,\n  "decisions"', '"decisions"').replace(/\n}\n$/, ',\n  "schemaVersion": 1\n}\n'),
    good.replace('"id": "alpha",\n      "state": "open"', '"state": "open",\n      "id": "alpha"'),
    `${good}\n`, good.trimEnd(), JSON.stringify(JSON.parse(good)), `\uFEFF${good}`];
  for (const text of variants) {
    expect(JSON.parse(text.replace(/^\uFEFF/, ''))).toEqual(JSON.parse(good));
    const root = dir();
    const file = join(root, 'decisions.json');
    writeFileSync(file, text, { mode: 0o600 });
    const rec = record(file, [d('beta')]);
    expect([JSON.stringify(text), rec.code, state(rec, 'file-structure')]).toEqual([JSON.stringify(text), 2, 'unknown']);
    expect(readFileSync(file, 'utf8')).toBe(text);
    const prev = join(root, 'previous.json');
    writeFileSync(prev, text, { mode: 0o600 });
    writeStore(file, [d('alpha')]);
    const res = resume(file, prev);
    expect([JSON.stringify(text), res.code, state(res, 'file-structure'), res.json.pending])
      .toEqual([JSON.stringify(text), 2, 'unknown', [{ id: 'alpha', state: 'unresolved', summary: 'Decide alpha' }]]);
  }
});

// ---- resume ----
test('resume prints only changed ids and one pending list', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  expect(record(file, [d('rebase-first'), d('fixture-size', { state: 'proposed' }), d('lint-rule')]).code).toBe(0);
  const previous = join(root, 'previous.json');
  copyFileSync(file, previous);
  chmodSync(previous, 0o600);
  expect(record(file, [settledBy('rebase-first', `${go}#m4`), d('docs-split')]).code).toBe(0);
  const res = resume(file, previous);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'decision-record', mode: 'resume', grantsAuthority: false });
  expect(res.json.terms.map((t) => t.term)).toEqual(TERMS);
  expect(res.json.changed.map((c) => [c.id, c.previousState, c.state])).toEqual([['rebase-first', 'open', 'settled'],
    ['docs-split', null, 'open']]);
  expect(res.json.pending.map((p) => [p.id, p.state])).toEqual([['fixture-size', 'proposed'], ['lint-rule', 'open'],
    ['docs-split', 'open']]);
  expect(res.json.removed).toEqual([]);
});

test('resume with no previous snapshot reports every head as changed', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const res = resume(file, join(root, 'absent.json'));
  expect([res.code, ids(res.json.changed)]).toEqual([0, ['rebase-first']]);
});

test('resume enforces owner-only 0600 and the .json name on both files', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  writeStore(file, [d('rebase-first')]);
  const previous = join(root, 'previous.json');
  writeStore(previous, []);
  chmodSync(previous, 0o644);
  expect(state(resume(file, previous), 'file-safety')).toBe('fail');
  chmodSync(previous, 0o600);
  chmodSync(file, 0o640);
  expect(state(resume(file, previous), 'file-safety')).toBe('fail');
  chmodSync(file, 0o600);
  expect(resume(file, join(root, 'previous.md')).code).toBe(1);
});

test('resume of a missing run file is unknown', () => {
  const root = dir();
  const res = resume(join(root, 'absent.json'), join(root, 'absent-too.json'));
  expect([res.code, state(res, 'file-safety'), res.json.grantsAuthority]).toEqual([2, 'unknown', false]);
});

test('false success: a proposal settled in place without a source is rejected on resume', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  writeStore(file, [d('fixture-size', { state: 'proposed' })]);
  const previous = join(root, 'previous.json');
  copyFileSync(file, previous);
  writeStore(file, [d('fixture-size', { state: 'settled' })]);
  const res = resume(file, previous);
  expect([res.code, state(res, 'settled-source'), state(res, 'heads')]).toEqual([2, 'fail', 'fail']);
  expect(res.json.changed.filter((c) => c.state === 'settled')).toEqual([]);
  expect(ids(res.json.pending)).toEqual(['fixture-size']);
});

test('finding 4: rejected settlements stay out of changed and stay pending, with or without snapshots', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  const open = [d('rebase-first'), d('fixture-size')];
  writeStore(file, [...open, settledBy('rebase-first', 'src#go')]);
  const middle = join(root, 'middle.json');
  copyFileSync(file, middle);
  writeStore(file, [...open, settledBy('rebase-first', 'src#go'), settledBy('fixture-size', 'src#go')]);
  for (const previous of [middle, join(root, 'absent.json')]) {
    const res = resume(file, previous);
    expect([res.code, state(res, 'settlement')]).toEqual([2, 'unknown']);
    expect(res.json.changed.filter((c) => c.state === 'settled')).toEqual([]);
    // Whole-view fail closed: a failing term leaves every id unresolved, not partly open.
    expect(res.json.pending.map((p) => [p.id, p.state])).toEqual([['rebase-first', 'unresolved'], ['fixture-size', 'unresolved']]);
  }
});

test('finding 3: resume treats bare and bracketed T3 links as one source', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  writeStore(file, [d('rebase-first'), d('fixture-size'), settledBy('rebase-first', go), settledBy('fixture-size', `<${go}>`)]);
  const res = resume(file, join(root, 'absent.json'));
  expect([res.code, state(res, 'settlement')]).toEqual([2, 'unknown']);
  expect(ids(res.json.pending)).toEqual(['rebase-first', 'fixture-size']);
});

test('resume checks the previous snapshot for conflicts and keeps history append-only', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  const previous = join(root, 'previous.json');
  writeStore(previous, [d('rebase-first'), d('rebase-first', { revision: '2', summary: 'Other words' })]);
  writeStore(file, [d('rebase-first', { revision: '2', summary: 'Other words' })]);
  expect(state(resume(file, previous), 'heads')).toBe('fail');
  writeStore(previous, [d('rebase-first'), d('fixture-size')]);
  writeStore(file, [d('rebase-first', { state: 'settled', source: 'src#m1' }), d('fixture-size')]);
  const inPlace = resume(file, previous);
  expect([inPlace.code, state(inPlace, 'heads')]).toEqual([2, 'fail']);
  expect(inPlace.json.changed.filter((c) => c.state === 'settled')).toEqual([]);
  writeStore(file, [d('rebase-first')]);
  expect(state(resume(file, previous), 'heads')).toBe('fail');
});

// ---- resume: one replay, one prefix proof, whole-view fail closed ----
const same = (a, b) => JSON.stringify(stored(a)) === JSON.stringify(stored(b));
const snapshots = (previous, current) => {
  const root = dir();
  const file = join(root, 'decisions.json');
  const prev = join(root, 'previous.json');
  writeStore(file, current);
  if (previous) writeStore(prev, previous);
  return { file, prev };
};
// Fail closed: nothing changed and every id from either snapshot pending as unresolved with its last summary.
function unresolvedAll(previous, current) {
  const order = [...new Set([...current, ...previous].map((r) => r.id))];
  const last = (id) => (current.findLast((r) => r.id === id) ?? previous.findLast((r) => r.id === id)).summary;
  return order.map((id) => ({ id, state: 'unresolved', summary: last(id) }));
}

// Independent test-side oracle: a log is legal when every record is a legal append step onto the records before it.
const settles = (s) => /[\p{L}\p{N}]/u.test(s);
const keyOf = (s) => (/^<t3-thread:\/\/[^<>\s]+>$/.test(s.trim()) ? s.trim().slice(1, -1) : s.trim());
const quoteOf = (r) => (r.quote ?? '').trim();
const headOf = (log, id) => log.findLast((x) => x.id === id);
// Every settled record settles anew unless it carries its settled head forward with the same source and quote.
const carries = (log, r) => {
  const head = headOf(log, r.id);
  return head?.state === 'settled' && keyOf(head.source) === keyOf(r.source) && quoteOf(head) === quoteOf(r);
};
const isSettlement = (log, i) => log[i].state === 'settled' && !carries(log.slice(0, i), log[i]);
function legalStep(log, r) {
  const head = headOf(log, r.id);
  if (!head) { if (r.supersedes !== undefined) return false; }
  else if (r.supersedes !== head.revision || log.some((x) => x.id === r.id && x.revision === r.revision)) return false;
  if (r.state !== 'settled') return true;
  if (!settles(keyOf(r.source ?? ''))) return false;
  if (carries(log, r)) return true;
  const earlier = log.filter((x, i) => isSettlement(log, i) && keyOf(x.source) === keyOf(r.source));
  return !earlier.length || (quoteOf(r) !== '' && earlier.every((x) => quoteOf(x) !== '' && quoteOf(x) !== quoteOf(r)));
}
const legal = (log) => log.every((r, i) => legalStep(log.slice(0, i), r));
function oracle(previous, current) {
  const extends_ = previous.length <= current.length && previous.every((r, i) => same(r, current[i]));
  if (!(legal(previous) && legal(current) && extends_)) {
    return { code: 2, changed: [], pending: unresolvedAll(previous, current) };
  }
  const heads = [...new Set(current.map((r) => r.id))].map((id) => headOf(current, id));
  const changed = heads.filter((h) => !(headOf(previous, h.id) && same(headOf(previous, h.id), h)))
    .map((h) => ({ ...stored(h), previousState: headOf(previous, h.id)?.state ?? null }));
  const pending = heads.filter((h) => h.state !== 'settled').map(({ id, state: s, summary }) => ({ id, state: s, summary }));
  return { code: 0, changed, pending };
}
const perms = (xs) => (xs.length ? xs.flatMap((x, i) => perms([...xs.slice(0, i), ...xs.slice(i + 1)]).map((p) => [x, ...p])) : [[]]);
const omit = (r, k) => Object.fromEntries(Object.entries(r).filter(([key]) => key !== k));
const edits = (r) => [...['settled', 'proposed', 'open'].filter((s) => s !== r.state).map((s) => ({ ...r, state: s })),
  { ...r, summary: 'Changed words' }, { ...r, source: r.source ? '' : 'thr#m9' }, { ...r, scope: 'other/scope' },
  { ...r, revision: '9' }, r.supersedes ? omit(r, 'supersedes') : { ...r, supersedes: '1' },
  { ...r, quote: r.quote === 'ship alpha' ? 'ship beta' : 'ship alpha' },
  ...(r.source ? [{ ...r, source: 'thr#m9' }] : []), ...(r.quote ? [omit(r, 'quote')] : [])];
async function cliAsync(args) {
  const p = Bun.spawn([process.execPath, '--no-env-file', script, ...args], { cwd: repo, stdout: 'pipe', stderr: 'pipe' });
  const [out, code] = await Promise.all([new Response(p.stdout).text(), p.exited]);
  try { return { code, json: JSON.parse(out) }; } catch { return { code, json: null }; }
}
async function pool(items, size, fn) {
  const out = [];
  let next = 0;
  await Promise.all(Array.from({ length: size }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i]); }
  }));
  return out;
}

test('history property: exit 0 exactly for legal extensions, matching an independent oracle', async () => {
  // alpha has three records, so that edits generate settled -> settled revisions.
  const base = [d('alpha'), d('beta', { state: 'proposed' }), settledBy('alpha', 'thr#m1', { quote: 'ship alpha' }),
    settledBy('beta', 'thr#m1', { quote: 'ship beta' }),
    settledBy('alpha', 'thr#m1', { quote: 'ship alpha', revision: '3', supersedes: '2' })];
  const candidates = [...perms(base), ...base.map((_, i) => base.toSpliced(i, 1)),
    ...base.flatMap((r) => base.map((_, j) => base.toSpliced(j, 0, r)).concat([[...base, r]])),
    ...base.flatMap((r, i) => edits(r).map((e) => base.toSpliced(i, 1, e)))];
  const seen = new Set();
  const pairs = [];
  const add = (previous, current) => {
    const key = JSON.stringify([previous.map(stored), current.map(stored)]);
    if (!seen.has(key)) { seen.add(key); pairs.push([previous, current]); }
  };
  for (const c of candidates) {
    for (let k = 0; k <= base.length; k++) add(base.slice(0, k), c);
    for (let k = 0; k <= c.length; k++) add(c.slice(0, k), base);
  }
  const results = await pool(pairs, 16, async ([previous, current]) => {
    const { file, prev } = snapshots(previous, current);
    const res = await cliAsync(['resume', '--file', file, '--previous', prev, '--json']);
    return { previous, current, res, want: oracle(previous, current) };
  });
  const counts = { pairs: pairs.length, legal: 0, exit0Illegal: 0, exit0NonPrefix: 0, settledShownOnFail: 0, exit2Legal: 0,
    wrongView: 0 };
  const wrong = [];
  for (const { previous, current, res, want } of results) {
    if (want.code === 0) counts.legal++;
    const got = { code: res.code, changed: res.json?.changed, pending: res.json?.pending };
    if (want.code === 2 && got.code === 0) {
      counts.exit0Illegal++;
      if (!previous.every((r, i) => current[i] && same(r, current[i]))) counts.exit0NonPrefix++;
    }
    if (want.code === 2 && got.changed?.some((c) => c.state === 'settled')) counts.settledShownOnFail++;
    if (want.code === 0 && got.code !== 0) counts.exit2Legal++;
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      counts.wrongView++;
      wrong.push({ previous: previous.map((r) => `${r.id}@${r.revision}`), current: current.map((r) => `${r.id}@${r.revision}`) });
    }
  }
  console.log(`history property counts ${JSON.stringify(counts)}`);
  expect(counts.legal).toBeGreaterThan(10);
  expect(wrong.slice(0, 5)).toEqual([]);
}, 600_000);

test('round 4 finding 1: a settled -> settled revision is a settlement unless it carries its head forward', () => {
  const resettle = (source, extra = {}) => settledBy('alpha', source, { revision: '3', supersedes: '2', ...extra });
  const scenarios = [
    // One terse source re-settles one item and settles another.
    [d('alpha'), d('beta'), settledBy('alpha', 'thr#m0'), resettle('thr#m1'), settledBy('beta', 'thr#m1')],
    [d('alpha'), d('beta'), settledBy('alpha', 'thr#m0'), settledBy('beta', 'thr#m1'), resettle('thr#m1')],
    // A re-settlement drops the quote that told two settlements from one source apart.
    [d('alpha'), d('beta'), settledBy('alpha', 'thr#m1', { quote: 'ship alpha' }), settledBy('beta', 'thr#m1', { quote: 'ship beta' }),
      resettle('thr#m1')]];
  for (const log of scenarios) {
    const file = join(dir(), 'decisions.json');
    const rec = record(file, log);
    expect([rec.code, state(rec, 'settlement'), existsSync(file)]).toEqual([2, 'unknown', false]);
    writeStore(file, log);
    const res = resume(file, join(dir(), 'absent.json'));
    expect([res.code, state(res, 'settlement'), res.json.changed]).toEqual([2, 'unknown', []]);
  }
  // An exact carry-forward on the same id is no new settlement.
  const carry = [d('alpha'), d('beta'), settledBy('alpha', 'thr#m1', { quote: 'ship alpha' }),
    settledBy('beta', 'thr#m1', { quote: 'ship beta' }), resettle(' thr#m1 ', { quote: 'ship alpha', summary: 'Reworded' })];
  expect(record(join(dir(), 'decisions.json'), carry).code).toBe(0);
});

test('reordered ids: previous [open A, open B] vs current [open B, open A, settled A] exits 2', () => {
  const previous = [d('alpha'), d('beta')];
  const current = [d('beta'), d('alpha'), settledBy('alpha', 'thr#m1')];
  const { file, prev } = snapshots(previous, current);
  const res = resume(file, prev);
  expect([res.code, state(res, 'heads'), res.json.changed, res.json.pending])
    .toEqual([2, 'fail', [], unresolvedAll(previous, current)]);
});

test('round 3 finding 1: a broken previous chain shows nothing settled and keeps every id pending', () => {
  const previous = [d('alpha'), d('beta'), settledBy('alpha', 'thr#m1'), d('alpha', { revision: '9', supersedes: '7' })];
  const current = [d('alpha'), settledBy('alpha', 'thr#m1')];
  const { file, prev } = snapshots(previous, current);
  const res = resume(file, prev);
  expect([res.code, state(res, 'heads'), res.json.changed, res.json.pending])
    .toEqual([2, 'fail', [], unresolvedAll(previous, current)]);
  expect(res.json.removed).toEqual(['beta']);
});

test('round 3 finding 2: a settlement recorded before the revision it supersedes exits 2', () => {
  const previous = [d('alpha')];
  const current = [settledBy('alpha', 'thr#m1'), d('alpha')];
  const { file, prev } = snapshots(previous, current);
  const res = resume(file, prev);
  expect([res.code, state(res, 'heads'), res.json.changed, res.json.pending])
    .toEqual([2, 'fail', [], unresolvedAll(previous, current)]);
  expect(state(resume(file, join(dir(), 'absent.json')), 'heads')).toBe('fail');
  const fresh = join(dir(), 'decisions.json');
  const rec = record(fresh, current);
  expect([rec.code, state(rec, 'heads'), existsSync(fresh)]).toEqual([2, 'fail', false]);
});

test('probed leak: a later unsourced settlement hides the earlier settled row on resume', () => {
  const previous = [d('alpha')];
  const current = [d('alpha'), settledBy('alpha', 'thr#m1'), d('alpha', { state: 'settled', revision: '3', supersedes: '2' })];
  const { file, prev } = snapshots(previous, current);
  const res = resume(file, prev);
  expect([res.code, state(res, 'settled-source'), res.json.changed, res.json.pending])
    .toEqual([2, 'fail', [], unresolvedAll(previous, current)]);
});

test('a batch retry of [open r1, settled r2] stays exit 0 and writes once', () => {
  const file = join(dir(), 'decisions.json');
  const batch = [d('alpha'), settledBy('alpha', 'thr#m1')];
  const first = record(file, batch);
  expect([first.code, first.json.written]).toEqual([0, true]);
  const again = record(file, batch);
  expect([again.code, again.json.written, again.json.added]).toEqual([0, false, []]);
  expect(readFileSync(file, 'utf8')).toBe(canonical(batch));
});

test('round 4 finding 3: a batch repeating an earlier revision after a newer head fails heads', () => {
  const file = join(dir(), 'decisions.json');
  const res = record(file, [d('alpha'), settledBy('alpha', 'thr#m1'), d('alpha')]);
  expect([res.code, state(res, 'heads'), res.json.written, existsSync(file)]).toEqual([2, 'fail', false, false]);
  expect(record(file, [d('alpha'), d('alpha')]).code).toBe(2);
  expect(existsSync(file)).toBe(false);
});

test('a held resume keeps every readable id pending as unresolved', () => {
  const previous = [d('alpha')];
  const { file, prev } = snapshots(previous, []);
  writeFileSync(file, 'not json', { mode: 0o600 });
  const res = resume(file, prev);
  expect([res.code, state(res, 'file-structure'), res.json.changed, res.json.removed, res.json.pending])
    .toEqual([2, 'unknown', [], [], unresolvedAll(previous, [])]);
});

test('text output ends with a summary line', () => {
  const root = dir();
  const file = join(root, 'decisions.json');
  const r = cli(['record', '--file', file, '--input', '-'], JSON.stringify({ decisions: [d('rebase-first')] }));
  expect(r.code).toBe(0);
  expect(r.out.trim().split('\n').at(-1)).toBe('written true added rebase-first grantsAuthority false');
  const s = cli(['resume', '--file', file, '--previous', join(root, 'none.json')]);
  expect(s.out).toContain('changed rebase-first - -> open');
  expect(s.out).toContain('pending rebase-first open');
});

test('--help names the only files it writes and documents the contract', () => {
  const r = cli(['--help']);
  expect(r.code).toBe(0);
  for (const word of ['record --file PATH --input FILE|-', 'resume --file PATH --previous FILE', '--json', '.json', 'settled',
    'proposed', 'open', 'supersedes', 'quote', ...TERMS, 'Only writes: the --file JSON file', 'PATH.lock', 'owner-only 0600',
    'symlink', '60 s', 't3-thread://', '500 decisions', '1024 characters', '1 MiB', 'Freshness', 'never grants authority']) {
    expect([word, r.out.includes(word)]).toEqual([word, true]);
  }
});
