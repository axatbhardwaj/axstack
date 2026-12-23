import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { collect as evaluate, stableScope } from '../../skills/axstack/scripts/forge-collect.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { applyLookalike, LOOKALIKES } from './fixtures/strict-input-lookalikes.js';

const root = `${import.meta.dir}/../..`;
const cli = `${root}/skills/axstack/scripts/forge-collect.js`;
const owned = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/forge-collect-`);
afterAll(() => rmSync(owned, { recursive: true, force: true }));

const TERM_NAMES = ['pagination', 'head-base', 'checks', 'reviews', 'threads', 'merge-queue', 'merge-state'];
const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const BASE_TIP = '02718bbb12316a3338b21598c9919fb1cd53ef5d';
const STALE_HEAD = '8a406e6b8523bf8467dcafee08945c88e198a1de';
const STALE_BASE = '60b32b5bc6e9f263957d06028647fd8b686c164a';
const job = { id: 155453730649, status: 'completed' };
const ciRun = (change = {}) => ({ name: 'ci', event: 'pull_request', id: 50378633557, run_attempt: 3, head_sha: HEAD, ...change });
const runs = (...workflow_runs) => ({ total_count: workflow_runs.length, workflow_runs });
const mergeLine = (head = HEAD, base = BASE_TIP) => `HEAD is now at d48ffa8 Merge ${head} into ${base}`;
const user = { login: 'reviewer-one', __typename: 'User' };
const page = (nodes, hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const run = (name, conclusion = 'SUCCESS', status = 'COMPLETED') => ({
  __typename: 'CheckRun', name, status, conclusion, startedAt: '2026-01-01T00:00:00Z',
});
const status = (context, state) => ({ __typename: 'StatusContext', context, state });
const gql = pullRequest => ({ data: { repository: { pullRequest } } });
const armed = { autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' }, mergeQueueEntry: { state: 'QUEUED', position: 1 } };

function pullRequest(change = {}) {
  const head = change.headRefOid ?? HEAD;
  return {
    number: 7, headRefOid: head, baseRefOid: BASE, baseRefName: 'main', body: 'Synthetic change.',
    state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', reviewDecision: 'APPROVED',
    isMergeQueueEnabled: false, autoMergeRequest: null, mergeQueueEntry: null,
    reviewRequests: page([{ requestedReviewer: { __typename: 'User', login: 'reviewer-two' } }]),
    reviews: page([{ id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z',
      author: user, commit: { oid: head } }]),
    comments: page([{ body: 'note', author: user }]),
    reviewThreads: page([{ isResolved: true }]),
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: page([run('ci')]) } } }] },
    ...change,
  };
}

// Both reads run the same snapshot query, so an unchanged pull request reads back identically.
function responses({ pr = {}, recheck } = {}) {
  const first = pullRequest(pr);
  return { pullRequest: gql(first), recheck: recheck ?? gql(structuredClone(first)) };
}

function parse(result) {
  const stdout = result.stdout.toString();
  const data = stdout.startsWith('{') ? JSON.parse(stdout) : null;
  const state = Object.fromEntries((data?.terms ?? []).map(({ term, state }) => [term, state]));
  return { code: result.exitCode, stdout, stderr: result.stderr.toString(), data, state };
}

function collect(input, ...args) {
  return parse(Bun.spawnSync([process.execPath, '--no-env-file', cli, 'collect', '--input', '-', '--json', ...args], {
    cwd: owned, stdin: Buffer.isBuffer(input) ? input : Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  }));
}

test('a stale CI re-run records its checkout base and the current base tip separately', () => {
  const reads = responses({ pr: { headRefOid: STALE_HEAD, baseRefOid: STALE_BASE, baseRef: { target: { oid: BASE_TIP } } } });
  const actions = {
    runs: runs(ciRun({ head_sha: STALE_HEAD, pull_requests: [{ base: { sha: BASE_TIP } }] })),
    jobs: { 50378633557: { jobs: [job] } },
    logs: { [job.id]: `\uFEFF2026-12-18T20:56:53.1912922Z ${mergeLine(STALE_HEAD, STALE_BASE)}\r\n` },
  };
  const { code, data } = collect({ ...reads, actions });
  expect(code).toBe(0);
  expect({ baseTipOid: data.prFile.baseTipOid, ciRuns: data.prFile.ciRuns }).toEqual({ baseTipOid: BASE_TIP,
    ciRuns: [{ workflow: 'ci', event: 'pull_request', id: 50378633557, attempt: 3, headSha: STALE_HEAD, testedBaseSha: STALE_BASE }] });
});

const withCi = (actions = {}, baseRef = { target: { oid: BASE_TIP } }) => ({
  ...responses({ pr: { baseRef } }),
  actions: { runs: runs(ciRun()), jobs: { 50378633557: { jobs: [job] } }, logs: { [job.id]: mergeLine() }, ...actions },
});

test('a fresh checkout matches the base tip with identical repeated log lines', () => {
  const { prFile } = evaluate(withCi({ logs: { [job.id]: `${mergeLine()}\n2026-12-18T20:56:53Z ${mergeLine()}` } }));
  expect(prFile).toMatchObject({ baseTipOid: BASE_TIP, ciRunsTruncated: false, ciRuns: [{ testedBaseSha: BASE_TIP }] });
});

for (const [label, log] of [
  ['missing', undefined], ['unparsable', 'no checkout'], ['unanchored', `echo ${mergeLine()}`],
  ['wrong head', mergeLine(STALE_HEAD)], ['mixed heads', `${mergeLine()}\n${mergeLine(STALE_HEAD)}`],
  ['ambiguous', `${mergeLine()}\n${mergeLine(HEAD, STALE_BASE)}`],
  ['malformed second Merge line', `${mergeLine()}\n${mergeLine(HEAD, 'bad-base')}`],
]) {
  test(`CI checkout evidence is null when its log is ${label}`, () => {
    const { prFile } = evaluate(withCi({ logs: { [job.id]: log } }));
    expect([prFile.ciRuns[0].testedBaseSha, prFile.ciRunsTruncated]).toEqual([null, false]);
  });
}

for (const baseRef of [null, { target: null }, { target: { oid: 'deadbeef' } }, { target: { oid: BASE_TIP.toUpperCase() } }]) {
  test(`baseTipOid is null for ${JSON.stringify(baseRef)}`, () => {
    expect(evaluate(withCi({}, baseRef)).prFile.baseTipOid).toBeNull();
  });
}

test('an offline snapshot without Actions input retains the current base tip', () => {
  const { prFile } = evaluate(responses({ pr: { baseRef: { target: { oid: BASE_TIP } } } }));
  expect(prFile).toMatchObject({ baseTipOid: BASE_TIP, ciRuns: null, ciRunsTruncated: true });
});

test('an incomplete listing is marked truncated even if a run has valid checkout evidence', () => {
  const { prFile } = evaluate(withCi({ runs: { ...runs(ciRun()), total_count: 2 } }));
  expect(prFile).toMatchObject({ ciRunsTruncated: true, ciRuns: [{ testedBaseSha: BASE_TIP }] });
});

test('malformed run entries cannot supply evidence and make the listing incomplete', () => {
  const invalid = [null, ...[
    { id: '50378633557' }, { id: 2 ** 53 }, { id: 0 }, { run_attempt: 1.5 }, { run_attempt: '3' },
    { name: ' ' }, { name: [] }, { event: 'push' }, { head_sha: `${HEAD}\n` }, { head_sha: HEAD.toUpperCase() },
    { head_sha: STALE_HEAD },
  ].map(change => ciRun(change))];
  const { prFile } = evaluate(withCi({ runs: runs(...invalid, ciRun()) }));
  expect(prFile).toMatchObject({ ciRunsTruncated: true, ciRuns: [{ id: 50378633557, testedBaseSha: BASE_TIP }] });
});

const contexts = (...nodes) => ({ commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page(nodes) } } }] } });
const allUnknown = data => data?.terms.every(({ state }) => state === 'unknown');

test('a clean snapshot passes every term in order, exits 0 and grants nothing', () => {
  const { code, data } = collect(responses());
  expect(code).toBe(0);
  expect(data).toMatchObject({ schemaVersion: 1, tool: 'forge-collect', mode: 'collect', grantsAuthority: false, blockers: [],
    reads: { pullRequest: null, recheck: null } });
  expect(data.terms.map(({ term, state }) => `${term} ${state}`)).toEqual(TERM_NAMES.map(term => `${term} pass`));
});

test('prFile carries the pr-gate --pr-file fields from the forge', () => {
  const { data } = collect(responses());
  expect(data.prFile).toEqual({
    headRefOid: HEAD, baseRefOid: BASE, body: 'Synthetic change.', bodyHTML: null,
    baseTipOid: null, ciRuns: null, ciRunsTruncated: true,
    requestedReviewers: ['reviewer-two'], requestedTeams: [],
    checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }], checksTruncated: false,
    unresolvedThreads: 0,
    reviews: [{ id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z', author: user, commit: { oid: HEAD } }],
    reviewsTruncated: false,
    comments: [{ body: 'note', author: user }], commentsTruncated: false,
    mergeQueueEnabled: false, autoMergeEnabled: false, mergeQueueEntry: null,
  });
});

test('the page GitHub rendered is kept and may differ in generated ids between reads', () => {
  const read = html => ({ pr: { bodyHTML: html } });
  const { data } = collect({ ...responses(read('<p id="1">Synthetic change.</p>')), recheck: responses(read('<p id="2">Synthetic change.</p>')).recheck });
  expect(data.prFile.bodyHTML).toBe('<p id="1">Synthetic change.</p>');
  expect(data.blockers).toEqual([]);
  expect(collect(responses(read(7))).data.prFile.bodyHTML).toBeNull();
});

test('a status context maps to a check and team requests stay separate', () => {
  const pr = { ...contexts(status('legacy', 'PENDING')),
    reviewRequests: page([{ requestedReviewer: { __typename: 'Team', slug: 'core' } }]) };
  const { data, state } = collect(responses({ pr }));
  expect(data.prFile.checks).toEqual([{ name: 'legacy', status: 'PENDING', conclusion: null }]);
  expect(data.prFile).toMatchObject({ requestedReviewers: [], requestedTeams: ['core'] });
  expect(state.checks).toBe('unknown');
});

for (const [connection, term, flag] of [
  ['reviews', 'reviews', 'reviewsTruncated'], ['comments', 'pagination', 'commentsTruncated'],
  ['reviewThreads', 'threads', null], ['checks', 'checks', 'checksTruncated'], ['reviewRequests', 'pagination', null],
]) {
  test(`hasNextPage on ${connection} makes ${term} unknown, never pass`, () => {
    const pr = connection === 'checks' ? contexts(run('ci'))
      : { [connection]: { ...pullRequest()[connection], pageInfo: { hasNextPage: true } } };
    if (connection === 'checks') pr.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
    const { code, data, state } = collect(responses({ pr }));
    expect([code, state.pagination, state[term]]).toEqual([2, 'unknown', 'unknown']);
    expect(data.terms[0].evidence.truncated).toEqual([connection]);
    if (flag) expect(data.prFile[flag]).toBe(true);
  });
}

test('missing pageInfo cannot prove a complete read', () => {
  const { state } = collect(responses({ pr: { reviewThreads: { nodes: [] } } }));
  expect([state.pagination, state.threads]).toEqual(['unknown', 'unknown']);
});

for (const [expected, pr] of [
  ['fail', contexts(run('ci'), run('lint', 'FAILURE'))],
  ['fail', contexts(status('legacy', 'ERROR'))],
  ['unknown', contexts(run('ci'), run('lint', null, 'IN_PROGRESS'))],
  ['fail', contexts()],
  ['unknown', { commits: { nodes: [{ commit: { oid: 'c'.repeat(40), statusCheckRollup: null } }] } }],
]) {
  test(`checks ${expected}: ${JSON.stringify(pr).slice(0, 90)}`, () => {
    expect(collect(responses({ pr })).state.checks).toBe(expected);
  });
}

// Approvals come only from GitHub's reviewDecision; nothing is counted locally.
for (const [expected, change] of [
  ['fail', { reviewDecision: 'CHANGES_REQUESTED' }],
  ['fail', { reviewDecision: 'REVIEW_REQUIRED', reviews: page([]) }],
  ['fail', { reviewDecision: null, reviews: page([{ id: 'r2', state: 'CHANGES_REQUESTED', body: 'no',
    submittedAt: '2026-01-01T00:00:00Z', author: user, commit: { oid: HEAD } }]) }],
  ['pass', { reviewDecision: null }],
  ['pass', { reviewDecision: 'APPROVED', reviews: page([]) }],
  ['unknown', { reviewDecision: 'MAYBE' }],
]) {
  test(`reviews ${expected}: ${JSON.stringify(change).slice(0, 90)}`, () => {
    expect(collect(responses({ pr: change })).state.reviews).toBe(expected);
  });
}

test('an unresolved thread fails threads and counts in prFile', () => {
  const { data, state } = collect(responses({ pr: { reviewThreads: page([{ isResolved: false }, { isResolved: true }]) } }));
  expect([state.threads, data.prFile.unresolvedThreads]).toEqual(['fail', 1]);
});

for (const [expected, change] of [
  ['fail', { isMergeQueueEnabled: true, autoMergeRequest: armed.autoMergeRequest }],
  ['fail', { mergeQueueEntry: { state: 'UNMERGEABLE', position: 0 } }],
  ['pass', { isMergeQueueEnabled: true, ...armed }],
  ['pass', { isMergeQueueEnabled: true }],
  ['unknown', { isMergeQueueEnabled: true, autoMergeRequest: undefined }],
  ['unknown', { isMergeQueueEnabled: true, mergeQueueEntry: { position: 1 } }],
  ['unknown', { isMergeQueueEnabled: true, mergeQueueEntry: { state: 'PAUSED', position: 1 } }],
  ['unknown', { isMergeQueueEnabled: null }],
  ['unknown', { isMergeQueueEnabled: undefined }],
]) {
  test(`merge-queue ${expected} for ${JSON.stringify(change)}`, () => {
    const { data, state } = collect(responses({ pr: change }));
    expect(state['merge-queue']).toBe(expected);
    if (expected === 'unknown') expect(data.prFile.mergeQueueEnabled).toBeNull();
  });
}

test('a non-JSON input file is invalid input', () => {
  const { code, stderr, data } = collect('{');
  expect([code, data]).toEqual([1, null]);
  expect(stderr).toStartWith('forge-collect: ');
});

// A failed or malformed pull request read proves nothing, so it holds every term instead of exiting 1.
for (const [name, input] of [
  ['a GraphQL error', { ...responses(), pullRequest: { errors: [{ message: 'Could not resolve' }] } }],
  ['a FORBIDDEN GraphQL error', { ...responses(), pullRequest: { data: { repository: null }, errors: [{ type: 'FORBIDDEN' }] } }],
  ['an HTTP 403', { ...responses(), pullRequest: { httpStatus: 403 } }],
  ['a string "403" status with an intact body', { ...responses(), pullRequest: { ...gql(pullRequest()), httpStatus: '403' } }],
  ['a missing pull request', { ...responses(), pullRequest: gql(null) }],
  ['an invalid head', responses({ pr: { headRefOid: 'not-a-sha' } })],
]) {
  test(`${name} on the first read holds every term with prFile null`, () => {
    const { code, data } = collect(input);
    expect([code, data?.prFile, allUnknown(data), typeof data?.reads.pullRequest]).toEqual([2, null, true, 'string']);
  });
}

// Exit 0 needs two identical complete reads, so any re-read difference or failure holds every term.
for (const [initial, change] of [['CONFLICTING', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }], ['CLEAN', {}]]) {
  for (const [name, recheck] of [
    ['a moved head', again => gql({ ...again, headRefOid: 'c'.repeat(40) })],
    ['a moved base', again => gql({ ...again, baseRefOid: 'c'.repeat(40) })],
    ['a retargeted base', again => gql({ ...again, baseRefName: 'next' })],
    ['a missing re-read', () => null],
    ['a 403 re-read', () => ({ httpStatus: 403 })],
    ['a string "403" re-read with an intact body', again => ({ ...gql(again), httpStatus: '403' })],
    ['a changed verdict at the same SHAs', again => gql({ ...again, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED' })],
    ['a new review thread', again => gql({ ...again, reviewThreads: page([{ isResolved: true }, { isResolved: true }]) })],
    ['reviewDecision omitted from the re-read', again => gql(Object.fromEntries(Object.entries(again)
      .filter(([key]) => key !== 'reviewDecision')))],
  ]) {
    test(`snapshot: initial ${initial} with ${name} holds every term and keeps the first read`, () => {
      const input = responses({ pr: change });
      input.recheck = recheck(input.recheck.data.repository.pullRequest);
      const { code, data } = collect(input);
      expect([code, allUnknown(data), data.prFile.headRefOid]).toEqual([2, true, HEAD]);
      expect(data.terms[1].evidence.firstState).toBe(initial === 'CLEAN' ? 'pass' : 'fail');
    });
  }
}

test('snapshot: explicit null reviewDecision on both reads stays a clean positive control', () => {
  expect(collect(responses({ pr: { reviewDecision: null } }))).toMatchObject({ code: 0, data: { blockers: [] } });
});

test('snapshot: a stable CONFLICTING verdict fails head-base first', () => {
  const { data, state } = collect(responses({ pr: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } }));
  expect([state['head-base'], state['merge-state'], data.blockers[0], data.terms.at(-1).evidence.cause])
    .toEqual(['fail', 'fail', 'head-base', 'conflict']);
});

// GitHub's verdict is the second key: only the clean tuple may exit 0.
const MISSING = undefined;
const sweep = {
  mergeStateStatus: [['BEHIND', 'fail'], ['BLOCKED', 'fail'], ['CLEAN', 'pass'], ['DIRTY', 'fail'], ['DRAFT', 'fail'],
    ['HAS_HOOKS', 'unknown'], ['UNKNOWN', 'unknown'], ['UNSTABLE', 'unknown']],
  mergeable: [['CONFLICTING', 'fail'], ['MERGEABLE', 'pass'], ['UNKNOWN', 'unknown']],
  isDraft: [[true, 'fail'], [false, 'pass']],
  state: [['OPEN', 'pass'], ['CLOSED', 'fail'], ['MERGED', 'fail']],
};
for (const values of Object.values(sweep)) values.push([null, 'unknown'], [MISSING, 'unknown'], ['INVENTED', 'unknown']);

for (const [baseline, pr] of [['no queue', {}], ['an active queue', { isMergeQueueEnabled: true, ...armed }]]) {
  test(`clean oracle: ${baseline} positive control exits 0`, () => {
    const { code, data } = collect(responses({ pr }));
    expect([code, data.blockers, data.terms.at(-1).term]).toEqual([0, [], 'merge-state']);
  });
  for (const [field, values] of Object.entries(sweep)) {
    for (const [value, expected] of values) {
      const label = value === MISSING ? 'missing' : JSON.stringify(value);
      test(`clean oracle: ${baseline} with ${field} ${label} makes merge-state ${expected}`, () => {
        const { code, data, state } = collect(responses({ pr: { ...pr, [field]: value } }));
        expect([state['merge-state'], code]).toEqual([expected, expected === 'pass' ? 0 : 2]);
        const only = data.blockers.length === 1 && data.blockers[0] === 'merge-state';
        expect(data.terms.at(-1).evidence.unexplained === true).toBe(only);
        if (data.blockers.length > 1) expect(data.blockers[0]).not.toBe('merge-state');
      });
    }
  }
}

for (const [cause, change] of [
  ['closed', { state: 'MERGED', mergeStateStatus: 'UNKNOWN' }], ['draft', { isDraft: true, mergeStateStatus: 'DRAFT' }],
  ['behind', { mergeStateStatus: 'BEHIND' }], ['see earlier blockers', { mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' }],
  ['GitHub blocked, cause not read', { mergeStateStatus: 'BLOCKED' }],
]) {
  test(`merge-state names its cause: ${cause}`, () => {
    const { data } = collect(responses({ pr: change }));
    expect(data.terms.at(-1).evidence.cause).toBe(cause);
  });
}

test('help names the read-only gh endpoints, the input schema and no writes', () => {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, '--help'], { cwd: owned });
  const help = result.stdout.toString();
  expect(result.exitCode).toBe(0);
  for (const text of ['gh api graphql', 'gh api --method GET', 'actions/runs?event=pull_request', 'actions/jobs/<jobId>/logs',
    '--ci-runs', 'pr facts', '--input FILE', 'actions?:', 'baseTipOid', 'ciRuns', 'ciRunsTruncated', 'httpStatus', 'unavailable',
    'No writes', 'never grants authority',
    'unexplained', 'isMergeQueueEnabled', 'cause not read', 'startedAt', 'databaseId', 'app slug', 'workflow id',
    'No REST call is made', ...TERM_NAMES]) {
    expect(help).toContain(text);
  }
  for (const text of ['rules/branches', 'repos/OWNER/NAME', 'merge-method', 'rulesets']) expect(help).not.toContain(text);
});

for (const args of [
  ['--repo', 'example/repo'], ['--repo', 'not a repo', '--pr', '1'], ['--input', '-', '--pr', '1'],
  ['--input', '-', '--ci-runs'], ['--bogus'],
]) {
  test(`usage error exits 1: ${args.join(' ')}`, () => {
    const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'collect', ...args], { cwd: owned, stdin: Buffer.from('{}') });
    expect([result.exitCode, result.stdout.toString()]).toEqual([1, '']);
  });
}

function git(repo, ...args) {
  const result = Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString().trim();
}

let fixture;
// One synthetic base and head commit shared by every pr-gate run.
function gateFixture() {
  if (fixture) return fixture;
  const repo = `${owned}/repo`;
  mkdirSync(repo);
  git(repo, 'init', '-q');
  const commit = (path, message) => {
    writeFileSync(`${repo}/${path}`, `${path}\n`);
    git(repo, 'add', '-A');
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.test', 'commit', '-qm', message);
    return git(repo, 'rev-parse', 'HEAD');
  };
  const base = commit('base.txt', 'chore: base');
  fixture = { repo, base, head: commit('feature.txt', 'feat: add feature') };
  return fixture;
}

function gate(prFileJson) {
  const { repo, base, head } = gateFixture();
  const prFile = `${owned}/pr.json`;
  writeFileSync(prFile, JSON.stringify(prFileJson));
  const result = Bun.spawnSync([process.execPath, '--no-env-file', `${root}/bin/axstack-entry.js`, 'pr', 'facts',
    '--repo', repo, '--base', base, '--head', head, '--pr-file', prFile, '--effect', 'below-staging', '--json'],
  { cwd: owned, env: { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` } });
  expect(result.stderr.toString()).toBe('');
  expect(result.exitCode).toBe(2);
  return JSON.parse(result.stdout.toString()).terms;
}

