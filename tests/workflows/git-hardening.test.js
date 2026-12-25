import { afterAll, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { gitArgv } from '../../skills/axstack/scripts/git-argv.js';

const scripts = `${import.meta.dir}/../../skills/axstack/scripts`;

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

test('pr-shape inspects an explicit repo from a trusted cwd', () => {
  const repo = fixture();
  const result = Bun.spawnSync(
    [process.execPath, '--no-env-file', `${scripts}/pr-shape.js`, '--proof', '--repo', repo, '--base', 'HEAD', '--head', 'HEAD'],
    { cwd: root, env: { ...process.env, TMPDIR: root } },
  );
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const data = JSON.parse(result.stdout.toString());
  expect(data.terms.every((t) => t.status === 'pass')).toBe(true);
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
