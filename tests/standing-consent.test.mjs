import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluatePrGate } from '../runtime/review/facts.mjs';
import { packetScope } from '../runtime/review/packet.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const bytes = value => Buffer.from(JSON.stringify(value));
const repository = 'example-owner/example-site';
const cli = fileURLToPath(new URL('../runtime/review/facts.mjs', import.meta.url));
const url = `https://github.com/${repository}/pull/7`;
const workflow = '.github/workflows/build.yml';
const files = { [workflow]: 'build', 'next.config.ts': 'config', 'build.lock': Buffer.from([0, 255, 10]) };
const grant = {
  repository, repositoryId: 123, ownerId: 456, baseBranch: 'main', effect: 'live',
  expiresAt: '2032-03-01T00:00:00Z', source: 'Private fixture note',
  protectedGlobs: ['next.config.*', 'scripts/**'],
  protectedFiles: Object.entries(files).map(([path, data]) => ({ path, sha256: sha(data) })),
};
const policy = (...entries) => ({ version: 1, entries });
const original = effect => ({ status: 'fail', evidence: { effect, reason: 'human consent required' } });
const now = () => Date.parse('2032-02-29T00:00:00Z');
const root = mkdtempSync(join(tmpdir(), 'consent-'));
const repo = join(root, 'repo');
after(() => rmSync(root, { recursive: true, force: true }));
const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
  ...args], { cwd: repo, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
function put(path, data) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), data);
}
function commit() {
  git('add', '-A');
  git('commit', '-qm', 'test: fixture');
  return git('rev-parse', 'HEAD');
}
let base, safe;
before(() => {
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  for (const [path, data] of Object.entries(files)) put(path, data);
  put('page.txt', 'before');
  base = commit();
  put('page.txt', 'after');
  safe = commit();
});

function fixture(head = safe) {
  const dir = mkdtempSync(join(root, 'policy-'));
  const policyPath = join(dir, 'grant.json');
  const save = data => writeFileSync(policyPath, data, { mode: 0o600 });
  save(bytes(policy(grant)));
  const scope = packetScope(repo, base, head);
  const identity = { id: 123, full_name: repository };
  const endpoints = {
    [`repos/${repository}`]: { ...identity, owner: { id: 456, type: 'User' }, fork: false },
    [`repos/${repository}/pulls/7`]: { number: 7, state: 'open', head: { repo: { ...identity }, sha: head },
      base: { repo: { ...identity }, ref: 'main', sha: base } },
    [`repos/${repository}/git/ref/heads/main`]: { ref: 'refs/heads/main', object: { type: 'commit', sha: base } },
  };
  const calls = [];
  const consent = { policyPath, now, readGithub(endpoint) {
    calls.push(endpoint);
    return bytes(endpoints[endpoint]);
  } };
  const pr = { url, baseRefName: 'main', headRefOid: head, baseRefOid: base, baseTipOid: base };
  const gate = options => evaluatePrGate({ repo, base, head, scope, paths: scope.paths, pr, consent, effect: 'live', ...options });
  const effect = (value = 'live', options) => gate({ effect: value, ...options }).terms.effect;
  return { dir, save, consent, scope, pr, calls, responses: Object.values(endpoints), gate, effect };
}