const atFixture = (nodes, oid) => {
  const { base, head } = gateFixture();
  return { headRefOid: head, baseRefOid: base, reviews: page([]),
    commits: { nodes: [{ commit: { oid: oid ?? head, statusCheckRollup: { contexts: page(nodes) } } }] } };
};

test('prFile loads in pr-gate facts --pr-file with no schema error', () => {
  const terms = gate(collect(responses({ pr: atFixture([run('ci')]) })).data.prFile);
  for (const term of ['head-match', 'checks', 'reviewers', 'merge-queue', 'pr-body']) expect(terms[term].status).toBe('pass');
  expect(terms['cross-lab-review'].evidence.reason).toBe('missing author labs');
});

test('truncated checks stay unknown in pr-gate', () => {
  const pr = atFixture([run('ci')]);
  pr.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
  const { data, state } = collect(responses({ pr }));
  expect(state.checks).toBe('unknown');
  expect(gate(data.prFile).checks.status).toBe('unknown');
});

test('a rollup from another commit gives pr-gate no checks', () => {
  const { data, state } = collect(responses({ pr: atFixture([run('ci')], 'c'.repeat(40)) }));
  expect([state.checks, data.prFile.checks]).toEqual(['unknown', null]);
  expect(gate(data.prFile).checks.status).toBe('unknown');
});

