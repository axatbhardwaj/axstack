import { expect, test } from 'bun:test';
import { chmodSync, copyFileSync, existsSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';
import { makeTempDir } from '../temp-dir.js';

const repo = `${import.meta.dir}/../..`;
const script = `${repo}/skills/axstack/scripts/decision-record.js`;
const RECORD_TERMS = ['file-safety', 'file-structure', 'settled-source', 'heads', 'settlement'];
const RESUME_TERMS = ['file-safety', 'file-structure', 'settled-source', 'heads', 'settlement'];

const dir = () => makeTempDir(join(process.env.TMPDIR ?? '/tmp', 'axstack-decision-record-'));
function cli(args, stdin = '') {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', script, ...args],
    { cwd: repo, stdin: Buffer.from(stdin), stdout: 'pipe', stderr: 'pipe' });
  const out = r.stdout.toString();
  let json = null;
  try { json = JSON.parse(out); } catch { json = null; }
  return { code: r.exitCode, out, err: r.stderr.toString(), json };
}
const record = (file, decisions) => cli(['record', '--file', file, '--input', '-', '--json'], JSON.stringify({ decisions }));
const resume = (file, previous) => cli(['resume', '--file', file, '--previous', previous, '--json']);
const state = (res, name) => res.json?.terms?.find((t) => t.term === name)?.state;
const stored = (file) => {
  const text = readFileSync(file, 'utf8');
  const body = text.slice(text.indexOf('## Decisions')).match(/```json\n([\s\S]*?)\n```/)[1];
  return JSON.parse(body);
};

const d = (id, fields = {}) => ({ id, state: 'open', summary: `Decide ${id}`, source: '', scope: 'example/widgets run',
  revision: '1', ...fields });
const settledBy = (id, source, extra = {}) => d(id, { state: 'settled', source, revision: '2', supersedes: '1', ...extra });

// ---- record ----
test('record creates a private run file with one Decisions block and no authority', () => {
  const file = join(dir(), 'progress.md');
  const res = record(file, [d('rebase-first'), d('fixture-size', { state: 'proposed' })]);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'decision-record', mode: 'record', grantsAuthority: false,
    written: true, added: ['rebase-first', 'fixture-size'] });
  expect(res.json.terms.map((t) => t.term)).toEqual(RECORD_TERMS);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  const text = readFileSync(file, 'utf8');
  expect(text.match(/^## Decisions$/gm)).toHaveLength(1);
  const block = stored(file);
  expect(block).toMatchObject({ schemaVersion: 1, grantsAuthority: false });
  expect(block.decisions.map((r) => [r.id, r.state, r.grantsAuthority])).toEqual([['rebase-first', 'open', false],
    ['fixture-size', 'proposed', false]]);
});

test('record never touches other sections or prose in the Decisions section', () => {
  const file = join(dir(), 'progress.md');
  const before = ['# Run notes', '', '## Wait', '', '```json', '{"schemaVersion":2}', '```', '', '## Decisions', '',
    'Prose the owner wrote.', '', '```json', '{"schemaVersion":1,"grantsAuthority":false,"decisions":[]}', '```', '',
    'More prose.', '', '### Detail', 'kept', '', '## Notes', '- keep me', ''].join('\n');
  writeFileSync(file, before, { mode: 0o600 });
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const after = readFileSync(file, 'utf8');
  const [head, tail] = before.split('```json\n{"schemaVersion":1,"grantsAuthority":false,"decisions":[]}\n```');
  expect(after.startsWith(head)).toBe(true);
  expect(after.endsWith(tail)).toBe(true);
  expect(stored(file).decisions.map((r) => r.id)).toEqual(['rebase-first']);
});

test('record appends a Decisions section to a file that lacks one', () => {
  const file = join(dir(), 'progress.md');
  writeFileSync(file, '# Run notes\n\n## Wait\n\nprose\n', { mode: 0o600 });
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const text = readFileSync(file, 'utf8');
  expect(text.startsWith('# Run notes\n\n## Wait\n\nprose\n')).toBe(true);
  expect(stored(file).decisions).toHaveLength(1);
});