test('live grant clears only the effect term and keeps all Ready checks', () => {
  const { pr, scope, gate, calls } = fixture();
  Object.assign(pr, { body: 'Update page', authorLabs: ['google'], unresolvedThreads: 0,
    checks: [{ status: 'completed', conclusion: 'success' }], ciRunsTruncated: false,
    ciRuns: [{ id: 1, attempt: 1, workflow: 'build', event: 'pull_request', headSha: safe, testedBaseSha: base }] });
  const evidence = {
    isolation: { groups: [] }, reviews: ['first', 'second'],
    laneVote: { summary: 'Page update', votes: [{ model: 'gpt-6.2-sol', run: 'vote', needed: true, lane: 'normal' }] },
    ticket: { id: 'page', revision: 'one', owner: 'editor', outcome: 'Update page', target: 'site', falseSuccess: 'stale',
      dependencies: [], exclusions: [], acceptanceChecks: ['build'], evidence: ['build log'], requirementIds: ['page'], paths: scope.paths,
      proof: [{ requirement: 'page', name: 'page', kinds: ['infra'], expected: 'build passes' }] },
    entrypoints: [{ subsystem: 'site', command: 'build', paths: scope.paths, entrypoint: { path: 'page.txt', line: 1 },
      tests: [{ path: 'page.txt', start: 1, end: 1 }], result: { head: safe, exitCode: 0 } }],
  };
  const check = changes => gate({ ready: true, evidence, hygiene: { status: 'pass' },
    readReview: id => ({ ...scope, status: 'pass', lab: id === 'first' ? 'openai' : 'claude' }), ...changes });
  const { ready, terms } = check();
  assert.equal(terms.effect.status, 'pass');
  assert.equal(terms.effect.evidence.policySha256, sha(bytes(policy(grant))));
  assert.equal(terms.effect.evidence.expiresAt, grant.expiresAt);
  assert.ok(terms.effect.evidence.reason);
  assert.ok(!JSON.stringify(terms.effect).includes(grant.source));
  assert.equal(calls.length, 3);
  assert.equal(ready, 'pass');
  assert.equal(terms.lane.evidence.lane, 'sensitive');
  for (const [term, changes] of [
    ['outside-review', { evidence: { ...evidence, reviews: ['first'] } }],
    ['checks', { pr: { ...pr, checks: [] } }],
    ['checks', { pr: { ...pr, checks: [...pr.checks, { status: 'completed', conclusion: 'failure' }] } }],
    ['ci-fresh', { pr: { ...pr, ciRuns: [] } }],
    ['feedback', { pr: { ...pr, unresolvedThreads: 1 } }],
    ['stop-paths', { stops: ['page.txt'] }],
  ]) {
    const held = check(changes);
    assert.equal(held.terms.effect.status, 'pass');
    assert.notEqual(held.terms[term].status, 'pass');
    assert.equal(held.ready, 'hold');
  }
});

test('absent and unmatched grants preserve defaults without network reads', () => {
  const { consent, save, effect, calls } = fixture();
  rmSync(consent.policyPath);
  for (const data of [null, policy({ ...grant, repository: 'other/site' }), policy({ ...grant, baseBranch: 'other' })]) {
    if (data) save(bytes(data));
    assert.deepEqual(effect(), original('live'));
    assert.deepEqual(effect('below-staging'), { status: 'pass', evidence: { effect: 'below-staging' } });
  }
  save(bytes(policy(grant)));
  assert.deepEqual(effect('staging-or-higher'), original('staging-or-higher'));
  assert.equal(effect('unknown').status, 'unknown');
  assert.deepEqual(calls, []);
});

const defaults = { 'below-staging': { status: 'pass', evidence: { effect: 'below-staging' } }, live: original('live') };
for (const [value, expected] of Object.entries(defaults)) {
  for (const link of ['directory', 'ancestor']) {
    test(`${value} keeps defaults only for an absent file under a linked ${link}`, () => {
      const { dir, consent, effect, calls } = fixture();
      const nested = link === 'ancestor' ? 'config' : '';
      mkdirSync(join(dir, nested), { recursive: true, mode: 0o700 });
      symlinkSync(dir, dir + '-link');
      consent.policyPath = join(dir + '-link', nested, 'policy.json');
      writeFileSync(join(dir, nested, 'policy.json'), bytes(policy(grant)), { mode: 0o600 });
      assert.equal(effect(value).status, 'unknown');
      rmSync(join(dir, nested, 'policy.json'));
      assert.deepEqual(effect(value), expected);
      assert.deepEqual(calls, []);
    });
  }

  test(`${value} keeps defaults without a PR after validating the policy`, () => {
    const { save, effect, calls } = fixture();
    save('{');
    assert.equal(effect(value, { pr: null }).status, 'unknown');
    save(bytes(policy(grant)));
    assert.deepEqual(effect(value, { pr: null }), expected);
    assert.deepEqual(calls, []);
  });

  test(`${value} holds a supplied PR with an absent or malformed URL`, () => {
    const { pr, effect, calls } = fixture();
    delete pr.url;
    assert.equal(effect(value).status, 'unknown');
    pr.url = url + '?invalid';
    assert.equal(effect(value).status, 'unknown');
    assert.deepEqual(calls, []);
  });
}