const WORKFLOW = { workflow: { id: 'workflow-one' } };
const SUITE = { app: { slug: 'fixture-ci' }, workflowRun: WORKFLOW };
const EARLY = '2026-01-02T00:00:00Z';
const LATE = '2026-01-02T00:10:00Z';
const checkRun = (name, conclusion, startedAt, databaseId, fields = {}) => ({
  ...run(name, conclusion), startedAt, databaseId, checkSuite: SUITE, ...fields,
});
const collectRuns = (...runs) => collect(responses({ pr: atFixture(runs) }));
const checksOf = result => result.data?.prFile.checks?.map(({ name, status, conclusion }) => [name, status, conclusion]);

test('latest checks: plain collect sends only the green suite to axstack pr facts', () => {
  const mid = '2026-01-02T00:05:00Z';
  const veryLate = '2026-01-02T00:20:00Z';
  const suites = [
    [1, EARLY, veryLate, 'CANCELLED', 'FAILURE'],
    [2, mid, veryLate, 'CANCELLED', 'FAILURE'],
    [3, LATE, LATE, 'SUCCESS', 'SUCCESS'],
  ];
  const jobs = ['test (linux, 1.3.14)', 'test (linux, 1.4)'];
  const runs = suites.flatMap(([id, start, end, ...verdicts]) => jobs.map((name, index) =>
    checkRun(name, verdicts[index], start, 10 * id + index, {
      completedAt: end, checkSuite: { ...SUITE, databaseId: id },
    })));
  const current = collectRuns(...runs);
  expect([current.code, current.data.mode, current.state.checks, gate(current.data.prFile).checks.status, checksOf(current)])
    .toEqual([0, 'collect', 'pass', 'pass', jobs.map(name => [name, 'COMPLETED', 'SUCCESS'])]);
});

for (const conclusion of ['CANCELLED', 'FAILURE', null]) {
  const runStatus = conclusion === null ? 'IN_PROGRESS' : 'COMPLETED';
  test(`latest checks: newer ${conclusion ?? runStatus} replaces older success and blocks`, () => {
    const result = collectRuns(checkRun('ci', 'SUCCESS', EARLY, 1), checkRun('ci', conclusion, LATE, 2, { status: runStatus }));
    expect([result.code, result.state.checks, checksOf(result)])
      .toEqual([2, conclusion === null ? 'unknown' : 'fail', [['ci', runStatus, conclusion]]]);
    expect(gate(result.data.prFile).checks.status).toBe('fail');
  });
}

for (const startedAt of [undefined, null, '2026-02-31T00:00:00Z']) {
  test(`latest checks: startedAt ${startedAt} is unknown in the collector and axstack pr facts`, () => {
    const result = collectRuns(checkRun('ci', 'FAILURE', startedAt, 1), checkRun('ci', 'SUCCESS', LATE, 2));
    const checks = result.data.terms.find(({ term }) => term === 'checks');
    expect([result.code, checks.state, gate(result.data.prFile).checks.status, checks.evidence.unorderedRuns])
      .toEqual([2, 'unknown', 'unknown', ['ci']]);
  });
}

test('latest checks: equal start times select the larger numeric run id in either order', () => {
  const lower = checkRun('ci', 'FAILURE', LATE, 9);
  const higher = checkRun('ci', 'SUCCESS', LATE, 10);
  for (const runs of [[lower, higher], [higher, lower]]) {
    const result = collectRuns(...runs);
    expect([result.code, result.state.checks, checksOf(result)]).toEqual([0, 'pass', [['ci', 'COMPLETED', 'SUCCESS']]]);
  }
});

test('latest checks: equal start times without orderable run ids keep both runs', () => {
  const result = collectRuns(checkRun('ci', 'FAILURE', LATE, null), checkRun('ci', 'SUCCESS', LATE, 2));
  expect([result.code, result.state.checks, checksOf(result)?.length]).toEqual([2, 'fail', 2]);
});

for (const [reason, checkSuite, newestSuite = SUITE] of [
  ['different apps', { ...SUITE, app: { slug: 'fixture-other' } }],
  ['different workflows', { ...SUITE, workflowRun: { workflow: { id: 'workflow-two' } } }],
  ['unknown workflow', { ...SUITE, workflowRun: null }],
  ['omitted workflow', { app: SUITE.app }],
  ['neither workflow is known', { ...SUITE, workflowRun: null }, { ...SUITE, workflowRun: null }],
]) {
  test(`latest checks: ${reason} keep both runs with the same name`, () => {
    const result = collectRuns(checkRun('ci', 'FAILURE', EARLY, 1, { checkSuite }),
      checkRun('ci', 'SUCCESS', LATE, 2, { checkSuite: newestSuite }));
    expect([result.code, result.state.checks, checksOf(result)])
      .toEqual([2, 'fail', [['ci', 'COMPLETED', 'FAILURE'], ['ci', 'COMPLETED', 'SUCCESS']]]);
  });
}

test('latest checks: repeated status contexts keep their existing behavior', () => {
  const result = collectRuns(status('ci', 'FAILURE'), status('ci', 'SUCCESS'), checkRun('ci', 'SUCCESS', LATE, 2));
  expect([result.code, result.state.checks, checksOf(result)?.length]).toEqual([2, 'fail', 3]);
});

// Generic sweep: probe every path of the clean snapshot with a wrongly typed or blank value.
// Bodies are blank, comments empty, and fields whose null is a clean state (no review policy, no auto-merge,
// no queue entry) are already null, so every probe changes evidence that a term or prFile reads.
// The fixture is a deep copy, so a probe never leaks into a shared object.
function richInput() {
  const pr = pullRequest({
    body: '', reviewDecision: null, comments: page([]),
    reviews: page([{ id: 'r1', state: 'APPROVED', body: '', submittedAt: '2026-01-01T00:00:00Z', author: user, commit: { oid: HEAD } }]),
    ...contexts(run('ci'), status('lint', 'SUCCESS')),
  });
  return structuredClone({ pullRequest: gql(pr), recheck: gql(pr) });
}

const readPaths = (value, prefix = []) => (value === null || typeof value !== 'object' ? []
  : Object.entries(value).flatMap(([key, inner]) => [[...prefix, key], ...readPaths(inner, [...prefix, key])]));
const PROBES = [['null', null], ['an array wrapper', 'wrap'], ['a string', 'INVENTED'], ['a number', 7],
  ['an empty object', {}], ['a blank string', '']];

test('sweep: the rich clean snapshot is a positive control', () => {
  expect(collect(richInput())).toMatchObject({ code: 0, data: { blockers: [] } });
});

