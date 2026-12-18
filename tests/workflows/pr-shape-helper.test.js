import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { main } from '../../skills/axstack/scripts/pr-shape.js';

const root = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/pr-shape-tests-`);
chmodSync(root, 0o700);
afterAll(() => rmSync(root, { recursive: true }));

function git(repo, ...args) {
  const result = Bun.spawnSync(['git', '-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: repo, stdout: 'pipe', stderr: 'pipe',
  });
  if (result.exitCode) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function commit(repo, message) {
  git(repo, 'add', '--all');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', message);
  return git(repo, 'rev-parse', 'HEAD');
}

function fixture() {
  const repo = mkdtempSync(`${root}/repo-`);
  git(repo, 'init', '-q', '-b', 'main');
  mkdirSync(`${repo}/nested`);
  writeFileSync(`${repo}/old name.txt`, 'rename\n'.repeat(12));
  writeFileSync(`${repo}/delete.txt`, 'gone\n');
  writeFileSync(`${repo}/.gitattributes`, '*.generated linguist-generated\n');
  commit(repo, 'root');
  writeFileSync(`${repo}/parent.txt`, 'parent change\n'.repeat(20));
  const parent = commit(repo, 'stack parent');
  git(repo, 'branch', 'parent');
  git(repo, 'mv', 'old name.txt', 'renamed ü.txt');
  git(repo, 'rm', 'delete.txt');
  const files = {
    'space name.txt': 'one\ntwo\n', 'ü.txt': 'unicode\n', '-leading.txt': 'dash\n',
    'tab\tline\n.txt': 'unusual\n', 'nested/package-lock.json': 'lock\nlock\n',
    'bun.lock': 'bun\n', 'not-a-lock.json': 'ordinary\n',
    'code.generated': 'generated\n'.repeat(4), 'nested/local.generated': 'manual\n',
    'nested/explicit.js': 'generated true\n', 'nested/bun.lock': 'both buckets\n',
  };
  for (const [path, content] of Object.entries(files)) writeFileSync(`${repo}/${path}`, content);
  writeFileSync(`${repo}/nested/.gitattributes`, 'local.generated -linguist-generated\nexplicit.js linguist-generated=true\nbun.lock linguist-generated\n');
  writeFileSync(`${repo}/binary.bin`, new Uint8Array([0, 1, 2, 3]));
  const head = commit(repo, 'child');
  // An advanced base still measures from the shared parent, not its tip.
  git(repo, 'checkout', '-q', 'parent');
  writeFileSync(`${repo}/base-only.txt`, 'base only\n'.repeat(30));
  const base = commit(repo, 'advanced parent');
  git(repo, 'checkout', '-q', 'main');
  // Working tree and index attributes must not replace the committed head.
  writeFileSync(`${repo}/.gitattributes`, '* linguist-generated\n');
  git(repo, 'add', '.gitattributes');
  return { repo, parent, head, base };
}

function invoke(repo, argv) {
  const cwd = process.cwd();
  let stdout = '', stderr = '';
  try {
    process.chdir(repo);
    const code = main(argv.includes('--repo') ? argv : ['--repo', repo, ...argv], { stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; } });
    return { code, stdout, stderr, data: stdout.startsWith('{') ? JSON.parse(stdout) : null };
  } finally { process.chdir(cwd); }
}

test('measures the stacked merge-base with renames, binaries and unusual paths without mutating Git', () => {
  const { repo, parent, head, base } = fixture();
  const status = git(repo, 'status', '--porcelain', '--ignored');
  const index = readFileSync(`${repo}/.git/index`);
  const result = invoke(repo, ['--base', 'parent', '--head', 'HEAD']);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.inputs).toMatchObject({ baseRef: 'parent', headRef: 'HEAD', base, head });
  expect(result.data.mergeBase).toMatchObject({ status: 'pass', value: parent });
  // Independent Git oracle (non-NUL output suffices for numeric columns).
  const rows = git(repo, 'diff', '-M', '--numstat', `${parent}..${head}`).split('\n');
  const textRows = rows.filter((row) => !row.startsWith('-\t-\t'));
  expect(result.data.totals).toMatchObject({ status: 'pass',
    additions: textRows.reduce((sum, row) => sum + Number(row.split('\t')[0]), 0),
    deletions: textRows.reduce((sum, row) => sum + Number(row.split('\t')[1]), 0),
    renames: 1, binaries: rows.length - textRows.length, files: rows.length,
  });
  expect(result.data.buckets.lockfiles).toMatchObject({ status: 'pass', files: 3, additions: 4, deletions: 0, binaries: 0, renames: 0 });
  expect(result.data.buckets.generated).toMatchObject({ status: 'pass', files: 3, additions: 6, deletions: 0, binaries: 0, renames: 0 });
  for (const term of [result.data.mergeBase, result.data.totals, ...Object.values(result.data.buckets)]) {
    expect(term.evidence.commands.length).toBeGreaterThan(0);
    for (const command of term.evidence.commands) {
      const reproduced = Bun.spawnSync(command, { cwd: repo, stdout: 'pipe', stderr: 'pipe',
        stdin: command.includes('check-attr') ? new TextEncoder().encode('code.generated\0nested/explicit.js\0nested/bun.lock\0') : 'ignore',
        env: { ...process.env, ...term.evidence.environment },
      });
      expect(reproduced.exitCode, reproduced.stderr.toString()).toBe(0);
      if (command.includes('check-attr')) expect(reproduced.stdout.toString()).toContain('code.generated\0linguist-generated\0set\0');
    }
  }
  expect(result.data.disclosures).toMatch(/formatter-only.*manual/i);
  expect(result.data.disclosures).toMatch(/never subtract/i);
  expect(git(repo, 'status', '--porcelain', '--ignored')).toBe(status);
  expect(readFileSync(`${repo}/.git/index`)).toEqual(index);
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test('help advertises every flag, a complete example, fixed buckets and read-only behavior', () => {
  const result = invoke(root, ['--help']);
  expect(result.code, result.stderr).toBe(0);
  const shapeHelp = result.stdout.split('Usage: bun scripts/pr-shape.js --proof')[0];
  for (const flag of ['--help', '--base', '--head', '--source', '--repo']) expect(shapeHelp).toContain(flag);
  expect(result.stdout).toMatch(/bun scripts\/pr-shape\.js --base main --head HEAD/);
  expect(result.stdout).toMatch(/read-only/i);
  expect(result.stdout).toContain('sandbox-path: fail (enhanced --security review)');
  expect(result.stdout).not.toMatch(/user.merge/i);
  expect(result.stdout).toContain('linguist-generated');
  for (const name of ['bun.lock', 'bun.lockb', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock']) {
    expect(result.stdout).toContain(name);
  }
});

test('explicit repo inspects the same Git facts from a trusted cwd without changing the caller', () => {
  const { repo, parent: base, head } = fixture();
  const argv = ['--base', base, '--head', head, '--source', head];
  const expected = invoke(repo, argv);
  const cwd = process.cwd();
  const result = invoke('/', ['--repo', repo, ...argv]);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data).toEqual(expected.data);
  expect(process.cwd()).toBe(cwd);
});

test('unavailable explicit repo retains Git error exit and unknown path evidence', () => {
  const result = invoke('/', ['--repo', `${root}/missing-repo`, '--base', 'main', '--head', 'HEAD']);
  expect(result.code).toBe(1);
  expect(result.stderr).toMatch(/--repo.*Git.checkout/i);
  expect(result.data?.['sandbox-path']?.status).toBe('unknown');
});

test('sync proves fast-forward containment even after the source advances, without mutation', () => {
  const { repo, parent: base, head } = fixture();
  git(repo, 'reset', '--hard', head);
  writeFileSync(`${repo}/later.txt`, 'later source change\n');
  const source = commit(repo, 'source advances');
  const status = git(repo, 'status', '--porcelain', '--ignored');
  const index = readFileSync(`${repo}/.git/index`);
  const result = invoke(repo, ['--base', base, '--head', head, '--source', source]);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.inputs).toMatchObject({ base, head, source, sourceRef: source });
  expect(result.data.sync).toMatchObject({ status: 'pass', evidence: { base, head, source } });
  expect(result.data.sync.evidence.commands.some((argv) => argv.includes('--is-ancestor'))).toBe(true);
  for (const argv of result.data.sync.evidence.commands) {
    expect(Bun.spawnSync(argv, { cwd: repo }).exitCode).toBe(0);
  }
  expect(git(repo, 'status', '--porcelain', '--ignored')).toBe(status);
  expect(readFileSync(`${repo}/.git/index`)).toEqual(index);
});

test('sync covers no-ff promotions but rejects a base-only hotfix lost from the source', () => {
  const { repo, parent, head: source } = fixture();
  git(repo, 'reset', '--hard', parent);
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    'merge', '--no-ff', '-qm', 'promotion', source);
  const head = git(repo, 'rev-parse', 'HEAD');
  expect(invoke(repo, ['--base', parent, '--head', head, '--source', source]).data?.sync?.status).toBe('pass');
  git(repo, 'reset', '--hard', parent);
  writeFileSync(`${repo}/hotfix.txt`, 'base-only hotfix\n');
  const hotfix = commit(repo, 'base-only hotfix');
  git(repo, 'read-tree', source);
  git(repo, 'checkout-index', '-af');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
    'commit', '-qm', 'overwrite base with source tree');
  expect(git(repo, 'rev-parse', 'HEAD^{tree}')).toBe(git(repo, 'rev-parse', `${source}^{tree}`));
  expect(invoke(repo, ['--base', hotfix, '--head', 'HEAD', '--source', source]).data?.sync?.status).toBe('fail');
});

test('sync fails divergent head/source trees despite a shared ancestor base', () => {
  const { repo, parent: base, head, base: source } = fixture();
  expect(git(repo, 'merge-base', base, head)).toBe(base);
  expect(git(repo, 'merge-base', base, source)).toBe(base);
  expect(git(repo, 'merge-base', head, source)).toBe(base);
  expect(head).not.toBe(base);
  const headTree = git(repo, 'rev-parse', `${head}^{tree}`);
  const sourceTree = git(repo, 'rev-parse', `${source}^{tree}`);
  expect(headTree).not.toBe(sourceTree);
  const result = invoke(repo, ['--base', base, '--head', head, '--source', source]);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.sync).toMatchObject({ status: 'fail', evidence: {
    base, head, source, headTree, sourceTree, reason: 'base <= source and equal head/source trees',
  } });
});

test('sync fails unrelated histories and a head that omits the base', () => {
  const { repo, parent, head, base } = fixture();
  expect(invoke(repo, ['--base', base, '--head', head, '--source', head]).data?.sync?.status).toBe('fail');
  git(repo, 'checkout', '--orphan', 'unrelated-sync');
  const unrelated = commit(repo, 'unrelated');
  expect(invoke(repo, ['--base', unrelated, '--head', head, '--source', head]).data?.sync?.status).toBe('fail');
  expect(invoke(repo, ['--base', parent, '--head', head, '--source', unrelated]).data?.sync?.status).toBe('fail');
});

test('sync distinguishes absent source from missing source objects', () => {
  const { repo, parent: base, head } = fixture();
  expect(invoke(repo, ['--base', base, '--head', head]).data?.sync?.status).toBe('n/a');
  const result = invoke(repo, ['--base', base, '--head', head, '--source', 'missing-source']);
  expect(result.code, result.stderr).toBe(2);
  expect(result.data?.sync).toMatchObject({ status: 'unknown', evidence: { base, head, source: null } });
  expect(result.data.sync.evidence.commands[0]).toContain('missing-source^{commit}');
});

test('a nested caller measures the same repository paths despite diff.relative configuration', () => {
  const { repo } = fixture();
  git(repo, 'config', 'diff.relative', 'true');
  const result = invoke(`${repo}/nested`, ['--base', 'parent', '--head', 'HEAD']);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data.totals).toMatchObject({ files: 15, renames: 1, binaries: 1 });
  expect(result.data.buckets.lockfiles).toMatchObject({ files: 3, additions: 4 });
  expect(result.data.buckets.generated).toMatchObject({ files: 3, additions: 6 });
});

test('local info attributes hold only the generated bucket without inventing zero counts', () => {
  const { repo, base, head } = fixture();
  const info = `${repo}/.git/info/attributes`;
  writeFileSync(info, '* linguist-generated\n');
  const status = git(repo, 'status', '--porcelain', '--ignored');
  const index = readFileSync(`${repo}/.git/index`);
  const result = invoke(`${repo}/nested`, ['--base', 'parent', '--head', 'HEAD']);
  expect(result.code, result.stderr).toBe(2);
  expect(result.data.inputs).toMatchObject({ base, head });
  expect(result.data.totals).toMatchObject({ status: 'pass', files: 15, renames: 1, binaries: 1 });
  expect(result.data.buckets.lockfiles).toMatchObject({ status: 'pass', files: 3, additions: 4 });
  expect(result.data.buckets.generated).toMatchObject({ status: 'unknown', evidence: {
    reason: `local attribute override exists: ${info}`,
  } });
  for (const metric of ['files', 'additions', 'deletions', 'renames', 'binaries']) {
    expect(result.data.buckets.generated).not.toHaveProperty(metric);
  }
  expect(readFileSync(info, 'utf8')).toBe('* linguist-generated\n');
  expect(git(repo, 'status', '--porcelain', '--ignored')).toBe(status);
  expect(readFileSync(`${repo}/.git/index`)).toEqual(index);
  expect(git(repo, 'rev-parse', 'HEAD')).toBe(head);
});

test.each([[], ['--base'], ['--base', 'main'], ['--head', 'HEAD'],
  ['--base', 'main', '--head'], ['--base', 'main', '--head', 'HEAD', '--unknown'],
  ['--base', 'main', '--base', 'main', '--head', 'HEAD'],
  ['--base', '--all', '--head', 'HEAD'],
].map((argv) => [argv]))('input errors explain the correction: %j', (argv) => {
  const result = invoke(root, argv);
  expect(result.code).toBe(1);
  expect(result.stderr).toMatch(/pass --base|pass --head|use --help|pass it once/);
  expect(result.stdout).toBe('');
});

test('outside Git and unresolved refs give actionable errors', () => {
  const outside = invoke(root, ['--base', 'main', '--head', 'HEAD']);
  expect(outside.code).toBe(1);
  expect(outside.stderr).toMatch(/--repo.*Git.checkout/i);
  expect(outside.data?.['sandbox-path']?.status).toBe('unknown');
  const { repo } = fixture();
  const invalid = invoke(repo, ['--base', 'missing', '--head', 'HEAD']);
  expect(invalid.code).toBe(1);
  expect(invalid.stderr).toMatch(/--base.*commit/i);
  expect(invalid.data?.['sandbox-path']?.status).toBe('unknown');
});

test('unrelated histories retain every measurement as unknown rather than inventing zero counts', () => {
  const { repo, head } = fixture();
  git(repo, 'checkout', '--orphan', 'unrelated');
  const base = commit(repo, 'unrelated root');
  const result = invoke(repo, ['--base', base, '--head', head]);
  expect(result.code).toBe(2);
  expect(result.data.inputs).toMatchObject({ base, head });
  for (const term of [result.data.mergeBase, result.data.totals, result.data.buckets?.lockfiles, result.data.buckets?.generated,
    result.data['sandbox-path']]) {
    expect(term?.status).toBe('unknown');
    expect(term.evidence.commands[0].slice(-3)).toEqual(['merge-base', base, head]);
    expect(term.evidence.reason).toMatch(/no common ancestor/);
    expect(term).not.toHaveProperty('additions');
  }
});

test.each([
  ['added', null, 'skills/axstack/sandbox/deep/tab\tline\n.txt', 'fail'],
  ['modified', 'skills/axstack/sandbox/file.js', 'skills/axstack/sandbox/file.js', 'fail'],
  ['deleted', 'skills/axstack/sandbox/file.js', null, 'fail'],
  ['renamed into sandbox', 'outside.js', 'skills/axstack/sandbox/file.js', 'fail'],
  ['renamed out of sandbox', 'skills/axstack/sandbox/file.js', 'outside.js', 'fail'],
  ['near-miss prefix', null, 'skills/axstack/sandbox-other/file.js', 'pass'],
  ['untouched', null, 'ordinary.js', 'pass'],
  ['empty diff', null, null, 'pass'],
])('sandbox-path: %s', (name, before, after, status) => {
  const repo = mkdtempSync(`${root}/sandbox-`);
  git(repo, 'init', '-q', '-b', 'main');
  const put = (path, content) => {
    mkdirSync(`${repo}/${path.split('/').slice(0, -1).join('/')}`, { recursive: true });
    writeFileSync(`${repo}/${path}`, content);
  };
  put('README.md', 'fixture\n');
  if (before) put(before, 'original\n'.repeat(12));
  const base = commit(repo, 'base');
  if (before && after && before !== after) {
    mkdirSync(`${repo}/${after.split('/').slice(0, -1).join('/')}`, { recursive: true });
    git(repo, 'mv', before, after);
  } else if (after) put(after, 'updated\n');
  else if (before) git(repo, 'rm', before);
  const head = before || after ? commit(repo, name) : base;
  const result = invoke(repo, ['--base', base, '--head', head]);
  expect(result.code, result.stderr).toBe(0); // A measured hold never changes the exit contract.
  expect(result.data?.['sandbox-path']).toMatchObject({ status, evidence: {
    prefix: 'skills/axstack/sandbox/', files: status === 'fail' ? 1 : 0,
  } });
  expect(result.data['sandbox-path'].evidence.reason).toBe(status === 'fail'
    ? 'sandbox paths touched; enhanced --security review required' : 'no sandbox paths touched');
  const [argv] = result.data['sandbox-path'].evidence.commands;
  expect(argv).toContain('--numstat');
  expect(Bun.spawnSync(argv, { cwd: repo }).exitCode).toBe(0);
  if (before && after && before !== after) expect(result.data.totals.renames).toBe(1);
});

test('unreadable diff keeps the Git error exit and reports sandbox-path unknown', () => {
  const { repo, parent: base, head } = fixture();
  const tree = git(repo, 'rev-parse', `${head}^{tree}`);
  rmSync(`${repo}/.git/objects/${tree.slice(0, 2)}/${tree.slice(2)}`);
  const result = invoke(repo, ['--base', base, '--head', head]);
  expect(result.code).toBe(1);
  expect(result.stderr).toMatch(/diff unavailable/i);
  expect(result.data?.['sandbox-path']).toMatchObject({ status: 'unknown' });
  expect(result.data['sandbox-path'].evidence.commands.at(-1)).toContain('--numstat');
});

test.each(['symlink', 'submodule'])('sandbox directory entry itself holds: %s', (kind) => {
  const repo = mkdtempSync(`${root}/sandbox-entry-`);
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(`${repo}/README.md`, 'fixture\n');
  const base = commit(repo, 'base');
  mkdirSync(`${repo}/skills/axstack`, { recursive: true });
  if (kind === 'symlink') {
    symlinkSync('../../../outside', `${repo}/skills/axstack/sandbox`);
    git(repo, 'add', '--all');
  }
  else git(repo, 'update-index', '--add', '--cacheinfo', `160000,${base},skills/axstack/sandbox`);
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', kind);
  const head = git(repo, 'rev-parse', 'HEAD');
  const result = invoke(repo, ['--base', base, '--head', head]);
  expect(result.code, result.stderr).toBe(0);
  expect(result.data['sandbox-path']).toMatchObject({ status: 'fail', evidence: { files: 1 } });
});

test.each(['gitmodules', 'diff.ignoreSubmodules', 'global diff.ignoreSubmodules', 'submodule.ignore', 'status settings'])(
  'sandbox gitlink changes stay visible at the PR head despite %s', (setting) => {
    const repo = mkdtempSync(`${root}/sandbox-gitlink-`);
    git(repo, 'init', '-q', '-b', 'main');
    writeFileSync(`${repo}/README.md`, 'fixture\n');
    const first = commit(repo, 'submodule first target');
    writeFileSync(`${repo}/README.md`, 'changed fixture\n');
    const second = commit(repo, 'submodule second target');
    const path = 'skills/axstack/sandbox/sub';
    const modules = '[submodule "fixture"]\npath = skills/axstack/sandbox/sub\nurl = https://example.invalid/fixture\n';
    mkdirSync(`${repo}/${path}`, { recursive: true });
    writeFileSync(`${repo}/.gitmodules`, modules);
    git(repo, 'update-index', '--add', '--cacheinfo', `160000,${first},${path}`);
    const base = commit(repo, 'base gitlink');
    const home = `${repo}/.git/home`;
    mkdirSync(home);
    const globalConfig = `${home}/.gitconfig`;
    writeFileSync(globalConfig, '');
    if (setting === 'gitmodules') writeFileSync(`${repo}/.gitmodules`, `${modules}ignore = all\n`);
    else if (setting === 'diff.ignoreSubmodules') git(repo, 'config', 'diff.ignoreSubmodules', 'all');
    else if (setting === 'global diff.ignoreSubmodules') git(repo, 'config', '--file', globalConfig, 'diff.ignoreSubmodules', 'all');
    else if (setting === 'submodule.ignore') git(repo, 'config', 'submodule.fixture.ignore', 'all');
    else {
      git(repo, 'config', 'status.submoduleSummary', 'false');
      git(repo, 'config', 'status.showUntrackedFiles', 'no');
      git(repo, 'config', 'diff.ignoreSubmodules', 'dirty');
    }
    // Commit only the intended gitlink, without a working submodule checkout.
    git(repo, 'add', '.gitmodules');
    git(repo, 'update-index', '--cacheinfo', `160000,${second},${path}`);
    git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'PR head');
    const head = git(repo, 'rev-parse', 'HEAD');
    const env = { ...process.env, HOME: home };
    delete env.XDG_CONFIG_HOME;
    delete env.GIT_CONFIG_GLOBAL;
    const result = Bun.spawnSync([process.execPath, `${import.meta.dir}/../../skills/axstack/scripts/pr-shape.js`,
      '--repo', repo, '--base', base, '--head', 'HEAD'], { cwd: root, env });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    const data = JSON.parse(result.stdout.toString());
    expect(data.inputs.head).toBe(head);
    expect(data['sandbox-path']).toMatchObject({ status: 'fail', evidence: { files: 1 } });
    expect(data.totals.files).toBe(setting === 'gitmodules' ? 2 : 1);
  });

// Local Git characterization only: forge retargeting is a separate boundary.
test('three-layer chains and siblings preserve commit identity through parent/base merges and retarget shape', () => {
  const repo = mkdtempSync(`${root}/chain-`);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'config', 'user.name', 'Fixture');
  git(repo, 'config', 'user.email', 'fixture@example.test');
  writeFileSync(`${repo}/root.txt`, 'root\n');
  const base = commit(repo, 'base');
  git(repo, 'checkout', '-qb', 'parent');
  writeFileSync(`${repo}/parent.txt`, 'parent\n');
  const parent = commit(repo, 'parent');
  git(repo, 'checkout', '-qb', 'child');
  writeFileSync(`${repo}/child.txt`, 'child\n');
  const child = commit(repo, 'child');
  git(repo, 'checkout', '-qb', 'grandchild');
  writeFileSync(`${repo}/grandchild.txt`, 'grandchild\n');
  const grandchild = commit(repo, 'grandchild');
  git(repo, 'checkout', '-qb', 'sibling', parent);
  writeFileSync(`${repo}/sibling.txt`, 'sibling\n');
  const sibling = commit(repo, 'sibling');
  const identities = [parent, child, grandchild, sibling].map((sha) => git(repo, 'cat-file', 'commit', sha));
  const ancestor = (older, newer) => Bun.spawnSync(['git', 'merge-base', '--is-ancestor', older, newer],
    { cwd: repo, stdout: 'pipe', stderr: 'pipe' }).exitCode === 0;

  git(repo, 'checkout', '-q', 'parent');
  writeFileSync(`${repo}/fix.txt`, 'parent fix\n');
  const fixed = commit(repo, 'parent fix after child review');
  expect(ancestor(fixed, child)).toBe(false);
  git(repo, 'checkout', '-q', 'child');
  git(repo, 'merge', '--no-ff', '-qm', 'refresh parent', 'parent');
  const refreshed = git(repo, 'rev-parse', 'HEAD');
  expect(ancestor(child, refreshed)).toBe(true);
  expect(ancestor(fixed, refreshed)).toBe(true);
  expect(ancestor(fixed, grandchild)).toBe(false);
  expect(ancestor(fixed, sibling)).toBe(false);
  const beforeRetarget = invoke(repo, ['--base', 'parent', '--head', 'child']).data;
  expect(beforeRetarget.totals).toMatchObject({ additions: 1, deletions: 0, files: 1 });

  git(repo, 'checkout', '-q', 'main');
  git(repo, 'merge', '--no-ff', '-qm', 'integrate parent', 'parent');
  const integrated = git(repo, 'rev-parse', 'HEAD');
  expect(ancestor(fixed, integrated)).toBe(true);
  // Original parent commits alone do not contain the integration merge commit.
  expect(ancestor(integrated, refreshed)).toBe(false);
  const afterRetarget = invoke(repo, ['--base', 'main', '--head', 'child']).data;
  expect(afterRetarget.inputs.head).toBe(refreshed);
  expect(afterRetarget.inputs.base).toBe(integrated);
  expect(afterRetarget.inputs.base).not.toBe(beforeRetarget.inputs.base);
  expect(afterRetarget.totals).toEqual(beforeRetarget.totals);
  // A retarget changes evidence identity despite unchanged head and patch shape.
  expect(git(repo, 'rev-parse', 'grandchild')).toBe(grandchild);
  expect(git(repo, 'rev-parse', 'sibling')).toBe(sibling);
  git(repo, 'checkout', '-q', 'child');
  git(repo, 'merge', '--no-ff', '-qm', 'enter integration tip', 'main');
  expect(ancestor(integrated, 'child')).toBe(true);
  expect(invoke(repo, ['--base', 'main', '--head', 'child']).data.mergeBase.value).toBe(integrated);

  git(repo, 'checkout', '-q', 'main');
  writeFileSync(`${repo}/other.txt`, 'other integration\n');
  const currentTip = commit(repo, 'integration advanced');
  expect(ancestor(currentTip, 'child')).toBe(false);
  git(repo, 'checkout', '-q', 'sibling');
  git(repo, 'merge', '--no-ff', '-qm', 'batch parent and integration changes', 'main');
  expect(ancestor(currentTip, 'sibling')).toBe(true);
  expect(ancestor(sibling, 'sibling')).toBe(true);
  expect(invoke(repo, ['--base', 'main', '--head', 'sibling']).data.totals).toMatchObject({ files: 1, additions: 1 });
  git(repo, 'checkout', '-q', 'grandchild');
  git(repo, 'merge', '--no-ff', '-qm', 'refresh direct parent when ready', 'child');
  expect(ancestor(grandchild, 'grandchild')).toBe(true);
  expect(invoke(repo, ['--base', 'child', '--head', 'grandchild']).data.totals).toMatchObject({ files: 1, additions: 1 });
  expect([parent, child, grandchild, sibling].map((sha) => git(repo, 'cat-file', 'commit', sha))).toEqual(identities);

  git(repo, 'checkout', '-qb', 'external-squash', base);
  git(repo, 'merge', '--squash', 'parent');
  commit(repo, 'external squash loses reviewed parent identity');
  expect(ancestor(fixed, 'external-squash')).toBe(false);
});

test.each([
  ['--base', 'main', '--head', 'HEAD'],
  ['--base', 'main', '--head', 'HEAD', '--repo'],
  ['--repo', '--base', 'main', '--head', 'HEAD'],
])('missing repo errors ask for a checkout path: %j', (...argv) => {
  let stderr = '';
  const code = main(argv, { stdout: () => {}, stderr: text => { stderr += text; } });
  expect(code).toBe(1);
  expect(stderr).toContain('--repo <Git-checkout-path>');
  expect(stderr).not.toContain('commit-or-branch');
});
