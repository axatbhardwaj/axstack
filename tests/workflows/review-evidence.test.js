import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { audited } from './scope-audit-fixture.js';

const dir = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/review-proof-`);
const repo = `${dir}/repo`;
const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;
const env = { ...gitEnv(), GIT_CONFIG_GLOBAL: `${dir}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1' };
const put = (path, text) => writeFileSync(`${repo}/${path}`, text);
let base, prior, head, digest;
function git(...args) {
  const r = Bun.spawnSync(gitArgv('-C', repo, '-c', 'user.name=Tester', '-c', 'user.email=test@example.test', ...args), { env });
  expect(r.exitCode, r.stderr.toString()).toBe(0);
  return r.stdout.toString().trim();
}
function commit(message) {
  git('add', '-A');
  git('commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}
function cli(script, ...args) {
  const r = Bun.spawnSync([process.execPath, '--no-env-file', `${scripts}/${script}.js`, ...args, '--repo', repo, '--json'],
    { env, cwd: dir });
  expect([0, 2], r.stderr.toString()).toContain(r.exitCode);
  return { ...JSON.parse(r.stdout.toString()), code: r.exitCode };
}
const packet = (from, to) => cli('review-packet', '--base', from, '--head', to);
beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q');
  put('old.js', 'export const a = 1;\n');
  put('gone.js', 'deleted');
  put('gone.test.js', 'deleted test');
  put('same.test.js', 'import { test, expect } from "bun:test";\ntest("ok", () => expect(true).toBe(true));\n');
  base = commit('test: baseline');
  renameSync(`${repo}/old.js`, `${repo}/new.js`);
  commit('refactor: rename');
  rmSync(`${repo}/gone.js`);
  commit('refactor: remove obsolete file');
  rmSync(`${repo}/gone.test.js`);
  prior = commit('test: drop obsolete test');
  put('main.js', 'export const main = 1;\n');
  head = commit('feat: add entrypoint');
  digest = packet(base, head).digest;
  put('gone.test.js', 'untracked');
  put('same.test.js', '');
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function facts(pr, evidence, to = head, from = base) {
  const args = ['facts', '--base', from, '--head', to, '--effect', 'below-staging'];
  for (const [flag, data] of [['--pr-file', pr], ['--evidence', evidence]]) {
    if (data === undefined) continue;
    const file = `${dir}/${flag}.json`;
    writeFileSync(file, JSON.stringify(data));
    args.push(flag, file);
  }
  return cli('pr-gate', ...args);
}
const marker = (fields = {}) => {
  const attrs = { r: 1, sha: head, lab: 'google', base, scope: 'full', digest, ...fields };
  return `<!-- axstack-review ${Object.entries(attrs).map(([k, v]) => k + '=' + v).join(' ')} -->`;
};
const url = 'https://github.com/example/repo/pull/7';
const snapshot = () => ({
  createdAt: '2026-12-01T00:00:00Z',
  url,
  baseRefOid: base, baseTipOid: base, headRefOid: head, comments: [marker()], authorLabs: ['openai'],
  ciRuns: [{ workflow: 'ci', event: 'pull_request', id: 1, attempt: 1, headSha: head, testedBaseSha: base }],
  ciRunsTruncated: false,
  checks: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }], unresolvedThreads: 0,
});
const full = changes => facts({ ...snapshot(), ...changes }).terms['full-review'];

test('full review accepts uppercase scope and digest', () => {
  expect(full({ comments: [marker({ scope: 'FULL', digest: digest.toUpperCase() })] }).status).toBe('pass');
});

test('retargeting a child preserves review only for the same head and verified patch', () => {
  const tree = prior + '^{tree}';
  const merged = git('commit-tree', tree, '-m', 'merge parent', '-p', base, '-p', prior);
  const squash = git('commit-tree', tree, '-m', 'squash parent', '-p', base);
  const amended = git('commit-tree', head + '^{tree}', '-m', 'amend child', '-p', prior);
  const reviewed = { base: prior, digest: packet(prior, head).digest };
  function retarget(from, to = head, fields = {}) {
    const pr = { ...snapshot(), baseRefOid: from, headRefOid: to, comments: [marker({ ...reviewed, ...fields })] };
    return facts(pr, undefined, to, from).terms['full-review'];
  }
  expect(retarget(squash)).toMatchObject({ status: 'fail', evidence: { markers: [{ reasons: ['base', 'digest'] }] } });
  expect(retarget(merged, amended).status).toBe('fail');
  for (const fields of [
    { digest: packet(merged, head).digest }, { base: prior.slice(0, 8) }, { base: 'f'.repeat(head.length) },
    { base: git('rev-parse', tree) },
  ]) expect(retarget(merged, head, fields).status).toBe('fail');
  expect(retarget(merged)).toMatchObject({
    status: 'pass', evidence: { markers: [{ patchEquivalent: true, reasons: [] }] },
  });
});