// GitHub's schema makes these nullable and null is a clean state, so their own tests below cover null.
const NULLABLE = /\.(author|requestedReviewer|enabledAt)$|\.reviews\.nodes\.\d+\.commit$/;

for (const path of readPaths(richInput().pullRequest).map(path => ['pullRequest', ...path])) {
  const original = path.reduce((value, key) => value[key], richInput());
  for (const [label, probe] of PROBES) {
    const value = probe === 'wrap' ? [original] : probe;
    if (value === null && NULLABLE.test(path.join('.'))) continue;
    // A same-typed probe can be a valid value, so only type changes and blanks are probed.
    const sameType = typeof value === typeof original && (typeof value === 'number' || (typeof value === 'string' && value));
    if (sameType || JSON.stringify(value) === JSON.stringify(original)) continue;
    test(`sweep: ${path.join('.')} as ${label} on both reads never exits 0`, () => {
      const input = richInput();
      for (const read of ['pullRequest', 'recheck']) {
        path.slice(1, -1).reduce((parent, key) => parent[key], input[read])[path.at(-1)] = structuredClone(value);
      }
      expect(collect(input).code).not.toBe(0);
    });
  }
  // Every queried key is required, so deleting any object key from both reads is never clean.
  if (Array.isArray(path.slice(0, -1).reduce((value, key) => value[key], richInput()))) continue;
  test(`sweep: ${path.join('.')} deleted from both reads never exits 0`, () => {
    const input = richInput();
    for (const read of ['pullRequest', 'recheck']) {
      Reflect.deleteProperty(path.slice(1, -1).reduce((parent, key) => parent[key], input[read]), path.at(-1));
    }
    expect(collect(input).code).not.toBe(0);
  });
}

// Transport: a synthetic gh first on PATH replays one canned response per call, with no network.
// The first graphql call is the read and the second the re-read; every call is logged.
const STUB = `#!/bin/sh
case "$1 $2" in
  "api graphql")
    if [ -f "$STUB_DIR/queries" ]; then kind=recheck; else kind=pr; fi
    printf '%s\\n' "$1 $2" >> "$STUB_DIR/calls"
    printf '%s\\n' "$4" >> "$STUB_DIR/queries" ;;
  *)
    printf '%s\\n' "$*" >> "$STUB_DIR/calls"
    case "$4" in
      */actions/runs\\?*) kind=runs ;;
      */actions/runs/*/attempts/*/jobs\\?*) kind=jobs-$(printf '%s' "$4" | cut -d/ -f6) ;;
      */actions/jobs/*/logs) kind=log-$(printf '%s' "$4" | cut -d/ -f6)
        if [ "$5" = --allow-escape-sequences ]; then kind=escaped-$kind; fi ;;
      *) kind=rest ;;
    esac ;;
esac
[ -f "$STUB_DIR/$kind.code" ] || exit 99
cat "$STUB_DIR/$kind.out"
cat "$STUB_DIR/$kind.err" >&2
code=$(cat "$STUB_DIR/$kind.code")
if [ "$code" = kill ]; then kill -KILL $$; fi
exit "$code"
`;

// A live read also names its repository and URL, which the live query selects.
const liveRead = (change = {}, nameWithOwner = 'example/repo') => ({ data: { repository: { nameWithOwner,
  pullRequest: pullRequest({ url: 'https://github.com/example/repo/pull/7', ...change }) } } });

const liveRequest = ['--repo', 'example/repo', '--pr', '7'];
const ciRequest = [...liveRequest, '--ci-runs'];

function live(calls = {}, request = liveRequest) {
  const bin = `${owned}/bin`;
  if (!existsSync(bin)) {
    mkdirSync(bin);
    writeFileSync(`${bin}/gh`, STUB, { mode: 0o700 });
  }
  const dir = mkdtempSync(`${owned}/stub-`);
  const snapshot = { out: JSON.stringify(liveRead()) };
  for (const [kind, { code = 0, out = '', err = '' }] of Object.entries({ pr: snapshot, recheck: snapshot, ...calls })) {
    writeFileSync(`${dir}/${kind}.out`, out);
    writeFileSync(`${dir}/${kind}.err`, err);
    writeFileSync(`${dir}/${kind}.code`, String(code));
  }
  const result = parse(Bun.spawnSync([process.execPath, '--no-env-file', cli, 'collect', ...request, '--json'],
    { cwd: owned, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: dir } }));
  // No log means gh was never called, so the call list is empty.
  const log = existsSync(`${dir}/calls`) ? readFileSync(`${dir}/calls`, 'utf8').trim() : '';
  const queries = existsSync(`${dir}/queries`) ? readFileSync(`${dir}/queries`, 'utf8') : '';
  return { ...result, calls: log ? log.split('\n') : [], queries };
}

test('latest checks: both live reads request bounded run ordering and workflow identity', () => {
  const out = JSON.stringify(liveRead(contexts(checkRun('ci', 'SUCCESS', LATE, 1))));
  const result = live({ pr: { out }, recheck: { out } });
  expect([result.code, result.calls]).toEqual([0, ['api graphql', 'api graphql']]);
  expect(result.queries.match(/contexts\(first: 100\)/g)?.length).toBe(2);
  expect(result.queries.match(
    /startedAt databaseId\s+checkSuite \{ app \{ slug \} workflowRun \{ workflow \{ id \} \} \}/g,
  )?.length).toBe(2);
});

