import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { authorIsolation } from '../runtime/review/author-isolation.mjs';
import { gitEnv } from '../runtime/review/git-argv.mjs';
import { integrationVerdict } from '../runtime/slices/integration.mjs';

const cli = name => fileURLToPath(new URL(`../runtime/slices/${name}.mjs`, import.meta.url));

function fixture(t, objectFormat = 'sha1') {
  const root = mkdtempSync(join(tmpdir(), 'axstack-slices-integration-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = {
    ...gitEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_ATTR_NOSYSTEM: '1', TMPDIR: root,
  };
  const gitArgs = [
    '-C', root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgSign=false', '-c', 'core.fileMode=true',
  ];
  const git = (...args) => execFileSync('git', [...gitArgs, ...args], { encoding: 'utf8', env }).trim();
  const current = () => git('rev-parse', 'HEAD');
  const save = (path, contents) => {
    writeFileSync(join(root, path), contents);
    git('add', '--', path);
    git('commit', '-qm', `write ${path}`);
    return current();
  };
  git('init', '-q', '--template=', `--object-format=${objectFormat}`);
  const base = save('core.txt', 'base\n');
  const checkout = start => git('checkout', '--quiet', '--detach', start);
  const branch = (start, path, contents = 'owned\n') => {
    checkout(start);
    return save(path, contents);
  };
  const run = (name, ...args) => spawnSync(process.execPath, [
    cli(name), '--repo', root, '--json', ...args,
  ], { encoding: 'utf8', env });
  const verify = (head, ...args) => {
    const result = run('integration', '--base', base, '--head', head,
      '--commander-lab', 'google', '--author-labs', 'openai,claude', ...args);
    assert.ifError(result.error);
    assert.equal(readdirSync(root).some(name => name.startsWith('axstack-slices-merge-')), false);
    return { code: result.status, result: JSON.parse(result.stdout) };
  };
  return { root, git, current, save, base, checkout, branch, run, verify };
}

test('five real slices pass scoped diff, isolation export and ordered merge proof', (t) => {
  const { root, git, current, save, base, checkout, branch, run, verify } = fixture(t);
  const contract = branch(base, 'contract.txt');
  const cliTip = branch(base, 'cli.txt');
  const docs = branch(base, 'docs.txt');
  const adapter = branch(contract, 'adapter.txt');
  const storage = branch(contract, 'storage.txt');
  const row = (id, start, tip, dependsOn = []) => ({ id, paths: [`${id}.txt`], start, tip, dependsOn });
  const input = {
    version: 'axstack-slices/1', base, writingLab: 'openai',
    slices: [
      row('adapter', contract, adapter, ['contract']),
      row('contract', base, contract),
      row('cli', base, cliTip),
      row('storage', contract, storage, ['contract']),
      row('docs', base, docs),
    ],
  };
  const path = join(root, 'slices.json');
  writeFileSync(path, JSON.stringify(input));
  const checked = run('check', '--map', path, '--check-diff', '--export-isolation');
  assert.equal(checked.status, 0, checked.stdout || checked.stderr);
  const { waves, isolation } = JSON.parse(checked.stdout);
  assert.deepEqual(waves, [['contract', 'cli', 'docs'], ['adapter', 'storage']]);
  assert.deepEqual(isolation, { groups: [
    { complete: true, writers: [
      { id: 'contract', start: base, tip: contract },
      { id: 'cli', start: base, tip: cliTip },
      { id: 'docs', start: base, tip: docs },
    ] },
    { complete: true, writers: [
      { id: 'adapter', start: contract, tip: adapter },
      { id: 'storage', start: contract, tip: storage },
    ] },
  ] });
  assert.equal(authorIsolation({ repo: root, roster: isolation }).status, 'pass');

  checkout(base);
  for (const tip of [contract, cliTip, docs, adapter, storage]) {
    git('merge', '--quiet', '--no-edit', tip);
  }
  const head = current();
  const tree = git('rev-parse', 'HEAD^{tree}');
  const pass = verify(head, '--map', path);
  assert.deepEqual(pass, { code: 0, result: {
    status: 'pass', editFree: true, expectedTree: tree, actualTree: tree, authorLabs: ['openai', 'claude'],
  } });
  assert.deepEqual(verify('HEAD', '--tips', [contract, cliTip, docs, adapter, storage].join(',')), pass);

  const edited = save('adapter.txt', 'Owned\n');
  const fail = verify(edited, '--map', path);
  assert.deepEqual(fail, { code: 2, result: {
    status: 'fail', editFree: false, expectedTree: tree, actualTree: git('rev-parse', 'HEAD^{tree}'),
    authorLabs: ['openai', 'claude', 'google'],
    reason: 'integrated head tree differs from deterministic mechanical merge',
  } });
  checkout(head);
  chmodSync(join(root, 'adapter.txt'), 0o755);
  git('update-index', '--chmod=+x', 'adapter.txt');
  git('commit', '-qm', 'change mode');
  assert.equal(verify(current(), '--map', path).result.editFree, false);
  checkout(head);
  assert.equal(verify(save('extra.txt', 'new\n'), '--map', path).result.editFree, false);
});

test('a source-local attribute and merge driver cannot hide a conflict', (t) => {
  const { root, git, current, base, checkout, branch, verify } = fixture(t);
  const left = branch(base, 'core.txt', 'left\n');
  const right = branch(base, 'core.txt', 'right\n');
  const args = ['--tips', `${left},${right}`];
  const conflict = verify(left, ...args);
  assert.equal(conflict.code, 2);
  assert.equal(conflict.result.status, 'conflict');
  assert.equal(conflict.result.action, 'dispatch-same-family-integrator');
  assert.equal(conflict.result.conflictingTip, right);
  mkdirSync(join(root, '.git', 'info'), { recursive: true });
  writeFileSync(join(root, '.git', 'info', 'attributes'), 'core.txt merge=local\n');
  git('config', 'merge.local.driver', 'true');
  checkout(left);
  git('merge', '--quiet', '--no-edit', right);
  assert.equal(git('rev-parse', 'HEAD^{tree}'), git('rev-parse', `${left}^{tree}`));
  assert.deepEqual(verify(current(), ...args), conflict);
});

test('SHA-256 commits work for fast-forwards and synthetic merge parents', (t) => {
  const { base, git, current, checkout, branch, verify } = fixture(t, 'sha256');
  const left = branch(base, 'left.txt');
  const right = branch(base, 'right.txt');
  assert.equal(verify(left, '--tips', left).code, 0);
  checkout(left);
  git('merge', '--quiet', '--no-edit', right);
  const proof = verify(current(), '--tips', `${left},${right}`);
  assert.equal(proof.code, 0);
  assert.equal(proof.result.actualTree.length, 64);
});

test('invalid repos, refs, tips and labs return structured failure', (t) => {
  const { root, base, git, run, verify } = fixture(t);
  const blob = git('rev-parse', 'HEAD:core.txt');
  for (const args of [
    [], ['--tips', ''], ['--tips', base + ','], ['--tips', 'HEAD'], ['--tips', blob],
    ['--tips', 'e'.repeat(base.length)], ['--tips', base, '--map', join(root, 'map.json')],
  ]) {
    assert.equal(verify(base, ...args).code, 2, JSON.stringify(args));
  }
  assert.equal(verify(blob, '--tips', base).code, 2);
  for (const [flag, value] of [
    ['--base', 'missing'], ['--head', '--help'], ['--repo', join(root, 'absent')],
    ['--commander-lab', 'codex'], ['--author-labs', 'openai,'], ['--author-labs', ''],
  ]) {
    const options = {
      '--base': base, '--head': base, '--commander-lab': 'google', '--author-labs': 'openai', '--tips': base,
    };
    options[flag] = value;
    const result = run('integration', ...Object.entries(options).flat());
    assert.equal(result.status, 2);
    assert.equal(JSON.parse(result.stdout).status, 'fail');
  }
  assert.equal(run('integration', '--help').status, 0);
});

test('failed proof counts the Commander once even when listed by model ID', () => {
  const result = integrationVerdict('expected', 'actual', ['gpt-6.2-sol', 'openai', 'google'], 'openai');
  assert.deepEqual(result.authorLabs, ['gpt-6.2-sol', 'google']);
});
