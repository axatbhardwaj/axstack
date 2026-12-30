import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const syncPath = fileURLToPath(new URL('../runtime/context/sync.mjs', import.meta.url));

function scratchHome(t) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'axstack-context-test-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return home;
}

function runNode(home, args, extraEnv = {}) {
  const result = spawnSync(process.execPath, args, {
    cwd: home,
    encoding: 'utf8',
    env: { HOME: home, PATH: home, ...extraEnv },
    timeout: 5000,
  });
  assert.ifError(result.error);
  return result;
}

test('repository binding rejects symlinked state and accepts owner-only state', async t => {
  const { stateDirHold } = await import('../runtime/context/src/repo-binding.js');
  const home = scratchHome(t);
  const state = join(home, '.local', 'state');
  const target = join(home, 'target');
  const bindingDir = join(state, 'axstack');
  mkdirSync(state, { recursive: true, mode: 0o700 });
  mkdirSync(target, { mode: 0o700 });
  symlinkSync(target, bindingDir, 'dir');
  assert.match(stateDirHold(home), /axstack must not be a symlink/);

  rmSync(bindingDir);
  mkdirSync(bindingDir, { mode: 0o700 });
  assert.equal(stateDirHold(home), null);
});

test('spawn environment drops Git overrides and pins the GitHub host', t => {
  const home = scratchHome(t);
  const binding = new URL('../runtime/context/src/repo-binding.js', import.meta.url);
  const result = runNode(home, ['--input-type=module', '--eval', `
    const { spawnEnv } = await import(${JSON.stringify(binding.href)});
    console.log(JSON.stringify(spawnEnv({ GH_HOST: 'override.example.invalid' })));
  `], {
    GIT_DIR: join(home, 'other-repo'),
    GIT_SSH: 'example-ssh',
    GIT_SSH_COMMAND: 'example-command',
    GIT_SSH_VARIANT: 'example-variant',
    GH_HOST: 'environment.example.invalid',
  });
  assert.equal(result.status, 0, result.stderr);
  const env = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(env).filter(key => key.startsWith('GIT_')), []);
  assert.equal(env.GH_HOST, 'github.com');
  assert.equal(env.HOME, home);
});

test('global context budget accepts short text and reports the token ceiling', async t => {
  const { checkGlobalBudget } = await import('../runtime/context/src/context-budget.js');
  const key = 'AXSTACK_CONTEXT_TOKEN_LIMIT';
  const previous = process.env[key];
  t.after(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  });
  delete process.env[key];

  const gaps = [];
  checkGlobalBudget('example.md', 'Follow the project instructions.', gaps);
  assert.deepEqual(gaps, []);
  checkGlobalBudget('example.md', ' test'.repeat(6001), gaps);
  assert.equal(gaps.length, 1);
  assert.match(gaps[0], /^example\.md global: \d+ \(limit 6000 tokens\)$/);

  process.env[key] = '1';
  const providerGaps = [];
  checkGlobalBudget('example.md', 'Follow the project instructions.', providerGaps);
  assert.equal(providerGaps.length, 1);
  assert.match(providerGaps[0], /^example\.md global: \d+ \(limit 1 tokens\)$/);
});

test('module metadata controls runtime indexing and rejects invalid fields', async () => {
  const { indexedCore, parseModule } = await import('../runtime/context/src/context-modules.js');
  const text = '---\nwhen: Running tests\ninline: Use fixtures\nruntimes: codex, claude\n---\nBody\n';
  const entry = parseModule('testing.md', text);
  assert.deepEqual(entry.targets, ['codex', 'claude']);
  assert.equal(entry.line, '- Running tests → `~/.config/axstack/context/modules/testing.md` — Use fixtures');
  const profile = { core: 'Core instructions', modules: [entry] };
  assert.ok(indexedCore(profile, '.codex/AGENTS.md').includes(entry.line));
  assert.equal(indexedCore(profile, '.gemini/GEMINI.md'), profile.core);
  assert.throws(() => parseModule('testing.md', text.replace('inline:', 'unknown:')), /unsafe context input/);
  assert.throws(() => parseModule('testing.md', text.replace('codex, claude', 'codex, codex')), /unsafe context input/);
});

test('sync CLI rejects an unknown argument without touching HOME', t => {
  const home = scratchHome(t);
  const result = runNode(home, [syncPath, '--invalid']);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout, '');
  assert.deepEqual(readdirSync(home), []);
});

test('sync CLI holds its default preview on an empty HOME without writes', t => {
  const home = scratchHome(t);
  const result = runNode(home, [syncPath]);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(result.stderr, '');
  assert.deepEqual(JSON.parse(result.stdout), {
    action: 'held',
    revision: null,
    destinations: [],
    gaps: ['Cannot resolve the bound context repository and revision'],
  });
  assert.deepEqual(readdirSync(home), []);
});

test('sync CLI previews a matching bound profile without writing state', t => {
  const home = scratchHome(t);
  const record = { id: 1, ownerId: 2, fullName: 'fixture/context' };
  const profile = join(home, '.config', 'axstack', 'context');
  const bindingDir = join(home, '.local', 'state', 'axstack');
  const core = 'Follow the project instructions.\n';
  const binding = JSON.stringify({ version: 1, context: record });
  mkdirSync(profile, { recursive: true, mode: 0o700 });
  mkdirSync(bindingDir, { recursive: true, mode: 0o700 });
  writeFileSync(join(profile, 'core.md'), core, { mode: 0o600 });
  writeFileSync(join(bindingDir, 'repos.json'), binding, { mode: 0o600 });

  const gitId = (type, bytes) => createHash('sha1')
    .update(`${type} ${bytes.length}\0`).update(bytes).digest();
  const blob = gitId('blob', Buffer.from(core));
  const tree = gitId('tree', Buffer.concat([Buffer.from('100644 core.md\0'), blob]));
  const revision = 'a'.repeat(40);
  const responses = {
    [`repos/${record.fullName}`]: {
      id: record.id, owner: { id: record.ownerId }, full_name: record.fullName,
      private: true, fork: false,
    },
    [`repos/${record.fullName}/commits/main`]: {
      sha: revision, commit: { tree: { sha: tree.toString('hex') } },
    },
  };
  writeFileSync(join(home, 'gh'), `#!${process.execPath}
const replies = ${JSON.stringify(responses)};
const reply = replies[process.argv[3]];
if (process.argv[2] !== 'api' || !reply) process.exit(1);
console.log(JSON.stringify(reply));
`, { mode: 0o700 });

  const pathsBefore = readdirSync(home, { recursive: true }).sort();
  const result = runNode(home, [syncPath]);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const preview = JSON.parse(result.stdout);
  assert.equal(preview.action, 'preview');
  assert.equal(preview.revision, revision);
  assert.deepEqual(preview.sources, []);
  assert.deepEqual(preview.gaps, []);
  assert.ok(preview.destinations.some(({ path, bytes }) => path === '.codex/AGENTS.md' && bytes > 0));
  assert.deepEqual(readdirSync(home, { recursive: true }).sort(), pathsBefore);
  assert.equal(readFileSync(join(profile, 'core.md'), 'utf8'), core);
  assert.equal(readFileSync(join(bindingDir, 'repos.json'), 'utf8'), binding);
});