test('recording the same decision twice is idempotent', () => {
  const file = join(dir(), 'progress.md');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const again = record(file, [d('rebase-first')]);
  expect([again.code, again.json.added]).toEqual([0, []]);
  expect(stored(file).decisions).toHaveLength(1);
});

test('settled needs a non-blank source; nothing is written', () => {
  const file = join(dir(), 'progress.md');
  const res = record(file, [d('rebase-first', { state: 'settled', source: ' ' })]);
  expect([res.code, state(res, 'settled-source'), res.json.written, res.json.grantsAuthority]).toEqual([2, 'fail', false, false]);
  expect(existsSync(file)).toBe(false);
});

test('conflicting heads exit 2 and leave the file unchanged', () => {
  const file = join(dir(), 'progress.md');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const before = readFileSync(file, 'utf8');
  for (const conflict of [d('rebase-first', { revision: '2', summary: 'Other words' }),
    d('rebase-first', { summary: 'Same revision, other words' }),
    d('rebase-first', { revision: '3', supersedes: '9' })]) {
    const res = record(file, [conflict]);
    expect([res.code, state(res, 'heads'), res.json.written]).toEqual([2, 'fail', false]);
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
  const fork = record(file, [d('rebase-first', { revision: '2', supersedes: '1' }), d('rebase-first', { revision: '3', supersedes: '1', summary: 'x' })]);
  expect([fork.code, state(fork, 'heads')]).toEqual([2, 'fail']);
});

test('a supersedes chain moves the head', () => {
  const file = join(dir(), 'progress.md');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const res = record(file, [settledBy('rebase-first', 't3-thread://env-1/thr-0#m3')]);
  expect(res.code).toBe(0);
  expect(stored(file).decisions.map((r) => [r.revision, r.state])).toEqual([['1', 'open'], ['2', 'settled']]);
});

test('a terse reply cannot settle two open items; they stay open', () => {
  const file = join(dir(), 'progress.md');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  const before = readFileSync(file, 'utf8');
  const go = 't3-thread://env-1/thr-0#go';
  for (const pair of [[settledBy('rebase-first', go), settledBy('fixture-size', go)],
    [settledBy('rebase-first', go, { quote: 'go' }), settledBy('fixture-size', go, { quote: 'go' })],
    [settledBy('rebase-first', go, { quote: 'rebase first' }), settledBy('fixture-size', go)]]) {
    const res = record(file, pair);
    expect([res.code, state(res, 'settlement'), res.json.written]).toEqual([2, 'unknown', false]);
    expect(readFileSync(file, 'utf8')).toBe(before);
  }
  const quoted = record(file, [settledBy('rebase-first', go, { quote: 'rebase first' }),
    settledBy('fixture-size', go, { quote: 'use the small fixtures' })]);
  expect(quoted.code).toBe(0);
});

test('one settlement from a source needs no quote', () => {
  const file = join(dir(), 'progress.md');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  expect(record(file, [settledBy('rebase-first', 't3-thread://env-1/thr-0#m1')]).code).toBe(0);
});

test('record refuses a symlink, a group-writable file and a group-writable parent', () => {
  const root = dir();
  const real = join(root, 'real.md');
  writeFileSync(real, '', { mode: 0o600 });
  const link = join(root, 'link.md');
  symlinkSync(real, link);
  const viaLink = record(link, [d('rebase-first')]);
  expect([viaLink.code, state(viaLink, 'file-safety')]).toEqual([2, 'fail']);
  expect(readFileSync(real, 'utf8')).toBe('');
  const shared = join(root, 'shared.md');
  writeFileSync(shared, '', { mode: 0o600 });
  chmodSync(shared, 0o620);
  expect(state(record(shared, [d('rebase-first')]), 'file-safety')).toBe('fail');
  const open = join(root, 'open');
  Bun.spawnSync(['mkdir', '-m', '0777', open]);
  chmodSync(open, 0o777);
  const inOpen = record(join(open, 'progress.md'), [d('rebase-first')]);
  expect([inOpen.code, state(inOpen, 'file-safety')]).toEqual([2, 'fail']);
  expect(existsSync(join(open, 'progress.md'))).toBe(false);
});

test('an ambiguous Decisions section is unknown and nothing is written', () => {
  const file = join(dir(), 'progress.md');
  const twice = '## Decisions\n\n```json\n{"schemaVersion":1,"decisions":[]}\n```\n\n## Decisions\n';
  for (const text of [twice, '## Decisions\n\n```json\nnot json\n```\n', '## Decisions\n\n```json\n{}\n```\n```json\n{}\n```\n',
    '## Decisions\n\n```json\n{"schemaVersion":1,"decisions":[]}\n']) {
    writeFileSync(file, text, { mode: 0o600 });
    const res = record(file, [d('rebase-first')]);
    expect([res.code, state(res, 'file-structure')]).toEqual([2, 'unknown']);
    expect(readFileSync(file, 'utf8')).toBe(text);
  }
});

test('record leaves no temporary files behind', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  record(file, [d('rebase-first')]);
  record(file, [d('rebase-first', { revision: '2' })]);
  expect(readdirSync(root)).toEqual(['progress.md']);
});

