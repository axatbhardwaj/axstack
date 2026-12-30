import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { authorIsolation } from '../runtime/review/author-isolation.mjs';
import { gitEnv } from '../runtime/review/git-argv.mjs';
import { integrationVerdict } from '../runtime/slices/integration.mjs';

const cli = name => fileURLToPath(new URL(`../runtime/slices/${name}.mjs`, import.meta.url));
const row = (id, start, tip, dependsOn = []) => ({ id, paths: [`${id}.txt`], start, tip, dependsOn });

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
  const mapFile = (slices, mapBase = base, writingLab = 'openai') => {
    const path = join(root, 'slices.json');
    writeFileSync(path, JSON.stringify({ version: 'axstack-slices/1', base: mapBase, writingLab, slices }));
    return path;
  };
  return { root, git, current, save, base, checkout, branch, run, verify, mapFile };
}

test('five real slices pass scoped diff, isolation export and ordered merge proof', (t) => {
  const { root, git, current, save, base, checkout, branch, run, verify } = fixture(t);
  const contract = branch(base, 'contract.txt');
  const cliTip = branch(base, 'cli.txt');
  const docs = branch(base, 'docs.txt');
  const adapter = branch(contract, 'adapter.txt');
  const storage = branch(contract, 'storage.txt');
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
  const tips = [contract, cliTip, docs, adapter, storage];
  const evidence = { verifiedBy: 'map', base, head, tips };
  assert.deepEqual(pass, { code: 0, result: {
    status: 'pass', editFree: true, expectedTree: tree, actualTree: tree, authorLabs: ['openai', 'claude'],
    ...evidence,
  } });
  assert.deepEqual(verify('HEAD', '--tips', tips.join(',')),
    { code: 0, result: { ...pass.result, verifiedBy: 'tips' } });

  const edited = save('adapter.txt', 'Owned\n');
  const fail = verify(edited, '--map', path);
  assert.deepEqual(fail, { code: 2, result: {
    status: 'fail', editFree: false, expectedTree: tree, actualTree: git('rev-parse', 'HEAD^{tree}'),
    authorLabs: ['openai', 'claude', 'google'],
    reason: 'integrated head tree differs from deterministic mechanical merge',
    ...evidence, head: edited,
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
  assert.deepEqual(conflict.result, {
    status: 'conflict', action: 'dispatch-same-family-integrator', conflictingTip: right,
    verifiedBy: 'tips', base, head: left, tips: [left, right],
  });
  mkdirSync(join(root, '.git', 'info'), { recursive: true });
  writeFileSync(join(root, '.git', 'info', 'attributes'), 'core.txt merge=local\n');
  git('config', 'merge.local.driver', 'true');
  checkout(left);
  git('merge', '--quiet', '--no-edit', right);
  assert.equal(git('rev-parse', 'HEAD^{tree}'), git('rev-parse', `${left}^{tree}`));
  assert.deepEqual(verify(current(), ...args), { code: 2, result: { ...conflict.result, head: current() } });
});

for (const stage of ['check', 'integration']) {
  function rejectMap(f, path, head, reason) {
    const proof = stage === 'check'
      ? f.run('check', '--map', path, '--check-diff')
      : f.run('integration', '--base', f.base, '--head', head,
        '--map', path, '--commander-lab', 'google', '--author-labs', 'openai');
    assert.equal(proof.status, 2, proof.stdout || proof.stderr);
    const result = JSON.parse(proof.stdout);
    assert.equal(result.status, 'fail');
    assert.match(result.reason, reason);
  }

  test(`${stage} rejects a root slice starting after base`, (t) => {
    const f = fixture(t);
    const start = f.branch(f.base, 'other.txt');
    const tip = f.save('work.txt', 'owned\n');
    rejectMap(f, f.mapFile([row('work', start, tip)]), tip, /start.*base/);
  });

  test(`${stage} requires a single dependency's exact tip`, (t) => {
    const f = fixture(t);
    const dependency = f.branch(f.base, 'dependency.txt');
    for (const start of [f.base, f.branch(dependency, 'intervening.txt')]) {
      const tip = f.branch(start, 'work.txt');
      f.git('merge', '--quiet', '--no-edit', dependency);
      rejectMap(f, f.mapFile([
        row('dependency', f.base, dependency), row('work', start, tip, ['dependency']),
      ]), f.current(), /start.*dependency/);
    }
  });

  test(`${stage} rejects an edited base containing a slice tip`, (t) => {
    const f = fixture(t);
    const tip = f.branch(f.base, 'work.txt');
    const edited = f.save('other.txt', 'edited\n');
    rejectMap({ ...f, base: edited }, f.mapFile([row('work', f.base, tip)], edited), edited, /base.*tip/);
  });

  test(`${stage} accepts the mechanical dependency tree and rejects a hand edit`, (t) => {
    const f = fixture(t);
    const common = f.branch(f.base, 'common.txt');
    const left = f.branch(common, 'left.txt');
    const right = f.branch(f.base, 'right.txt');
    f.checkout(left);
    f.git('merge', '--quiet', '--no-edit', right);
    const start = f.current();
    const rows = [row('right', f.base, right), row('common', f.base, common), row('left', common, left, ['common'])];
    const tip = f.save('work.txt', 'owned\n');
    const valid = f.mapFile([...rows, row('work', start, tip, ['left', 'right'])]);
    const accepted = stage === 'check'
      ? f.run('check', '--map', valid, '--check-diff')
      : f.run('integration', '--base', f.base, '--head', tip, '--map', valid,
        '--commander-lab', 'google', '--author-labs', 'openai');
    assert.equal(accepted.status, 0, accepted.stdout || accepted.stderr);
    f.checkout(start);
    writeFileSync(join(f.root, 'outside.txt'), 'hand edit\n');
    f.git('add', 'outside.txt');
    f.git('commit', '--amend', '--no-edit');
    const edited = f.current();
    const editedTip = f.save('work.txt', 'owned\n');
    rejectMap(f, f.mapFile([...rows, row('work', edited, editedTip, ['left', 'right'])]),
      editedTip, /start.*mechanical/);
  });

  for (const absorption of ['ours merge', 'merge then revert', 'partial merge']) {
    test(`${stage} rejects a multi-dependency start with an unrelated ${absorption}`, (t) => {
      const f = fixture(t);
      const left = f.branch(f.base, 'left.txt');
      const right = f.branch(f.base, 'right.txt');
      const firstVictimCommit = f.branch(f.base, 'victim.txt', 'first\n');
      const victim = f.save('victim-extra.txt', 'second\n');
      f.checkout(left);
      f.git('merge', '--quiet', '--no-edit', right);
      const dependencyTree = f.git('rev-parse', 'HEAD^{tree}');
      if (absorption === 'ours merge') {
        f.git('merge', '--quiet', '--no-edit', '-s', 'ours', victim);
      } else if (absorption === 'partial merge') {
        f.git('merge', '--quiet', '--no-commit', firstVictimCommit);
        f.git('rm', '--quiet', '--force', 'victim.txt');
        f.git('commit', '-qm', 'discard partially absorbed slice');
      } else {
        f.git('merge', '--quiet', '--no-edit', victim);
        f.git('revert', '--no-edit', '-m', '1', 'HEAD');
      }
      const start = f.current();
      assert.equal(f.git('rev-parse', 'HEAD^{tree}'), dependencyTree);
      const work = f.save('work.txt', 'owned\n');
      f.git('merge', '--quiet', '--no-edit', victim);
      const path = f.mapFile([
        row('left', f.base, left), row('right', f.base, right),
        { ...row('victim', f.base, victim), paths: ['victim*.txt'] },
        row('work', start, work, ['left', 'right']),
      ]);
      rejectMap(f, path, f.current(), /start.*non-mechanical/);
    });
  }
}

for (const edit of ['commit then revert', 'unrelated ours merge']) {
  test(`integration rejects an equal-tree head with a Commander ${edit}`, (t) => {
    const f = fixture(t);
    const left = f.branch(f.base, 'left.txt');
    const right = f.branch(f.base, 'right.txt');
    const unrelated = f.branch(f.base, 'unrelated.txt');
    f.checkout(left);
    f.git('merge', '--quiet', '--no-edit', right);
    const tree = f.git('rev-parse', 'HEAD^{tree}');
    if (edit === 'commit then revert') {
      const leak = f.save('commander-leak.txt', 'outside the slices\n');
      f.git('revert', '--no-edit', leak);
    } else {
      f.git('merge', '--quiet', '--no-edit', '-s', 'ours', unrelated);
    }
    assert.equal(f.git('rev-parse', 'HEAD^{tree}'), tree);
    const { code, result } = f.verify(f.current(), '--tips', `${left},${right}`);
    assert.equal(code, 2, JSON.stringify(result));
    assert.equal(result.status, 'fail');
    assert.equal(result.editFree, false);
    assert.deepEqual(result.authorLabs, ['openai', 'claude', 'google']);
    assert.equal(result.expectedTree, tree);
    assert.equal(result.actualTree, tree);
    assert.match(result.reason, /head.*non-mechanical/);
  });
}

test('integration accepts a mechanical octopus merge', (t) => {
  const f = fixture(t);
  const left = f.branch(f.base, 'left.txt');
  const middle = f.branch(f.base, 'middle.txt');
  const right = f.branch(f.base, 'right.txt');
  f.checkout(left);
  f.git('merge', '--quiet', '--no-edit', middle, right);
  assert.equal(f.git('show', '-s', '--format=%P', 'HEAD'), `${left} ${middle} ${right}`);
  assert.equal(f.verify(f.current(), '--tips', `${left},${middle},${right}`).code, 0);
});

test('map proof checks slice paths and includes the normalized writing lab', (t) => {
  const f = fixture(t);
  const tip = f.branch(f.base, 'outside.txt');
  const omitted = f.mapFile([row('outside', f.base, tip)], f.base, 'gemini-4-neon');
  const labs = f.verify(tip, '--map', omitted);
  assert.equal(labs.code, 2);
  assert.match(labs.result.reason, /writing lab.*author-labs/);
  const path = f.mapFile([row('work', f.base, tip)], f.base, 'gpt-6.2-sol');
  const scope = f.verify(tip, '--map', path);
  assert.equal(scope.code, 2);
  assert.deepEqual(scope.result.outOfSlice, [{ id: 'work', paths: ['outside.txt'] }]);
  const matchingLab = f.mapFile([row('outside', f.base, tip)], f.base, 'gpt-6.2-sol');
  assert.equal(f.verify(tip, '--map', matchingLab).code, 0);
});

test('tips proof requires base ancestry and each tip in head, with unique tips', async (t) => {
  const f = fixture(t);
  const tip = f.branch(f.base, 'work.txt');
  const tree = f.git('rev-parse', `${tip}^{tree}`);
  const orphan = f.git('commit-tree', tree, '-m', 'unrelated head');
  const copy = f.git('commit-tree', tree, '-p', f.base, '-m', 'same tree without tip');
  for (const [head, tips, reason] of [
    [tip, orphan, /base.*ancestor.*tip/],
    [orphan, tip, /base.*ancestor.*head/],
    [copy, tip, /tip.*ancestor.*head/],
    [tip, `${tip},${tip.toUpperCase()}`, /duplicate/],
  ]) {
    await t.test(reason.source, () => {
      const rejected = f.verify(head, '--tips', tips);
      assert.equal(rejected.code, 2, JSON.stringify(rejected.result));
      assert.equal(rejected.result.status, 'fail');
      assert.match(rejected.result.reason, reason);
      assert.equal(rejected.result.verifiedBy, 'tips');
      assert.equal(rejected.result.base, f.base);
      assert.equal(rejected.result.head, head);
      assert.deepEqual(rejected.result.tips, tips.toLowerCase().split(','));
    });
  }
});

test('map allows no-op slices at the declared base', (t) => {
  const f = fixture(t);
  const path = f.mapFile([row('a', f.base.toUpperCase(), f.base), row('b', f.base, f.base)]);
  assert.equal(f.verify(f.base, '--map', path).code, 0);
});

test('a fatal merge-tree error returns fail without dispatching an integrator', (t) => {
  const f = fixture(t);
  const left = f.branch(f.base, 'core.txt', 'left\n');
  const right = f.branch(f.base, 'core.txt', 'right\n');
  const blob = f.git('rev-parse', `${right}:core.txt`);
  rmSync(join(f.root, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  const rejected = f.verify(left, '--tips', `${left},${right}`);
  assert.equal(rejected.code, 2);
  assert.equal(rejected.result.status, 'fail');
  assert.match(rejected.result.reason, /merge-tree/);
  assert.equal(rejected.result.action, undefined);
});

test('tips proof rejects grafts and replace refs', (t) => {
  const f = fixture(t);
  const tip = f.branch(f.base, 'work.txt');
  const grafts = join(f.root, '.git', 'info', 'grafts');
  mkdirSync(join(f.root, '.git', 'info'), { recursive: true });
  writeFileSync(grafts, f.base + '\n');
  assert.match(f.verify(tip, '--tips', tip).result.reason ?? '', /graft/);
  rmSync(grafts);
  f.git('replace', f.base, tip);
  assert.match(f.verify(tip, '--tips', tip).result.reason ?? '', /replace/);
});

test('a changed symlink target or file mode adds the Commander lab', (t) => {
  const f = fixture(t);
  const path = join(f.root, 'link');
  symlinkSync('core.txt', path);
  f.git('add', 'link');
  f.git('commit', '-qm', 'add link');
  const tip = f.current();
  for (const mode of ['symlink', 'regular']) {
    f.checkout(tip);
    rmSync(path);
    if (mode === 'symlink') symlinkSync('elsewhere.txt', path);
    else writeFileSync(path, 'core.txt');
    f.git('add', 'link');
    f.git('commit', '-qm', `change link to ${mode}`);
    const proof = f.verify(f.current(), '--tips', tip);
    assert.equal(proof.code, 2);
    assert.equal(proof.result.editFree, false);
    assert.deepEqual(proof.result.authorLabs, ['openai', 'claude', 'google']);
  }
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

test('passing proof deduplicates author labs and validates each lab', () => {
  const result = integrationVerdict('same', 'same', ['gpt-6.2-sol', 'openai', 'google'], 'claude');
  assert.deepEqual(result.authorLabs, ['gpt-6.2-sol', 'google']);
  assert.throws(() => integrationVerdict('same', 'same', ['openai'], 'codex'), /invalid lab/);
  assert.throws(() => integrationVerdict('same', 'same', ['codex'], 'openai'), /invalid lab/);
});