test('listed branches cannot be downgraded, even with expired consent or case variation', () => {
  const { save, calls, effect, pr } = fixture();
  pr.url = url.replace(repository, repository.toUpperCase());
  assert.equal(effect('below-staging').status, 'fail');
  save(bytes(policy({ ...grant, expiresAt: new Date(now()).toISOString() })));
  assert.equal(effect('below-staging').status, 'fail');
  assert.equal(effect().status, 'fail');
  assert.match(effect().evidence.reason, /expir/i);
  delete pr.baseRefName;
  assert.equal(effect('below-staging').status, 'unknown');
  assert.deepEqual(calls, []);
});

test('invalid policy poisons all entries and holds both effects without a lookup', () => {
  const { save, effect, calls } = fixture();
  const pin = grant.protectedFiles[0];
  const invalid = [
    { repositoryId: '123' }, { ownerId: 0 }, { repository: '../site' }, { baseBranch: 'a//b' },
    { source: ' ' }, { effect: 'test' }, { extra: true }, { expiresAt: 'never' }, { expiresAt: '2031-02-29T00:00:00Z' },
    { protectedFiles: [] }, { protectedGlobs: [] }, { protectedGlobs: undefined }, { protectedFiles: undefined },
    { protectedFiles: [pin, pin] }, { protectedGlobs: ['a', 'a'] },
    ...[{ path: 'a*' }, { path: '../file' }, { sha256: 'abc' }, { extra: true }].map(p => ({ protectedFiles: [{ ...pin, ...p }] })),
    ...['', '/a', 'a/', './a', 'a//b', '!x', 'a/../b', 'a\\b', 'a[', '[x]', '{x,y}', 'a?', 'a**', '***', 'x y', 7]
      .map(pattern => ({ protectedGlobs: [pattern] })),
  ];
  const valid = bytes(policy(grant));
  const invalidUtf8 = Buffer.from(valid);
  invalidUtf8[valid.indexOf(grant.source)] = 255;
  for (const data of [
    Buffer.from('{'), invalidUtf8, Buffer.concat([valid, Buffer.alloc(1024 * 1024, 32)]),
    Buffer.from('{"version":2,"vers\\u0069on":1,"entries":[]}'),
    bytes({ ...policy(grant), version: 2 }), bytes({ ...policy(grant), extra: true }), bytes(policy(grant, grant)),
    ...invalid.map(change => bytes(policy(grant, { ...grant, repository: 'other/site', repositoryId: 789, ...change }))),
  ]) {
    save(data);
    for (const value of ['below-staging', 'live']) assert.equal(effect(value).status, 'unknown', data.toString('utf8', 0, 100));
  }
  assert.deepEqual(calls, []);
});

test('permissions, ownership, file type and directory links are enforced before reading', t => {
  const { consent, dir, effect, calls } = fixture();
  const file = consent.policyPath;
  const held = () => assert.equal(effect('below-staging').status, 'unknown');
  const uid = t.mock.method(process, 'getuid', () => -1);
  held();
  uid.mock.restore();
  chmodSync(file, 0o640);
  held();
  chmodSync(file, 0o600);
  chmodSync(dir, 0o770);
  held();
  chmodSync(dir, 0o700);
  symlinkSync(dir, dir + '-link');
  consent.policyPath = join(dir + '-link', 'grant.json');
  held();
  consent.policyPath = file;
  renameSync(file, file + '.old');
  symlinkSync(file + '.old', file);
  held();
  rmSync(file);
  mkdirSync(file);
  held();
  assert.deepEqual(calls, []);
});

for (const [label, sha] of [['stale', 'a'.repeat(40)], ['absent', undefined]]) {
  test(`the verified current tip takes precedence over a PR base SHA that is ${label}`, () => {
    const { effect, responses: [, pull] } = fixture();
    pull.base.sha = sha;
    assert.equal(effect().status, 'pass');
  });
}

test('a moved current tip holds consent even when the PR base SHA matches', () => {
  const { effect, responses: [, pull, tip] } = fixture();
  assert.equal(pull.base.sha, base);
  tip.object.sha = safe;
  const result = effect();
  assert.equal(result.status, 'fail');
  assert.equal(result.evidence.reason, 'base branch tip mismatch');
});