test('invalid input exits 1 and writes nothing', () => {
  const file = join(dir(), 'progress.md');
  for (const bad of ['not json', '{}', JSON.stringify({ decisions: [] }), JSON.stringify({ decisions: [d('a', { state: 'done' })] }),
    JSON.stringify({ decisions: [d('a', { summary: ' ' })] }), JSON.stringify({ decisions: [d('a', { extra: 1 })] }),
    JSON.stringify({ decisions: [d('a', { grantsAuthority: true })] }), JSON.stringify({ decisions: [d('bad id!')] }),
    JSON.stringify({ decisions: [d('a', { revision: 2 })] })]) {
    expect(cli(['record', '--file', file, '--input', '-'], bad).code).toBe(1);
  }
  expect(existsSync(file)).toBe(false);
  expect(cli(['record', '--input', '-'], '{}').code).toBe(1);
  expect(cli(['resume', '--file', file]).code).toBe(1);
  expect(cli(['settle', '--file', file]).code).toBe(1);
});

// ---- resume ----
test('resume prints only changed ids and one pending list', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  expect(record(file, [d('rebase-first'), d('fixture-size', { state: 'proposed' }), d('lint-rule')]).code).toBe(0);
  const previous = join(root, 'previous.md');
  copyFileSync(file, previous);
  chmodSync(previous, 0o600);
  expect(record(file, [settledBy('rebase-first', 't3-thread://env-1/thr-0#m4'), d('docs-split')]).code).toBe(0);
  const res = resume(file, previous);
  expect(res.code).toBe(0);
  expect(res.json).toMatchObject({ schemaVersion: 1, tool: 'decision-record', mode: 'resume', grantsAuthority: false });
  expect(res.json.terms.map((t) => t.term)).toEqual(RESUME_TERMS);
  expect(res.json.changed.map((c) => [c.id, c.previousState, c.state])).toEqual([['rebase-first', 'open', 'settled'],
    ['docs-split', null, 'open']]);
  expect(res.json.pending.map((p) => [p.id, p.state])).toEqual([['fixture-size', 'proposed'], ['lint-rule', 'open'],
    ['docs-split', 'open']]);
  expect(res.json.removed).toEqual([]);
});

test('resume with no previous snapshot reports every head as changed', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const res = resume(file, join(root, 'absent.md'));
  expect(res.code).toBe(0);
  expect(res.json.changed.map((c) => c.id)).toEqual(['rebase-first']);
});

test('false success: a proposal settled without a source fails on resume', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  expect(record(file, [d('fixture-size', { state: 'proposed' })]).code).toBe(0);
  const previous = join(root, 'previous.md');
  copyFileSync(file, previous);
  const text = readFileSync(file, 'utf8').replace('"proposed"', '"settled"');
  writeFileSync(file, text, { mode: 0o600 });
  const res = resume(file, previous);
  expect([res.code, state(res, 'settled-source'), res.json.grantsAuthority]).toEqual([2, 'fail', false]);
});

