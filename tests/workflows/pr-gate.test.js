import { afterAll, beforeAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { evaluatePrGate } from '../../skills/axstack/scripts/pr-gate.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';
import { laneVote } from './lane-vote-fixture.js';

const root = `${import.meta.dir}/../..`;
const cli = `${root}/skills/axstack/scripts/pr-gate.js`;
const policyPath = '.axstack/stops.json';
const repoStops = `${root}/${policyPath}`;
const owned = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/pr-gate-`);
const repo = `${owned}/repo`;
const moved = 'tests/workflows/prose-budget.json';
const deleted = 'tests/workflows/prose-size.test.js';
const renamed = 'tmp/name\twith\nwhitespace.js';
const env = { ...gitEnv(), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: `${owned}/gitconfig` };
let base, safe, risk, advancedBase, malformedBase, absentBase, unrelated;

function git(...args) {
  const run = Bun.spawnSync(gitArgv('-C', repo, ...args), { env });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  return run.stdout.toString().trim();
}

function put(path, content = path) {
  mkdirSync(`${repo}/${path.slice(0, Math.max(0, path.lastIndexOf('/')))}`, { recursive: true });
  writeFileSync(`${repo}/${path}`, content);
}

function commit(message) {
  git('add', '-A');
  git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.test', 'commit', '-qm', message);
  return git('rev-parse', 'HEAD');
}

const stopped = {
  'migrations/001.sql': '**/migrations/**', 'api/migrations/002.sql': '**/migrations/**',
  'db/migration/003.sql': '**/migration/**', 'db/data-migration.js': '**/*migration*',
  'auth.ts': '**/*auth*', 'lib/secret.ts': '**/*secret*', '.env': '**/*.env', 'api/.env.local': '**/*.env.*',
  'billing/one': '**/billing/**', 'api/payments/two': '**/payment*/**', 'wallets/key': '**/wallet*/**',
  'swap/a': '**/swap*/**', 'bridge/b': '**/bridge*/**', 'prod/main': '**/prod/**',
  'ops/production/file': '**/production/**', 'ops/tool.prod.yml': '**/*.prod.*', 'deploy/prod-us': '**/deploy/prod*',
  '.github/workflows/ci.yml': '**/.github/workflows/**', 'db/Migrations/004.sql': '**/migrations/**',
  [moved]: moved, [deleted]: deleted,
};

beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q');
  put(moved);
  put(deleted);
  put('.axstack/stops.json', JSON.stringify({ stops: ['docs/**'] }));
  base = commit('base');
  put('src/file.js');
  safe = commit('feat: add safe file');
  mkdirSync(`${repo}/tmp`);
  renameSync(`${repo}/${moved}`, `${repo}/${renamed}`);
  rmSync(`${repo}/${deleted}`);
  for (const path of Object.keys(stopped).filter(path => path !== moved && path !== deleted)) put(path);
  put('docs/readme.md');
  risk = commit('test: include all stop patterns');
  git('checkout', '--detach', '-q', base);
  put('billing/base-only');
  put('.axstack/stops.json', JSON.stringify({ stops: ['src/**'] }));
  advancedBase = commit('new base policy');
  put('.axstack/stops.json', '{');
  malformedBase = commit('invalid base policy');
  rmSync(`${repo}/.axstack/stops.json`);
  absentBase = commit('remove base policy');
  unrelated = git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.test',
    'commit-tree', `${risk}^{tree}`, '-m', 'independent root');
  git('checkout', '--detach', '-q', risk);
});
afterAll(() => rmSync(owned, { recursive: true, force: true }));

function invoke(...args) {
  const result = Bun.spawnSync([process.execPath, '--no-env-file', cli, ...args], { env, cwd: owned });
  const stdout = result.stdout.toString();
  return { code: result.exitCode, stdout, stderr: result.stderr.toString(), data: stdout.startsWith('{') ? JSON.parse(stdout) : null };
}

function facts(head = safe, metadata, ...extra) {
  const args = ['facts', '--repo', repo, '--base', base, '--head', head, '--json'];
  if (metadata !== undefined) {
    const file = `${owned}/pr.json`;
    writeFileSync(file, JSON.stringify(metadata));
    args.push('--pr-file', file);
  }
  return invoke(...args, ...extra);
}

const below = ['--effect', 'below-staging'];
const marker = (sha, lab = 'anthropic', r = 1) => ({ body: `<!-- axstack-review r=${r} sha=${sha} lab=${lab} -->` });
const check = (status = 'COMPLETED', conclusion = 'SUCCESS') => ({ name: 'CI', status, conclusion });
const metadata = head => ({ headRefOid: head, comments: [marker(head.slice(0, 7))],
  authorLabs: ['openai'], unresolvedThreads: 0, checks: [check()] });
const ciRun = (headSha, testedBaseSha, changes = {}) => ({
  workflow: 'ci', event: 'pull_request', id: 50378633557, attempt: 1, headSha, testedBaseSha, ...changes,
});

function complete(from, head, round = 1, lab = 'anthropic') {
  const run = Bun.spawnSync([process.execPath, '--no-env-file', cli.replace('pr-gate', 'review-packet'),
    '--repo', repo, '--base', from, '--head', head], { env, cwd: owned });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
  const { paths, digest } = JSON.parse(run.stdout.toString());
  const file = `${owned}/evidence.json`;
  const url = 'https://github.com/example/repo/pull/7';
  const ticket = {
    id: 'fixture', revision: 'v1', source: 'spec', outcome: 'Update the fixture', owner: 'Tester', target: 'fixture',
    paths: [...paths, deleted], testPaths: [deleted], dependencies: [], exclusions: [], requirementIds: ['fixture'],
    acceptanceChecks: ['Check fixture'], falseSuccess: 'No change', evidence: ['Test output'],
  };
  writeFileSync(file, JSON.stringify({ ticket, laneVote: laneVote(), entrypoints: [{
    subsystem: 'fixture', paths, entrypoint: { path: paths.find(path => git('ls-tree', head, '--', path)), line: 1 },
    tests: [{ path: deleted, start: 1, end: 1 }], command: 'bun test', result: { head, exitCode: 0 },
  }], isolation: { groups: [] }, logicalScope: {
    digest, run: 'run-1', status: 'completed', provider: 'claudeAgent', model: 'claude-haiku-5-5', effort: 'medium',
    verdict: 'one', splitPoints: [], reason: 'one fixture change',
  } }));
  const body = `<!-- axstack-review r=${round} sha=${head} lab=${lab} base=${from} scope=full digest=${digest} -->`;
  return { pr: { url, ...metadata(head), baseRefOid: from, baseTipOid: from, ciRuns: [ciRun(head, from)], ciRunsTruncated: false,
    comments: [{ body }] }, flags: ['--evidence', file] };
}

test.each(['--pr-file', '--evidence'])('%s rejects invalid UTF-8 inside JSON strings', flag => {
  const file = `${owned}/invalid.json`;
  writeFileSync(file, Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xff]), Buffer.from('"}')]));
  expect(facts(safe, undefined, flag, file).code).toBe(1);
});

test('a stale CI re-run holds otherwise green PR facts', () => {
  const proof = complete(base, safe);
  const run = ciRun(safe, 'a'.repeat(40), { attempt: 3 });
  const result = facts(safe, { ...proof.pr, baseTipOid: base, ciRuns: [run] }, ...proof.flags, ...below);
  expect({ code: result.code, status: result.data?.terms['ci-fresh']?.status,
    hint: result.data?.terms['ci-fresh']?.evidence.hint }).toEqual({
    code: 2, status: 'fail',
    hint: "wait until the PR's merge_commit_sha has the current base tip as first parent"
      + " (if it does not within a few minutes, retarget the base away and back), then close and reopen"
      + " the PR to get a fresh event; a re-run reuses the old event's merge commit",
  });
  expect(result.data.terms['ci-fresh'].evidence).toMatchObject({ baseTipOid: base, staleRuns: [{
    workflow: run.workflow, id: run.id, attempt: run.attempt, testedBaseSha: run.testedBaseSha,
  }] });
});

test('files, flags and effects raise a normal vote to sensitive and nothing lowers it', () => {
  const lane = (head, ...flags) => {
    const proof = complete(base, head);
    return facts(head, proof.pr, ...proof.flags, ...flags).data.terms.lane.evidence;
  };
  expect(lane(safe, ...below)).toMatchObject({ lane: 'normal', raisedBy: [] });
  expect(lane(safe, '--effect', 'live')).toMatchObject({ lane: 'sensitive', raisedBy: ['effect live'] });
  expect(lane(safe, ...below, '--security')).toMatchObject({ lane: 'sensitive', raisedBy: ['--security'] });
  const { lane: raised, raisedBy } = lane(risk, ...below);
  expect(raised).toBe('sensitive');
  const always = ['migrations/001.sql', 'prod/main', '.github/workflows/ci.yml', 'db/Migrations/004.sql'];
  expect(raisedBy).toEqual(expect.arrayContaining(always));
  // A repository can exclude ordinary built-in stops, but never releases, production, migrations or these checks.
  const policy = `${owned}/exclude-all.json`;
  writeFileSync(policy, JSON.stringify({ stops: [], excludeStops: ['**'] }));
  const excluded = lane(risk, ...below, '--stops', policy);
  expect(excluded.lane).toBe('sensitive');
  expect(always.filter(path => !excluded.raisedBy.includes(path))).toEqual([]);
  expect(excluded.raisedBy.includes('auth.ts')).toBe(false);
  expect(facts(safe, metadata(safe), '--waiver', 'Axat said yes').code).toBe(1);
});

test('safe diff reports eighteen evidenced terms and counts without changing the repository', () => {
  const index = readFileSync(`${repo}/.git/index`);
  const result = facts();
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.summary).toEqual({ pass: 2, fail: 0, unknown: 0, na: 16 });
  expect(Object.keys(result.data.terms).sort()).toEqual([
    'author-isolation', 'checks', 'ci-fresh', 'commit-hygiene', 'cross-lab-review', 'effect', 'entrypoint-evidence', 'full-review', 'head-match', 'lane', 'logical-scope', 'merge-queue', 'pr-body', 'proof', 'receipts', 'reviewers', 'scope-lock', 'stop-paths',
  ]);
  for (const [name, term] of Object.entries(result.data.terms)) {
    expect(term.status).toBe(['stop-paths', 'commit-hygiene'].includes(name) ? 'pass' : 'n/a');
    expect(term.evidence).toBeDefined();
  }
  expect(readFileSync(`${repo}/.git/index`)).toEqual(index);
  expect(git('status', '--porcelain', '--ignored')).toBe('');
});

test('fresh CI passes for the latest pull_request run per workflow and exact head', () => {
  const proof = complete(base, safe);
  const old = ciRun(safe, advancedBase, { id: 1, attempt: 9 });
  const fresh = ciRun(safe, base, { id: 2 });
  const lint = ciRun(safe, base, { workflow: 'lint', id: 3 });
  const otherHead = ciRun(risk, advancedBase, { id: 4 });
  const push = ciRun(safe, advancedBase, { event: 'push', id: 5 });
  const runs = [fresh, lint, otherHead, push, old];
  const result = facts(safe, { ...proof.pr, ciRuns: runs }, ...proof.flags, ...below);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.terms['ci-fresh'].status).toBe('pass');

  const latest = ciRun(safe, advancedBase, { workflow: 'lint', id: 6 });
  const stale = facts(safe, { ...proof.pr, ciRuns: [latest, ...runs] }, ...proof.flags, ...below);
  expect(stale.code).toBe(2);
  expect(stale.data.terms['ci-fresh']).toMatchObject({ status: 'fail', evidence: {
    staleRuns: [{ workflow: 'lint', id: latest.id, attempt: 1, testedBaseSha: advancedBase }],
  } });
});

test.each([
  { truncated: true, ciRunsTruncated: false },
  { ciRunsTruncated: 'true' }, { ciRunsTruncated: 1 }, { ciRunsTruncated: null }, {},
])('CI freshness requires complete snapshot flags (%j)', flags => {
  const term = facts(safe, { baseTipOid: base, ciRuns: [ciRun(safe, base)], ...flags }).data.terms['ci-fresh'];
  expect(term.status).toBe('unknown');
});

test('CI freshness rejects a whitespace-only workflow name', () => {
  const ciRuns = [ciRun(safe, base, { workflow: ' ' })];
  const term = facts(safe, { baseTipOid: base, ciRuns, ciRunsTruncated: false }).data.terms['ci-fresh'];
  expect(term).toMatchObject({ status: 'unknown', evidence: { reason: 'malformed CI run' } });
});

test('CI freshness is unknown when evidence is truncated, missing, or for another head or event', () => {
  const pr = { baseTipOid: base, ciRuns: [ciRun(safe, base)], ciRunsTruncated: false };
  for (const change of [
    { ciRunsTruncated: true }, { ciRuns: undefined }, { ciRuns: {} }, { ciRuns: [null] },
    { ciRuns: [ciRun(safe, base, { id: 1 }), ciRun(safe, undefined, { id: 2 })] },
    { ciRuns: [ciRun(safe, null)] }, { baseTipOid: undefined }, { baseTipOid: base.slice(0, 7) },
    { ciRuns: [] }, { ciRuns: [ciRun(risk, base), ciRun(safe, base, { event: 'pull_request_target' })] },
  ]) {
    const term = facts(safe, { ...pr, ...change }).data.terms['ci-fresh'];
    expect(term.status, JSON.stringify(change)).toBe('unknown');
    expect(term.evidence.hint ?? '').not.toContain('re-run');
  }
  const missing = facts(safe, { ...pr, ciRuns: [ciRun(risk, base)] }).data.terms['ci-fresh'];
  expect(missing.evidence.reason).toBe('no pull_request CI run for this head');
  const staleLocal = facts(safe, { ...pr, baseTipOid: advancedBase }).data.terms['ci-fresh'];
  expect(staleLocal.status).toBe('unknown');
  expect(staleLocal.evidence.reason).toContain('fetch and rerun facts');
});

test('CI freshness tells callers how to collect a missing run list', () => {
  const term = facts(safe, { baseTipOid: base, ciRuns: null, ciRunsTruncated: true }).data.terms['ci-fresh'];
  expect(term.status).toBe('unknown');
  expect(term.evidence.reason).toContain('forge-collect collect --ci-runs');
});

test('CI freshness judges workflows that share a display name apart', () => {
  const at = (id, testedBase, workflowId) => ciRun(safe, testedBase, { id, ...(workflowId === undefined ? {} : { workflowId }) });
  const status = ciRuns => facts(safe, { baseTipOid: base, ciRuns, ciRunsTruncated: false }).data.terms['ci-fresh'].status;
  expect(status([at(1, advancedBase, 7), at(2, base, 8)])).toBe('fail');
  expect(status([at(1, advancedBase, 7), at(2, base, 7)])).toBe('pass');
  expect(status([at(1, advancedBase), at(2, base)])).toBe('pass');
  for (const id of [0, '7', null]) expect(status([at(1, base, id)]), String(id)).toBe('unknown');
});

test('CI freshness names required checks that no pull_request run reported', () => {
  const pr = { baseTipOid: base, ciRuns: [ciRun(safe, base)], ciRunsTruncated: false };
  const required = { contexts: ['gate'], missing: [], optional: ['Docs reviewer'] };
  expect(facts(safe, { ...pr, ciRequired: required }).data.terms['ci-fresh']).toMatchObject({ status: 'pass',
    evidence: { optionalWorkflows: ['Docs reviewer'] } });
  expect(facts(safe, { ...pr, ciRequired: null }).data.terms['ci-fresh'].status).toBe('pass');
  for (const ciRunsTruncated of [true, false]) {
    const term = facts(safe, { ...pr, ciRunsTruncated, ciRequired: { ...required, missing: ['gate'] } }).data.terms['ci-fresh'];
    expect(term).toMatchObject({ status: 'unknown', evidence: { missing: ['gate'],
      reason: 'required checks without a pull_request CI run for this head' } });
  }
  for (const ciRequired of [[], 'none', {}, { ...required, missing: 'gate' }, { ...required, contexts: 123 }, { missing: [], optional: [] }]) {
    expect(facts(safe, { ...pr, ciRequired }).data.terms['ci-fresh'].status, JSON.stringify(ciRequired)).toBe('unknown');
  }
});

test('CI freshness rejects malformed runs before filtering by event or head', () => {
  for (const change of [
    { workflow: '' }, { workflow: false }, { event: 3 }, { id: '1' }, { id: 0 },
    { id: Number.MAX_SAFE_INTEGER + 1 }, { attempt: -1 }, { attempt: 1.5 },
    { headSha: safe.slice(0, 7) }, { headSha: 'A'.repeat(40) }, { testedBaseSha: base.slice(0, 39) },
    { testedBaseSha: [base] }, { testedBaseSha: `${base}\n` },
  ]) {
    const ciRuns = [ciRun(safe, base), ciRun(risk, base, { event: 'push', ...change })];
    const term = facts(safe, { baseTipOid: base, ciRuns, ciRunsTruncated: false }).data.terms['ci-fresh'];
    expect(term.status, JSON.stringify(change)).toBe('unknown');
  }
});

test('built-in and explicit repository stops report exact paths and globs, including moved and deleted files', () => {
  const policy = `${owned}/rename-stops.json`;
  writeFileSync(policy, JSON.stringify({ stops: [moved, deleted] }));
  const result = facts('HEAD', undefined, '--stops', policy);
  expect(result.code, result.stderr).toBe(2);
  const term = result.data.terms['stop-paths'];
  expect(term.status).toBe('fail');
  for (const [path, pattern] of Object.entries(stopped)) {
    expect(term.evidence.matches.find(match => match.path === path)?.patterns).toContain(pattern);
  }
  expect(term.evidence.matches).toHaveLength(Object.keys(stopped).length);
});

test('only built-in auth patterns exempt bounded author words throughout a path', () => {
  const exempt = ['author-isolation.js', 'docs/authors.md', 'authored/by_author.authorship'];
  const sensitive = ['authorization.js', 'oauth/x.js', 'lib/authority.ts', 'auth.ts', 'src/auth/x',
    'author/auth.js', 'coauthor.md', 'author+name.js', 'author-secret.js', 'src/Auth/author.ts'];
  git('checkout', '--detach', '-q', base);
  for (const path of [...exempt, ...sensitive]) put(path);
  const tip = commit('test: distinguish authors from auth');
  git('checkout', '--detach', '-q', risk);
  // Letter case never hides a built-in risk, while repository patterns stay exact.
  const policy = `${owned}/auth.json`;
  const check = stops => {
    writeFileSync(policy, JSON.stringify({ stops }));
    return facts(tip, undefined, '--stops', policy).data.terms['stop-paths'].evidence;
  };
  expect(check([]).matches.map(m => m.path)).toEqual(sensitive.sort());
  const explicit = check(['**/*auth*', '**/*auth*/**']);
  for (const path of exempt) expect(explicit.blockedPaths).toContain(path);
});

test('automatically reads stops from the specified repo', () => {
  expect(facts(risk).data.terms['stop-paths'].evidence.matches).toContainEqual({ path: 'docs/readme.md', patterns: ['docs/**'] });
});

test('scope checks both rename endpoints, deleted paths and multiline meta lists', () => {
  for (const body of ['<!-- axstack-scope: docs/**, src/** -->', '<!-- axstack-meta\nscope:\n  - docs/**\n  - src/**\n-->']) {
    expect(facts(safe, { body }).data.terms['scope-lock'].status).toBe('pass');
  }
  expect(facts(safe, { body: 'ordinary text' }).data.terms['scope-lock'].status).toBe('n/a');
  for (const [pattern, outside] of [['tmp/**', moved], ['skills/**', renamed], ['src/**', deleted]]) {
    const term = facts(risk, { body: `<!-- axstack-scope: ${pattern} -->` }).data.terms['scope-lock'];
    expect(term.status).toBe('fail');
    expect(term.evidence.outOfScope).toContain(outside);
  }
});

test('head and exact review evidence use the resolved ref', () => {
  const result = facts('HEAD', metadata(risk));
  expect(result.data.terms['head-match'].status).toBe('pass');
  expect(result.data.terms['cross-lab-review'].status).toBe('pass');
  expect(facts(safe, { headRefOid: risk }).data.terms['head-match'].status).toBe('fail');
  expect(facts(safe, {}).data.terms['head-match'].status).toBe('unknown');
});

test('checks disclose blocking names and require a complete list including at least one success', () => {
  const cases = [
    [{ checks: [check(), check('COMPLETED', 'NEUTRAL'), check('COMPLETED', 'SKIPPED')] }, 'pass'],
    [{ checks: [] }, 'fail'], [{ checks: [check('COMPLETED', 'NEUTRAL')] }, 'fail'],
    [{ checks: [check()], truncated: true }, 'unknown'], [{}, 'unknown'],
  ];
  for (const [pr, expected] of cases) expect(facts(safe, pr).data.terms.checks.status).toBe(expected);
  for (const c of [check('PENDING', null), check('IN_PROGRESS', null), ...['FAILURE', 'CANCELLED', 'TIMED_OUT', 'ACTION_REQUIRED'].map(v => check('COMPLETED', v))]) {
    const term = facts(safe, { checks: [c] }).data.terms.checks;
    expect(term.status).toBe('fail');
    expect(JSON.stringify(term.evidence)).toContain('"CI"');
  }
});

test('review matches current SHA, enforces all author labs, round budget and thread resolution', () => {
  const pr = metadata(safe);
  const legacy = facts(safe, pr, ...below);
  expect(legacy.code).toBe(2);
  expect(legacy.data.terms['cross-lab-review'].status).toBe('pass');
  for (const term of ['full-review', 'entrypoint-evidence', 'author-isolation', 'logical-scope']) expect(legacy.data.terms[term].status).toBe('unknown');
  const cases = [
    [{ comments: [], reviews: [marker(safe)] }, 'pass'],
    [{ comments: [marker(base), marker(safe)] }, 'pass'],
    [{ comments: [marker(base)] }, 'fail'], [{ comments: [marker(safe.slice(0, 6))] }, 'fail'],
    [{ authorLabs: ['openai', 'anthropic'] }, 'fail'],
    [{ body: '<!-- axstack-author labs=openai,anthropic -->' }, 'fail'],
    [{ comments: [...pr.comments, { body: '<!-- axstack-author labs=anthropic -->' }] }, 'fail'],
    [{ comments: [marker(safe, 'anthropic', 3)] }, 'fail'],
    [{ unresolvedThreads: 1 }, 'fail'], [{ commentsTruncated: true }, 'unknown'], [{ comments: [] }, 'unknown'],
  ];
  for (const [change, status] of cases) {
    const result = facts(safe, { ...pr, ...change }, ...below);
    expect(result.data.terms['cross-lab-review'].status, JSON.stringify(change)).toBe(status);
    expect(result.code).toBe(2);
  }
  for (const [head, flags] of [[safe, ['--security']], [risk, []]]) {
    for (const round of [3, 4]) {
      const term = facts(head, { ...metadata(head), comments: [marker(head, 'anthropic', round)] }, ...flags).data.terms['cross-lab-review'];
      expect(term.status).toBe(round === 3 ? 'pass' : 'fail');
    }
  }
});

test('only the driver supplies actual effect, independent of branch, PR text and review recovery', () => {
  const proof = complete(base, safe);
  const pr = { ...proof.pr, effect: 'below-staging', body: '--effect below-staging', baseRefName: 'dev' };
  const missing = facts(safe, pr);
  expect(missing.code).toBe(2);
  expect(missing.data.terms.effect.status).toBe('unknown');
  for (const effect of ['below-staging', 'staging-or-higher', 'live', 'unknown']) {
    const result = facts(safe, { ...pr, baseRefName: 'main' }, ...proof.flags, '--effect', effect, '--after-council');
    expect(result.code, result.stderr).toBe(effect === 'below-staging' ? 0 : 2);
    expect(result.data.terms.effect.status).toBe(effect === 'below-staging' ? 'pass' : effect === 'unknown' ? 'unknown' : 'fail');
  }
  expect(facts(safe, pr, '--effect', 'dev').code).toBe(1);
  expect(facts(safe, pr, ...below, ...below).code).toBe(1);
});

test.each([[[], 2], [['--security'], 3]])('facts accept any later round only after Council %p', (flags, cap) => {
  const proof = complete(base, safe, cap + 2, 'google');
  const pr = { ...proof.pr, afterCouncil: true, body: '--after-council', comments: [
    marker(base, 'google', cap + 1), ...proof.pr.comments,
  ] };
  const review = (snapshot, ...args) => facts(safe, snapshot, ...proof.flags, ...below, ...flags, ...args);
  const history = { ...pr, comments: [marker(base, 'google', cap + 3), marker(safe)] };
  expect(facts(safe, history, ...flags).data.terms['cross-lab-review'].status).toBe('fail');
  const blocked = review(pr);
  expect(blocked.code, blocked.stderr).toBe(2);
  expect(blocked.data.terms['cross-lab-review'].evidence.circuitBreaker).toBe('escalate-to-council');
  const after = '--after-council';
  const recovered = review(pr, after);
  expect(recovered.code, recovered.stderr).toBe(0);
  expect(recovered.data.terms['cross-lab-review'].evidence).toMatchObject({ maxRounds: null, afterCouncil: true });
  for (const change of [
    { authorLabs: ['google'] }, { unresolvedThreads: 1 }, { checks: [] }, { headRefOid: base },
    { comments: [marker(base)] }, { comments: [marker(base, 'google', cap + 1), marker(safe)] },
    { reviews: [{ state: 'CHANGES_REQUESTED' }] },
    { mergeQueueEnabled: true, autoMergeEnabled: true }, { commentsTruncated: true },
  ]) expect(review({ ...pr, ...change }, after).code).toBe(2);
  const late = complete(base, safe, 40, 'google');
  const lateFacts = (...args) => facts(safe, late.pr, ...late.flags, ...below, ...flags, ...args);
  expect(lateFacts().data.terms['cross-lab-review'].evidence.circuitBreaker).toBe('escalate-to-council');
  expect(lateFacts(after).code).toBe(0);
  const huge = complete(base, safe, '99999999999999999999', 'google');
  expect(facts(safe, huge.pr, ...huge.flags, ...below, ...flags, after).data.terms['cross-lab-review'].status).toBe('fail');
  const stale = review({ ...pr, comments: [marker(base, 'google', cap + 3), marker(safe)] }, after);
  expect(stale.data.terms['cross-lab-review'].evidence.reason).toBe('round predates review history');
  expect(review(pr, after, after).code).toBe(1);
});

test('sensitive renames raise the review limit on either side while explicit restrictions still block', () => {
  git('checkout', '--detach', '-q', safe);
  const sensitive = 'auth.js';
  renameSync(`${repo}/src/file.js`, `${repo}/${sensitive}`);
  const moved = commit('refactor: relocate file');
  renameSync(`${repo}/${sensitive}`, `${repo}/src/file.js`);
  const returned = commit('refactor: restore file');
  git('checkout', '--detach', '-q', risk);
  for (const [from, head] of [[safe, moved], [moved, returned]]) {
    const file = `${owned}/rename.json`;
    const proof = complete(from, head, 3, 'google');
    writeFileSync(file, JSON.stringify(proof.pr));
    const result = compare(from, head, repo, '--pr-file', file, ...proof.flags, ...below);
    expect(result.code, result.stderr).toBe(0);
    expect(result.data.terms['stop-paths']).toMatchObject({ status: 'pass', evidence: {
      pathsChecked: 2, matches: [{ path: sensitive }], blockedPaths: [],
    } });
    expect(result.data.terms['cross-lab-review'].evidence.maxRounds).toBe(3);
  }
  const policy = `${owned}/policy.json`;
  writeFileSync(policy, JSON.stringify({ stops: [sensitive], excludeStops: ['**'] }));
  const pr = { ...metadata(moved), comments: [marker(moved, 'google', 5)] };
  const held = facts(moved, pr, '--stops', policy, '--after-council', ...below);
  expect(held.code).toBe(2);
  expect(held.data.terms['stop-paths']).toMatchObject({ status: 'fail', evidence: { blockedPaths: [sensitive] } });
  expect(held.data.terms['cross-lab-review'].status).toBe('pass');
});

test('help documents inputs, effects and exits, and invalid input exits 1', () => {
  const help = invoke('--help');
  expect(help.code).toBe(0);
  for (const flag of ['facts', '--repo', '--base', '--head', '--pr-file', '--evidence', '--stops', '--security', '--after-council', '--effect', '--allow-large', '--json', '--help']) expect(help.stdout).toContain(flag);
  for (const field of ['ci-fresh', 'baseTipOid', 'ciRuns', 'ciRunsTruncated', 'testedBaseSha', 'pull_requests[].base.sha']) {
    expect(help.stdout).toContain(field);
  }
  expect(help.stdout).toMatch(/read-only/i);
  expect(help.stdout).toMatch(/writes nothing/i);
  expect(invoke('facts', '--wat').code).toBe(1);
  expect(facts('bogus-ref').code).toBe(1);
  writeFileSync(`${owned}/malformed`, '{');
  expect(facts(safe, undefined, '--pr-file', `${owned}/malformed`).code).toBe(1);
  expect(facts(safe, undefined, '--stops', `${owned}/malformed`).code).toBe(1);
  expect(facts(safe, undefined, '--stops', `${owned}/absent`).code).toBe(1);
});

function compare(from, to, directory = repo, ...extra) {
  return invoke('facts', '--repo', directory, '--base', from, '--head', to, ...extra);
}

test.each([
  ['src/auth/login.ts', '**/*auth*/**'],
  ['secrets/prod-key.pem', '**/*secret*/**'],
  ['deploy/prod-us/values.yaml', '**/deploy/prod*/**'],
  ['db/migration-runner/index.ts', '**/*migration*/**'],
  ['.axstack/stops.json', '.axstack/stops.json'],
])('built-in signals cover %s', (path, pattern) => {
  const term = evaluatePrGate({ paths: [path], head: safe }).terms['stop-paths'];
  expect(term.status).toBe(path === '.axstack/stops.json' ? 'fail' : 'pass');
  expect(term.evidence.matches[0].patterns).toContain(pattern);
});

test('Axstack leaves sandbox and prose budget paths eligible for agent merges', () => {
  const stops = JSON.parse(readFileSync(repoStops, 'utf8')).stops;
  expect(stops).toEqual([]);
  for (const path of [moved, deleted, 'skills/axstack/sandbox/run.js', 'tests/workflows/sandbox-suite/fixtures/example.js']) {
    const term = evaluatePrGate({ paths: [path], head: safe, stops }).terms['stop-paths'];
    expect(term.status).toBe('pass');
    expect(term.evidence.matches).toEqual([]);
  }
});

test("every change to Axstack's own repository is sensitive, and the same path elsewhere is not", () => {
  const marker = 'skills/axstack/scripts/pr-gate.js';
  // The marker names this very script, so that moving it fails here.
  expect(existsSync(`${root}/${marker}`)).toBe(true);
  const lane = (from, path) => {
    git('checkout', '--detach', '-q', from);
    put(path, 'changed\n');
    const proof = complete(from, commit('docs: change one file'));
    git('checkout', '--detach', '-q', risk);
    const run = invoke('facts', '--repo', repo, '--base', from, '--head', proof.pr.headRefOid, '--json', '--pr-file', save(proof.pr), ...proof.flags, ...below);
    return run.data.terms.lane.evidence;
  };
  const save = pr => {
    writeFileSync(`${owned}/own.json`, JSON.stringify(pr));
    return `${owned}/own.json`;
  };
  git('checkout', '--detach', '-q', base);
  put(marker);
  const axstack = commit('feat: add the check');
  for (const path of ['src/multicall.js', 'tests/workflows/pr-gate.test.js', 'README.md', 'notes.txt']) {
    expect(lane(axstack, path), path).toMatchObject({ lane: 'sensitive', raisedBy: ["Axstack's own repository"] });
    expect(lane(base, path), path).toMatchObject({ lane: 'normal', raisedBy: [] });
  }
});

test('author provenance must come from a field or an author marker', () => {
  const pr = { ...metadata(safe), authorLabs: [] };
  expect(facts(safe, pr).data.terms['cross-lab-review'].status).toBe('unknown');
  pr.body = '<!-- axstack-author labs=openai -->';
  expect(facts(safe, pr).data.terms['cross-lab-review'].status).toBe('pass');
});

test.each([undefined, null, -1, 0.5, '0'])('unresolvedThreads %p is incomplete', count => {
  const result = facts(safe, { ...metadata(safe), unresolvedThreads: count });
  expect(result.data.terms['cross-lab-review'].status).toBe('unknown');
  expect(result.code).toBe(2);
});

test('a change request at head blocks both review and comment markers', () => {
  for (const review of [
    { ...marker(safe), state: 'CHANGES_REQUESTED' },
    { body: 'Please fix', state: 'CHANGES_REQUESTED', commit: { oid: safe } },
    { body: 'Please fix', state: 'CHANGES_REQUESTED', commit_id: safe },
  ]) {
    const result = facts(safe, { ...metadata(safe), reviews: [review] });
    expect(result.data.terms['cross-lab-review'].status).toBe('fail');
    expect(result.code).toBe(2);
  }
  const stale = { ...marker(base), state: 'CHANGES_REQUESTED', commit: { oid: base } };
  expect(facts(safe, { ...metadata(safe), reviews: [stale] }).code).toBe(2);
  const proof = complete(base, safe);
  expect(facts(safe, { ...proof.pr, reviews: [{ ...stale, state: 'DISMISSED' }] }, ...proof.flags, ...below).code).toBe(0);
});

test.each(['APPROVED', 'COMMENTED', 'DISMISSED', 'PENDING'])('review state %s controls marker eligibility', state => {
  const pr = { ...metadata(safe), comments: [], reviews: [{ ...marker(safe), state }] };
  expect(facts(safe, pr).data.terms['cross-lab-review'].status)
    .toBe(['APPROVED', 'COMMENTED'].includes(state) ? 'pass' : 'unknown');
});

test.each([
  ['reviewsTruncated', 'cross-lab-review'], ['commentsTruncated', 'cross-lab-review'],
  ['truncated', 'cross-lab-review'], ['checksTruncated', 'checks'], ['truncated', 'checks'],
])('%s marks %s incomplete', (flag, term) => {
  const result = facts(safe, { ...metadata(safe), [flag]: true });
  expect(result.data.terms[term].status).toBe('unknown');
  expect(result.code).toBe(2);
});

test('a base-only change is outside the PR diff', () => {
  const result = compare(advancedBase, safe, repo, '--stops', repoStops);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.terms['stop-paths'].evidence.pathsChecked).toBe(1);
});

test('the resolved base supplies policy from both the root and a subdirectory', () => {
  for (const dir of [repo, `${repo}/src`]) {
    const result = compare(advancedBase, safe, dir);
    expect(result.data.terms['stop-paths'].evidence.matches)
      .toContainEqual({ path: 'src/file.js', patterns: ['src/**'] });
  }
});

test('malformed base policy is an input error and an explicit file overrides it', () => {
  expect(compare(malformedBase, safe).code).toBe(1);
  expect(compare(malformedBase, safe, repo, '--stops', repoStops).code).toBe(0);
});

test('missing base policy supplies no repository globs', () => {
  const matches = compare(absentBase, risk).data.terms['stop-paths'].evidence.matches;
  expect(matches.map(match => match.path)).not.toContain('docs/readme.md');
});

test('unrelated histories give unknown path evidence and exit 2', () => {
  const result = compare(unrelated, risk);
  expect(result.code, result.stderr).toBe(2);
  expect(result.data.terms['stop-paths'].status).toBe('unknown');
  expect(result.data.terms['commit-hygiene'].status).toBe('unknown');
  expect(result.data.terms['stop-paths'].evidence.reason).toMatch(/ancestor|merge.base/i);
});

test('exclusions preserve explicit stops and the default policy hold', () => {
  const policy = { stops: ['auth.ts'], excludeStops: ['**/*auth*', 'billing/**', '.axstack/**'] };
  const path = '.axstack/stops.json';
  git('checkout', '--detach', '-q', base);
  put(path, JSON.stringify(policy));
  const trusted = commit('chore: configure exclusions');
  put(path, JSON.stringify({ stops: [], excludeStops: ['**'] }));
  for (const file of ['auth.ts', 'author.js', 'billing/item', 'secrets/key']) put(file);
  const changed = commit('test: exercise policy precedence');
  git('checkout', '--detach', '-q', risk);
  const override = `${owned}/override.json`;
  writeFileSync(override, JSON.stringify(policy));
  for (const result of [compare(trusted, changed), facts(changed, undefined, '--stops', override)]) {
    expect(result.data.terms['stop-paths'].evidence.matches.map(m => m.path)).toEqual([path, 'auth.ts', 'secrets/key']);
  }
  writeFileSync(override, JSON.stringify({ stops: [], excludeStops: [''] }));
  expect(facts(safe, undefined, '--stops', override).code).toBe(1);
});

test('trusted base policy permits edits while preserving enhanced independent review and fresh CI', () => {
  git('checkout', '--detach', '-q', base);
  put(policyPath, JSON.stringify({ stops: [], excludeStops: ['**'], allowPolicyMerge: true }));
  const trusted = commit('chore: configure policy merge');
  put(policyPath, JSON.stringify({ stops: [policyPath], allowPolicyMerge: false }));
  const changed = commit('chore: edit policy');
  git('checkout', '--detach', '-q', risk);

  const file = `${owned}/policy-pr.json`;
  const proof = complete(trusted, changed, 3, 'google');
  const checkPolicy = pr => {
    writeFileSync(file, JSON.stringify(pr));
    return compare(trusted, changed, repo, '--pr-file', file, ...proof.flags, ...below);
  };
  const result = checkPolicy(proof.pr);
  expect(result.data.terms['stop-paths']).toMatchObject({ status: 'pass', evidence: {
    matches: [{ path: policyPath }], excluded: [], blockedPaths: [],
  } });
  expect(result.data.terms['cross-lab-review'].evidence.maxRounds).toBe(3);
  expect(result.code, result.stderr).toBe(0);

  const override = compare(trusted, changed, repo, '--stops', repoStops);
  expect(override.code).toBe(2);
  expect(override.data.terms['stop-paths'].evidence.blockedPaths).toEqual([policyPath]);

  const selfReview = checkPolicy({ ...proof.pr, authorLabs: ['google'] });
  expect(selfReview.code).toBe(2);
  expect(selfReview.data.terms['cross-lab-review'].status).toBe('fail');
  const staleCI = checkPolicy({ ...proof.pr, ciRuns: [ciRun(changed, base)] });
  expect(staleCI.code).toBe(2);
  expect(staleCI.data.terms['ci-fresh'].status).toBe('fail');
});

test('only boolean true in base can lift the policy hold and explicit stops take precedence', () => {
  git('checkout', '--detach', '-q', base);
  const permissive = { stops: [], excludeStops: ['**'], allowPolicyMerge: true };
  const override = `${owned}/permissive-stops.json`;
  writeFileSync(override, JSON.stringify(permissive));
  put(policyPath, JSON.stringify(permissive));
  const head = commit('chore: opt in from head');
  const held = result => {
    expect(result.code, result.stderr).toBe(2);
    expect(result.data.terms['stop-paths']).toMatchObject({ status: 'fail', evidence: {
      matches: [{ path: policyPath }], excluded: [], blockedPaths: [policyPath],
    } });
  };
  held(compare(base, head));
  held(compare(base, head, repo, '--stops', override));
  git('checkout', '--detach', '-q', base);
  for (const allowPolicyMerge of [undefined, false, null, 1, 'true', [], {}]) {
    put(policyPath, JSON.stringify({ ...permissive, allowPolicyMerge }));
    held(compare(commit('chore: configure non-opt-in policy'), head));
  }
  put(policyPath, JSON.stringify({ ...permissive, stops: ['.axstack/**'] }));
  held(compare(commit('chore: stop policy changes explicitly'), head));
  git('checkout', '--detach', '-q', risk);
});

test('PR description, reviewers and queue enforce their independent limits only when supplied', () => {
  const terms = change => facts(safe, { ...metadata(safe), ...change }).data.terms;
  for (const change of [{ body: '\n'.repeat(80) }, { requestedTeams: ['org/team'] }, { mergeQueueEnabled: true, autoMergeEnabled: true }]) {
    expect(facts(safe, { ...metadata(safe), ...change }).code).toBe(2);
  }
  const absent = terms({});
  for (const key of ['pr-body', 'reviewers', 'merge-queue']) expect(absent[key].status).toBe('n/a');
  expect(terms({ body: '\n'.repeat(79) })['pr-body'].status).toBe('pass');
  expect(terms({ body: '\n'.repeat(80) })['pr-body'].status).toBe('fail');
  expect(terms({ body: 42 })['pr-body'].status).toBe('unknown');
  expect(terms({ requestedReviewers: ['one'] }).reviewers.status).toBe('pass');
  expect(terms({ requestedTeams: [] }).reviewers.status).toBe('pass');
  expect(terms({ requestedReviewers: ['a', 'b'] }).reviewers.status).toBe('fail');
  expect(terms({ requestedTeams: ['org/team'] }).reviewers.status).toBe('fail');
  expect(terms({ requestedTeams: null }).reviewers.status).toBe('unknown');
  const queued = { mergeQueueEnabled: true, autoMergeEnabled: true };
  expect(terms(queued)['merge-queue']).toMatchObject({ status: 'fail', evidence: {
    forbiddenFlags: ['--delete-branch', '-d', '--match-head-commit'], mergeMethod: 'merge',
  } });
  for (const change of [{ mergeQueueEnabled: true }, { ...queued, mergeQueueEntry: {} }, { ...queued, mergeQueueEnabled: false }]) {
    expect(terms(change)['merge-queue']).toMatchObject({ status: 'pass', evidence: { mergeMethod: 'merge' } });
  }
  expect(terms({ mergeQueueEnabled: 'yes' })['merge-queue'].status).toBe('unknown');
});

test('human and bot requests block until dismissal, with stale evidence only after a clean same-bot review', () => {
  const review = reviews => facts(safe, { ...metadata(safe), reviews }).data.terms['cross-lab-review'];
  const request = { id: 1, state: 'CHANGES_REQUESTED', commit_id: base, author: 'alice' };
  const bot = { ...request, id: 2, author: { login: 'Scan[bot]' } };
  const clean = { state: 'COMMENTED', author: 'scan[bot]', commit: { oid: safe }, findings: 0, blockers: [], body: '' };
  expect(review([request]).status).toBe('fail');
  expect(review([bot, { ...clean, body: undefined }]).status).toBe('fail');
  const result = review([request, bot, { ...request, id: 3, isBot: true, commit_id: safe }, clean]);
  expect(result.status).toBe('fail');
  expect(result.evidence).toMatchObject({
    humanChangesRequested: [{ id: 1 }], botChangesRequestedCurrent: [{ id: 3 }],
    botChangesRequestedStale: [{ id: 2 }], staleBotDismissable: true, dismissRequiresComment: true,
  });
  const explicit = { ...request, authorType: 'Bot', author: 'scanner' };
  const approved = { ...clean, author: 'scanner', isBot: true, state: 'APPROVED' };
  expect(review([explicit, approved])).toMatchObject({ status: 'fail', evidence: { staleBotDismissable: true } });
  expect(review([{ ...explicit, state: 'DISMISSED' }, approved]).status).toBe('pass');
  for (const entries of [
    [clean, bot], [bot, { ...clean, author: 'otherbot' }], [bot, { ...clean, findings: 1 }],
    [bot, { ...clean, blockers: ['open'] }], [bot, { ...clean, commit: { oid: base } }],
    [{ ...bot, submittedAt: '2026-02-02' }, { ...clean, submittedAt: '2026-02-01' }],
    [{ ...bot, commit_id: safe }, clean],
  ]) {
    expect(review(entries)).toMatchObject({ status: 'fail', evidence: { botChangesRequestedStale: [], staleBotDismissable: false } });
  }
});

function requestEvidence(...reviews) {
  const pr = { ...metadata(safe), reviews };
  return evaluatePrGate({ paths: [], head: safe, pr }).terms['cross-lab-review'].evidence;
}

test('bare bot endings and explicit human signals keep change requests human', () => {
  const authors = [
    { author: 'talbot' }, { author: 'defi-bot' },
    { author: 'scan[bot]', isBot: false, authorType: 'Bot' },
    { author: 'scan[bot]', authorType: 'User', isBot: true },
    { author: { login: 'scan[bot]', __typename: 'User', type: 'Bot' } },
    { author: { login: 'scan[bot]', type: 'User' } },
    { author: 'scan[bot]', user: { type: 'User' } },
  ];
  const reviews = authors.map((fields, id) => ({ ...fields, id, state: 'CHANGES_REQUESTED', commit_id: base }));
  expect(requestEvidence(...reviews).humanChangesRequested.map(r => r.id)).toEqual(reviews.map(r => r.id));
});

test('a same-login follow-up must itself be a bot review', () => {
  const request = { author: 'scanner', authorType: 'Bot', state: 'CHANGES_REQUESTED', commit_id: base };
  const clean = { author: 'scanner', state: 'APPROVED', commit_id: safe, findings: 0 };
  expect(requestEvidence(request, clean).staleBotDismissable).toBe(false);
  expect(requestEvidence(request, { ...clean, author: { login: 'scanner', __typename: 'Bot' } }).staleBotDismissable).toBe(true);
});

test('only the latest same-bot review can establish a clean head', () => {
  const bot = { author: 'scan[bot]' };
  const request = { ...bot, id: 1, state: 'CHANGES_REQUESTED', commit_id: base, submittedAt: '2026-02-01' };
  const clean = { ...bot, state: 'COMMENTED', findings: 0, commit_id: safe, submittedAt: '2026-02-02' };
  for (const change of [{ findings: 2, blockers: ['open'] }, { state: 'CHANGES_REQUESTED' }, { commit_id: base }, { findings: undefined }]) {
    const latest = { ...clean, ...change, submittedAt: '2026-02-03' };
    const evidence = requestEvidence(request, clean, latest);
    expect(evidence.botChangesRequestedCurrent.map(r => r.id)).toContain(1);
    expect(evidence.staleBotDismissable).toBe(false);
  }
  const dirty = { ...clean, findings: 1, submittedAt: '2026-02-01T12:00:00Z' };
  expect(requestEvidence(clean, dirty, request).staleBotDismissable).toBe(true);
  expect(requestEvidence(request, clean, { ...dirty, author: 'other[bot]', submittedAt: '2026-02-03' }).staleBotDismissable).toBe(true);
});

test('REST submission times order reviews even when newest comes first', () => {
  const request = { author: 'scan[bot]', state: 'CHANGES_REQUESTED', commit_id: base, submitted_at: '2026-02-02T00:00:00Z' };
  const clean = { author: 'scan[bot]', state: 'COMMENTED', commit_id: safe, blockers: [], submitted_at: '2026-02-03T00:00:00Z' };
  expect(requestEvidence(clean, request).staleBotDismissable).toBe(true);
  expect(requestEvidence(request, { ...clean, submitted_at: '2026-02-01T00:00:00Z' }).staleBotDismissable).toBe(false);
  const rest = { author: undefined, user: { login: 'defi-bot', type: 'Bot' } };
  expect(requestEvidence({ ...clean, ...rest }, { ...request, ...rest }).staleBotDismissable).toBe(true);
});

function synthetic(parent, message, otherParent) {
  return git('-c', 'user.name=Fixture', '-c', 'user.email=test@example.test',
    'commit-tree', `${parent}^{tree}`, '-p', parent, ...(otherParent ? ['-p', otherParent] : []), '-m', message);
}

test('hygiene reports every bad non-merge commit and never waives messages or file counts', () => {
  const valid = synthetic(safe, `feat(ui)!: ${'x'.repeat(61)}\n\n${'x'.repeat(72)}\nSee https://example.test/${'x'.repeat(90)}`);
  const merge = synthetic(valid, 'Merge branch', synthetic(base, 'ci: test side branch'));
  expect(facts(merge).code).toBe(0);
  const bad = synthetic(merge, 'bad subject');
  const long = synthetic(bad, `fix: ${'x'.repeat(68)}`);
  const footer = synthetic(long, `docs: attribution\n\nSigned-off-by: ${'x'.repeat(60)}`);
  for (const sha of [bad, long, footer]) expect(facts(sha).code).toBe(2);
  const hygiene = facts(footer).data.terms['commit-hygiene'];
  expect(hygiene.status).toBe('fail');
  expect(hygiene.evidence.commitCount).toBe(6);
  expect(hygiene.evidence.invalidMessages.map(item => item.sha).sort()).toEqual([bad, long, footer].sort());
  const files = facts(risk, undefined, '--allow-large').data.terms['commit-hygiene'];
  expect(files.status).toBe('fail');
  expect(files.evidence.multiFileCommits).toEqual([{ sha: risk, fileCount: Object.keys(stopped).length + 1 }]);
});