test('GitHub mismatch fails and partial responses stay unknown', () => {
  const { effect, responses: [remote, pull, tip] } = fixture();
  for (const [object, key, value] of [
    [remote, 'id', 42], [remote, 'full_name', 'other/site'], [remote.owner, 'id', 42],
    [remote.owner, 'type', 'Organization'], [remote, 'fork', true], [pull, 'state', 'closed'], [pull, 'number', 9],
    [pull.head.repo, 'id', 42], [pull.head.repo, 'full_name', 'other/site'], [pull.base.repo, 'id', 42],
    [pull.head, 'sha', base], [pull.base, 'ref', 'dev'], [tip, 'ref', 'refs/heads/dev'], [tip.object, 'sha', safe],
  ]) {
    const originalValue = object[key];
    object[key] = value;
    const mismatch = effect();
    assert.equal(mismatch.status, 'fail', key);
    assert.notEqual(mismatch.evidence.reason, 'human consent required', key);
    delete object[key];
    assert.equal(effect().status, 'unknown', key);
    object[key] = originalValue;
  }
});

test('API failure, timeout, malformed JSON and invalid bytes are private and unknown', () => {
  const { consent, effect } = fixture();
  for (const response of [Error('private detail'), Object.assign(Error('private detail'), { code: 'ETIMEDOUT' }),
    Buffer.from('{"private detail"'), Buffer.from([255]), Buffer.from('{"id":1,"id":2}')]) {
    consent.readGithub = () => {
      if (response instanceof Error) throw response;
      return response;
    };
    const result = effect();
    assert.equal(result.status, 'unknown');
    assert.ok(!JSON.stringify(result).includes('private detail'));
  }
});

test('the default reader uses timed GETs and discards output on failure or timeout', t => {
  const { consent, effect } = fixture();
  const read = consent.readGithub;
  delete consent.readGithub;
  const spawn = childProcess.spawnSync;
  const requests = [];
  let failure;
  const stub = t.mock.method(childProcess, 'spawnSync', (command, args, options) => {
    if (command === 'git') return spawn(command, args, options);
    requests.push({ command, args, options });
    return { status: 0, signal: null, stdout: read(args.at(-1)), stderr: Buffer.alloc(0), ...failure };
  });
  syncBuiltinESMExports();
  try {
    assert.equal(effect().status, 'pass');
    assert.equal(requests.length, 3);
    for (const { command, args, options } of requests) {
      assert.equal(command, 'gh');
      assert.deepEqual(args.slice(0, -1), ['api', '--hostname', 'github.com', '--method', 'GET']);
      assert.ok(options.timeout > 0 && !options.shell);
    }
    for (failure of [
      { status: 1, stderr: Buffer.from('private diagnostic') },
      { status: null, signal: 'SIGTERM', error: Object.assign(Error('private timeout'), { code: 'ETIMEDOUT' }) },
    ]) {
      requests.length = 0;
      const result = effect();
      assert.equal(requests.length, 1);
      assert.equal(result.status, 'unknown');
      assert.doesNotMatch(JSON.stringify(result), /private|example-site/i);
    }
  } finally {
    stub.mock.restore();
    syncBuiltinESMExports();
  }
});

test('a grant that expires while checking the PR no longer authorizes it', () => {
  const { consent, effect } = fixture();
  let time = now();
  consent.now = () => time;
  const read = consent.readGithub;
  consent.readGithub = endpoint => {
    time = Date.parse(grant.expiresAt);
    return read(endpoint);
  };
  assert.match(effect().evidence.reason, /expir/i);
});

test('ambiguous and partial comparisons cannot establish consent', () => {
  const { effect, scope } = fixture();
  for (const options of [{ scope: { bases: [base, safe] } }, { paths: [] }, { comparisonError: 'incomplete' },
    { paths: [], scope: { ...scope, paths: [] } }, { scope: { ...scope, mergeBase: safe } },
    { scope: { ...scope, head: base } }, { scope: { ...scope, paths: [] } }]) {
    assert.equal(effect('live', options).status, 'unknown');
  }
});

