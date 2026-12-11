import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv } from '../../skills/axstack/scripts/git-argv.js';
import { checkRule, prohibits, requires, sentences } from './prose-contract.js';

const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;
const hygiene = () => sentences(readFileSync(`${scripts}/../references/workspace-hygiene.md`, 'utf8').replace(/`/g, '')).join('. ');

test('Git argv construction stays at one hardened boundary', () => {
  expect(gitArgv('-C', '/fixture', 'status')).toEqual([
    'git', '--no-optional-locks', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
    '-C', '/fixture', 'status',
  ]);
  // Security architecture contract: new helpers must reuse the protected prefix.
  const direct = readdirSync(scripts).filter((path) => path.endsWith('.js') && path !== 'git-argv.js')
    .filter((path) => /\[\s*['"]git['"]\s*[,\]]/.test(readFileSync(`${scripts}/${path}`, 'utf8')));
  expect(direct).toEqual([]);
});

test('workers cannot write shared Git metadata and use command-local configuration', () => {
  const concepts = [/workers/i, /writ\w*/i, /shared.*git metadata/i, /\.git\/config/, /\.git\/hooks/,
    /\.git\/info/, /worktree git files/i];
  checkRule(hygiene(), (text) => prohibits(text, /never/i, ...concepts),
    "Workers never write shared repository Git metadata including .git/config, .git/hooks, .git/info and worktree git files.",
    [[/never/i, 'always']], concepts);
  checkRule(hygiene(), (text) => requires(text, /per.command/i, /-c/, /instead/i),
    'Use per-command -c overrides instead.', [[/use/i, 'avoid']], [/per.command/i, /-c/, /instead/i]);
});

test('driver Git commands disable hooks and fsmonitor in worker-written worktrees', () => {
  const concepts = [/driver/i, /git commands/i, /worktree/i, /worker.*writ/i, /pass|include/i,
    /-c core\.hooksPath=\/dev\/null/, /-c core\.fsmonitor=false/];
  checkRule(hygiene(), (text) => requires(text, ...concepts),
    'For a worktree a worker has written, driver Git commands shall include -c core.hooksPath=/dev/null and -c core.fsmonitor=false.',
    [[/core\.hooksPath=\/dev\/null/, 'core.hooksPath=.git/hooks'], [/core\.fsmonitor=false/, 'core.fsmonitor=true'],
      [/include|pass/i, 'omit']], concepts);
});

const root = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/git-hardening-`);
chmodSync(root, 0o700);
afterAll(() => rmSync(root, { recursive: true }));
function git(repo, ...args) {
  const result = Bun.spawnSync(['git', '-C', repo, ...args]);
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
function fixture() {
  const repo = mkdtempSync(`${root}/peer-`);
  git(repo, 'init', '-qb', 'main');
  writeFileSync(`${repo}/a`, 'base\n');
  git(repo, 'add', '.');
  git(repo, '-c', 'user.name=Fixture', '-c', 'user.email=f@x', 'commit', '-qm', 'base');
  git(repo, 'remote', 'add', 'origin', 'fixture:peer');
  return repo;
}

test('every Git argv has an explicit repository or clone working directory', () => {
  const implicit = readdirSync(scripts).filter((p) => p.endsWith('.js') && p !== 'git-argv.js')
    .flatMap((p) => [...readFileSync(`${scripts}/${p}`, 'utf8').matchAll(/gitArgv\(([^\n]*)/g)]
      .filter((m) => !m[1].includes("'-C',")).map(() => p));
  expect(implicit).toEqual([]);
});

test('capture Git ignores injected config filters and repository redirects', () => {
  const repo = fixture();
  const marker = `${root}/filter-ran`;
  writeFileSync(`${repo}/.gitattributes`, '* filter=attack\n');
  writeFileSync(`${repo}/a`, 'edit\n');
  const injected = { ...process.env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'filter.attack.clean',
    GIT_CONFIG_VALUE_0: `touch '${marker}'; cat` };
  // Negative control: Git status really executes this environment-provided filter.
  const old = Bun.spawnSync(gitArgv('-C', repo, 'status', '--porcelain'), { env: injected });
  expect(old.exitCode, old.stderr.toString()).toBe(0);
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
  const code = `import { sourceIdentity } from ${JSON.stringify(`${scripts}/capture-identity.js`)};
console.log(JSON.stringify(sourceIdentity({repo:process.argv[1],head:'HEAD',base:'HEAD'})));`;
  for (const env of [injected, { ...injected, GIT_DIR: `${root}/missing`, GIT_WORK_TREE: root,
    GIT_INDEX_FILE: `${root}/missing-index`, GIT_OBJECT_DIRECTORY: `${root}/missing-objects` }]) {
    const result = Bun.spawnSync([process.execPath, '--no-env-file', '-e', code, repo], { cwd: root, env });
    expect(result.exitCode, result.stderr.toString()).toBe(0);
    expect(JSON.parse(result.stdout.toString()).repository).toBe('fixture:peer');
    expect(existsSync(marker)).toBe(false);
  }
});

test.each(['pr-shape', 'run-init'])('%s inspects an explicit repo from a trusted cwd', (helper) => {
  const repo = fixture();
  const args = helper === 'pr-shape' ? ['--proof', '--repo', repo, '--base', 'HEAD', '--head', 'HEAD']
    : ['--repo', repo, '--slug', 'explicit', '--date', '20261008'];
  const result = Bun.spawnSync([process.execPath, '--no-env-file', `${scripts}/${helper}.js`, ...args],
    { cwd: root, env: { ...process.env, TMPDIR: root } });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const data = JSON.parse(result.stdout.toString());
  if (helper === 'pr-shape') expect(data.terms.every(t => t.status === 'pass')).toBe(true);
  else expect(data.inputs.gitCommonDir).toBe(`${repo}/.git`);
});

test('scope-claim anchors its explicit repo from a trusted cwd and ignores injected GIT_* controls', () => {
  const repo = fixture();
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/peer.git');
  const marker = `${root}/scope-filter-ran`;
  writeFileSync(`${repo}/.gitattributes`, '* filter=attack\n');
  writeFileSync(`${repo}/a`, 'edit\n');
  const decoy = fixture();
  git(decoy, 'remote', 'set-url', 'origin', 'https://github.com/acme/decoy.git');
  const anchors = `${root}/anchors-${Date.now()}`;
  Bun.spawnSync(['mkdir', '-p', anchors]);
  const env = { ...process.env, TMPDIR: root, GIT_DIR: `${decoy}/.git`, GIT_WORK_TREE: decoy, GIT_COMMON_DIR: `${decoy}/.git`,
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'filter.attack.clean', GIT_CONFIG_VALUE_0: `touch '${marker}'; cat` };
  const result = Bun.spawnSync([process.execPath, '--no-env-file', `${scripts}/scope-claim.js`, 'anchor', '--repo-root', repo,
    '--repository-id', 'acme/peer', '--environment-id', 'env-1', '--anchors-file', `${anchors}/repo-anchors.json`], { cwd: root, env });
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const saved = JSON.parse(readFileSync(`${anchors}/repo-anchors.json`, 'utf8'));
  expect(Object.keys(saved)).toEqual(['github.com/acme/peer']);
  expect(saved['github.com/acme/peer'].canonicalCommonDir.endsWith(`${repo.slice(repo.lastIndexOf('/'))}/.git`)).toBe(true);
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(`${decoy}/.git/axstack`)).toBe(false);
});

test('scope-claim pre-switch status ignores injected GIT_* filters and repository redirects', () => {
  const repo = fixture();
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/acme/peer.git');
  const base = git(repo, 'rev-parse', 'HEAD');
  const wt = `${root}/author-${Date.now()}`;
  git(repo, 'worktree', 'add', '-q', '-b', 'feat/w', wt, base);
  const anchors = `${root}/anchors-pre-${Date.now()}`;
  Bun.spawnSync(['mkdir', '-p', anchors]);
  const sc = (env, ...args) => Bun.spawnSync([process.execPath, '--no-env-file', `${scripts}/scope-claim.js`, ...args,
    '--repo-root', repo, '--environment-id', 'env-1', '--anchors-file', `${anchors}/repo-anchors.json`], { cwd: root, env });
  const plain = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_'))), TMPDIR: root };
  const step = (...args) => { const r = sc(plain, ...args); expect(r.exitCode, `${args[0]} ${r.stdout}${r.stderr}`).toBe(0); };
  step('anchor', '--repository-id', 'acme/peer');
  step('acquire', '--repository-id', 'acme/peer', '--claim-id', 'c', '--generation', '1', '--owner-thread-id', 'd',
    '--checkout-path', repo, '--paths', 'a', '--branches', 'feat/w');
  const exp = ['expand', '--claim-id', 'c', '--generation', '1', '--owner-thread-id', 'd'];
  step(...exp, '--add-author-checkout', wt, '--attempt-key', 'k', '--thread-id', 't', '--proof-run-id', 'p', '--branch', 'feat/w',
    '--base-commit', base, '--paths', 'a');
  step(...exp, '--authorize-author-turn', 'k', '--thread-id', 't', '--turn-key', 'tk');
  step(...exp, '--bind-author-run', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R');
  // A modified tracked file under a filter attribute makes `git status` run the clean filter.
  writeFileSync(`${wt}/.gitattributes`, '* filter=attack\n');
  writeFileSync(`${wt}/a`, 'edit\n');
  const marker = `${root}/pre-switch-filter-ran`;
  const decoy = fixture();
  const injected = { ...plain, GIT_DIR: `${decoy}/.git`, GIT_WORK_TREE: decoy, GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'filter.attack.clean', GIT_CONFIG_VALUE_0: `touch '${marker}'; cat` };
  // Negative control: plain git status in this worktree runs the injected filter.
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, ...filterOnly } = injected;
  expect(Bun.spawnSync(['git', '-C', wt, 'status', '--porcelain'], { env: filterOnly }).exitCode).toBe(0);
  expect(existsSync(marker)).toBe(true);
  rmSync(marker);
  const r = sc(injected, 'check', '--claim-id', 'c', '--generation', '1', '--owner', 'd', '--writer-checkout', wt,
    '--expected-writer-checkout', wt, '--attempt-key', 'k', '--thread-id', 't', '--turn-key', 'tk', '--run-id', 'R',
    '--pre-switch', '--proof-head', base, '--proposed-branch', 'feat/w', '--base-commit', base, '--paths', 'a');
  // The helper reached its status boundary on the real worktree (not clean), never ran the filter, never followed GIT_DIR.
  expect(r.exitCode, r.stderr.toString()).toBe(2);
  expect(r.stdout.toString()).toContain('not clean');
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(`${decoy}/.git/axstack`)).toBe(false);
});

test('wait-record reads the explicit --workspace from a trusted cwd and ignores injected GIT_* redirects', () => {
  const repo = fixture();
  const decoy = fixture();
  const runDir = `${repo}/.git/axstack/runs/20261211-wait-x`;
  Bun.spawnSync(['mkdir', '-p', '-m', '700', runDir]);
  const owner = { host: 'io', environmentId: 'env-1', threadId: 'thr-1', threadLink: 't3-thread://thr-1' };
  const record = { schemaVersion: 2, recordType: 'closing', runId: 'run-1', recordedAt: '2026-12-11T10:00:00Z', conditionId: 'c-1',
    diagnosis: 'done', owner, authority: { scope: 's', evidence: 'e' }, nextAction: { action: 'none', mode: 'none', evidence: 'e' },
    wake: { mechanism: 'none', id: null, scope: 'closed' }, lifetime: { scope: 'closed', expiresAt: '2026-12-11T10:00:00Z' },
    cleanupOwner: owner, outcome: 'completed', evidence: ['e'], cleanup: [] };
  writeFileSync(`${runDir}/progress.md`, `Driver: thr-1\n\n## Wait\n\n\`\`\`json\n${JSON.stringify(record)}\n\`\`\`\n`, { mode: 0o600 });
  const env = { ...process.env, GIT_DIR: `${decoy}/.git`, GIT_WORK_TREE: decoy, GIT_COMMON_DIR: `${decoy}/.git` };
  const result = Bun.spawnSync([process.execPath, '--no-env-file', `${scripts}/wait-record.js`, 'read', '--thread', 'thr-1', '--run', 'run-1',
    '--workspace', repo, '--state-dir', `${root}/no-state`], { cwd: '/', env });
  expect(result.exitCode, result.stdout.toString()).toBe(0);
  expect(JSON.parse(result.stdout.toString()).path.startsWith(`${repo}/.git/axstack/runs/`)).toBe(true);
});