test('resume: two pending items settled from one source without quotes stay unknown', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  const previous = join(root, 'previous.md');
  copyFileSync(file, previous);
  const block = stored(file);
  block.decisions.push(settledBy('rebase-first', 'src#go'), settledBy('fixture-size', 'src#go'));
  const text = readFileSync(file, 'utf8').replace(/```json\n[\s\S]*?\n```/, `\`\`\`json\n${JSON.stringify(block)}\n\`\`\``);
  writeFileSync(file, text, { mode: 0o600 });
  const res = resume(file, previous);
  expect([res.code, state(res, 'settlement')]).toEqual([2, 'unknown']);
});

test('resume of a missing run file is unknown', () => {
  const root = dir();
  const res = resume(join(root, 'absent.md'), join(root, 'absent-too.md'));
  expect([res.code, state(res, 'file-safety')]).toEqual([2, 'unknown']);
});

test('text output ends with a summary line', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  const r = cli(['record', '--file', file, '--input', '-'], JSON.stringify({ decisions: [d('rebase-first')] }));
  expect(r.code).toBe(0);
  expect(r.out.trim().split('\n').at(-1)).toBe('written true added rebase-first grantsAuthority false');
  const s = cli(['resume', '--file', file, '--previous', join(root, 'none.md')]);
  expect(s.out).toContain('changed rebase-first - -> open');
  expect(s.out).toContain('pending rebase-first open');
});

test('--help names the only file it writes and documents the contract', () => {
  const r = cli(['--help']);
  expect(r.code).toBe(0);
  for (const word of ['record --file PATH --input FILE|-', 'resume --file PATH --previous FILE', '--json', 'settled', 'proposed',
    'open', 'supersedes', 'quote', ...RECORD_TERMS, 'Only write: the --file run file', '0600', 'symlink', 'Freshness',
    'never grants authority', '500 decisions', '1024 characters', '1 MiB']) {
    expect(r.out).toContain(word);
  }
});

// ---- Security review round 1 ----
// Replaces the visible Decisions block with exactly these records (a hand edit or a foreign writer).
const writeBlock = (file, decisions) => {
  const block = JSON.stringify({ schemaVersion: 1, grantsAuthority: false, decisions });
  writeFileSync(file, `## Decisions\n\n\`\`\`json\n${block}\n\`\`\`\n`, { mode: 0o600 });
};
const snapshot = (from, to) => { copyFileSync(from, to); chmodSync(to, 0o600); return to; };
const stored2 = (r) => ({ ...r, source: r.source ?? '', grantsAuthority: false });

test('finding 4: one terse source cannot settle two items across separate writes', () => {
  const file = join(dir(), 'progress.md');
  expect(record(file, [d('rebase-first'), d('fixture-size')]).code).toBe(0);
  const go = 't3-thread://env-1/thr-0#go';
  expect(record(file, [settledBy('rebase-first', go)]).code).toBe(0);
  const before = readFileSync(file, 'utf8');
  const second = record(file, [settledBy('fixture-size', go)]);
  expect([second.code, state(second, 'settlement'), second.json.written]).toEqual([2, 'unknown', false]);
  expect(readFileSync(file, 'utf8')).toBe(before);
});

test('finding 4: resume applies the settlement rule to the whole history', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  const open = [d('rebase-first'), d('fixture-size')].map(stored2);
  const first = stored2(settledBy('rebase-first', 'src#go'));
  const both = [...open, first, stored2(settledBy('fixture-size', 'src#go'))];
  writeBlock(file, [...open, first]);
  const middle = snapshot(file, join(root, 'middle.md'));
  writeBlock(file, both);
  const viaMiddle = resume(file, middle);
  expect([viaMiddle.code, state(viaMiddle, 'settlement')]).toEqual([2, 'unknown']);
  const fresh = resume(file, join(root, 'absent.md'));
  expect([fresh.code, state(fresh, 'settlement')]).toEqual([2, 'unknown']);
});