test('an earlier base qualifies only when the new base contains it', () => {
  const tree = sha => sha + '^{tree}';
  let n = 0;
  const commit = (from, ...parents) => git('commit-tree', tree(from), '-m', `graph ${n++}`,
    ...parents.flatMap(p => ['-p', p]));
  const review = (oldBase, sha, newBase) => {
    const comment = marker({ sha, base: oldBase, digest: packet(oldBase, sha).digest });
    const pr = { ...snapshot(), headRefOid: sha, baseRefOid: newBase, comments: [comment] };
    return facts(pr, undefined, sha, newBase).terms['full-review'].status;
  };
  // Distinct but tree-identical merge-bases on an ancestor chain keep the review.
  const prior2 = commit(prior, prior);
  const child = commit(head, prior2);
  expect(review(prior, child, commit(prior, base, prior2))).toBe('pass');
  // An unmerged sibling, a newer descendant and the head itself never qualify.
  const sibling = commit(base, base), main = commit(base, base), fork = commit(head, base);
  expect(review(sibling, fork, main)).toBe('fail');
  expect(review(commit(base, base), fork, base)).toBe('fail');
  const empty = commit(base, base);
  expect(review(empty, empty, base)).toBe('fail');
});

test('full review rejects deltas, copied markers, short SHAs and non-independent labs', () => {
  const delta = packet(prior, head);
  for (const comment of [
    marker({ base: prior, digest: delta.digest }), marker({ digest: delta.digest }),
    marker({ sha: prior, digest: packet(base, prior).digest }), marker({ sha: head.slice(0, 8) }),
    marker({ lab: 'OpenAI' }), marker({ scope: 'delta' }), marker({ base: prior }),
    `<!-- axstack-review r=1 sha=${head} lab=google -->`,
  ]) {
    const term = full({ comments: [comment] });
    expect(term.status, comment).toBe('fail');
    expect(term.evidence.markers[0].reasons.length).toBeGreaterThan(0);
  }
  expect(full({ body: '<!-- axstack-author labs=google -->' }).status).toBe('fail');
  expect(full({ baseRefOid: prior }).status).toBe('fail');
});

test('legacy and abbreviated markers still raise the highest round', () => {
  for (const sha of [head, head.slice(0, 7)]) {
    const legacy = `<!-- axstack-review r=2 sha=${sha} lab=google -->`;
    expect(full({ comments: [marker(), legacy] }).status).toBe('fail');
    expect(full({ comments: [legacy], reviews: [{ body: marker({ r: 2 }), state: 'APPROVED' }] }).status).toBe('pass');
  }
});

test('incomplete history, ineligible reviews and ambiguous ancestry hold', () => {
  for (const change of [
    { comments: [] }, { commentsTruncated: true }, { reviewsTruncated: true }, { authorLabs: [] },
    { baseRefOid: undefined }, { baseRefOid: base.slice(0, 7) },
    { comments: [], reviews: [{ body: marker(), state: 'DISMISSED' }] },
  ]) expect(full(change).status).toBe('unknown');
  const sibling = git('commit-tree', 'HEAD^{tree}', '-m', 'sibling', '-p', base);
  const merge = (a, b) => git('commit-tree', 'HEAD^{tree}', '-m', 'merge', '-p', a, '-p', b);
  const from = merge(head, sibling);
  const result = facts({ ...snapshot(), baseRefOid: from }, { entrypoints: [] }, merge(sibling, head), from);
  expect(result.terms['full-review'].status).toBe('unknown');
  const entrypoint = result.terms['entrypoint-evidence'];
  expect(entrypoint).toMatchObject({ status: 'unknown', evidence: { reason: 'no unique merge-base' } });
  expect(entrypoint.evidence.bases.sort()).toEqual([head, sibling].sort());
});

const proof = () => ({
  subsystem: 'orders', paths: ['old.js', 'new.js', 'gone.js', 'main.js'],
  entrypoint: { path: 'main.js', line: 1 }, tests: [{ path: 'same.test.js', start: 1, end: 2 }],
  command: 'bun test same.test.js', result: { head, exitCode: 0 },
});
const entry = changes => facts(undefined, { entrypoints: [{ ...proof(), ...changes }] }).terms['entrypoint-evidence'];