test('the 41st non-merge commit triggers an explicit overridable step back', () => {
  let tip = base;
  for (let i = 0; i < 40; i++) tip = synthetic(tip, 'test: empty');
  expect(facts(tip).code).toBe(0);
  tip = synthetic(tip, 'test: one more');
  const result = facts(tip);
  expect(result.code).toBe(2);
  expect(result.data.terms['commit-hygiene'].evidence).toMatchObject({ commitCount: 41, reason: 'architectural-step-back' });
  expect(facts(tip, undefined, '--allow-large').data.terms['commit-hygiene'])
    .toMatchObject({ status: 'pass', evidence: { allowLarge: true, reason: 'architectural-step-back' } });
});

test('net diff size excludes locks and counts deletions, while individual large commits only warn', () => {
  git('checkout', '--detach', '-q', base);
  for (const path of ['bun.lock', 'nested/bun.lockb', 'nested/package-lock.json', 'npm-shrinkwrap.json',
    'deep/nested/pnpm-lock.yaml', 'nested/yarn.lock']) {
    put(path, 'lock\n'.repeat(3100));
    commit('build: update lock');
  }
  put('nested/other.lock', 'line\n'.repeat(1500));
  const limit = commit('feat: add source');
  rmSync(`${repo}/${deleted}`);
  const over = commit('chore: remove old test');
  put('nested/other.lock', 'line\n'.repeat(1400));
  const smaller = commit('refactor: trim source');
  git('checkout', '--detach', '-q', risk);
  expect(facts(over).code).toBe(2);
  const result = facts(limit);
  expect(result.code).toBe(0);
  const { largeCommits, changedLines } = result.data.terms['commit-hygiene'].evidence;
  expect(changedLines).toBe(1500);
  expect(largeCommits).toContainEqual({ sha: limit, changedLines: 1500 });
  expect(facts(over).data.terms['commit-hygiene']).toMatchObject({
    status: 'fail', evidence: { changedLines: 1501, reason: 'architectural-step-back', maxChangedLines: 1500 },
  });
  expect(facts(over, undefined, '--allow-large').data.terms['commit-hygiene'].status).toBe('pass');
  expect(facts(smaller).data.terms['commit-hygiene']).toMatchObject({
    status: 'pass', evidence: { changedLines: 1401, largeCommits },
  });
});
