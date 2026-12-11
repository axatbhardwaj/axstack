import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { evaluatePrGate } from '../../skills/axstack/scripts/pr-gate.js';
import { gitArgv, gitEnv } from '../../skills/axstack/scripts/git-argv.js';

const root = `${import.meta.dir}/../..`;
const cli = `${root}/skills/axstack/scripts/pr-gate.js`;
const repoStops = `${root}/.axstack/stops.json`;
const owned = mkdtempSync(`${process.env.TMPDIR || '/tmp'}/pr-gate-`);
const repo = `${owned}/repo`;
const sandbox = 'skills/axstack/sandbox/foo.js';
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
  [sandbox]: 'skills/axstack/sandbox/**', [deleted]: deleted,
  'tests/workflows/sandbox-case.js': 'tests/workflows/sandbox-*',
  'tests/workflows/prose-budget.json': 'tests/workflows/prose-budget.json',
};

beforeAll(() => {
  mkdirSync(repo);
  git('init', '-q');
  put(sandbox);
  put(deleted);
  put('.axstack/stops.json', JSON.stringify({ stops: ['docs/**'] }));
  base = commit('base');
  put('src/file.js');
  safe = commit('safe');
  mkdirSync(`${repo}/tmp`);
  renameSync(`${repo}/${sandbox}`, `${repo}/${renamed}`);
  rmSync(`${repo}/${deleted}`);
  for (const path of Object.keys(stopped).filter(path => path !== sandbox && path !== deleted)) put(path);
  put('docs/readme.md');
  risk = commit('risk');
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

const marker = (sha, lab = 'anthropic', r = 1) => ({ body: `<!-- axstack-review r=${r} sha=${sha} lab=${lab} -->` });
const check = (status = 'COMPLETED', conclusion = 'SUCCESS') => ({ name: 'CI', status, conclusion });
const metadata = head => ({ headRefOid: head, comments: [marker(head.slice(0, 7))],
  authorLabs: ['openai'], unresolvedThreads: 0, checks: [check()] });

test('safe diff reports five evidenced terms and counts without changing the repository', () => {
  const index = readFileSync(`${repo}/.git/index`);
  const result = facts();
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.summary).toEqual({ pass: 1, fail: 0, unknown: 0, na: 4 });
  expect(Object.keys(result.data.terms).sort()).toEqual(['checks', 'cross-lab-review', 'head-match', 'scope-lock', 'stop-paths']);
  for (const [name, term] of Object.entries(result.data.terms)) {
    expect(term.status).toBe(name === 'stop-paths' ? 'pass' : 'n/a');
    expect(term.evidence).toBeDefined();
  }
  expect(readFileSync(`${repo}/.git/index`)).toEqual(index);
  expect(git('status', '--porcelain', '--ignored')).toBe('');
});

test('built-in and explicit repository stops report exact paths and globs, including moved and deleted files', () => {
  const result = facts('HEAD', undefined, '--stops', repoStops);
  expect(result.code, result.stderr).toBe(2);
  const term = result.data.terms['stop-paths'];
  expect(term.status).toBe('fail');
  for (const [path, pattern] of Object.entries(stopped)) {
    expect(term.evidence.matches.find(match => match.path === path)?.patterns).toContain(pattern);
  }
  expect(term.evidence.matches).toHaveLength(Object.keys(stopped).length);
  expect(JSON.parse(readFileSync(repoStops, 'utf8')).stops).toContain('skills/axstack/sandbox');
});

test('automatically reads stops from the specified repo', () => {
  expect(facts(risk).data.terms['stop-paths'].evidence.matches).toContainEqual({ path: 'docs/readme.md', patterns: ['docs/**'] });
});

test('scope checks both rename endpoints, deleted paths and multiline meta lists', () => {
  for (const body of ['<!-- axstack-scope: docs/**, src/** -->', '<!-- axstack-meta\nscope:\n  - docs/**\n  - src/**\n-->']) {
    expect(facts(safe, { body }).data.terms['scope-lock'].status).toBe('pass');
  }
  expect(facts(safe, { body: 'ordinary text' }).data.terms['scope-lock'].status).toBe('n/a');
  for (const [pattern, outside] of [['tmp/**', sandbox], ['skills/**', renamed], ['src/**', deleted]]) {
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
  expect(facts(safe, pr).code).toBe(0);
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
    const result = facts(safe, { ...pr, ...change });
    expect(result.data.terms['cross-lab-review'].status, JSON.stringify(change)).toBe(status);
    expect(result.code).toBe(status === 'pass' ? 0 : 2);
  }
  for (const [head, flags] of [[safe, ['--security']], [risk, []]]) {
    for (const round of [3, 4]) {
      const term = facts(head, { ...metadata(head), comments: [marker(head, 'anthropic', round)] }, ...flags).data.terms['cross-lab-review'];
      expect(term.status).toBe(round === 3 ? 'pass' : 'fail');
    }
  }
});

test('help documents inputs, effects and exits, and invalid input exits 1', () => {
  const help = invoke('--help');
  expect(help.code).toBe(0);
  for (const flag of ['facts', '--repo', '--base', '--head', '--pr-file', '--stops', '--security', '--json', '--help']) expect(help.stdout).toContain(flag);
  expect(help.stdout).toMatch(/read-only/i);
  expect(help.stdout).toMatch(/writes nothing/i);
  expect(invoke('facts', '--wat').code).toBe(1);
  expect(facts('bogus-ref').code).toBe(1);
  writeFileSync(`${owned}/malformed`, '{');
  expect(facts(safe, undefined, '--pr-file', `${owned}/malformed`).code).toBe(1);
  expect(facts(safe, undefined, '--stops', `${owned}/malformed`).code).toBe(1);
  expect(facts(safe, undefined, '--stops', `${owned}/absent`).code).toBe(1);
});

test('the packaged helper passes the run-record script inventory', () => {
  const run = Bun.spawnSync([process.execPath, 'test', 'tests/workflows/run-record.test.js',
    '-t', 'run-record helpers stay in packaged skills'], { cwd: root, env });
  expect(run.exitCode, run.stderr.toString()).toBe(0);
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
])('built-in stops cover %s', (path, pattern) => {
  const term = evaluatePrGate({ paths: [path], head: safe }).terms['stop-paths'];
  expect(term.status).toBe('fail');
  expect(term.evidence.matches[0].patterns).toContain(pattern);
});

test('the repository stop covers files nested under a sandbox test directory', () => {
  const path = 'tests/workflows/sandbox-suite/fixtures/example.js';
  const stops = JSON.parse(readFileSync(repoStops, 'utf8')).stops;
  const term = evaluatePrGate({ paths: [path], head: safe, stops }).terms['stop-paths'];
  expect(term.status).toBe('fail');
  expect(term.evidence.matches[0].patterns).toContain('tests/workflows/sandbox-*/**');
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
  expect(facts(safe, { ...metadata(safe), reviews: [stale] }).code).toBe(0);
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
  expect(result.data.terms['stop-paths'].evidence.reason).toMatch(/ancestor|merge.base/i);
});