function audit(paths = ['*.js']) {
  const ticket = {
    id: 'orders', revision: 'v1', source: 'spec', outcome: 'Update orders', owner: 'Tester', target: 'orders',
    paths, testPaths: ['gone.test.js'], dependencies: [], exclusions: [], requirementIds: ['orders'],
    acceptanceChecks: ['Check orders'], falseSuccess: 'No change', evidence: ['Test output'],
  };
  const { scopeAudit } = audited({ tickets: [ticket] });
  return { ...scopeAudit, votes: scopeAudit.votes.orders, ticket, digest, url };
}

const complete = scopeAudit => ({ scopeAudit, entrypoints: [proof()], isolation: { groups: [] }, logicalScope: scoped() });

test('scope audit binds one forge PR and the current packet even with a copied body', () => {
  const pr = { ...snapshot(), body: url };
  for (const other of [undefined, [url], url + '?copy', url.replace('/7', '/8')]) {
    const result = facts({ ...pr, url: other }, complete(audit()));
    expect(result.code).toBe(2);
    expect(result.terms['scope-audit'].status).not.toBe('pass');
  }
  for (const partial of [facts(pr), facts(undefined, complete(audit()))]) {
    expect(partial.terms['scope-audit'].status).toBe('unknown');
  }
  for (const change of [{ digest: packet(prior, head).digest }, { url: url + '1' }, { votes: audit().votes.slice(1) },
    { ticket: { ...audit().ticket, acceptanceChecks: ['Also bill customers'] } }]) {
    const result = facts(pr, complete({ ...audit(), ...change }));
    expect(result.code).toBe(2);
    expect(result.terms['scope-audit'].status).not.toBe('pass');
  }
});

test('matching malformed URLs and empty or malformed path coverage still hold', () => {
  const malformed = url + '?copy';
  const empty = { ...audit(), digest: packet(head, head).digest };
  const results = [
    facts({ ...snapshot(), url: malformed }, complete({ ...audit(), url: malformed })),
    facts({ ...snapshot(), baseRefOid: head }, complete(empty), head, head),
    ...[[], ['*.js', null], ['*.js', '../other'], ['*.js', '*.js']].map(paths => facts(snapshot(), complete(audit(paths)))),
  ];
  for (const result of results) expect(result.terms['scope-audit'].status).toBe('unknown');
});

test('missing either rename side or a deletion holds scope even with valid votes', () => {
  const paths = ['old.js', 'new.js', 'main.js', 'gone.js', 'gone.test.js'];
  for (const missing of ['old.js', 'new.js', 'gone.js']) {
    const result = facts(snapshot(), complete(audit(paths.filter(path => path !== missing))));
    expect(result.terms['scope-audit']).toMatchObject({ status: 'fail', evidence: { uncovered: [missing] } });
  }
});

test('scope audit holds a drop despite a copied approval', () => {
  const record = audit();
  for (const vote of record.votes) {
    vote.verdict = 'drop';
    vote.specLine = 'none';
    vote.need = 'none';
  }
  const result = facts(snapshot(), complete({ ...record, approved: true }));
  expect(result.code).toBe(2);
  expect(result.terms['scope-audit']).toMatchObject({ status: 'fail', evidence: { verdict: 'drop' } });
});

test.each(['covered', 'outside scope'])('scope audit escalates one %s ask despite a copied approval', coverage => {
  const record = audit();
  const vote = record.votes[0];
  vote.verdict = 'ask-axat';
  if (coverage === 'outside scope') {
    vote.specLine = 'none';
    vote.need = { kind: 'external', ref: 'records/report.md' };
  }
  const result = facts(snapshot(), complete({ ...record, approved: true }));
  expect(result.terms['scope-audit']).toMatchObject({
    status: 'fail', evidence: { verdict: 'escalate', reason: 'escalate to Council' },
  });
  expect(result.code).toBe(2);
});

test('an otherwise complete snapshot holds without a scope verdict', () => {
  const result = facts(snapshot(), complete());
  expect(result.code).toBe(2);
  expect(result.terms['scope-audit'].status).toBe('unknown');
});

test('a complete snapshot passes using an unchanged test from head despite working tree edits', () => {
  const result = facts(snapshot(), complete(audit()));
  expect(result.terms['entrypoint-evidence'].status).toBe('pass');
  expect(result.terms['full-review'].status).toBe('pass');
  expect(result.code).toBe(0);
});

test('pr facts reads the parallel writer roster from evidence', () => {
  const isolation = groups => facts(undefined, { isolation: { groups } }).terms['author-isolation'];
  const writers = tips => ({ complete: true, writers: tips.map((tip, i) => ({ id: `w${i}`, start: base, tip })) });
  expect(isolation([])).toMatchObject({ status: 'pass', evidence: { reason: 'serial work only' } });
  expect(isolation([writers([prior, head])]).status).toBe('fail');
  expect(isolation([{ ...writers([prior, head]), complete: false }]).status).toBe('fail');
  expect(isolation([writers([prior])]).status).toBe('unknown');
  expect(facts(undefined, {}).terms['author-isolation'].status).toBe('unknown');
  expect(facts(undefined, undefined).terms['author-isolation'].status).toBe('n/a');
});

