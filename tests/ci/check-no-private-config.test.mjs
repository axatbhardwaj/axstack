import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const check = fileURLToPath(new URL('../../scripts/check-no-private-config.mjs', import.meta.url));

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'axstack-config-'));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '--quiet');
  const write = (path, text, tracked = true) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
    if (tracked) git('add', '--', path);
  };
  const run = () => {
    const result = spawnSync(process.execPath, [check, '--root', root], { encoding: 'utf8' });
    assert.ifError(result.error);
    return result;
  };
  return { write, run };
}

test('hygiene check reports tracked private config without printing its values', (t) => {
  const { write, run } = fixture(t);
  const apiToken = ['ghp', 'f'.repeat(36)].join('_');
  const home = ['', 'home', 'example-engineer', 'private'].join('/');
  const rootPath = ['', 'root', 'private'].join('/');
  const envToken = 'synthetic-value-whose-field-is-sensitive';
  const tailnet = ['worker', 'tail123abc', 'ts', 'net'].join('.');
  write('runtime/config.mjs', `export const endpoint = 'https://${tailnet}';`);
  write('scripts/env.json', JSON.stringify({ apiKey: apiToken, path: home }));
  write('scripts/.env.local', `SERVICE_API_TOKEN=${envToken}\nPRIVATE_PATH=${rootPath}\n`);
  write(join('native', ['.axstack', 'workflows.json'].join('-')), '{}');
  write(join('tests', ['project', 'binding.json'].join('-')), '{}');
  const { status, stderr, stdout } = run();

  assert.equal(status, 1, stderr);
  assert.match(stderr, /runtime\/config\.mjs.*private tailnet domain/);
  assert.match(stderr, /scripts\/env\.json.*local home path/);
  assert.match(stderr, /scripts\/env\.json.*credential/);
  assert.match(stderr, /scripts\/\.env\.local.*local home path/);
  assert.match(stderr, /scripts\/\.env\.local.*literal credential/);
  assert.match(stderr, /native\/\.axstack-workflows\.json.*private binding/);
  assert.match(stderr, /tests\/project-binding\.json.*private binding/);
  for (const value of [apiToken, envToken, home, rootPath, tailnet]) {
    assert.ok(!`${stdout}${stderr}`.includes(value));
  }
});

test('hygiene check rejects a home path in the CLI until removed', (t) => {
  const { write, run } = fixture(t);
  const home = ['', 'home', 'example-engineer', 'private'].join('/');
  write('cli/config.json', JSON.stringify({ path: home }));
  const { status, stderr, stdout } = run();

  assert.equal(status, 1, stderr);
  assert.match(stderr, /cli\/config\.json.*local home path/);
  assert.ok(!`${stdout}${stderr}`.includes(home));

  write('cli/config.json', '{}');
  const clean = run();
  assert.equal(clean.status, 0, clean.stderr);
});

test('hygiene check accepts license notices and synthetic test values', (t) => {
  const { write, run } = fixture(t);
  write('runtime/LICENSE', 'MIT License\nCopyright (c) 2026 Example Author\n');
  write('runtime/settings.mjs', 'export const token = process.env.API_TOKEN;\n');
  write('tests/fixtures/example.json', JSON.stringify({ managementKey: 'fixture-only-key' }));
  write('tests/untracked.txt', ['', 'root', 'local-config'].join('/'), false);
  write('examples/ignored.txt', ['', 'root', 'local-config'].join('/'));
  const { status, stderr } = run();

  assert.equal(status, 0, stderr);
});