// Characterization: a matching response keeps the exact output and exit code, live and offline.
const CLEAN_OUTPUT = {
  schemaVersion: 1, tool: 'forge-collect', mode: 'collect',
  terms: [
    { term: 'pagination', state: 'pass', evidence: { truncated: [] } },
    { term: 'head-base', state: 'pass', evidence: { headRefOid: HEAD, baseRefOid: BASE, baseRefName: 'main',
      mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' } },
    { term: 'checks', state: 'pass', evidence: { total: 1, successes: 1, blocking: [], pending: [] } },
    { term: 'reviews', state: 'pass', evidence: { reviewDecision: 'APPROVED', changesRequested: [] } },
    { term: 'threads', state: 'pass', evidence: { unresolvedThreads: 0 } },
    { term: 'merge-queue', state: 'pass', evidence: { mergeQueueEnabled: false, autoMergeEnabled: false, entryState: null,
      problems: [] } },
    { term: 'merge-state', state: 'pass', evidence: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN' } },
  ],
  grantsAuthority: false, blockers: [], reads: { pullRequest: null, recheck: null },
  prFile: {
    headRefOid: HEAD, baseRefOid: BASE, body: 'Synthetic change.', bodyHTML: null,
    baseTipOid: null, ciRuns: null, ciRunsTruncated: true, requestedReviewers: ['reviewer-two'], requestedTeams: [],
    checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }], checksTruncated: false, unresolvedThreads: 0,
    reviews: [{ id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z', author: user, commit: { oid: HEAD } }],
    reviewsTruncated: false, comments: [{ body: 'note', author: user }], commentsTruncated: false,
    mergeQueueEnabled: false, autoMergeEnabled: false, mergeQueueEntry: null,
  },
};

const onlineOutput = output => ({ ...output, prFile: { ...output.prFile, url: 'https://github.com/example/repo/pull/7' } });

test('only two stable request-checked reads supply prFile.url', () => {
  expect(collect(cleanPair()).data.prFile.url).toBeUndefined();
  expect(live({ recheck: otherPr }).data.prFile.url).toBeUndefined();
  expect(live({ recheck: { out: JSON.stringify(liveRead({ body: 'changed' })) } }).data.prFile.url).toBeUndefined();
  expect(live().data.prFile.url).toBe(ok);
});

test('saved forge reads reject invalid UTF-8 before parsing JSON', () => {
  const bytes = Buffer.from(JSON.stringify(cleanPair()));
  bytes[bytes.indexOf('Synthetic')] = 0xff;
  expect(collect(bytes).code).toBe(1);
});

// The actual stdout bytes, trailing newline included, because re-serialising parsed output hides formatting.
test('characterization: a matching response keeps its exact stdout bytes and exit 0, live and offline', () => {
  const expected = `${JSON.stringify(CLEAN_OUTPUT)}\n`;
  const offline = collect(responses());
  const online = live();
  expect([offline.code, offline.stdout]).toEqual([0, expected]);
  expect([online.code, online.stdout]).toEqual([0, `${JSON.stringify(onlineOutput(CLEAN_OUTPUT))}\n`]);
});

test('characterization: a stable conflict keeps its exact collect bytes and exit 2, live and offline', () => {
  const conflict = { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' };
  const terms = CLEAN_OUTPUT.terms.map(entry => {
    if (entry.term === 'head-base') {
      return { ...entry, state: 'fail', evidence: { ...entry.evidence, ...conflict, reason: 'merge conflict' } };
    }
    if (entry.term === 'merge-state') {
      return { ...entry, state: 'fail', evidence: { ...entry.evidence, ...conflict, cause: 'conflict' } };
    }
    return entry;
  });
  const expected = { ...CLEAN_OUTPUT, terms, blockers: ['head-base', 'merge-state'] };
  const read = { out: JSON.stringify(liveRead(conflict)) };
  for (const [result, output] of [[collect(responses({ pr: conflict })), expected], [live({ pr: read, recheck: read }), onlineOutput(expected)]]) {
    expect([result.code, result.stdout, result.stderr]).toEqual([2, `${JSON.stringify(output)}\n`, '']);
  }
});

const notFound = JSON.stringify({ errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }] });
const failed = status => ({ code: 1, out: notFound, err: `gh: request failed (HTTP ${status})` });
const intact = status => ({ code: 1, out: JSON.stringify(gql(pullRequest())), err: `gh: request failed (HTTP ${status})` });
const reset = { code: 1, err: 'gh: connection reset by peer' };

const runsCall = `api --method GET repos/example/repo/actions/runs?event=pull_request&head_sha=${HEAD}&per_page=100`;
const jobsCall = (id, attempt) => `api --method GET repos/example/repo/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100`;
const logCall = id => `api --method GET repos/example/repo/actions/jobs/${id}/logs`;
const jsonReply = value => ({ out: JSON.stringify(value) });

test('transport: default live reads use only GraphQL and still select the current base', () => {
  const read = jsonReply(liveRead({ baseRef: { target: { oid: BASE_TIP } } }));
  const { code, data, calls, queries } = live({ pr: read, recheck: read });
  expect([code, calls]).toEqual([0, ['api graphql', 'api graphql']]);
  expect(queries.match(/baseRef \{ target \{ oid \} \}/g)?.length).toBe(2);
  expect(data.prFile).toMatchObject({ baseTipOid: BASE_TIP, ciRuns: null, ciRunsTruncated: true });
});

test('transport: an opted-in Actions listing that fails stays unknown', () => {
  const { code, data, calls } = live({ runs: reset }, ciRequest);
  expect([code, data.blockers, calls]).toEqual([0, [], ['api graphql', runsCall, 'api graphql']]);
  expect(data.prFile).toMatchObject({ ciRuns: null, ciRunsTruncated: true });
});

test('transport: --ci-runs fetches logs for the highest id per workflow using only validated GET paths', () => {
  const older = ciRun({ id: 111, run_attempt: 99 });
  const latest = ciRun({ id: 222, run_attempt: 1 });
  const other = ciRun({ name: 'lint', id: 333, run_attempt: 2 });
  const lintJob = { ...job, id: 77 };
  const read = jsonReply(liveRead({ baseRef: { target: { oid: BASE_TIP } } }));
  const { code, data, calls } = live({ pr: read, recheck: read, runs: jsonReply(runs(latest, older, other)),
    'jobs-222': jsonReply({ jobs: [{ id: 44, status: 'queued' }, { id: 'invalid?attempt=99', status: 'completed' },
      { id: 55, status: 'completed', run_attempt: 8 }, { id: 66, status: 'in_progress' }, job] }),
    'jobs-333': jsonReply({ jobs: [lintJob] }),
    'log-66': failed(404),
    [`log-${job.id}`]: { out: `\uFEFF2026-12-18T20:56:53.1912922Z ${mergeLine()}\r\n` },
    'log-77': { out: mergeLine(HEAD, STALE_BASE) },
  }, ciRequest);
  expect(data.prFile).toMatchObject({ baseTipOid: BASE_TIP, ciRunsTruncated: false, ciRuns: [
    { workflow: 'ci', id: 222, attempt: 1, testedBaseSha: BASE_TIP },
    { workflow: 'ci', id: 111, attempt: 99, testedBaseSha: null },
    { workflow: 'lint', id: 333, attempt: 2, testedBaseSha: STALE_BASE },
  ] });
  expect([code, calls]).toEqual([0, ['api graphql', runsCall, jobsCall(222, 1), logCall(job.id), jobsCall(333, 2),
    logCall(lintJob.id), 'api graphql']]);
});

const completedJob = id => ({ id, status: 'completed', conclusion: 'success' });
const checkoutLog = { out: mergeLine() };
const oldCheckoutLog = { out: mergeLine(HEAD, STALE_BASE) };
const noCheckoutLog = { out: 'no checkout' };

test.each([
  ['skipped job before checkout', [{ ...completedJob(1), conclusion: 'skipped' }, completedJob(2)],
    [failed(404), checkoutLog], [2], BASE_TIP],
  ['missing checkout before valid checkout', [1, 2, 3].map(completedJob),
    [failed(404), noCheckoutLog, checkoutLog], [1, 2, 3], BASE_TIP],
  ['different checkout bases', [1, 2].map(completedJob), [checkoutLog, oldCheckoutLog], [1, 2], null],
  ['conflicting lines in one log', [1, 2].map(completedJob),
    [checkoutLog, { out: `${mergeLine()}\n${mergeLine(HEAD, STALE_BASE)}` }], [1, 2], null],
  ['no checkout lines', [1, 2].map(completedJob), [noCheckoutLog, failed(404)], [1, 2], null],
  ['checkout beyond the log limit', [1, 2, 3, 4].map(completedJob),
    [noCheckoutLog, noCheckoutLog, noCheckoutLog, checkoutLog], [1, 2, 3], null],
])('transport: CI checkout evidence with %s', (_label, jobs, logs, logIds, testedBaseSha) => {
  const run = ciRun();
  const logReplies = Object.fromEntries(jobs.map(({ id }, index) => [`log-${id}`, logs[index]]));
  const { data, calls } = live({ runs: jsonReply(runs(run)), [`jobs-${run.id}`]: jsonReply({ jobs }), ...logReplies }, ciRequest);
  expect(data.prFile.ciRuns[0].testedBaseSha).toBe(testedBaseSha);
  expect(calls).toEqual(['api graphql', runsCall, jobsCall(run.id, run.run_attempt), ...logIds.map(logCall), 'api graphql']);
});

test('transport: a log that gh refuses for terminal codes is read again with permission', () => {
  const refusal = { code: 1, err: 'the response contains terminal escape sequences; pass --allow-escape-sequences to output it anyway' };
  const snapshot = jsonReply(liveRead({ baseRef: { target: { oid: BASE_TIP } } }));
  const read = (first, second) => live({ pr: snapshot, recheck: snapshot, runs: jsonReply(runs(ciRun())), 'jobs-50378633557': jsonReply({ jobs: [job] }),
    [`log-${job.id}`]: first, ...(second && { [`escaped-log-${job.id}`]: second }) }, ciRequest);
  const again = `${logCall(job.id)} --allow-escape-sequences`;
  const colored = read(refusal, { out: `\u001b[36;1mrun\u001b[0m\n${mergeLine(HEAD, STALE_BASE)}` });
  // The base moved after this run, and the snapshot keeps the one that CI tested.
  expect(colored.data.prFile).toMatchObject({ baseTipOid: BASE_TIP, ciRuns: [{ testedBaseSha: STALE_BASE }] });
  expect(colored.calls.slice(-3)).toEqual([logCall(job.id), again, 'api graphql']);
  expect(read(refusal, failed(404)).data.prFile).toMatchObject({ baseTipOid: BASE_TIP, ciRuns: [{ testedBaseSha: null }] });
  // Any other failure is final, so older gh versions never see the flag.
  // An address can hold the name of the flag, so only the refusal itself counts.
  const lost = { code: 1, err: 'Get "https://api.github.com/repos/example/repo--allow-escape-sequences/actions/jobs/1/logs": dial tcp: connection refused' };
  const failedOnce = read(lost, { out: mergeLine() });
  expect(failedOnce.calls).not.toContain(again);
  expect(failedOnce.data.prFile.ciRuns[0].testedBaseSha).toBeNull();
  expect(read(failed(404)).calls).not.toContain(again);
});

test('transport: invalid UTF-8 anywhere in the job log leaves checkout evidence unknown', () => {
  const { data } = live({ runs: jsonReply(runs(ciRun())), 'jobs-50378633557': jsonReply({ jobs: [job] }),
    [`log-${job.id}`]: { out: Buffer.concat([Buffer.from(`${mergeLine()}\n`), Buffer.from([0xff])]) },
  }, ciRequest);
  expect(data.prFile).toMatchObject({ ciRunsTruncated: false, ciRuns: [{ testedBaseSha: null }] });
});

test('transport: malformed runs cannot generate job paths', () => {
  const { data, calls } = live({ runs: jsonReply(runs(ciRun({ id: '1/logs?x=1' }), ciRun({ run_attempt: -1 }))) }, ciRequest);
  expect(calls).toEqual(['api graphql', runsCall, 'api graphql']);
  expect(data.prFile).toMatchObject({ ciRunsTruncated: true, ciRuns: [] });
});

test('transport: an invalid REST head or failed first GraphQL read skips Actions calls', () => {
  for (const pr of [jsonReply(liveRead({ headRefOid: HEAD.toUpperCase() })), jsonReply(liveRead({ headRefOid: 'no' })), reset]) {
    expect(live({ pr }, ciRequest).calls).toEqual(['api graphql', 'api graphql']);
  }
});

for (const [name, pr] of [
  ...[401, 403, 404, 429, 502].map(code => [`HTTP ${code} with an error body`, failed(code)]),
  ['HTTP 422 with an intact body', intact(422)],
  ['a GraphQL error without HTTP status', { code: 1, out: notFound, err: 'gh: Could not resolve' }],
  ['non-JSON output on success', { code: 0, out: 'not json' }],
  ['a connection reset', reset],
]) {
  test(`transport: ${name} on the first read holds every term with prFile null`, () => {
    const { code, data } = live({ pr });
    expect([code, data?.prFile, allUnknown(data), typeof data?.reads.pullRequest]).toEqual([2, null, true, 'string']);
  });
}

for (const [name, calls, keepsPrFile] of [
  ['HTTP 422 with an intact body on the re-read', { recheck: intact(422) }, true],
  ['a connection reset on the re-read', { recheck: reset }, true],
  ['a connection reset on the re-read after an initial 403', { pr: failed(403), recheck: reset }, false],
]) {
  test(`transport: ${name} exits 2 and keeps first-read evidence`, () => {
    const { code, data } = live(calls);
    expect([code, allUnknown(data), data.prFile !== null]).toEqual([2, true, keepsPrFile]);
    expect(data.reads.recheck).toMatch(/^(HTTP 422|unavailable: )/);
  });
}

// A non-zero gh exit is never success, whatever its body or stderr says.
const clean = JSON.stringify(gql(pullRequest()));
const emptyErrors = JSON.stringify({ ...gql(pullRequest()), errors: [] });
for (const [name, call, read] of [
  ['an HTTP 200 on stderr', { code: 1, out: clean, err: 'gh: odd failure (HTTP 200)' }, /^unavailable: /],
  ['an empty errors array', { code: 1, out: emptyErrors, err: 'gh: odd failure' }, /^unavailable: /],
  ['HTTP 200 before HTTP 403 on stderr', { code: 1, out: clean, err: 'gh: HTTP 200 then (HTTP 403)' }, /^HTTP 403$/],
  ['a signal after a clean body', { code: 'kill', out: clean }, /^unavailable: /],
]) {
  test(`non-zero exit: ${name} on the first read is not success`, () => {
    const { code, data } = live({ pr: call });
    expect([code, data?.prFile, allUnknown(data)]).toEqual([2, null, true]);
    expect(data.reads.pullRequest).toMatch(read);
  });

  test(`non-zero exit: ${name} on the re-read is not success`, () => {
    const { code, data } = live({ recheck: call });
    expect([code, allUnknown(data), data.prFile?.headRefOid]).toEqual([2, true, HEAD]);
    expect(data.reads.recheck).toMatch(read);
  });
}

// A review state outside GitHub's enum proves nothing about approval.
for (const state of ['changes_requested', 'INVENTED']) {
  test(`review state ${state} makes reviews unknown`, () => {
    const reviews = page([{ id: 'r1', state, body: 'x', submittedAt: '2026-01-01T00:00:00Z', author: user, commit: { oid: HEAD } }]);
    const { code, data, state: terms } = collect(responses({ pr: { reviews } }));
    expect([code, terms.reviews]).toEqual([2, 'unknown']);
    expect(data.terms[3].evidence.malformed).toEqual(['reviews.nodes.0.state']);
  });
}

// GitHub-nullable fields: a ghost author, a garbage-collected review commit, an auto-merge without a
// timestamp and a deleted requested reviewer are clean, and a null reviewer is not counted as a person.
const ghost = { id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z', author: null, commit: null };
for (const [name, change] of [
  ['a ghost review and comment author with a garbage-collected review commit',
    { reviews: page([ghost]), comments: page([{ body: 'note', author: null }]) }],
  ['auto-merge with a null enabledAt in an active queue',
    { isMergeQueueEnabled: true, ...armed, autoMergeRequest: { enabledAt: null } }],
  ['a deleted requested reviewer', { reviewRequests: page([{ requestedReviewer: null },
    { requestedReviewer: { __typename: 'User', login: 'reviewer-two' } }]) }],
]) {
  test(`GitHub-nullable: ${name} still passes the collector and loads in pr-gate`, () => {
    const { code, data } = collect(responses({ pr: { ...atFixture([run('ci')]), ...change } }));
    expect([code, data.blockers]).toEqual([0, []]);
    const terms = gate(data.prFile);
    for (const term of ['head-match', 'checks', 'reviewers', 'merge-queue']) expect(terms[term].status).toBe('pass');
    if (name.includes('reviewer')) expect(data.prFile.requestedReviewers).toEqual(['reviewer-two']);
  });
}

// A read for another pull request, repository or host is not evidence for the requested one.
// The blocker names the mismatched field and never the requested or returned value.
const otherPr = { out: JSON.stringify(liveRead({ number: 9, url: 'https://github.com/example/repo/pull/9' })) };
const otherRepo = { out: JSON.stringify(liveRead({}, 'other-owner/other-repo')) };
const otherHost = { out: JSON.stringify(liveRead({ url: 'https://ghe.example.test/example/repo/pull/7' })) };
const unnamed = { out: JSON.stringify({ data: { repository: { pullRequest: pullRequest() } } }) };
for (const [name, read, request, field] of [
  ['two stable responses for PR 9 when PR 8 was requested', otherPr, ['--repo', 'example/repo', '--pr', '8'],
    'number, url number'],
  ['two stable responses for another repository', otherRepo, undefined, 'repository'],
  ['two stable responses from another URL host', otherHost, undefined, 'url'],
  ['two stable responses without repository name or URL', unnamed, undefined, 'repository, url'],
]) {
  test(`returned PR: ${name} exit 2 with a blocker naming ${field}`, () => {
    const { code, data } = live({ pr: read, recheck: read }, request);
    const reason = `pullRequest: returned pull request mismatch: ${field}`;
    expect([code, data?.prFile, allUnknown(data), data?.reads.pullRequest]).toEqual([2, null, true, reason.slice(13)]);
    expect([data.blockers[0], data.terms[0].evidence.reason]).toEqual(['pagination', reason]);
    for (const value of ['other-owner', 'ghe.example.test', '/pull/']) expect(JSON.stringify(data)).not.toContain(value);
  });
}

test('returned PR: a re-read for PR 9 holds every term and keeps the first read', () => {
  const { code, data } = live({ recheck: otherPr });
  expect([code, allUnknown(data), data.prFile?.headRefOid]).toEqual([2, true, HEAD]);
  expect(data.reads).toEqual({ pullRequest: null, recheck: 'returned pull request mismatch: number, url number' });
});

test('returned PR: repository case differences still match', () => {
  const { code, stdout } = live({ pr: { out: JSON.stringify(liveRead({}, 'Example/Repo')) },
    recheck: { out: JSON.stringify(liveRead({}, 'Example/Repo')) } }, ['--repo', 'EXAMPLE/repo', '--pr', '7']);
  expect([code, stdout]).toEqual([0, `${JSON.stringify(onlineOutput(CLEAN_OUTPUT))}\n`]);
});

// The returned URL must be exactly https://github.com/<owner>/<name>/pull/<n> and agree with number,
// nameWithOwner and the request, so a contradictory or coerced URL fails that read and never exits 0 or 1.
const ok = 'https://github.com/example/repo/pull/7';
const withUrl = url => ({ out: JSON.stringify(liveRead({ url })) });
const withoutUrl = { out: JSON.stringify({ data: { repository: { nameWithOwner: 'example/repo',
  pullRequest: pullRequest() } } }) };
const URL_CASES = [
  ['a URL for PR 8', withUrl('https://github.com/example/repo/pull/8'), 'url number'],
  ['a URL for another repository', withUrl('https://github.com/other/repo/pull/7'), 'url repository'],
  ['an array holding the matching URL', withUrl([ok]), 'url'],
  ['an object with a toString key', withUrl({ toString: 0 }), 'url'],
  ['a number URL', withUrl(7), 'url'],
  ['a null URL', withUrl(null), 'url'],
  ['a missing URL', withoutUrl, 'url'],
  ...[['a query', `${ok}?x=1`], ['a fragment', `${ok}#x`], ['a port', 'https://github.com:443/example/repo/pull/7'],
    ['userinfo', 'https://u@github.com/example/repo/pull/7'], ['a percent-escape', 'https://github.com/example/rep%6F/pull/7'],
    ['a trailing slash', `${ok}/`], ['a leading zero', 'https://github.com/example/repo/pull/07'],
    ['sixteen digits', 'https://github.com/example/repo/pull/1234567890123456'], ['http', 'http://github.com/example/repo/pull/7'],
    ['an upper-case host', 'https://GitHub.com/example/repo/pull/7'], ['a trailing newline', `${ok}\n`],
    ['a full-width digit', 'https://github.com/example/repo/pull/\uFF17'], ['a zero-width space', `${ok}\u200B`],
  ].map(([name, url]) => [`a URL with ${name}`, withUrl(url), 'url']),
];
for (const [name, read, field] of URL_CASES) {
  const reason = `returned pull request mismatch: ${field}`;
  test(`returned URL: ${name} on the first read fails that read and exits 2`, () => {
    const { code, data } = live({ pr: read });
    expect([code, data?.prFile, allUnknown(data), data?.reads.pullRequest]).toEqual([2, null, true, reason]);
  });
  test(`returned URL: ${name} on the re-read only fails the re-read and exits 2`, () => {
    const { code, data } = live({ recheck: read });
    expect([code, allUnknown(data), data?.prFile?.headRefOid, data?.reads]).toEqual([2, true, HEAD,
      { pullRequest: null, recheck: reason }]);
  });
}

// Stable on both reads is the reviewer's trigger: the snapshot gate cannot catch it.
for (const [name, read, field] of URL_CASES) {
  test(`returned URL: ${name} on both reads exits 2 naming ${field} and no value`, () => {
    const { code, data } = live({ pr: read, recheck: read });
    expect([code, data?.prFile, data?.reads.pullRequest]).toEqual([2, null, `returned pull request mismatch: ${field}`]);
    for (const value of ['other', '/pull/']) expect(JSON.stringify(data)).not.toContain(value);
  });
}

test('returned URL: owner and name in the URL compare case-insensitively', () => {
  const read = withUrl('https://github.com/Example/REPO/pull/7');
  expect(live({ pr: read, recheck: read }).code).toBe(0);
});

// The request passes the shared grammar before any join: repoSlug on the raw --repo, a decimal --pr for a safe
// positive integer, then the canonical URL through githubPrUrl. A bad coordinate is a usage error before any gh call.
for (const request of [
  ['--repo', '_x/y', '--pr', '7'], ['--repo', './..', '--pr', '7'], ['--repo', 'o', '--pr', 'pull/7'],
  ['--repo', 'example/repo', '--pr', 'pull/7'], ['--repo', 'example/repo', '--pr', '1234567890123456'],
  ['--repo', 'example/repo', '--pr', '07'], ['--repo', `example/${'r'.repeat(101)}`, '--pr', '7'],
  ['--repo', 'ex.ample/repo', '--pr', '7'], ['--repo', 'example/\u212Ait', '--pr', '7'],
]) {
  test(`request: --repo ${request[1].slice(0, 24)} --pr ${request[3]} exits 1 with no gh call`, () => {
    const { code, stdout, calls } = live({}, request);
    expect([code, stdout, calls]).toEqual([1, '', []]);
  });
}

test('request: an opted-in request with no matching runs makes one GET between GraphQL reads', () => {
  const { calls, data } = live({ runs: jsonReply(runs()) }, ciRequest);
  expect(calls).toEqual(['api graphql', runsCall, 'api graphql']);
  expect(data.prFile).toMatchObject({ ciRunsTruncated: false, ciRuns: [] });
});

// Exported collect parses its request the same way: only an absent request is offline, and any other invalid
// explicit request holds every term with one fixed reason that names no value.
const cleanPair = () => ({ pullRequest: liveRead(), recheck: liveRead() });

const SCOPE_REQUEST = { repo: 'example/repo', number: 7 };
const STABLE_SCOPE = { repo: { owner: 'example', name: 'repo' }, pr: '7', baseRefName: 'main' };
const savedPair = (pullRequest, recheck = pullRequest) => ({ pullRequest, recheck });

// Run a Bun CLI probe for the pure export, keeping an undefined result distinct from JSON null.
function probeScopes(cases) {
  const script = `
    import { stableScope } from ${JSON.stringify(cli)};
    const cases = await Bun.stdin.json();
    console.log(JSON.stringify(cases.map(({ reads, request }) => ({ scope: stableScope(reads, request) }))));
  `;
  const result = Bun.spawnSync([process.execPath, '--no-env-file', '--eval', script], {
    cwd: owned, stdin: Buffer.from(JSON.stringify(cases)),
  });
  expect([result.exitCode, result.stderr.toString()]).toEqual([0, '']);
  return JSON.parse(result.stdout.toString()).map(({ scope }) => scope);
}

function* snapshotPaths(value, path = []) {
  yield [path, value];
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) yield* snapshotPaths(child, [...path, key]);
  }
}

function replaceAtPath(read, path, replacement) {
  if (!path.length) return replacement;
  const updated = structuredClone(read);
  const parent = path.slice(0, -1).reduce((node, key) => node[key], updated);
  parent[path.at(-1)] = replacement;
  return updated;
}

function changedLeaf(read, path, value) {
  const alternatives = {
    nameWithOwner: 'Example/Repo', url: 'https://github.com/Example/Repo/pull/7',
    headRefOid: 'c'.repeat(40), baseRefOid: 'c'.repeat(40), oid: 'c'.repeat(40),
    state: { OPEN: 'CLOSED', QUEUED: 'LOCKED', APPROVED: 'COMMENTED', SUCCESS: 'FAILURE' }[value],
  };
  const replacement = alternatives[path.at(-1)] ?? (typeof value === 'boolean' ? !value
    : typeof value === 'number' ? value + 1 : `${value}-changed`);
  return replaceAtPath(read, path, replacement);
}

const fullSnapshot = () => liveRead({ ...armed, ...contexts(run('ci'), status('legacy', 'SUCCESS')),
  reviewRequests: page([{ requestedReviewer: { __typename: 'User', login: 'reviewer-two' } },
    { requestedReviewer: { __typename: 'Team', slug: 'example-team' } }]) });

test('stable scope rejects every queried leaf change in the re-read', () => {
  const read = fullSnapshot();
  const leaves = [...snapshotPaths(read)].filter(([, value]) => value === null || typeof value !== 'object');
  const cases = leaves.map(([path, value]) => ({ reads: savedPair(read, changedLeaf(read, path, value)), request: SCOPE_REQUEST }));
  const [control, ...scopes] = probeScopes([{ reads: savedPair(read), request: SCOPE_REQUEST }, ...cases]);
  const changes = leaves.flatMap(([path], index) => scopes[index] === null ? [] : [[path.join('.'), scopes[index]]]);
  expect(changes).toEqual([]);
  expect(control).toEqual(STABLE_SCOPE);
});

const HOSTILE_VALUES = [
  ['non-callable toString', { toString: 0 }],
  ['non-callable valueOf', { valueOf: 0 }],
  ['array of objects', [{ toString: 0 }]],
  ['nested object', { detail: { toString: 0 } }],
];

for (const readKey of ['pullRequest', 'recheck']) {
  for (const [field, reason] of [['unavailable', 'unavailable: malformed value'], ['httpStatus', 'HTTP malformed value']]) {
    for (const [label, value] of HOSTILE_VALUES) {
      const reads = { ...cleanPair(), [readKey]: { ...liveRead(), [field]: value } };
      test(`hostile ${readKey}.${field} (${label}): stable scope returns null`, () => {
        expect(stableScope(reads, SCOPE_REQUEST)).toBeNull();
      });
      test(`hostile ${readKey}.${field} (${label}): collect returns unknown terms`, () => {
        const { code, data, stderr } = collect(reads);
        expect([code, data?.reads[readKey], allUnknown(data), data?.blockers, stderr])
          .toEqual([2, reason, true, TERM_NAMES, '']);
      });
    }
  }

  test(`hostile path sweep: ${readKey} holds on scalar and container replacements`, () => {
    const read = { ...fullSnapshot(), httpStatus: 200 };
    for (const [path] of snapshotPaths(read)) {
      for (const [label, value] of HOSTILE_VALUES) {
        const reads = { ...savedPair(read), [readKey]: replaceAtPath(read, path, value) };
        const { code, data, stderr } = live({ pr: { out: JSON.stringify(reads.pullRequest) },
          recheck: { out: JSON.stringify(reads.recheck) } });
        const scope = stableScope(reads, SCOPE_REQUEST);
        const location = path.join('.') || 'read root';
        expect([location, label, scope, code, data?.terms.map(({ term }) => term), allUnknown(data), stderr])
          .toEqual([location, label, null, 2, TERM_NAMES, true, '']);
      }
    }
  }, 30_000);
}

for (const value of [{}, { toString: 0 }, { at: 0 }, 7, true]) {
  test(`malformed commits.nodes ${JSON.stringify(value)} exits 2 with JSON terms`, () => {
    const { code, data, stderr } = collect(responses({ pr: { commits: { nodes: value } } }));
    expect([code, data?.terms.map(({ term }) => term), data?.blockers.includes('checks'), stderr])
      .toEqual([2, TERM_NAMES, true, '']);
    expect(data.terms.find(({ term }) => term === 'checks').state).toBe('unknown');
  });
}

for (const [field, raw] of [
  ['httpStatus', '"200"'], ['httpStatus', 'true'], ['httpStatus', 'null'], ['httpStatus', '1e309'],
  ['unavailable', '123'], ['unavailable', 'null'], ['unavailable', 'false'],
]) {
  test(`malformed scalar ${field} ${raw} uses fixed failure text`, () => {
    // Keep an overflowing number on the wire, because JSON.stringify would turn Infinity into null.
    const input = `{"pullRequest":{${JSON.stringify(field)}:${raw}},"recheck":${JSON.stringify(liveRead())}}`;
    const { code, data, stderr } = collect(input);
    const reason = field === 'httpStatus' ? 'HTTP malformed value' : 'unavailable: malformed value';
    expect([code, data?.reads.pullRequest, allUnknown(data), stderr]).toEqual([2, reason, true, '']);
  });
}

for (const value of [null, undefined]) {
  test(`missing saved pair ${value} holds like an empty pair`, () => {
    expect(evaluate(value)).toEqual(evaluate({}));
  });
}

for (const readKey of ['pullRequest', 'recheck']) {
  test(`snapshot own __proto__ field on ${readKey} differs from an absent field`, () => {
    const reads = { ...cleanPair(), [readKey]: liveRead({ ['__proto__']: {} }) };
    const { code, data, stderr } = collect(reads);
    expect([code, allUnknown(data), data?.terms[0].evidence.reason, stableScope(reads, SCOPE_REQUEST), stderr])
      .toEqual([2, true, 'pull request changed during collection: __proto__', null, '']);
  });
}

test('stable scope ignores key order in the re-read', () => {
  const read = liveRead({}, 'Example/Repo');
  const recheck = JSON.parse(JSON.stringify(read, (_key, value) => (value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).reverse()) : value)));
  expect(probeScopes([{ reads: savedPair(read, recheck), request: SCOPE_REQUEST }])).toEqual([STABLE_SCOPE]);
});