const scoped = (changes = {}) => ({
  digest, run: 'run-1', status: 'completed', provider: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'medium',
  verdict: 'one', splitPoints: [], reason: 'one deliverable', ...changes,
});

test('pr facts binds the sweeper scope verdict to the current packet', () => {
  const scope = changes => facts(undefined, { logicalScope: scoped(changes) });
  expect(scope().terms['logical-scope'].status).toBe('pass');
  expect(scope({ verdict: 'split', splitPoints: ['new.js'] }).terms['logical-scope'].status).toBe('fail');
  expect(scope({ digest: packet(prior, head).digest }).terms['logical-scope'].status).toBe('fail');
  const unavailable = scope({ status: 'unavailable' });
  expect(unavailable.terms['logical-scope'].status).toBe('unknown');
  expect(unavailable.code).toBe(2);
  expect(facts(undefined, {}).terms['logical-scope'].status).toBe('unknown');
  expect(facts(undefined, undefined).terms['logical-scope'].status).toBe('n/a');
});

test('missing proof holds and reports uncovered deletions and both sides of renames', () => {
  const partial = facts(undefined, {});
  expect(partial.terms['full-review'].status).toBe('unknown');
  expect(partial.terms['entrypoint-evidence'].status).toBe('unknown');
  for (const change of [{ command: ' ' }, { result: null }, { tests: [] }, { entrypoint: null }, { subsystem: '' }]) {
    expect(entry(change).status).toBe('unknown');
  }
  expect(entry({ paths: ['main.js'] })).toMatchObject({
    status: 'unknown', evidence: { uncovered: ['gone.js', 'new.js', 'old.js'] },
  });
});

test('absent files, invalid lines and stale or failing results override missing proof', () => {
  for (const change of [
    { entrypoint: { path: 'old.js', line: 1 } }, { entrypoint: { path: 'main.js', line: 2 } },
    { entrypoint: { path: 'main.js', line: 0 } }, { tests: [{ path: 'gone.test.js', start: 1, end: 1 }] },
    ...[[0, 1], [1, 3], [2, 1], [1, 1.5]].map(([start, end]) => ({ tests: [{ path: 'same.test.js', start, end }] })),
    { result: { head: prior, exitCode: 0 } }, { result: { head, exitCode: '0' } },
  ]) expect(entry({ ...change, command: '' }).status, JSON.stringify(change)).toBe('fail');
});

test('hand wiring misses double wrapping while stock cancel detects it and proves the repair', () => {
  git('restore', 'same.test.js');
  rmSync(`${repo}/gone.test.js`);
  const gateway = `export class PaperTransport {
  send(id) { return id; }
}
export class OrderGateway {
  constructor(transport) { this.transport = transport; }
  cancel(id) { return this.transport.send(id); }
}
`;
  const factory = 'export const stock = () => new OrderGateway(new PaperTransport());';
  put('orders.js', gateway + factory.replace('new PaperTransport()', 'new OrderGateway(new PaperTransport())'));
  const check = expression => `import { test, expect } from 'bun:test';
import { OrderGateway, PaperTransport, stock } from './orders.js';
test('cancel', () => expect(${expression}.cancel(42)).toBe(42));
`;
  put('hand.test.js', check('new OrderGateway(new PaperTransport())'));
  put('stock.test.js', check('stock()'));
  const broken = commit('feat: add stock factory');
  function run(file) {
    return Bun.spawnSync([process.execPath, '--no-env-file', 'test', file], { cwd: repo, env });
  }
  function stockEvidence(to, code) {
    const result = run('stock.test.js');
    expect(result.exitCode, result.stderr.toString()).toBe(code);
    if (code) expect(result.stderr.toString()).toContain('send is not a function');
    const evidence = { entrypoints: [{
      subsystem: 'orders', paths: ['orders.js'], entrypoint: { path: 'orders.js', line: 8 },
      tests: [{ path: 'stock.test.js', start: 3, end: 3 }], command: 'bun --no-env-file test stock.test.js',
      result: { head: to, exitCode: result.exitCode },
    }] };
    return facts(undefined, evidence, to, head).terms['entrypoint-evidence'].status;
  }
  expect(run('hand.test.js').exitCode).toBe(0);
  const failed = stockEvidence(broken, 1);
  put('orders.js', gateway + factory);
  const repaired = stockEvidence(commit('fix: wrap paper transport once'), 0);
  expect([failed, repaired]).toEqual(['fail', 'pass']);
});