test('base coverage includes implicit workflows and exact pins outside globs', () => {
  const { save, effect } = fixture();
  const pins = grant.protectedFiles;
  for (const protectedFiles of [pins.slice(1), [pins[0], pins[2]], [...pins, { ...pins[0], path: 'missing' }],
    pins.map(pin => ({ ...pin, sha256: 'a'.repeat(64) }))]) {
    save(bytes(policy({ ...grant, protectedFiles })));
    assert.equal(effect().status, 'fail');
    assert.match(effect().evidence.reason, /base|hash|pin/i);
  }
});

for (const [change, modify] of [
  ['implicit workflow', () => put('.github/workflows/new.yml', 'new')],
  ['adjacent config', () => put('next.config.mjs', 'new')],
  ['recursive addition', () => put('scripts/nested/job', 'new')],
  ['edit', () => put('next.config.ts', 'edit')],
  ['exact pin edit', () => put('build.lock', 'edit')],
  ['deletion', () => git('rm', '-q', workflow)],
  ['mode change', () => chmodSync(join(repo, 'build.lock'), 0o755)],
  ['rename into glob', () => git('mv', 'page.txt', 'next.config.js')],
  ['rename out of glob', () => git('mv', 'next.config.ts', 'page.ts')],
]) test(`protected change holds for ${change}`, () => {
  git('reset', '--hard', base);
  modify();
  const { effect } = fixture(commit());
  const result = effect();
  assert.equal(result.status, 'fail');
  assert.match(result.evidence.reason, /protected/i);
});

test('a grant added in the checkout cannot authorize the change', () => {
  git('reset', '--hard', base);
  put('standing-consent.json', bytes(policy(grant)));
  const { effect, calls, consent } = fixture(commit());
  rmSync(consent.policyPath);
  assert.deepEqual(effect(), original('live'));
  assert.deepEqual(calls, []);
});

function runCli(value, withPr = false) {
  const { dir, pr } = fixture();
  const decoy = join(dir, 'decoy');
  for (const home of [dir, decoy]) {
    const config = join(home, '.config', 'axstack');
    mkdirSync(config, { recursive: true, mode: 0o700 });
    writeFileSync(join(config, 'standing-consent.json'), home === dir ? bytes(policy(grant)) : '{', { mode: 0o600 });
  }
  const preload = join(dir, 'preload.mjs');
  writeFileSync(preload, `
    import os from 'node:os';
    import child from 'node:child_process';
    import { syncBuiltinESMExports } from 'node:module';
    os.userInfo = () => ({ homedir: import.meta.dirname });
    const spawn = child.spawnSync;
    child.spawnSync = (command, ...args) => {
      if (command === 'gh') process.exit(99);
      return spawn(command, ...args);
    };
    syncBuiltinESMExports();
  `);
  const args = ['--import', preload, cli, '--repo', repo, '--base', base, '--head', safe, '--effect', value, '--json'];
  if (withPr) {
    const file = join(dir, 'pr.json');
    writeFileSync(file, bytes(pr));
    args.push('--pr-file', file);
  }
  const result = childProcess.spawnSync(process.execPath, args, {
    encoding: 'utf8', env: { PATH: process.env.PATH, HOME: decoy, GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.ok([0, 2].includes(result.status), result.stderr);
  return { code: result.status, effect: JSON.parse(result.stdout).terms.effect };
}

test('the CLI reads the OS account policy even with a conflicting HOME', () => {
  const { effect } = runCli('below-staging', true);
  assert.equal(effect.status, 'fail');
  assert.equal(effect.evidence.policySha256, sha(bytes(policy(grant))));
});

for (const [value, expected] of Object.entries(defaults)) {
  test(`CLI without --pr-file keeps the ${value} default with an installed grant`, () => {
    assert.deepEqual(runCli(value), { code: value === 'live' ? 2 : 0, effect: expected });
  });
}

test('help contains a usable fictional policy and explains the trust boundary', () => {
  const help = execFileSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
  assert.match(help, /same OS account/);
  assert.match(help, /GitHub secret/);
  const example = JSON.parse(help.match(/^\{[\s\S]*?^\}$/m)[0]);
  const { save, effect, pr } = fixture();
  save(bytes(example));
  const [{ repository, baseBranch }] = example.entries;
  pr.url = `https://github.com/${repository}/pull/7`;
  pr.baseRefName = baseBranch;
  assert.equal(effect('below-staging').status, 'fail');
});
