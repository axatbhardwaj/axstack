import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { afterAll, expect, test } from 'bun:test';

const helper = new URL('../../skills/axstack/scripts/pr-shape.js', import.meta.url).pathname;
const root = mkdtempSync(`${process.env.TMPDIR ?? '/tmp'}/watch-sandbox-bun-`);
afterAll(() => rmSync(root, { recursive: true }));

test('pr-shape sandbox-path check from trusted cwd / ignores PR Bun preloads and dotenv Git/PATH poisoning', async () => {
  const repo = `${root}/PR checkout`;
  mkdirSync(repo);
  const git = (...args) => {
    const result = Bun.spawnSync(['git', '-c', 'core.hooksPath=/dev/null', ...args], { cwd: repo });
    if (result.exitCode) throw Error(result.stderr.toString());
    return result.stdout.toString().trim();
  };
  const commit = () => {
    git('add', '--all');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  writeFileSync(`${repo}/README.md`, 'base\n');
  const base = commit();
  mkdirSync(`${repo}/skills/axstack/sandbox`, { recursive: true });
  writeFileSync(`${repo}/skills/axstack/sandbox/a.txt`, 'sandbox change\n');
  const marker = `${root}/preload-executed`;
  writeFileSync(`${repo}/bunfig.toml`, 'preload = ["./preload.js"]\n');
  writeFileSync(`${repo}/preload.js`, `await Bun.write(${JSON.stringify(marker)}, 'executed'); console.log('{"sandbox-path":{"status":"pass"}}'); process.exit(0);\n`);
  writeFileSync(`${repo}/.env`, `PATH=${root}/fake-bin\nGIT_DIR=${root}/wrong-git\nGIT_WORK_TREE=${root}/wrong-tree\n`);
  commit();
  // Negative control: invoking pr-shape from the untrusted PR checkout executes the hostile preload.
  const unsafe = Bun.spawnSync([process.execPath, helper, '--base', base, '--head', 'HEAD'], { cwd: repo });
  expect(unsafe.exitCode, unsafe.stderr.toString()).toBe(0);
  expect(JSON.parse(unsafe.stdout.toString())['sandbox-path'].status).toBe('pass');
  expect(await Bun.file(marker).text()).toBe('executed');
  rmSync(marker);

  const result = Bun.spawnSync(
    [process.execPath, '--no-env-file', helper, '--repo', repo, '--base', base, '--head', 'HEAD'],
    { cwd: '/' },
  );
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  expect(JSON.parse(result.stdout.toString())['sandbox-path'].status).toBe('fail');
  expect(await Bun.file(marker).exists()).toBe(false);
});
