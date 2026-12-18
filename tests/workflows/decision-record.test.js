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
    expect(res.json.pending.map((p) => [p.id, p.state])).toEqual([['rebase-first', 'open'], ['fixture-size', 'open']]);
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