test('stable scope keeps the base of a stable merge conflict', () => {
  const baseRefName = 'release/stable';
  const read = liveRead({ baseRefName, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
  expect(probeScopes([{ reads: savedPair(read), request: SCOPE_REQUEST }])).toEqual([{ ...STABLE_SCOPE, baseRefName }]);
});

test('stable scope rejects invalid requests and mismatched returned identities', () => {
  const cases = [
    ['PR 5 for PR 7', savedPair(liveRead({ number: 5, url: 'https://github.com/example/repo/pull/5' }))],
    ['another repository', savedPair(liveRead({ url: 'https://github.com/other/repo/pull/7' }, 'other/repo'))],
    ['URL with another PR number', savedPair(liveRead({ url: 'https://github.com/example/repo/pull/5' }))],
    ['URL with another host', savedPair(liveRead({ url: 'https://example.test/example/repo/pull/7' }))],
    ['invalid request repository', cleanPair(), { ...SCOPE_REQUEST, repo: 'example/..' }],
    ['invalid request number', cleanPair(), { ...SCOPE_REQUEST, number: '7' }],
    ['missing request', cleanPair(), null],
  ];
  expectRejectedScopes(cases);
});

test('stable scope rejects unavailable reads, malformed fields, bad numbers and invalid branches', () => {
  const cases = [
    ['missing pair', null],
    ['missing re-read', savedPair(liveRead(), null)],
    ['failed first read', savedPair({ httpStatus: 403 }, liveRead())],
    ['failed re-read', savedPair(liveRead(), { errors: [{ type: 'FORBIDDEN' }] })],
    ['repeated malformed field', savedPair(liveRead({ comments: page([{ body: false, author: user }]) }))],
    ['omitted field', savedPair(liveRead({ isDraft: undefined }))],
    ...[0, -1, 2 ** 53].map(number => [`returned number ${number}`, savedPair(liveRead({ number }))]),
    ...['release/.locked', 'release/a.lock', 'release//stable'].map(baseRefName => [baseRefName, savedPair(liveRead({ baseRefName }))]),
  ];
  expectRejectedScopes(cases);
});

function expectRejectedScopes(cases) {
  const scopes = probeScopes(cases.map(([, reads, request = SCOPE_REQUEST]) => ({ reads, request })));
  expect(cases.map(([label], index) => [label, scopes[index]])).toEqual(cases.map(([label]) => [label, null]));
}

const INVALID = 'invalid request';
for (const [name, request] of [
  ['an array repo', { repo: ['example/repo'], number: 7 }], ['a number repo', { repo: 7, number: 7 }],
  ['an invalid slug', { repo: '_x/y', number: 7 }], ['a Kelvin-sign slug', { repo: 'example/\u212Ait', number: 7 }],
  ['a string number', { repo: 'example/repo', number: '7' }], ['zero', { repo: 'example/repo', number: 0 }],
  ['a negative number', { repo: 'example/repo', number: -7 }], ['a fraction', { repo: 'example/repo', number: 7.5 }],
  ['an unsafe number', { repo: 'example/repo', number: 2 ** 53 }],
  ['a 16-digit number', { repo: 'example/repo', number: 1234567890123456 }],
  ['a missing number', { repo: 'example/repo' }], ['an empty object', {}], ['a string request', 'example/repo'],
  ['an array request', ['example/repo', 7]], ['false', false], ['zero as the request', 0],
]) {
  test(`request: exported collect with ${name} holds every term with a fixed reason`, () => {
    const result = evaluate(cleanPair(), request);
    expect([result.prFile, result.reads, result.blockers]).toEqual([null, { pullRequest: INVALID, recheck: INVALID }, TERM_NAMES]);
    expect(result.terms).toEqual(TERM_NAMES.map(term => ({ term, state: 'unknown', evidence: { reason: INVALID } })));
  });
}

for (const [name, request] of [['undefined', undefined], ['null', null], ['a valid request', { repo: 'example/repo', number: 7 }],
  ['an upper-case valid request', { repo: 'EXAMPLE/Repo', number: 7 }]]) {
  test(`request: exported collect with ${name} keeps the clean result`, () => {
    expect(evaluate(cleanPair(), request)).toMatchObject({ blockers: [], reads: { pullRequest: null, recheck: null } });
  });
}

// Returned fields pass the shared grammar before any comparison, and owner/name fold ASCII A-Z only, so a
// Unicode letter whose case mapping lands on ASCII (the Kelvin sign) never matches.
const kelvin = { out: JSON.stringify(liveRead({ url: 'https://github.com/example/kit/pull/7' }, 'example/\u212Ait')) };
const kitRequest = ['--repo', 'example/kit', '--pr', '7'];
for (const [where, calls] of [['the first read', { pr: kelvin, recheck: { out: kelvin.out.replace('\u212A', 'k') } }],
  ['the re-read', { pr: { out: kelvin.out.replace('\u212A', 'k') }, recheck: kelvin }], ['both reads', { pr: kelvin, recheck: kelvin }]]) {
  test(`returned fields: a Kelvin-sign nameWithOwner on ${where} exits 2 naming repository`, () => {
    const { code, data, stdout } = live(calls, kitRequest);
    const failed = Object.values(data.reads).filter(Boolean);
    expect([code, failed.length > 0, failed.every(read => read === 'returned pull request mismatch: repository')])
      .toEqual([2, true, true]);
    expect(stdout).not.toContain('\u212A');
  });
}

// One read built from identity fields; the rest of the snapshot is the clean fixture.
const identity = ({ nameWithOwner, url, number = 7 }) => ({ data: { repository: { nameWithOwner,
  pullRequest: pullRequest({ number, url }) } } });
const canonicalUrl = (owner, name, pr = '7') => `https://github.com/${owner}/${name}/pull/${pr}`;
const PLACEMENTS = ['first read', 're-read', 'both reads'];
const place = (where, bad, good) => ({ pullRequest: where === 're-read' ? good : bad, recheck: where === 'first read' ? good : bad });
// Pass means the placed read(s) did not fail, and on both reads that nothing blocks.
const passed = (result, where) => (where === 're-read' ? result.reads.recheck === null
  : where === 'first read' ? result.reads.pullRequest === null : result.blockers.length === 0);

for (const [name, number] of [['a string', '7'], ['a fraction', 7.5], ['zero', 0], ['a negative', -7],
  ['sixteen digits', 1e15], ['null', null], ['an array', [7]]]) {
  for (const where of PLACEMENTS) {
    test(`returned fields: number as ${name} on ${where} fails that read naming number`, () => {
      const good = identity({ nameWithOwner: 'example/repo', url: canonicalUrl('example', 'repo') });
      const result = evaluate(place(where, identity({ nameWithOwner: 'example/repo', url: canonicalUrl('example', 'repo'), number }),
        good), { repo: 'example/repo', number: 7 });
      expect(passed(result, where)).toBe(false);
      expect(Object.values(result.reads).filter(Boolean)[0]).toStartWith('returned pull request mismatch: number');
    });
  }
}

// Explicit per-test sweep timeouts, at least 3x the slowest time measured on io under Bun 1.3.14 (oracle 1.33 s,
// look-alikes 3 ms), because CI also runs that slower Bun and the default per-test timeout is 5 s.
const LOOKALIKE_TIMEOUT_MS = 15_000;
const ORACLE_TIMEOUT_MS = 30_000;

// Look-alike bases share k, s and i, so the shared vectors collide with them under lower- and upper-case folds.
const BASES = [['kit', 'sit'], ['ink', 'oak']];
const SLOTS = [
  ['nameWithOwner owner', 'repository', (owner, name, bad) => ({ nameWithOwner: `${bad(owner)}/${name}`, url: canonicalUrl(owner, name) })],
  ['nameWithOwner name', 'repository', (owner, name, bad) => ({ nameWithOwner: `${owner}/${bad(name)}`, url: canonicalUrl(owner, name) })],
  ['url owner', 'url', (owner, name, bad) => ({ nameWithOwner: `${owner}/${name}`, url: canonicalUrl(bad(owner), name) })],
  ['url name', 'url', (owner, name, bad) => ({ nameWithOwner: `${owner}/${name}`, url: canonicalUrl(owner, bad(name)) })],
  ['url digits', 'url', (owner, name, bad) => ({ nameWithOwner: `${owner}/${name}`, url: canonicalUrl(owner, name, bad('7')) })],
];
for (const [owner, name] of BASES) {
  const request = { repo: `${owner}/${name}`, number: 7 };
  const good = identity({ nameWithOwner: `${owner}/${name}`, url: canonicalUrl(owner, name) });
  for (const [slot, field, build] of SLOTS) {
    for (const where of PLACEMENTS) {
      test(`look-alikes: every shared vector in ${slot} of ${owner}/${name} on ${where} fails naming ${field} and no value`, () => {
        const leaks = [];
        for (const vector of LOOKALIKES) {
          const read = identity(build(owner, name, value => applyLookalike(vector, value)));
          const result = evaluate(place(where, read, good), request);
          const reason = Object.values(result.reads).find(Boolean);
          const shown = JSON.stringify(result);
          if (passed(result, where) || reason !== `returned pull request mismatch: ${field}` || shown.includes(`${owner}/`)
            || shown.includes(`/${name}`)) leaks.push(vector.name);
        }
        expect(leaks).toEqual([]);
      }, LOOKALIKE_TIMEOUT_MS);
    }
  }
  test(`look-alikes: ASCII case variants of ${owner}/${name} pass on both reads`, () => {
    const upper = `${owner.toUpperCase()}/${name[0].toUpperCase()}${name.slice(1)}`;
    const read = identity({ nameWithOwner: upper, url: canonicalUrl(`${owner[0].toUpperCase()}${owner.slice(1)}`, name.toUpperCase()) });
    expect(evaluate({ pullRequest: read, recheck: read }, request).blockers).toEqual([]);
    expect(evaluate({ pullRequest: good, recheck: good }, { repo: upper, number: 7 }).blockers).toEqual([]);
  });
}

// Oracle sweep: every UTF-16 code unit at every owner and name position, in nameWithOwner and in the URL. A read
// passes only when the value is ASCII-fold-equal to the request. The oracle folds by code and shares nothing with
// the collector, so a lower-case, upper-case or NFKC comparator fails it.
const asciiLower = unit => (unit >= 0x41 && unit <= 0x5a ? unit + 0x20 : unit);
const SNAPSHOT = pullRequest();
const fastRead = (nameWithOwner, url) => ({ data: { repository: { nameWithOwner, pullRequest: { ...SNAPSHOT, url } } } });
// A read's verdict comes only from its own decode, so a partner read that fails at once yields the same verdict as
// the valid one. Each test proves that on anchor cases with the valid partner, then sweeps with the failed partner
// so the valid read is not decoded again for every case.
const FAILED_PARTNER = { unavailable: 'partner read not evaluated' };
const anchorUnits = original => [original, original - 0x20, 0x212a, 0x17f, 0x131, 0x130, 0x2f, 0x78];
for (const [owner, name] of BASES) {
  const slug = `${owner}/${name}`, request = { repo: slug, number: 7 }, good = fastRead(slug, canonicalUrl(owner, name));
  for (const [field, build] of [['nameWithOwner', (o, n) => fastRead(`${o}/${n}`, canonicalUrl(owner, name))],
    ['url', (o, n) => fastRead(slug, canonicalUrl(o, n))]]) {
    for (const where of PLACEMENTS) {
      test(`oracle: every code unit at every owner and name position of ${field} for ${slug} on ${where}`, () => {
        const readAt = (position, unit) => {
          const value = slug.slice(0, position) + String.fromCharCode(unit) + slug.slice(position + 1);
          return build(value.slice(0, owner.length), value.slice(owner.length + 1));
        };
        const verdict = (read, partner) => passed(evaluate(place(where, read, partner), request), where);
        const wrong = [], partnerDependent = [];
        let cases = 0;
        for (let position = 0; position < slug.length; position++) {
          if (position === owner.length) continue;
          const original = asciiLower(slug.charCodeAt(position));
          for (const unit of anchorUnits(original)) {
            if (verdict(readAt(position, unit), good) !== verdict(readAt(position, unit), FAILED_PARTNER)) partnerDependent.push(unit);
          }
          for (let unit = 0; unit <= 0xffff; unit++, cases++) {
            if (verdict(readAt(position, unit), FAILED_PARTNER) !== (asciiLower(unit) === original)) {
              wrong.push(`${position}:U+${unit.toString(16).padStart(4, '0')}`);
            }
          }
        }
        expect([cases, partnerDependent, wrong.length, wrong.slice(0, 8)]).toEqual([6 * 0x10000, [], 0, []]);
      }, ORACLE_TIMEOUT_MS);
    }
  }
}

// gh stdout is decoded as strict UTF-8, so invalid bytes or a byte order mark fail that read with a fixed reason
// instead of becoming U+FFFD that both reads agree on.
const UTF8_REASON = 'unavailable: gh output is not valid UTF-8';
const cleanJson = JSON.stringify(liveRead());
const cut = cleanJson.indexOf('Synthetic');
const withBytes = bytes => ({ out: Buffer.concat([Buffer.from(cleanJson.slice(0, cut)), Buffer.from(bytes),
  Buffer.from(cleanJson.slice(cut))]) });
for (const [name, bad] of [['an invalid byte', withBytes([0xff])], ['an overlong solidus', withBytes([0xc0, 0xaf])],
  ['an encoded lone surrogate', withBytes([0xed, 0xa0, 0x80])], ['a truncated sequence', withBytes([0xe2, 0x82])],
  ['a byte order mark', { out: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(cleanJson)]) }]]) {
  for (const [where, calls] of [['the first read', { pr: bad }], ['the re-read', { recheck: bad }], ['both reads', { pr: bad, recheck: bad }]]) {
    test(`utf-8: ${name} in gh stdout on ${where} fails that read with a fixed reason`, () => {
      const { code, data } = live(calls);
      const expected = { pullRequest: 'pr' in calls ? UTF8_REASON : null, recheck: 'recheck' in calls ? UTF8_REASON : null };
      expect([code, data?.reads, allUnknown(data)]).toEqual([2, expected, true]);
    });
  }
}
