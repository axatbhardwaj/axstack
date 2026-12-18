import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';

const root = `${import.meta.dir}/../..`;
const cli = `${root}/skills/axstack/scripts/forge-collect.js`;
const owned = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/forge-collect-`);
afterAll(() => rmSync(owned, { recursive: true, force: true }));

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const user = { login: 'reviewer-one', __typename: 'User' };
const page = (nodes, hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const run = (name, conclusion = 'SUCCESS', status = 'COMPLETED') => ({ __typename: 'CheckRun', name, status, conclusion });
const gql = pullRequest => ({ data: { repository: { pullRequest } } });
const settings = { allow_merge_commit: true, allow_squash_merge: true, allow_rebase_merge: true };

function pullRequest(change = {}) {
  const head = change.headRefOid ?? HEAD;
  return {
    number: 7, headRefOid: head, baseRefOid: BASE, baseRefName: 'main', body: 'Synthetic change.',
    reviewDecision: 'APPROVED', autoMergeRequest: null, mergeQueueEntry: null,
    reviewRequests: page([{ requestedReviewer: { __typename: 'User', login: 'reviewer-two' } }]),
    reviews: page([{ id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z',
      author: user, commit: { oid: head } }]),
    comments: page([{ body: 'note', author: user }]),
    reviewThreads: page([{ isResolved: true }]),
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: page([run('ci')]) } } }] },
    ...change,
  };
}

function responses({ pr = {}, repository = settings, rules = [], recheck } = {}) {
  const first = pullRequest(pr);
  const { headRefOid, baseRefOid, baseRefName } = first;
  return { pullRequest: gql(first), repository, rules, recheck: recheck ?? gql({ headRefOid, baseRefOid, baseRefName }) };
}

function collect(input, ...args) {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'collect', '--input', '-', '--json', ...args], {
    cwd: owned, stdin: Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
  });
  const stdout = result.stdout.toString();
  const data = stdout.startsWith('{') ? JSON.parse(stdout) : null;
  const state = Object.fromEntries((data?.terms ?? []).map(({ term, state }) => [term, state]));
  return { code: result.exitCode, stderr: result.stderr.toString(), data, state };
}

const contexts = (...nodes) => ({ commits: { nodes: [{ commit: { oid: HEAD, statusCheckRollup: { contexts: page(nodes) } } }] } });

test('prFile carries the pr-gate --pr-file fields from the forge', () => {
  const { data } = collect(responses());
  expect(data.prFile).toEqual({
    headRefOid: HEAD, baseRefOid: BASE, body: 'Synthetic change.',
    requestedReviewers: ['reviewer-two'], requestedTeams: [],
    checks: [{ name: 'ci', status: 'COMPLETED', conclusion: 'SUCCESS' }], checksTruncated: false,
    unresolvedThreads: 0,
    reviews: [{ id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z', author: user, commit: { oid: HEAD } }],
    reviewsTruncated: false,
    comments: [{ body: 'note', author: user }], commentsTruncated: false,
    mergeQueueEnabled: false, autoMergeEnabled: false, mergeQueueEntry: null,
  });
});

test('a status context maps to a check and team requests stay separate', () => {
  const pr = { ...contexts({ __typename: 'StatusContext', context: 'legacy', state: 'PENDING' }),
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

for (const [name, recheck] of [
  ['a moved head', gql({ headRefOid: 'c'.repeat(40), baseRefOid: BASE, baseRefName: 'main' })],
  ['a moved base', gql({ headRefOid: HEAD, baseRefOid: 'c'.repeat(40), baseRefName: 'main' })],
  ['a retargeted base branch', gql({ headRefOid: HEAD, baseRefOid: BASE, baseRefName: 'next' })],
  ['a missing re-read', null],
]) {
  test(`head-base is unknown after ${name}`, () => {
    const input = responses();
    input.recheck = recheck;
    const { code, data, state } = collect(input);
    expect([code, state['head-base']]).toEqual([2, 'unknown']);
    expect(data.blockers).toContain('head-base');
  });
}

for (const [expected, pr] of [
  ['fail', contexts(run('ci'), run('lint', 'FAILURE'))],
  ['fail', contexts({ __typename: 'StatusContext', context: 'legacy', state: 'ERROR' })],
  ['unknown', contexts(run('ci'), run('lint', null, 'IN_PROGRESS'))],
  ['fail', contexts()],
  ['unknown', { commits: { nodes: [{ commit: { oid: 'c'.repeat(40), statusCheckRollup: null } }] } }],
]) {
  test(`checks ${expected}: ${JSON.stringify(pr).slice(0, 90)}`, () => {
    expect(collect(responses({ pr })).state.checks).toBe(expected);
  });
}

for (const [expected, change] of [
  ['fail', { reviewDecision: 'CHANGES_REQUESTED' }],
  ['fail', { reviewDecision: 'REVIEW_REQUIRED' }],
  ['fail', { reviewDecision: null, reviews: page([{ id: 'r2', state: 'CHANGES_REQUESTED', body: 'no', author: user, commit: { oid: HEAD } }]) }],
  ['pass', { reviewDecision: null }],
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

for (const [name, input] of [
  ['non-JSON input', '{'],
  ['a GraphQL error', { ...responses(), pullRequest: { errors: [{ message: 'Could not resolve' }] } }],
  ['a missing pull request', { ...responses(), pullRequest: gql(null) }],
  ['an invalid head', responses({ pr: { headRefOid: 'not-a-sha' } })],
]) {
  test(`${name} is invalid input`, () => {
    const { code, stderr, data } = collect(input);
    expect([code, data]).toEqual([1, null]);
    expect(stderr).toStartWith('forge-collect: ');
  });
}

function git(repo, ...args) {
  const result = Bun.spawnSync(gitArgv('-C', repo, ...args), {
    env: { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` },
  });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  return result.stdout.toString().trim();
}

test('prFile loads in pr-gate facts --pr-file with no schema error', () => {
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
  const head = commit('feature.txt', 'feat: add feature');
  const pr = { headRefOid: head, baseRefOid: base, reviews: page([]), commits: { nodes: [{ commit: { oid: head,
    statusCheckRollup: { contexts: page([run('ci')]) } } }] } };
  const { data } = collect(responses({ pr }));
  const prFile = `${owned}/pr.json`;
  writeFileSync(prFile, JSON.stringify(data.prFile));
  const gate = Bun.spawnSync([process.execPath, '--no-env-file', `${root}/skills/axstack/scripts/pr-gate.js`, 'facts',
    '--repo', repo, '--base', base, '--head', head, '--pr-file', prFile, '--effect', 'below-staging', '--json'],
  { cwd: owned, env: { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` } });
  expect(gate.stderr.toString()).toBe('');
  expect(gate.exitCode).toBe(2);
  const { terms } = JSON.parse(gate.stdout.toString());
  for (const term of ['head-match', 'checks', 'reviewers', 'merge-queue', 'pr-body']) expect(terms[term].status).toBe('pass');
  expect(terms['cross-lab-review'].evidence.reason).toBe('missing author labs');
});
