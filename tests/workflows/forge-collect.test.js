import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    reviewDecision: 'APPROVED', autoMergeRequest: null, mergeQueueEntry: null, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
    state: 'OPEN', isDraft: false,
    reviewRequests: page([{ requestedReviewer: { __typename: 'User', login: 'reviewer-two' } }]),
    reviews: page([{ id: 'r1', state: 'APPROVED', body: 'ok', submittedAt: '2026-01-01T00:00:00Z',
      author: user, commit: { oid: head } }]),
    comments: page([{ body: 'note', author: user }]),
    reviewThreads: page([{ isResolved: true }]),
    commits: { nodes: [{ commit: { oid: head, statusCheckRollup: { contexts: page([run('ci')]) } } }] },
    ...change,
  };
}

// The re-read echoes the identity and verdict fields the first read carried.
const SNAPSHOT = ['headRefOid', 'baseRefOid', 'baseRefName', 'state', 'isDraft', 'mergeable', 'mergeStateStatus', 'reviewDecision'];
const reread = pr => Object.fromEntries(SNAPSHOT.filter(key => key in pr).map(key => [key, pr[key]]));

function responses({ pr = {}, repository = settings, rules = [], recheck } = {}) {
  const first = pullRequest(pr);
  return { pullRequest: gql(first), repository, rules, recheck: recheck ?? gql(reread(first)) };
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
  const result = Bun.spawnSync([process.execPath, '--no-env-file', `${root}/skills/axstack/scripts/pr-gate.js`, 'facts',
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

const rule = (type, parameters) => ({ type, ruleset_source_type: 'Repository', ruleset_source: 'example/repo',
  ruleset_id: 1, ...(parameters && { parameters }) });
const queue = (merge_method = 'MERGE') => rule('merge_queue', { merge_method, grouping_strategy: 'ALLGREEN' });

test('a clean PR passes every term in order, exits 0 and grants nothing', () => {
  const { code, data } = collect(responses({ rules: [rule('deletion'), rule('non_fast_forward')] }));
  expect(code).toBe(0);
  expect(data).toMatchObject({ schemaVersion: 1, tool: 'forge-collect', mode: 'collect', grantsAuthority: false, blockers: [] });
  expect(data.terms.map(({ term, state }) => `${term} ${state}`)).toEqual(['pagination', 'head-base', 'checks', 'reviews',
    'threads', 'merge-method', 'rulesets', 'merge-queue', 'merge-state'].map(term => `${term} pass`));
});

test('a linear-history ruleset names merge-method as the real blocker', () => {
  const { code, data, state } = collect(responses({ rules: [rule('required_linear_history')] }));
  expect([code, data.blockers, state.rulesets]).toEqual([2, ['merge-method'], 'pass']);
  expect(data.terms[5].evidence.reasons).toEqual(['required_linear_history']);
});

for (const [name, change, reason] of [
  ['settings without merge commits', { repository: { ...settings, allow_merge_commit: false } }, 'allow_merge_commit'],
  ['squash-only pull request rules', { rules: [rule('pull_request', { allowed_merge_methods: ['squash'] })] }, 'allowed_merge_methods'],
  ['a squash merge queue', { rules: [queue('SQUASH')] }, 'merge_queue'],
]) {
  test(`merge-method fails for ${name}`, () => {
    const { state, data } = collect(responses(change));
    expect(state['merge-method']).toBe('fail');
    expect(data.terms[5].evidence.reasons).toEqual([reason]);
  });
}

for (const status of [403, 404]) {
  test(`HTTP ${status} on settings makes merge-method unknown, never pass`, () => {
    const { code, state } = collect(responses({ repository: { httpStatus: status } }));
    expect([code, state['merge-method'], state.rulesets]).toEqual([2, 'unknown', 'pass']);
  });

  test(`HTTP ${status} on rulesets hides no restriction behind green checks`, () => {
    const { code, data, state } = collect(responses({ rules: { httpStatus: status } }));
    expect([code, state.checks, state['merge-method'], state.rulesets, state['merge-queue']])
      .toEqual([2, 'pass', 'unknown', 'unknown', 'unknown']);
    expect(data.blockers).toEqual(['merge-method', 'rulesets', 'merge-queue']);
    expect(data.prFile.mergeQueueEnabled).toBeNull();
  });
}

for (const [name, change, reason] of [
  ['settings 403 beside linear history', { repository: { httpStatus: 403 }, rules: [rule('required_linear_history')] },
    'required_linear_history'],
  ['rules 403 beside settings without merge commits', { repository: { ...settings, allow_merge_commit: false },
    rules: { httpStatus: 403 } }, 'allow_merge_commit'],
]) {
  test(`${name} leaves merge-method unknown and keeps the proven restriction`, () => {
    const { code, data, state } = collect(responses(change));
    expect([code, state['merge-method']]).toEqual([2, 'unknown']);
    expect(data.terms[5].evidence.reasons).toEqual([reason]);
  });
}

test('a full page of rules may continue, so rulesets is unknown', () => {
  const { state } = collect(responses({ rules: Array.from({ length: 100 }, () => rule('deletion')) }));
  expect(state.rulesets).toBe('unknown');
});

for (const [expected, rules, field, value] of [
  ['fail', [rule('required_status_checks', { required_status_checks: [{ context: 'ci' }, { context: 'deploy' }] })],
    'missing', ['deploy']],
  ['pass', [rule('required_status_checks', { required_status_checks: [{ context: 'ci' }] })], 'missing', []],
  ['unknown', [rule('update')], 'unevaluated', ['update']],
  ['unknown', [rule('required_signatures'), rule('future_rule')], 'unevaluated', ['required_signatures', 'future_rule']],
]) {
  test(`rulesets ${expected} for ${rules.map(({ type }) => type).join(', ')}`, () => {
    const { state, data } = collect(responses({ rules }));
    expect(state.rulesets).toBe(expected);
    expect(data.terms[6].evidence[field]).toEqual(value);
  });
}

for (const [expected, pr] of [
  ['fail', { autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' }, mergeQueueEntry: null }],
  ['fail', { mergeQueueEntry: { state: 'UNMERGEABLE', position: 0 } }],
  ['pass', { autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' }, mergeQueueEntry: { state: 'QUEUED', position: 1 } }],
  ['pass', {}],
]) {
  test(`merge-queue ${expected} for ${JSON.stringify(pr)}`, () => {
    const { state, data } = collect(responses({ pr, rules: [queue()] }));
    expect([state['merge-queue'], state['merge-method'], data.prFile.mergeQueueEnabled]).toEqual([expected, 'pass', true]);
    expect(data.prFile.autoMergeEnabled).toBe(!!pr.autoMergeRequest);
  });
}

test('help names every gh endpoint, the input schema and no writes', () => {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, '--help'], { cwd: owned });
  const help = result.stdout.toString();
  expect(result.exitCode).toBe(0);
  for (const text of ['gh api graphql', 'gh api repos/OWNER/NAME', 'rules/branches/BASE', '--input FILE', 'httpStatus',
    'No writes', 'never grants authority', 'unexplained', 'isDraft',
    ...['pagination', 'head-base', 'merge-method', 'rulesets', 'merge-queue', 'merge-state']]) {
    expect(help).toContain(text);
  }
});

for (const args of [['--repo', 'example/repo'], ['--repo', 'not a repo', '--pr', '1'], ['--input', '-', '--pr', '1'], ['--bogus']]) {
  test(`usage error exits 1: ${args.join(' ')}`, () => {
    const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'collect', ...args], { cwd: owned, stdin: Buffer.from('{}') });
    expect([result.exitCode, result.stdout.toString()]).toEqual([1, '']);
  });
}

const APP = 15368;
const appRun = (name, appId, conclusion = 'SUCCESS') => ({ ...run(name, conclusion), checkSuite: { app: { databaseId: appId } } });
const required = (...checks) => [rule('required_status_checks', { strict_required_status_checks_policy: false,
  required_status_checks: checks })];

for (const [name, nodes, checks, expected, field, value] of [
  ['another integration', [appRun('ci', 999)], [{ context: 'ci', integration_id: APP }], 'fail', 'missing', ['ci']],
  ['the required integration', [appRun('ci', 999), appRun('ci', APP)], [{ context: 'ci', integration_id: APP }], 'pass', 'missing', []],
  ['a check run without provenance', [run('ci')], [{ context: 'ci', integration_id: APP }], 'unknown', 'unproven', ['ci']],
  ['a status context', [{ __typename: 'StatusContext', context: 'ci', state: 'SUCCESS' }], [{ context: 'ci', integration_id: APP }],
    'unknown', 'unproven', ['ci']],
  ['a skipped required check', [run('build'), run('ci', 'SKIPPED')], [{ context: 'ci' }], 'fail', 'missing', ['ci']],
  ['a neutral required check', [run('build'), run('ci', 'NEUTRAL')], [{ context: 'ci' }], 'fail', 'missing', ['ci']],
  ['a pending required check', [run('build'), run('ci', null, 'IN_PROGRESS')], [{ context: 'ci' }], 'unknown', 'pending', ['ci']],
]) {
  test(`required checks are ${expected} for ${name}`, () => {
    const { code, data, state } = collect(responses({ pr: contexts(...nodes), rules: required(...checks) }));
    expect([state.rulesets, code]).toEqual([expected, expected === 'pass' ? 0 : 2]);
    expect(data.terms[6].evidence[field]).toEqual(value);
  });
}

for (const [expected, change] of [
  ['fail', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }],
  ['fail', { mergeable: 'MERGEABLE', mergeStateStatus: 'DIRTY' }],
  ['unknown', { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' }],
  ['unknown', { mergeable: undefined }],
]) {
  test(`head-base is ${expected} for ${JSON.stringify(change)}`, () => {
    const { code, data, state } = collect(responses({ pr: change }));
    expect([code, state['head-base'], data.blockers[0]]).toEqual([2, expected, 'head-base']);
  });
}

const strict = [rule('required_status_checks', { strict_required_status_checks_policy: true,
  required_status_checks: [{ context: 'ci' }] })];
for (const [expected, rules, mergeStateStatus] of [
  ['fail', strict, 'BEHIND'], ['unknown', strict, 'BLOCKED'], ['unknown', strict, 'UNKNOWN'],
  ['unknown', strict, undefined], ['pass', strict, 'CLEAN'], ['unknown', [], 'BEHIND'],
]) {
  test(`rulesets is ${expected} for ${mergeStateStatus} with ${rules.length ? 'a strict' : 'no'} rule`, () => {
    const { code, data, state } = collect(responses({ pr: { mergeStateStatus }, rules }));
    expect([state.rulesets, code]).toEqual([expected, expected === 'pass' ? 0 : 2]);
    // An omitted field fails the snapshot gate, so its first-read value moves to evidence.stale.
    const { evidence } = data.terms[6];
    expect(evidence.mergeStateStatus ?? evidence.stale?.mergeStateStatus).toBe(mergeStateStatus ?? null);
  });
}

for (const [name, rules] of [['a visible required check', [{ context: 'ci' }]], ['an unseen required check', [{ context: 'deploy' }]]]) {
  test(`truncated checks leave ${name} unknown in rulesets and pr-gate`, () => {
    const pr = atFixture([run('ci')]);
    pr.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo.hasNextPage = true;
    const { data, state } = collect(responses({ pr, rules: required(...rules) }));
    expect([state.checks, state.rulesets]).toEqual(['unknown', 'unknown']);
    expect(gate(data.prFile).checks.status).toBe('unknown');
  });
}

test('a rollup from another commit proves no ruleset or pr-gate check', () => {
  const { data, state } = collect(responses({ pr: atFixture([run('ci')], 'c'.repeat(40)), rules: required({ context: 'ci' }) }));
  expect([state.checks, state.rulesets]).toEqual(['unknown', 'unknown']);
  expect(data.prFile.checks).toBeNull();
  expect(gate(data.prFile).checks.status).toBe('unknown');
});

for (const [name, change] of [
  ['an omitted autoMergeRequest', { autoMergeRequest: undefined }],
  ['an invalid autoMergeRequest', { autoMergeRequest: 'armed' }],
  ['an omitted mergeQueueEntry', { mergeQueueEntry: undefined }],
  ['a queue entry without state', { mergeQueueEntry: { position: 1 } }],
  ['a queue entry with an unknown state', { mergeQueueEntry: { state: 'PAUSED', position: 1 } }],
]) {
  test(`an active queue with ${name} is unknown, and pr-gate holds too`, () => {
    const { code, data, state } = collect(responses({ pr: change, rules: [queue()] }));
    expect([code, state['merge-queue']]).toEqual([2, 'unknown']);
    expect(data.prFile.mergeQueueEnabled).toBeNull();
  });
}

test('without a queue rule omitted queue fields do not block', () => {
  const { code, state } = collect(responses({ pr: { autoMergeRequest: undefined, mergeQueueEntry: undefined } }));
  expect([code, state['merge-queue']]).toEqual([0, 'pass']);
});

for (const [name, denial] of [['HTTP 403', { httpStatus: 403 }],
  ['a FORBIDDEN GraphQL error', { data: { repository: null }, errors: [{ type: 'FORBIDDEN', message: 'denied' }] }]]) {
  test(`a pull request read denied by ${name} exits 2 with every term unknown`, () => {
    const input = { ...responses({ repository: { ...settings, allow_merge_commit: false } }), pullRequest: denial };
    const { code, stderr, data } = collect(input);
    expect([code, stderr, data.prFile, data.grantsAuthority]).toEqual([2, '', null, false]);
    expect(data.terms.map(({ term, state }) => `${term} ${state}`)).toEqual(['pagination', 'head-base', 'checks', 'reviews',
      'threads', 'merge-method', 'rulesets', 'merge-queue', 'merge-state'].map(term => `${term} unknown`));
    expect(data.blockers).toHaveLength(9);
    expect(data.terms[5].evidence.reasons).toEqual(['allow_merge_commit']);
  });
}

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
const armed = { autoMergeRequest: { enabledAt: '2026-01-01T00:00:00Z' }, mergeQueueEntry: { state: 'QUEUED', position: 1 } };

for (const [baseline, pr, rules] of [['no rules', {}, []], ['a non-strict check', {}, required({ context: 'ci' })],
  ['a strict check', {}, strict], ['an active queue', armed, [queue()]]]) {
  test(`clean oracle: ${baseline} positive control exits 0`, () => {
    const { code, data } = collect(responses({ pr, rules }));
    expect([code, data.blockers, data.terms.at(-1).term]).toEqual([0, [], 'merge-state']);
  });
  for (const [field, values] of Object.entries(sweep)) {
    for (const [value, expected] of values) {
      const label = value === MISSING ? 'missing' : JSON.stringify(value);
      test(`clean oracle: ${baseline} with ${field} ${label} makes merge-state ${expected}`, () => {
        const { code, data, state } = collect(responses({ pr: { ...pr, [field]: value }, rules }));
        expect([state['merge-state'], code]).toEqual([expected, expected === 'pass' ? 0 : 2]);
        const only = data.blockers.length === 1 && data.blockers[0] === 'merge-state';
        expect(data.terms.at(-1).evidence.unexplained === true).toBe(only);
        if (data.blockers.length > 1) expect(data.blockers[0]).not.toBe('merge-state');
      });
    }
  }
}

for (const [initial, change] of [['CONFLICTING', { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }], ['CLEAN', {}]]) {
  for (const [name, recheck] of [
    ['a moved head', again => gql({ ...again, headRefOid: 'c'.repeat(40) })],
    ['a moved base', again => gql({ ...again, baseRefOid: 'c'.repeat(40) })],
    ['a retargeted base', again => gql({ ...again, baseRefName: 'next' })],
    ['a missing re-read', () => null],
    ['a 403 re-read', () => ({ httpStatus: 403 })],
    ['a changed verdict at the same SHAs', again => gql({ ...again, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED' })],
  ]) {
    test(`snapshot: initial ${initial} with ${name} makes every PR-state term unknown`, () => {
      const input = responses({ pr: change });
      input.recheck = recheck(input.recheck.data.repository.pullRequest);
      const { code, data, state } = collect(input);
      expect([code, state['head-base'], state.reviews, state.rulesets, state['merge-state']])
        .toEqual([2, 'unknown', 'unknown', 'unknown', 'unknown']);
      expect(data.terms[1].evidence.stale).toMatchObject({ headRefOid: HEAD, mergeStateStatus: change.mergeStateStatus ?? 'CLEAN' });
    });
  }
}

test('snapshot: a stable CONFLICTING verdict still fails head-base', () => {
  const { data, state } = collect(responses({ pr: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } }));
  expect([state['head-base'], state['merge-state'], data.blockers[0]]).toEqual(['fail', 'fail', 'head-base']);
});

// Approvals are a lower bound: GitHub's APPROVED is needed, and too few approvers fails.
const approval = (id, login) => ({ id, state: 'APPROVED', body: 'ok', author: { login, __typename: 'User' }, commit: { oid: HEAD } });
const reviewSets = {
  'zero reviews': page([]),
  'one author twice': page([approval('r1', 'reviewer-one'), approval('r2', 'reviewer-one')]),
  'two distinct authors': page([approval('r1', 'reviewer-one'), approval('r2', 'reviewer-two')]),
  'truncated reviews': page([approval('r1', 'reviewer-one')], true),
};
// [required][decision] -> reviews state per review set, in reviewSets order; rulesets per required.
const approvalTable = {
  0: { null: ['pass', 'pass', 'pass', 'unknown'], APPROVED: ['pass', 'pass', 'pass', 'unknown'],
    REVIEW_REQUIRED: ['fail', 'fail', 'fail', 'unknown'], rulesets: ['pass', 'pass', 'pass', 'pass'] },
  1: { null: ['fail', 'unknown', 'unknown', 'unknown'], APPROVED: ['fail', 'pass', 'pass', 'unknown'],
    REVIEW_REQUIRED: ['fail', 'unknown', 'unknown', 'unknown'], rulesets: ['fail', 'pass', 'pass', 'unknown'] },
  2: { null: ['fail', 'fail', 'unknown', 'unknown'], APPROVED: ['fail', 'fail', 'pass', 'unknown'],
    REVIEW_REQUIRED: ['fail', 'fail', 'unknown', 'unknown'], rulesets: ['fail', 'fail', 'pass', 'unknown'] },
};
const approvalRule = count => [rule('pull_request', { required_approving_review_count: count, allowed_merge_methods: ['merge'] })];

for (const [count, row] of Object.entries(approvalTable)) {
  for (const decision of ['null', 'APPROVED', 'REVIEW_REQUIRED']) {
    for (const [index, [set, reviews]] of Object.entries(reviewSets).entries()) {
      const expected = row[decision][index], rulesets = row.rulesets[index];
      test(`approvals: ${count} required, ${decision}, ${set} -> reviews ${expected}, rulesets ${rulesets}`, () => {
        const pr = { reviewDecision: decision === 'null' ? null : decision, reviews };
        const { code, data, state } = collect(responses({ pr, rules: approvalRule(Number(count)) }));
        expect([state.reviews, state.rulesets]).toEqual([expected, rulesets]);
        const clean = expected === 'pass' && rulesets === 'pass' && set !== 'truncated reviews';
        expect(code).toBe(clean ? 0 : 2);
        if (expected === 'fail') expect(data.blockers[0]).toBe('reviews');
      });
    }
  }
}

test('approvals: CLEAN with two required and zero reviews fails reviews first', () => {
  const { data, state } = collect(responses({ pr: { reviews: page([]) }, rules: approvalRule(2) }));
  expect([state['merge-state'], state.reviews, state.rulesets, data.blockers[0]]).toEqual(['pass', 'fail', 'fail', 'reviews']);
  expect(data.terms[6].evidence.approvals).toEqual({ required: 2, approvers: 0 });
});

for (const [decision, expected] of [[null, 'unknown'], ['REVIEW_REQUIRED', 'unknown'], ['APPROVED', 'pass']]) {
  test(`approvals: unread rules with ${decision} leave reviews ${expected}`, () => {
    const { state } = collect(responses({ pr: { reviewDecision: decision }, rules: { httpStatus: 403 } }));
    expect(state.reviews).toBe(expected);
  });
}

// Transport: a synthetic gh first on PATH replays one canned response per call kind, with no network.
const STUB = `#!/bin/sh
case "$*" in
  *reviewRequests*) kind=pr ;;
  "api graphql"*) kind=recheck ;;
  *rules/branches*) kind=rules ;;
  *) kind=repo ;;
esac
cat "$STUB_DIR/$kind.out"
cat "$STUB_DIR/$kind.err" >&2
exit "$(cat "$STUB_DIR/$kind.code")"
`;

function live(calls = {}) {
  const bin = `${owned}/bin`;
  if (!existsSync(bin)) {
    mkdirSync(bin);
    writeFileSync(`${bin}/gh`, STUB, { mode: 0o700 });
  }
  const dir = mkdtempSync(`${owned}/stub-`);
  const first = pullRequest();
  const defaults = { pr: { out: JSON.stringify(gql(first)) }, recheck: { out: JSON.stringify(gql(reread(first))) },
    repo: { out: JSON.stringify(settings) }, rules: { out: '[]' } };
  for (const [kind, { code = 0, out = '', err = '' }] of Object.entries({ ...defaults, ...calls })) {
    writeFileSync(`${dir}/${kind}.out`, out);
    writeFileSync(`${dir}/${kind}.err`, err);
    writeFileSync(`${dir}/${kind}.code`, String(code));
  }
  const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, 'collect', '--repo', 'example/repo', '--pr', '7', '--json'], {
    cwd: owned, env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, STUB_DIR: dir },
  });
  const stdout = result.stdout.toString();
  const data = stdout.startsWith('{') ? JSON.parse(stdout) : null;
  const state = Object.fromEntries((data?.terms ?? []).map(({ term, state }) => [term, state]));
  return { code: result.exitCode, stderr: result.stderr.toString(), data, state };
}

const notFound = JSON.stringify({ errors: [{ type: 'NOT_FOUND', message: 'Could not resolve' }] });
const failed = status => ({ code: 1, out: notFound, err: `gh: request failed (HTTP ${status})` });

test('transport: a clean live read through the stub exits 0', () => {
  expect(live()).toMatchObject({ code: 0, data: { blockers: [] } });
});

for (const status of [401, 403, 404, 429, 502]) {
  test(`transport: HTTP ${status} with an error body on the PR read exits 2 with every term unknown`, () => {
    const { code, data } = live({ pr: failed(status) });
    expect([code, data?.prFile, data?.terms.every(({ state }) => state === 'unknown')]).toEqual([2, null, true]);
    expect(data.terms[0].evidence.reason).toBe(`pullRequest: HTTP ${status}`);
  });
}

test('transport: HTTP 403 with an error body on the re-read makes PR-state terms unknown', () => {
  const { code, data, state } = live({ recheck: failed(403) });
  expect([code, state['head-base'], state.reviews, state.rulesets, state['merge-state']])
    .toEqual([2, 'unknown', 'unknown', 'unknown', 'unknown']);
  expect(data.terms[1].evidence.reason).toBe('re-read denied: HTTP 403');
  expect(data.prFile.headRefOid).toBe(HEAD);
});

for (const [name, pr] of [
  ['a GraphQL error without HTTP status', { code: 1, out: notFound, err: 'gh: Could not resolve' }],
  ['HTTP 422 with an error body', failed(422)],
  ['non-JSON output on success', { code: 0, out: 'not json' }],
  ['a failure with no body and no status', { code: 1, err: 'gh: connection reset' }],
]) {
  test(`transport: ${name} on the PR read is invalid input`, () => {
    const { code, data, stderr } = live({ pr });
    expect([code, data]).toEqual([1, null]);
    expect(stderr).toStartWith('forge-collect: ');
  });
}

// A CheckRun and a StatusContext can share a required name; each must succeed on its own.
const status = (context, state) => ({ __typename: 'StatusContext', context, state });
for (const [name, nodes, expected, field] of [
  ['a skipped check run beside a successful status', [run('build'), run('ci', 'SKIPPED'), status('ci', 'SUCCESS')], 'fail', 'missing'],
  ['a neutral check run beside a successful status', [run('build'), run('ci', 'NEUTRAL'), status('ci', 'SUCCESS')], 'fail', 'missing'],
  ['a pending status beside a successful check run', [run('ci'), status('ci', 'PENDING')], 'unknown', 'pending'],
  ['a failing status beside a successful check run', [run('build'), run('ci'), status('ci', 'FAILURE')], 'fail', 'missing'],
]) {
  test(`same-name collision: ${name} does not satisfy a required ci`, () => {
    const { code, data, state } = collect(responses({ pr: contexts(...nodes), rules: required({ context: 'ci' }) }));
    expect([state.rulesets, code]).toEqual([expected, 2]);
    expect(data.terms[6].evidence[field]).toEqual(['ci']);
  });
}

// A failed settings read proves nothing, even when its body carries a merge setting.
for (const allowed of [true, false]) {
  test(`settings HTTP 403 with allow_merge_commit ${allowed} leaves merge-method unknown`, () => {
    const repository = { ...settings, allow_merge_commit: allowed, httpStatus: 403 };
    const { code, data, state } = collect(responses({ repository, rules: [rule('required_linear_history')] }));
    expect([code, state['merge-method']]).toEqual([2, 'unknown']);
    expect(data.terms[5].evidence).toMatchObject({ reasons: ['required_linear_history'], unknown: ['settings: HTTP 403'] });
  });

  test(`stub gh: a settings 403 whose body says allow_merge_commit ${allowed} is unknown`, () => {
    const { code, state } = live({ repo: { code: 1, out: JSON.stringify({ ...settings, allow_merge_commit: allowed }),
      err: 'gh: Forbidden (HTTP 403)' } });
    expect([code, state['merge-method']]).toEqual([2, 'unknown']);
  });
}

// Presence matters: an omitted verdict field is not the same as an explicit null.
test('snapshot: explicit null reviewDecision on both reads stays a clean positive control', () => {
  expect(collect(responses({ pr: { reviewDecision: null } }))).toMatchObject({ code: 0, data: { blockers: [] } });
});

for (const key of SNAPSHOT) {
  for (const side of ['re-read', 'first read']) {
    test(`snapshot: ${key} omitted from the ${side} makes every PR-state term unknown`, () => {
      const input = responses({ pr: { reviewDecision: null } });
      const target = side === 're-read' ? input.recheck : input.pullRequest;
      delete target.data.repository.pullRequest[key];
      const { code, data, state } = collect(input);
      if (code === 1) return expect(['headRefOid', 'baseRefOid', 'baseRefName']).toContain(key);
      expect([code, state['head-base'], state.reviews, state.rulesets, state['merge-state']])
        .toEqual([2, 'unknown', 'unknown', 'unknown', 'unknown']);
      if (!['headRefOid', 'baseRefOid', 'baseRefName'].includes(key)) expect(data.terms[1].evidence.omitted).toEqual([key]);
    });
  }
}

// Malformed modelled parameters are unknown, never a silently dropped restriction.
for (const [name, rules, expected] of [
  ['required_approving_review_count "2"', [rule('pull_request', { required_approving_review_count: '2' })],
    { reviews: 'unknown', rulesets: 'unknown' }],
  ['required_approving_review_count -1', [rule('pull_request', { required_approving_review_count: -1 })],
    { reviews: 'unknown', rulesets: 'unknown' }],
  ['integration_id "42"', required({ context: 'ci', integration_id: '42' }), { rulesets: 'unknown' }],
  ['a required check context 7', required({ context: 7 }), { rulesets: 'unknown' }],
  ['strict_required_status_checks_policy "true"', [rule('required_status_checks', {
    strict_required_status_checks_policy: 'true', required_status_checks: [{ context: 'ci' }] })], { rulesets: 'unknown' }],
  ['allowed_merge_methods "squash"', [rule('pull_request', { allowed_merge_methods: 'squash' })], { 'merge-method': 'unknown' }],
  ['allowed_merge_methods with "fast-forward"', [rule('pull_request', { allowed_merge_methods: ['merge', 'fast-forward'] })],
    { 'merge-method': 'unknown' }],
  ['merge_queue merge_method "FAST"', [rule('merge_queue', { merge_method: 'FAST' })], { 'merge-method': 'unknown' }],
]) {
  test(`malformed rule parameter: ${name} makes the affected terms unknown`, () => {
    const { code, state } = collect(responses({ pr: { reviews: page([]) }, rules }));
    expect(code).toBe(2);
    expect(Object.fromEntries(Object.keys(expected).map(key => [key, state[key]]))).toEqual(expected);
  });
}

test('well-typed modelled parameters with extra fields stay a clean positive control', () => {
  const rules = [rule('pull_request', { required_approving_review_count: 1, allowed_merge_methods: ['merge', 'squash'],
    dismiss_stale_reviews_on_push: true }), rule('required_status_checks', { strict_required_status_checks_policy: false,
    required_status_checks: [{ context: 'ci', integration_id: APP }] }), queue()];
  expect(collect(responses({ pr: contexts(appRun('ci', APP)), rules }))).toMatchObject({ code: 0, data: { blockers: [] } });
});