test('finding 7: resume checks the previous snapshot for conflicting heads', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  writeBlock(file, [d('rebase-first'), d('rebase-first', { revision: '2', summary: 'Other words' })].map(stored2));
  const previous = snapshot(file, join(root, 'previous.md'));
  writeBlock(file, [stored2(d('rebase-first', { revision: '2', summary: 'Other words' }))]);
  const res = resume(file, previous);
  expect([res.code, state(res, 'heads')]).toEqual([2, 'fail']);
});

test('finding 7: resume refuses history replaced in place or removed', () => {
  const root = dir();
  const file = join(root, 'progress.md');
  writeBlock(file, [d('rebase-first'), d('fixture-size')].map(stored2));
  const previous = snapshot(file, join(root, 'previous.md'));
  writeBlock(file, [stored2(d('rebase-first', { state: 'settled', source: 'src#m1' })), stored2(d('fixture-size'))]);
  const inPlace = resume(file, previous);
  expect([inPlace.code, state(inPlace, 'heads')]).toEqual([2, 'fail']);
  writeBlock(file, [stored2(d('rebase-first'))]);
  const removed = resume(file, previous);
  expect([removed.code, state(removed, 'heads')]).toEqual([2, 'fail']);
});

test('finding 8: record writes only a visible block, never into an HTML comment', async () => {
  const { parseMarkdown } = await import('../../skills/axstack/scripts/wait-record.js');
  const file = join(dir(), 'progress.md');
  const hidden = '```json\n{"schemaVersion":1,"grantsAuthority":false,"decisions":[]}\n```';
  writeFileSync(file, `## Decisions\n\n<!--\n${hidden}\n-->\n`, { mode: 0o600 });
  expect(record(file, [d('rebase-first')]).code).toBe(0);
  const visible = parseMarkdown(readFileSync(file, 'utf8')).fences.filter((f) => f.body !== null)
    .map((f) => JSON.parse(f.body).decisions.map((r) => r.id));
  expect(visible).toEqual([['rebase-first']]);
  expect(readFileSync(file, 'utf8')).toContain(`<!--\n${hidden}\n-->`);
  const res = resume(file, join(dir(), 'absent.md'));
  expect(res.json.changed.map((c) => c.id)).toEqual(['rebase-first']);
});

test('finding 8: an unterminated comment or fence after the heading refuses to write', () => {
  const file = join(dir(), 'progress.md');
  for (const text of ['## Decisions\n\n<!--\n```json\n{"schemaVersion":1,"decisions":[]}\n```\n',
    '## Decisions\n\n````json\n{"schemaVersion":1,"decisions":[]}\n```\n']) {
    writeFileSync(file, text, { mode: 0o600 });
    const res = record(file, [d('rebase-first')]);
    expect([res.code, res.json.written]).toEqual([2, false]);
    expect(readFileSync(file, 'utf8')).toBe(text);
  }
});

test('finding 9: a write that would exceed the 1 MiB read limit is refused', () => {
  const file = join(dir(), 'progress.md');
  const prose = `# Run notes\n\n${'x'.repeat(1024 * 1024 - 200)}\n`;
  writeFileSync(file, prose, { mode: 0o600 });
  const res = record(file, [d('rebase-first'), d('fixture-size'), d('lint-rule')]);
  expect([res.code, state(res, 'file-structure'), res.json.written]).toEqual([2, 'fail', false]);
  expect(readFileSync(file, 'utf8')).toBe(prose);
});

test('finding 10: an unsupported settlement already in the file blocks the next write', () => {
  const file = join(dir(), 'progress.md');
  writeBlock(file, [stored2(d('rebase-first', { state: 'settled', source: '' }))]);
  const before = readFileSync(file, 'utf8');
  const res = record(file, [d('fixture-size')]);
  expect([res.code, state(res, 'settled-source'), res.json.written]).toEqual([2, 'fail', false]);
  expect(readFileSync(file, 'utf8')).toBe(before);
});
