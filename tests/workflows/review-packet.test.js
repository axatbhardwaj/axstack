import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';

const repo = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/packet-`);
const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: `${repo}/.gitconfig`, GIT_CONFIG_NOSYSTEM: '1' };
const cli = `${import.meta.dir}/../../bin/axstack.js`;
const moved = 'new name\twith\nlines';
let root, base, head;
function git(...args) {
  const r = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  return r.stdout.toString().trim();
}
function commit(...parents) {
  return git('commit-tree', 'HEAD^{tree}', '-m', 'fixture', ...parents.flatMap(p => ['-p', p]));
}
beforeAll(() => {
  git('init', '-q');
  writeFileSync(`${repo}/old`, 'moved');
  writeFileSync(`${repo}/gone`, 'deleted');
  writeFileSync(`${repo}/b.js`, 'prior._existing();\n');
  git('add', '.');
  git('commit', '-qm', 'root');
  root = git('rev-parse', 'HEAD');
  renameSync(`${repo}/old`, `${repo}/${moved}`);
  rmSync(`${repo}/gone`);
  const common = 'const rx = /a+b/i;\na();\nb();\nc();\nd();\ne();\nf();\n';
  writeFileSync(`${repo}/a.js`, common + 'ledger._conn();\n' + '\n'.repeat(393));
  writeFileSync(`${repo}/b.js`, 'prior._existing();\n' + common + 'this._own();\n');
  git('add', '.');
  git('commit', '-qm', 'head');
  head = git('rev-parse', 'HEAD');
  base = commit(root);
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

function review(b = base, h = head, receipt = undefined, code = 0) {
  const args = ['pr', 'review', '--repo', repo, '--base', b, '--head', h, '--json'];
  if (receipt) {
    writeFileSync(`${repo}/receipt`, JSON.stringify(receipt));
    args.push('--receipt', `${repo}/receipt`);
  }
  const r = Bun.spawnSync([process.execPath, '--no-env-file', cli, ...args], { env });
  expect(r.exitCode, r.stderr.toString() || r.stdout.toString()).toBe(code);
  return JSON.parse(r.stdout.toString());
}

test('packet binds full resolved commits and both rename sides including whitespace and deletions', () => {
  const p = review(base.slice(0, 10), 'HEAD');
  const scope = { version: 1, base, mergeBase: root, head, paths: ['a.js', 'b.js', 'gone', moved, 'old'] };
  expect(p).toMatchObject(scope);
  expect(p.digest).toBe(new Bun.CryptoHasher('sha256').update(JSON.stringify(scope)).digest('hex'));
  expect(review(root).digest).not.toBe(p.digest);
  expect(Object.keys(p.rubric)).toEqual(['security', 'correctness', 'integration', 'requirements', 'solid', 'simplicity']);
  expect(p.rubric.correctness).toMatch(/NaN.*case.*equal.*non-2xx.*backward.*restart/i);
  expect(p.signals.map(s => s.kind)).toEqual(expect.arrayContaining([
    'large-file', 'private-reach', 'duplicate-block', 'duplicate-regex',
  ]));
  expect(p.signals.filter(s => s.kind === 'private-reach')).toHaveLength(1);
  expect(new Set(p.signals.map(s => s.id)).size).toBe(p.signals.length);
  expect(review().signals).toEqual(p.signals);
  const statuses = packet => Object.values(packet.terms).map(t => t.status);
  expect(statuses(p)).toEqual(statuses(review(head)));
});

test('both criss-cross and unrelated histories hold without a digest', () => {
  for (const [b, h] of [[commit(base, head), commit(head, base)], [commit(), head]]) {
    const p = review(b, h, undefined, 2);
    expect(p.terms.ancestry.status).toBe('unknown');
    expect(p.digest).toBeUndefined();
  }
});

test('receipt needs the current digest, reviewer identity and complete evidence', () => {
  const p = review();
  const receipt = {
    digest: p.digest, round: 1, lab: 'google', run: 'run-1',
    angles: Object.fromEntries(Object.keys(p.rubric).map(id => [id, 'checked defaults'])),
    signals: Object.fromEntries(p.signals.map(({ id }) => [id, { disposition: 'retain', evidence: 'a.js:8' }])),
    paths: Object.fromEntries(p.paths.map(path => [path, 'checked callers'])),
  };
  for (const mutate of [
    r => { delete r.angles.solid; }, r => { delete r.signals[p.signals[0].id]; },
    r => { r.signals[p.signals[0].id].evidence = ' '; }, r => { delete r.paths.gone; },
    r => { r.digest = review(root).digest; }, r => { r.round = 0; },
    r => { r.run = ''; }, r => { r.lab = null; },
  ]) {
    const copy = structuredClone(receipt);
    mutate(copy);
    expect(review(base, head, copy, 2).terms.receipt.status).toBe('fail');
  }
  expect(review(base, head, receipt).terms.receipt.status).toBe('pass');
});

test('without --requirements the exact output and exit codes ignore comparison fields', () => {
  const p = review();
  const { terms, ...packet } = p;
  const script = `${import.meta.dir}/../../skills/axstack/scripts/review-packet.js`;
  const file = `${repo}/plain-receipt.json`;
  const errors = ['digest mismatch', 'invalid round', 'invalid lab', 'invalid run',
    'angles must be an object', 'paths must be an object', 'signals must be an object'];
  const failed = { status: 'fail', evidence: { errors, digest: p.digest } };
  writeFileSync(file, JSON.stringify({ verdict: 'APPROVE', results: {}, unrequested: [], proof: null }));
  for (const [extra, code, receipt] of [
    [[], 0, { status: 'n/a', evidence: { reason: 'no --receipt supplied' } }],
    [['--receipt', file], 2, failed],
  ]) {
    const r = Bun.spawnSync([process.execPath, script, '--repo', repo, '--base', base, '--head', head, ...extra]);
    expect(r.exitCode).toBe(code);
    expect(r.stdout.toString()).toBe(JSON.stringify({ ...packet, terms: { ancestry: terms.ancestry, receipt } }, null, 2) + '\n');
  }
  expect(Object.keys(packet)).toEqual([
    'version', 'base', 'mergeBase', 'head', 'paths', 'digest', 'requestLine', 'replyLine', 'rubric', 'signals',
  ]);
  expect(packet.requestLine).toBe(`Axstack-Review: base=${base} head=${head} digest=${p.digest}`);
  expect(packet.replyLine).toBe(`Axstack-Review: <APPROVE|REQUEST_CHANGES|INCOMPLETE> lane=<fast|normal|sensitive> base=${base} head=${head} digest=${p.digest}`);
});

test('running the script directly holds an incomplete receipt', () => {
  const file = `${repo}/empty-receipt.json`;
  writeFileSync(file, '{}');
  const script = `${import.meta.dir}/../../skills/axstack/scripts/review-packet.js`;
  const r = Bun.spawnSync([process.execPath, script, '--repo', repo, '--base', base, '--head', head, '--receipt', file, '--json']);
  expect(r.exitCode).toBe(2);
  expect(JSON.parse(r.stdout.toString()).terms.receipt.status).toBe('fail');
});

function revision(parent, contents) {
  git('read-tree', parent);
  for (const [path, content] of Object.entries(contents)) {
    if (content === null) git('update-index', '--force-remove', path);
    else {
      writeFileSync(`${repo}/${path}`, content);
      git('add', path);
    }
  }
  return git('commit-tree', git('write-tree'), '-p', parent, '-m', 'fixture');
}

test('signals ignore strings and comments including blocks opened before a hunk', () => {
  const prior = revision(head, { 'one.js': '/* note\n*/\n' });
  const samples = [
    '/* note', 'x._block /fake/', '*/', '// a._line /fake/', 'const s = "b._quoted /fake/";',
    "const t = 'c._quoted /fake/';", 'const u = `d._template /fake/`;', 'real._call(); // x._skip',
  ].join('\n');
  const next = revision(prior, { 'one.js': samples, 'two.js': 'const r = /fake/;' });
  const signals = review(prior, next).signals;
  expect(signals.filter(s => s.kind === 'duplicate-regex')).toEqual([]);
  expect(signals.map(s => s.access)).toEqual(['real._call']);
});

test('each removed line excuses one moved copy and only its reach-in', () => {
  const code = 'x._moved();\nconst r = /x/;\na();\nb();\nc();\nd();\n';
  const prior = revision(head, { 'old.js': code, 'util.js': 'if (x) {\n  y();\n}\n' });
  const shifted = code.replace(/^./gm, '  $&');
  expect(review(prior, revision(prior, { 'old.js': null, 'left.js': shifted })).signals).toEqual([]);
  const copied = review(prior, revision(prior, { 'old.js': null, 'left.js': shifted, 'right.js': shifted })).signals;
  expect(copied.map(s => [s.kind, s.path]).sort()).toEqual([
    ['duplicate-block', 'right.js'], ['duplicate-regex', 'right.js'], ['private-reach', 'right.js'],
  ]);
  const block = 'if (a) {\n  b();\n}\nif (c) {\n  d();\n}\ne();\n';
  const braces = review(prior, revision(prior, { 'util.js': 'if (x) {\n  y();\n', 'p.js': block, 'q.js': block }));
  expect(braces.signals.filter(s => s.kind === 'duplicate-block').length).toBeGreaterThan(0);
});

test('large files signal on creation, crossing 400 or growth above 100 lines', () => {
  const size = n => 'line\n'.repeat(n);
  const prior = revision(head, { small: size(400), big: size(401), bigger: size(401) });
  const next = revision(prior, { small: size(401), big: size(501), bigger: size(502), fresh: size(401) });
  expect(review(prior, next).signals.filter(s => s.kind === 'large-file').map(s => s.path))
    .toEqual(['bigger', 'fresh', 'small']);
});
