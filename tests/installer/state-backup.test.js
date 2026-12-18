import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { spawnEnv } from '../../src/repo-binding.js';
import { defaultRun, selectState, stateBackup } from '../../src/state-backup.js';
import { makeTempRoot } from './helpers.js';

const STATE = '.local/state/axstack';
const REPO = 'alice/axstack-state';
const META = { id: 202, full_name: REPO, owner: { id: 9, login: 'alice' }, private: true, fork: false };
const BINDING = `${JSON.stringify({ version: 1, state: { id: 202, ownerId: 9, fullName: REPO } })}\n`;
let home, tmp, bare, calls, meta, onGh;

function put(path, text, mode = 0o600) {
  mkdirSync(`${home}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true });
  writeFileSync(`${home}/${path}`, text, { mode });
}

function git(...args) {
  const result = defaultRun(['git', ...args]);
  if (result.code !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function newBare(prefix) {
  const path = `${makeTempRoot(prefix)}/state.git`;
  git('init', '-q', '--bare', path);
  return path;
}

beforeEach(() => {
  home = makeTempRoot();
  tmp = makeTempRoot('axstack-state-tmp-');
  bare = newBare('axstack-state-remote-');
  calls = [];
  meta = () => META;
  onGh = () => {};
  put(`${STATE}/repos.json`, BINDING);
  put(`${STATE}/runs/r1/notes.md`, '# notes\n');
  put(`${STATE}/voa/report.json`, '{"ok":true}\n');
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

// gh stub: `api repos/<x>` returns the metadata the test chose.
function gh(cmd) {
  onGh(cmd);
  const value = meta(cmd[2]);
  return value instanceof Error ? { code: 1, stdout: '', stderr: value.message }
    : { code: 0, stdout: JSON.stringify(value), stderr: '' };
}

function backup(options = {}) {
  return stateBackup({
    home,
    hostname: () => 'testhost',
    tmpdir: tmp,
    remoteUrl: name => (name === REPO ? `file://${bare}` : `file:///nonexistent/${name}`),
    now: () => new Date('2026-12-18T00:00:00Z'),
    run: (cmd, opts) => {
      calls.push(cmd);
      return cmd[0] === 'gh' ? gh(cmd) : defaultRun(cmd, opts);
    },
    ...options,
  });
}

function tree(root) {
  const out = [];
  const walk = dir => {
    for (const name of readdirSync(dir).sort()) {
      const full = `${dir}/${name}`;
      const stat = lstatSync(full);
      out.push(`${full.slice(root.length)} ${stat.mode} ${stat.size} ${stat.mtimeMs}`);
      if (stat.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out;
}

test('preview reports the selection and writes nothing or runs any command', () => {
  const before = tree(home);
  const result = backup();
  expect(result.action).toBe('preview');
  expect(result.repo).toBe(REPO);
  expect(result.branch).toBe('host/testhost');
  expect(result.files.map(f => f.path)).toEqual(['repos.json', 'runs/r1/notes.md', 'voa/report.json']);
  expect(result.bytes).toBe(20 + BINDING.length);
  expect(result.holds).toEqual([]);
  expect(calls).toEqual([]);
  expect(tree(home)).toEqual(before);
  expect(readdirSync(tmp)).toEqual([]);
});

test('selection keeps every text file regardless of extension', () => {
  put(`${STATE}/runs/x/tool.ts`, 'export const a = 1;\n');
  put(`${STATE}/runs/x/probe.py`, 'print("ok")\n');
  put(`${STATE}/runs/x/Makefile`, 'all:\n');
  put(`${STATE}/runs/x/one-key.json`, '{"permissions": {"allow": []}, "note": 1}\n');
  expect(backup().files.map(f => f.path)).toEqual([
    'repos.json', 'runs/r1/notes.md', 'runs/x/Makefile', 'runs/x/one-key.json', 'runs/x/probe.py', 'runs/x/tool.ts', 'voa/report.json',
  ]);
});

const EXCLUDED_FILES = [
  'CLAUDE.md', 'AGENTS.md', 'gemini.md', 'CLAUDE.md.bak', 'AGENTS.md.orig', 'GEMINI.md~', 'claude.md.20261218',
  'CLAUDE.md.2026-12-18.old', 'settings.json', 'settings.json.orig', 'settings.local.json', 'my-settings.md',
  'credentials.txt', 'client-secret.md', 'token-usage.log', '.netrc', 'netrc.txt', '.env', 'prod.env', '.env.local',
  'config.toml', 'config.toml.backup', 'auth.json', 'auth-cache.json.save', 'server.pem', 'id.key', 'notes.md.bak.md',
  'a.tar', 'a.tar.gz', 'a.tgz', 'a.zst', 'a.xz', 'a.bz2', 'a.zip', 'a.7z', 'a.bundle', 'a.jar', 'a.whl', 'a.deb',
  'a.rpm', 'a.AppImage', 'a.iso', 'a.dmg',
];
for (const name of EXCLUDED_FILES) {
  test(`name exclusion ${name} applies on its own in an eligible directory`, () => {
    put(`${STATE}/runs/x/keep.md`, 'x\n');
    put(`${STATE}/runs/x/${name}`, 'plain text\n');
    expect(backup().files.map(f => f.path)).toContain('runs/x/keep.md');
    expect(backup().files.map(f => f.path)).not.toContain(`runs/x/${name}`);
  });
}

// `.git` excludes its parent tree, so the content test covers it.
const EXCLUDED_DIRS = ['node_modules', '.cache', '__pycache__', '.venv', 'target', 'dist', 'backups', 'context',
  'before-x', 'orig'];
for (const name of EXCLUDED_DIRS) {
  test(`tree exclusion ${name}/ applies on its own in an eligible directory`, () => {
    put(`${STATE}/runs/x/keep.md`, 'x\n');
    put(`${STATE}/runs/x/${name}/a.md`, 'x\n');
    const paths = backup().files.map(f => f.path);
    expect(paths).toContain('runs/x/keep.md');
    expect(paths.filter(p => p.startsWith(`runs/x/${name}/`))).toEqual([]);
  });
}

test('content exclusions: settings exports, binaries, invalid UTF-8, a tree holding .git and links', () => {
  put(`${STATE}/runs/x/keep.md`, 'x\n');
  put(`${STATE}/runs/x/export.json`, '{"permissions": {}, "hooks": {}, "note": "x"}\n');
  put(`${STATE}/runs/x/repo/.git`, 'gitdir: elsewhere\n');
  put(`${STATE}/runs/x/repo/readme.md`, 'x\n');
  put(`${STATE}/runs/x/clone/.git/HEAD`, 'ref: refs/heads/main\n');
  put(`${STATE}/runs/x/clone/readme.md`, 'x\n');
  writeFileSync(`${home}/${STATE}/runs/x/shot.png`, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]));
  writeFileSync(`${home}/${STATE}/runs/x/nul.txt`, 'a\u0000b\n');
  writeFileSync(`${home}/${STATE}/runs/x/latin1.txt`, new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]));
  symlinkSync(`${home}/${STATE}/runs/x/keep.md`, `${home}/${STATE}/runs/x/link.md`);
  symlinkSync(`${home}/${STATE}/runs/r1`, `${home}/${STATE}/runs/x/linked-dir`);
  const result = backup();
  expect(result.files.map(f => f.path)).toEqual(['repos.json', 'runs/r1/notes.md', 'runs/x/keep.md', 'voa/report.json']);
  expect(result.binary).toBe(3);
  expect(result.holds).toEqual([]);
});

test('a file above 1 MiB is skipped and listed', () => {
  put(`${STATE}/runs/big.json`, 'x'.repeat(2 << 20));
  writeFileSync(`${home}/${STATE}/runs/big.bin`, new Uint8Array(2 << 20));
  const result = backup();
  expect(result.files.map(f => f.path)).not.toContain('runs/big.json');
  expect(result.skippedLarge).toEqual([{ path: 'runs/big.json', bytes: 2 << 20 }]);
  expect(result.holds).toEqual([]);
});

test('an oversized text file whose 8 KiB sample ends mid-character is still listed as text', () => {
  // The three-byte euro sign starts at byte 8191, so the sample ends inside it.
  put(`${STATE}/runs/big.md`, `${'a'.repeat(8191)}\u20ac${'b'.repeat(2 << 20)}`);
  const result = backup();
  expect(result.binary).toBe(0);
  expect(result.skippedLarge.map(f => f.path)).toEqual(['runs/big.md']);
});

test('a snapshot above the total budget holds and lists the largest paths', () => {
  for (let i = 0; i < 12; i += 1) put(`${STATE}/runs/f${String(i).padStart(2, '0')}.log`, 'x'.repeat(100 + i));
  const result = backup({ apply: true, limits: { file: 1 << 20, total: 1000 } });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('budget');
  expect(result.largest.map(f => f.path)).toEqual(
    [11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map(i => `runs/f${String(i).padStart(2, '0')}.log`));
  expect(calls).toEqual([]);
});

test('an invalid hostname holds', () => {
  const result = backup({ hostname: () => 'Bad_Host' });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('hostname');
});

// Apply: binding checks, the staged-bytes scan, git isolation and the push.
const cli = `${import.meta.dir}/../../bin/axstack.js`;
const TOKEN = () => `ghp_${'Q'.repeat(36)}`;
const refs = path => defaultRun(['git', '--git-dir', path, 'for-each-ref', '--format=%(refname)']).stdout.trim();
const remoteFiles = () => git('--git-dir', bare, 'ls-tree', '-r', '--name-only', 'host/testhost').split('\n').filter(Boolean);
const remoteCommits = () => Number(git('--git-dir', bare, 'rev-list', '--count', 'host/testhost'));
const gitCalls = () => calls.filter(cmd => cmd[0] === 'git');
const ghCalls = () => calls.filter(cmd => cmd[0] === 'gh').map(cmd => cmd.slice(1).join(' '));
const ran = verb => gitCalls().some(cmd => cmd.includes(verb));
const remoteBlob = path => new Uint8Array(Bun.spawnSync(['git', '--git-dir', bare, 'cat-file', 'blob',
  `host/testhost:${path}`]).stdout);

for (const [name, value] of [
  // The active gh login switched to bob, who owns a repository with the same name.
  ['switched-login same-named', { ...META, id: 909, owner: { id: 77, login: 'bob' } }],
  ['recreated', { ...META, id: 203 }],
  ['fork', { ...META, fork: true }],
  ['public', { ...META, private: false }],
  ['renamed', { ...META, full_name: 'alice/other' }],
  ['unknown visibility', { ...META, private: null }],
  ['erroring', new Error('HTTP 404')],
]) {
  test(`a ${name} repository holds with zero git invocations`, () => {
    meta = () => value;
    const result = backup({ apply: true });
    expect(result.action).toBe('hold');
    expect(result.holds.join('\n')).toContain(REPO);
    expect(ghCalls()).toEqual([`api repos/${REPO}`]);
    expect(gitCalls()).toEqual([]);
    expect(refs(bare)).toBe('');
    expect(readdirSync(tmp)).toEqual([]);
  });
}

test('a missing binding holds with a bind hint and runs nothing', () => {
  rmSync(`${home}/${STATE}/repos.json`);
  const result = backup({ apply: true });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('axstack bind --state <owner/name> --apply');
  expect(calls).toEqual([]);
});

test('a secret in the source holds before any command', () => {
  put(`${STATE}/runs/r1/notes.md`, `# notes\nkey ${TOKEN()}\n`);
  const result = backup({ apply: true });
  expect(result.action).toBe('hold');
  expect(result.findings).toEqual([{ path: 'runs/r1/notes.md', line: 2, rule: 'github-token' }]);
  expect(calls).toEqual([]);
});

test('credential fields in an eligible notes.txt hold', () => {
  put(`${STATE}/runs/x/notes.txt`, `ok\nPASSWORD=${'p'.repeat(10)}\naccess_token: ${'a'.repeat(12)}\n` +
    `{"refresh_token": "${'r'.repeat(12)}"}\npassword: x\n`);
  const result = backup();
  expect(result.action).toBe('hold');
  expect(result.findings.map(f => f.line)).toEqual([2, 3, 4, 5]);
  expect(new Set(result.findings.map(f => f.rule))).toEqual(new Set(['credential-field']));
});

test('a token written after selection is never committed', () => {
  const selected = readFileSync(`${home}/${STATE}/voa/report.json`);
  onGh = () => {
    if (calls.length === 1) put(`${STATE}/voa/report.json`, `{"ok":true}\n{"leak":"${TOKEN()}"}\n`);
  };
  const result = backup({ apply: true });
  expect(result.action).toBe('applied');
  expect(remoteBlob('voa/report.json')).toEqual(new Uint8Array(selected));
  expect(new TextDecoder().decode(remoteBlob('voa/report.json'))).not.toContain(TOKEN());
  expect(readdirSync(tmp)).toEqual([]);
});

const sha256 = bytes => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

test('a same-size edit after selection is not committed and the report matches the commit', () => {
  const selected = new Uint8Array(readFileSync(`${home}/${STATE}/voa/report.json`));
  onGh = () => {
    if (calls.length === 1) put(`${STATE}/voa/report.json`, '{"no":true}\n');
  };
  const result = backup({ apply: true });
  expect(result.action).toBe('applied');
  expect(remoteBlob('voa/report.json')).toEqual(selected);
  for (const file of result.files) {
    const blob = remoteBlob(file.path);
    expect(file).toEqual({ path: file.path, bytes: blob.length, sha256: sha256(blob) });
  }
});

test('staged blobs are the exact selected bytes despite attributes, filters and ignore files', () => {
  put(`${STATE}/runs/r1/.gitattributes`, '* text=auto eol=lf\n*.txt filter=lfs diff=lfs merge=lfs\n');
  put(`${STATE}/runs/r1/.gitignore`, '*.log\nwin.txt\n');
  put(`${STATE}/runs/r1/win.txt`, 'a\r\nb\r\n');
  put(`${STATE}/runs/r1/run.log`, 'log line\r\n');
  const result = backup({ apply: true });
  expect(result.action).toBe('applied');
  expect(remoteFiles()).toEqual(result.files.map(f => f.path));
  for (const { path } of result.files) {
    expect(remoteBlob(path)).toEqual(new Uint8Array(readFileSync(`${home}/${STATE}/${path}`)));
  }
});

test('a file that drops out of staging holds before any commit', () => {
  const result = backup({ apply: true, run: (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    // Drop the last index record, as an ignore rule or a racing writer would.
    if (cmd.includes('update-index') && opts?.input) {
      return defaultRun(cmd, { ...opts, input: opts.input.replace(/[^\0]*\0$/, '') });
    }
    return defaultRun(cmd, opts);
  } });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('staged');
  expect(ran('commit-tree') || ran('push')).toBe(false);
  expect(refs(bare)).toBe('');
});

test('staged bytes that differ from the selected bytes hold before any commit', () => {
  const result = backup({ apply: true, run: (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    // Rewrite one blob source between selection and hashing.
    if (cmd.includes('hash-object') && opts?.input) writeFileSync(opts.input.split('\n')[0], '# changed\n');
    return defaultRun(cmd, opts);
  } });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('staged');
  expect(ran('commit-tree') || ran('push')).toBe(false);
});

test('a file that grows after selection is committed as selected', () => {
  const selected = new Uint8Array(readFileSync(`${home}/${STATE}/voa/report.json`));
  onGh = () => {
    if (calls.length === 1) put(`${STATE}/voa/report.json`, `{"ok":"${'x'.repeat(400)}"}\n`);
  };
  const result = backup({ apply: true, limits: { file: 1 << 20, total: 300 } });
  expect(result.action).toBe('applied');
  expect(remoteBlob('voa/report.json')).toEqual(selected);
});

test('the binding is verified before ls-remote, fetch and push', () => {
  const network = () => calls.map(cmd => (cmd[0] === 'gh' ? 'verify'
    : ['ls-remote', 'fetch', 'push'].find(verb => cmd.includes(verb)))).filter(Boolean);
  backup({ apply: true });
  expect(network()).toEqual(['verify', 'ls-remote', 'verify', 'push']);
  calls = [];
  put(`${STATE}/runs/r1/more.md`, 'more\n');
  expect(backup({ apply: true }).action).toBe('applied');
  expect(network()).toEqual(['verify', 'ls-remote', 'verify', 'fetch', 'verify', 'push']);
});

test('a token that reaches a staged blob holds through the staged scan', () => {
  const result = backup({ apply: true, run: (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    if (cmd.includes('hash-object') && opts?.input) writeFileSync(opts.input.split('\n')[1], `k ${TOKEN()}\n`);
    return defaultRun(cmd, opts);
  } });
  expect(result.action).toBe('hold');
  expect(result.findings).toEqual([{ path: 'runs/r1/notes.md', line: 1, rule: 'github-token' }]);
  expect(JSON.stringify(result)).not.toContain(TOKEN());
  expect(ran('commit-tree') || ran('push')).toBe(false);
});

test('apply creates the host branch then reports unchanged and mirrors deletions', () => {
  const stateBefore = tree(`${home}/${STATE}`);
  const first = backup({ apply: true });
  expect(first.action).toBe('applied');
  expect(first.repo).toBe(REPO);
  expect(first.commit).toMatch(/^[0-9a-f]{40}$/);
  expect(remoteFiles()).toEqual(['repos.json', 'runs/r1/notes.md', 'voa/report.json']);
  expect(remoteCommits()).toBe(1);
  expect(git('--git-dir', bare, 'log', '-1', '--format=%an|%s', 'host/testhost'))
    .toBe('axstack state backup testhost|axstack state backup testhost');
  for (const cmd of gitCalls()) {
    expect(cmd.slice(1, 5)).toEqual(['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential']);
    expect(cmd).not.toContain('--force');
  }
  expect(gitCalls().find(cmd => cmd.includes('ls-remote'))).toContain('--exit-code');
  // The binding is checked before the first git command, before fetch and right before push.
  expect(ghCalls()).toEqual([`api repos/${REPO}`, `api repos/${REPO}`]);
  expect(calls.findIndex(cmd => cmd.includes('push'))).toBe(calls.length - 1);
  expect(tree(`${home}/${STATE}`)).toEqual(stateBefore);
  expect(readdirSync(tmp)).toEqual([]);

  calls = [];
  const second = backup({ apply: true });
  expect(second.action).toBe('unchanged');
  expect(remoteCommits()).toBe(1);
  expect(gitCalls().some(cmd => cmd.includes('fetch'))).toBe(true);
  expect(ran('commit-tree') || ran('push')).toBe(false);

  unlinkSync(`${home}/${STATE}/voa/report.json`);
  const third = backup({ apply: true });
  expect(third.action).toBe('applied');
  expect(remoteCommits()).toBe(2);
  expect(remoteFiles()).toEqual(['repos.json', 'runs/r1/notes.md']);
  expect(readdirSync(tmp)).toEqual([]);
});

test('a visibility flip before push holds without pushing', () => {
  let reads = 0;
  meta = () => (++reads > 1 ? { ...META, private: false } : META);
  const result = backup({ apply: true });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain(REPO);
  expect(ran('commit-tree')).toBe(true);
  expect(ran('push')).toBe(false);
  expect(refs(bare)).toBe('');
  expect(readdirSync(tmp)).toEqual([]);
});

test('user git config cannot redirect the push away from the verified repository', () => {
  const decoy = newBare('axstack-state-decoy-');
  const fakeHome = makeTempRoot('axstack-state-gitconfig-');
  writeFileSync(`${fakeHome}/.gitconfig`, `[url "file://${decoy}"]\n\tinsteadOf = file://${bare}\n`);
  const env = { HOME: fakeHome, XDG_CONFIG_HOME: `${fakeHome}/.config`, GIT_CONFIG_GLOBAL: `${fakeHome}/.gitconfig` };
  // Sanity: the fixture config does redirect plain git.
  expect(defaultRun(['git', 'ls-remote', `file://${bare}`], { env: { ...env } }).code).toBe(0);
  const redirected = Bun.spawnSync(['git', 'config', '--global', '--get-regexp', 'insteadof'], { env: { ...Bun.env, ...env } });
  expect(redirected.stdout.toString()).toContain(decoy);
  const result = backup({ apply: true, run: (cmd, opts) => {
    calls.push(cmd);
    return cmd[0] === 'gh' ? gh(cmd) : defaultRun(cmd, { ...opts, env: { ...env, ...opts?.env } });
  } });
  expect(result.action).toBe('applied');
  expect(refs(bare)).toBe('refs/heads/host/testhost');
  expect(refs(decoy)).toBe('');
});

test('a hostile process environment cannot redirect, hook, trace or touch another repository', () => {
  const decoy = newBare('axstack-state-decoy-');
  const lab = makeTempRoot('axstack-state-hostile-');
  const outside = `${lab}/outside`;
  git('init', '-q', outside);
  writeFileSync(`${outside}/kept.md`, 'kept\n');
  git('-C', outside, 'add', '-A');
  git('-C', outside, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'base');
  const outsideBefore = tree(outside);
  const marker = `${lab}/markers`;
  mkdirSync(`${lab}/hooks`);
  mkdirSync(marker);
  const script = name => {
    const path = `${lab}/${name}.sh`;
    writeFileSync(path, `#!/bin/sh\ntouch "${marker}/${name}"\nexit 0\n`, { mode: 0o700 });
    return path;
  };
  for (const hook of ['pre-push', 'reference-transaction', 'post-index-change', 'pre-commit', 'post-commit']) {
    writeFileSync(`${lab}/hooks/${hook}`, `#!/bin/sh\ntouch "${marker}/${hook}"\n`, { mode: 0o700 });
  }
  const hostile = {
    GIT_DIR: `${outside}/.git`, GIT_WORK_TREE: outside, GIT_COMMON_DIR: `${outside}/.git`,
    GIT_INDEX_FILE: `${outside}/.git/index`, GIT_OBJECT_DIRECTORY: `${lab}/objects`,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: `${outside}/.git/objects`, GIT_NAMESPACE: 'evil',
    GIT_CONFIG_COUNT: '3',
    GIT_CONFIG_KEY_0: `url.file://${decoy}.insteadOf`, GIT_CONFIG_VALUE_0: `file://${bare}`,
    GIT_CONFIG_KEY_1: 'core.hooksPath', GIT_CONFIG_VALUE_1: `${lab}/hooks`,
    GIT_CONFIG_KEY_2: 'core.fsmonitor', GIT_CONFIG_VALUE_2: script('fsmonitor'),
    GIT_CONFIG_PARAMETERS: `'url.file://${decoy}.insteadof'='file://${bare}'`,
    GIT_CONFIG_GLOBAL: `${lab}/evil.gitconfig`, GIT_CONFIG_SYSTEM: `${lab}/evil.gitconfig`,
    GIT_EXEC_PATH: `${lab}/no-exec-path`, GIT_TRACE: `${lab}/trace`, GIT_TRACE_PACKET: `${lab}/trace-packet`,
    GIT_ASKPASS: script('askpass'), SSH_ASKPASS: script('ssh-askpass'), GIT_SSH_COMMAND: script('ssh'),
    // Proxy variables are covered in a child process, because Bun keeps a proxy set in-process after it is deleted.
    GIT_PROXY_COMMAND: script('proxy'),
    GIT_TERMINAL_PROMPT: '1', GH_HOST: 'evil.example',
  };
  writeFileSync(`${lab}/evil.gitconfig`, `[url "file://${decoy}"]\n\tinsteadOf = file://${bare}\n[core]\n\thooksPath = ${lab}/hooks\n`);
  const saved = Object.fromEntries(Object.keys(hostile).map(key => [key, process.env[key]]));
  let result;
  try {
    Object.assign(process.env, hostile);
    result = backup({ apply: true, run: (cmd, opts) => {
      calls.push(cmd);
      return cmd[0] === 'gh' ? gh(cmd) : defaultRun(cmd, opts);
    } });
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  expect(result.action).toBe('applied');
  expect(refs(bare)).toBe('refs/heads/host/testhost');
  expect(refs(decoy)).toBe('');
  expect(readdirSync(marker)).toEqual([]);
  expect(existsSync(`${lab}/trace`) || existsSync(`${lab}/trace-packet`) || existsSync(`${lab}/objects`)).toBe(false);
  expect(tree(outside)).toEqual(outsideBefore);
  expect(git('--git-dir', bare, 'log', '-1', '--format=%an', 'host/testhost')).toBe('axstack state backup testhost');
});

test('every git and gh spawn gets only the allowlisted environment', () => {
  const seen = [];
  const saved = { GIT_DIR: process.env.GIT_DIR, GH_HOST: process.env.GH_HOST, GIT_CONFIG_COUNT: process.env.GIT_CONFIG_COUNT };
  try {
    Object.assign(process.env, { GIT_DIR: '/nonexistent', GH_HOST: 'evil.example', GIT_CONFIG_COUNT: '0' });
    const env = spawnEnv({ EXTRA: '1' });
    seen.push(env);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
  const [env] = seen;
  expect(env.EXTRA).toBe('1');
  expect(env.GIT_DIR).toBeUndefined();
  expect(env.GIT_CONFIG_COUNT).toBeUndefined();
  expect(env.GH_HOST).toBe('github.com');
  expect(env.LC_ALL).toBe('C');
  for (const key of Object.keys(env)) {
    expect(key).toMatch(/^(?:PATH|HOME|TMPDIR|USER|LANG|LC_ALL|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|GH_TOKEN|GITHUB_TOKEN|GH_HOST|GH_PROMPT_DISABLED|GH_NO_UPDATE_NOTIFIER|EXTRA)$/);
  }
});

test('proxy variables in the process environment never reach git or gh', () => {
  const probe = `import { spawnEnv } from ${JSON.stringify(`${import.meta.dir}/../../src/repo-binding.js`)};
console.log(JSON.stringify(Object.keys(spawnEnv({}))));`;
  const proxy = 'http://127.0.0.1:9';
  const result = Bun.spawnSync([process.execPath, '-e', probe], {
    env: { PATH: Bun.env.PATH, HOME: Bun.env.HOME, TMPDIR: Bun.env.TMPDIR, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      http_proxy: proxy, HTTP_PROXY: proxy, https_proxy: proxy, HTTPS_PROXY: proxy, ALL_PROXY: proxy, NO_PROXY: '*' },
    timeout: 10000,
  });
  expect(result.exitCode).toBe(0);
  const keys = JSON.parse(result.stdout.toString());
  expect(keys).toContain('PATH');
  expect(keys.filter(key => /proxy/i.test(key))).toEqual([]);
});

const GIT_PREFIX = ['git', '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'http.followRedirects=false'];

test('every git spawn starts with the exact isolation prefix and init uses an empty template', () => {
  backup({ apply: true });
  put(`${STATE}/runs/r1/more.md`, 'more\n');
  expect(backup({ apply: true }).action).toBe('applied');
  expect(gitCalls().length).toBeGreaterThan(10);
  for (const cmd of gitCalls()) expect(cmd.slice(0, GIT_PREFIX.length)).toEqual(GIT_PREFIX);
  const inits = gitCalls().filter(cmd => cmd[GIT_PREFIX.length] === 'init');
  expect(inits.length).toBe(2);
  for (const cmd of inits) expect(cmd.slice(GIT_PREFIX.length)).toEqual(['init', '-q', '--template=', '-b', 'backup']);
});

test('hooks and fsmonitor planted in the temporary repository after init never run', () => {
  const lab = makeTempRoot('axstack-state-planted-');
  const marker = `${lab}/markers`;
  mkdirSync(marker);
  const hooks = ['pre-push', 'reference-transaction', 'post-index-change', 'pre-commit', 'post-commit',
    'pre-auto-gc', 'post-checkout', 'fsmonitor-watchman'];
  const plant = dir => {
    mkdirSync(dir, { recursive: true });
    for (const hook of hooks) writeFileSync(`${dir}/${hook}`, `#!/bin/sh\ntouch "${marker}/${hook}"\n`, { mode: 0o700 });
  };
  plant(`${lab}/hooks`);
  const monitor = `${lab}/fsmonitor.sh`;
  writeFileSync(monitor, `#!/bin/sh\ntouch "${marker}/fsmonitor"\n`, { mode: 0o700 });
  const run = (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    const result = defaultRun(cmd, opts);
    if (cmd.includes('init') && result.code === 0) {
      plant(`${opts.cwd}/.git/hooks`);
      writeFileSync(`${opts.cwd}/.git/config`, `\n[core]\n\thooksPath = ${lab}/hooks\n\tfsmonitor = ${monitor}\n`, { flag: 'a' });
    }
    return result;
  };
  expect(backup({ apply: true, run }).action).toBe('applied');
  put(`${STATE}/runs/r1/more.md`, 'more\n');
  expect(backup({ apply: true, run }).action).toBe('applied');
  expect(readdirSync(marker)).toEqual([]);
});

// Runs real git but rewrites what one subcommand returns or receives.
function tamper(verb, change) {
  return (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    if (!cmd.includes(verb)) return defaultRun(cmd, opts);
    return change(cmd, opts);
  };
}

function rewriteFirstHeader(bytes, edit) {
  const end = bytes.indexOf(10);
  const header = edit(new TextDecoder().decode(bytes.subarray(0, end)).split(' ')).join(' ');
  return new Uint8Array([...new TextEncoder().encode(header), ...bytes.subarray(end)]);
}

const MALFORMED_BATCH = {
  'a missing trailing LF': bytes => bytes.subarray(0, bytes.length - 1),
  'a wrong object id': bytes => rewriteFirstHeader(bytes, ([, type, size]) => ['0'.repeat(40), type, size]),
  'an oversized size': bytes => rewriteFirstHeader(bytes, ([id, type]) => [id, type, '99999999']),
  'a fractional size': bytes => rewriteFirstHeader(bytes, ([id, type]) => [id, type, '1.5']),
  'a negative size': bytes => rewriteFirstHeader(bytes, ([id, type]) => [id, type, '-1']),
  'an exponent size': bytes => rewriteFirstHeader(bytes, ([id, type]) => [id, type, '1e1']),
  'trailing junk': bytes => new Uint8Array([...bytes, ...new TextEncoder().encode('junk')]),
  'a record terminator replaced': bytes => {
    const end = bytes.indexOf(10);
    const size = Number(new TextDecoder().decode(bytes.subarray(0, end)).split(' ')[2]);
    const copy = new Uint8Array(bytes);
    copy[end + 1 + size] = 0x58;
    return copy;
  },
};
for (const [name, change] of Object.entries(MALFORMED_BATCH)) {
  test(`cat-file output with ${name} holds before any commit`, () => {
    const result = backup({ apply: true, run: tamper('cat-file', (cmd, opts) => {
      const real = defaultRun(cmd, opts);
      const bytes = change(real.bytes);
      return { ...real, bytes, stdout: new TextDecoder().decode(bytes) };
    }) });
    expect(result.action).toBe('hold');
    expect(result.holds).toEqual(['the staged snapshot differs from the selection']);
    expect(ran('commit-tree') || ran('push')).toBe(false);
  });
}

test('an unexpected extra index entry holds before any commit', () => {
  const result = backup({ apply: true, run: tamper('update-index', (cmd, opts) => {
    const [first] = opts.input.split('\0');
    const id = first.split(' ')[1].split('\t')[0];
    return defaultRun(cmd, { ...opts, input: `${opts.input}100644 ${id}\textra.md\0` });
  }) });
  expect(result.action).toBe('hold');
  expect(result.holds).toEqual(['the staged snapshot differs from the selection']);
  expect(ran('commit-tree') || ran('push')).toBe(false);
});

test('a conflicted index entry holds as a staged difference before write-tree', () => {
  const result = backup({ apply: true, run: tamper('update-index', (cmd, opts) => {
    // Restage every entry at conflict stage 1 instead of stage 0.
    const input = opts.input.replace(/^(\d+ [0-9a-f]+)\t/gm, '$1 1\t').replace(/\0(\d+ [0-9a-f]+)\t/g, '\0$1 1\t');
    return defaultRun(cmd, { ...opts, input });
  }) });
  expect(result.action).toBe('hold');
  expect(result.holds).toEqual(['the staged snapshot differs from the selection']);
  expect(ran('write-tree')).toBe(false);
});

test('a failing clock holds and leaves no temporary directory', () => {
  const result = backup({ apply: true, now: () => {
    throw new Error('clock failed');
  } });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('clock failed');
  expect(readdirSync(tmp)).toEqual([]);
});

function raceOnPush(mutate) {
  return (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    if (cmd.includes('push')) mutate();
    return defaultRun(cmd, opts);
  };
}

function otherHostCommit(branchExists) {
  const other = makeTempRoot('axstack-state-other-');
  if (branchExists) git('clone', '-q', '-b', 'host/testhost', bare, other);
  else git('init', '-q', other);
  writeFileSync(`${other}/elsewhere.md`, 'x\n');
  git('-C', other, 'add', '-A');
  git('-C', other, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'race');
  git('-C', other, 'push', '-q', bare, 'HEAD:refs/heads/host/testhost');
  return git('-C', other, 'rev-parse', 'HEAD');
}

test('a concurrent first creation of the branch makes the non-force push hold', () => {
  let raced = '';
  const result = backup({ apply: true, run: raceOnPush(() => { raced = otherHostCommit(false); }) });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('push');
  expect(git('--git-dir', bare, 'rev-parse', 'host/testhost')).toBe(raced);
  expect(readdirSync(tmp)).toEqual([]);
});

test('a concurrent update of an existing branch makes the push hold', () => {
  backup({ apply: true });
  put(`${STATE}/runs/r1/more.md`, 'more\n');
  let raced = '';
  const result = backup({ apply: true, run: raceOnPush(() => { raced = otherHostCommit(true); }) });
  expect(result.action).toBe('hold');
  expect(git('--git-dir', bare, 'rev-parse', 'host/testhost')).toBe(raced);
});

test('an unreadable remote holds instead of starting a new history', () => {
  const result = backup({ apply: true, remoteUrl: () => `file://${tmp}/missing.git` });
  expect(result.action).toBe('hold');
  expect(ran('commit-tree')).toBe(false);
});

// Runs the CLI in a child whose node:fs `prelude` wraps, so root-proof faults and races are deterministic.
function runFaulted(prelude, ...args) {
  const entry = `${tmp}/entry-${calls.length}-${Math.random().toString(36).slice(2)}.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';
import { mock } from 'bun:test';
const real = { ...fs };
const fault = (code, path) => Object.assign(new Error(\`\${code}: \${path}\`), { code });
const resolved = p => String(p).replace(/^\\/proc\\/self\\/fd\\/(\\d+)/, (_, fd) => real.readlinkSync(\`/proc/self/fd/\${fd}\`));
${prelude}
const { main } = await import(${JSON.stringify(cli)});
await main();
`);
  const result = Bun.spawnSync([process.execPath, entry, ...args], {
    env: { HOME: home, PATH: Bun.env.PATH, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 10000,
  });
  rmSync(entry, { force: true });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

// Each fault changes voa/report.json right after the walk's lstat and returns the earlier lstat result.
function changedAfterLstat(change) {
  return runFaulted(`let done = false;
mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  const info = real.lstatSync(path, ...rest);
  if (!done && resolved(path).endsWith('/voa/report.json')) {
    done = true;
    ${change}
  }
  return info;
} }));`, 'state', 'backup', '--json');
}

test('a file that grows past the limit between lstat and open holds instead of committing a prefix', () => {
  const { code, output } = changedAfterLstat(`real.appendFileSync(path, 'x'.repeat(2 << 20));`);
  expect(code).toBe(2);
  const plan = JSON.parse(output);
  expect(plan.holds).toContain('voa/report.json changed while it was read');
  expect(plan.files.map(f => f.path)).not.toContain('voa/report.json');
});

test('a same-size rewrite with its mtime restored holds through ctime', () => {
  // A whole-second mtime restores exactly, so that only ctime tells the rewrite apart.
  utimesSync(`${home}/${STATE}/voa/report.json`, 1_000_000_000, 1_000_000_000);
  const { code, output } = changedAfterLstat(`real.writeFileSync(path, '{"no":true}\\n');
    real.utimesSync(path, 1000000000, 1000000000);`);
  expect(code).toBe(2);
  expect(JSON.parse(output).holds).toContain('voa/report.json changed while it was read');
});

test('a file swapped between lstat and open holds', () => {
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  const info = real.lstatSync(path, ...rest);
  if (resolved(path).endsWith('/voa/report.json')) info.ino += 1;
  return info;
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  const plan = JSON.parse(output);
  expect(plan.action).toBe('hold');
  expect(plan.holds.join('\n')).toContain('voa/report.json changed while it was read');
});

test('a directory swapped while the tree is walked holds', () => {
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  const info = real.lstatSync(path, ...rest);
  if (resolved(path).endsWith('/axstack/runs')) info.ino += 1;
  return info;
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  expect(JSON.parse(output).holds).toContain('runs/ changed while it was read');
});

test('a FIFO in the state tree is skipped without blocking', () => {
  expect(defaultRun(['mkfifo', `${home}/${STATE}/runs/r1/pipe.txt`]).code).toBe(0);
  const result = backup();
  expect(result.files.map(f => f.path)).not.toContain('runs/r1/pipe.txt');
  expect(result.holds).toEqual([]);
});

test('a regular file replaced by a FIFO before open holds without blocking', () => {
  expect(defaultRun(['mkfifo', `${home}/${STATE}/runs/r1/pipe.md`]).code).toBe(0);
  // lstat reports the FIFO as the regular file it was; open must not block on it.
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  const info = real.lstatSync(path, ...rest);
  if (resolved(path).endsWith('/r1/pipe.md')) info.isFile = () => true;
  return info;
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  expect(JSON.parse(output).holds).toContain('runs/r1/pipe.md changed while it was read');
});

test('an unreadable selected file holds with a structured reason and exit 2', () => {
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, openSync(path, ...rest) {
  if (resolved(path).endsWith('/voa/report.json')) throw fault('EACCES', path);
  return real.openSync(path, ...rest);
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  const plan = JSON.parse(output);
  expect(plan.action).toBe('hold');
  expect(plan.holds).toContain('voa/report.json cannot be read (EACCES)');
});

test('an unreadable directory holds with a structured reason and exit 2', () => {
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, readdirSync(path, ...rest) {
  if (resolved(path).endsWith('/runs')) throw fault('EACCES', path);
  return real.readdirSync(path, ...rest);
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  expect(JSON.parse(output).holds).toContain('runs/ cannot be read (EACCES)');
});

test('an unreadable .git probe holds instead of treating the tree as plain', () => {
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  if (resolved(path).endsWith('/r1/.git')) throw fault('EACCES', path);
  return real.lstatSync(path, ...rest);
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  expect(JSON.parse(output).holds).toContain('runs/r1 cannot be read (EACCES)');
});

// A PATH holding git and, optionally, a gh that answers with the bound repository's metadata.
function toolPath(withGh) {
  const dir = makeTempRoot('axstack-tools-');
  symlinkSync(defaultRun(['sh', '-c', 'command -v git']).stdout.trim(), `${dir}/git`);
  if (withGh) writeFileSync(`${dir}/gh`, `#!/bin/sh\nprintf '%s' '${JSON.stringify(META)}'\n`, { mode: 0o700 });
  return dir;
}

function runWith(env, ...args) {
  const result = Bun.spawnSync([process.execPath, cli, ...args], {
    env: { HOME: home, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...env }, timeout: 10000,
  });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

test('a missing gh holds with a structured reason and exit 2', () => {
  const { code, output } = runWith({ PATH: toolPath(false) }, 'state', 'backup', '--apply', '--json');
  expect(code).toBe(2);
  const plan = JSON.parse(output);
  expect(plan.action).toBe('hold');
  expect(plan.holds.join('\n')).toContain('gh could not be started');
  expect(refs(bare)).toBe('');
});

test('an unusable TMPDIR after verification holds with a structured reason and exit 2', () => {
  const { code, output } = runWith({ PATH: toolPath(true), TMPDIR: `${tmp}/missing` },
    'state', 'backup', '--apply', '--json');
  expect(code).toBe(2);
  const plan = JSON.parse(output);
  expect(plan.action).toBe('hold');
  expect(plan.holds.join('\n')).toContain('ENOENT');
});

test('a runner that throws holds instead of raising', () => {
  const result = backup({ apply: true, run: () => {
    throw new Error('spawn failed');
  } });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('spawn failed');
});

// Builds an outside tree that holds a state directory with a recognizable name.
function outsideState(lab) {
  const outside = `${lab}/outside/state/axstack`;
  mkdirSync(`${outside}/runs`, { recursive: true, mode: 0o700 });
  writeFileSync(`${outside}/runs/outside-secret-name.md`, 'outside\n', { mode: 0o600 });
  writeFileSync(`${outside}/repos.json`, BINDING, { mode: 0o600 });
  return `${lab}/outside`;
}

function expectNothingWalked(code, output) {
  expect(code).toBe(2);
  const plan = JSON.parse(output);
  expect(plan.action).toBe('hold');
  expect(plan.files).toEqual([]);
  expect(plan.skippedLarge).toEqual([]);
  expect(plan.findings).toEqual([]);
  expect(output).not.toContain('outside-secret-name');
  expect(output).not.toContain('notes.md');
  return plan;
}

test('a symlinked .local/state holds before any walk', () => {
  const outside = outsideState(makeTempRoot('axstack-state-link-'));
  rmSync(`${home}/.local/state`, { recursive: true });
  symlinkSync(`${outside}/state`, `${home}/.local/state`);
  const { code, output } = runCli('state', 'backup', '--json');
  expect(expectNothingWalked(code, output).holds.join('\n')).toContain('.local/state must not be a symlink');
});

test('a symlinked .local holds before any walk', () => {
  const outside = outsideState(makeTempRoot('axstack-state-link-'));
  rmSync(`${home}/.local`, { recursive: true });
  symlinkSync(outside, `${home}/.local`);
  const { code, output } = runCli('state', 'backup', '--json');
  expect(expectNothingWalked(code, output).holds.join('\n')).toContain('.local must not be a symlink');
});

test('a relative HOME holds before any walk', () => {
  const cwd = makeTempRoot('axstack-state-relative-');
  const outside = outsideState(cwd);
  mkdirSync(`${cwd}/rel/.local`, { recursive: true });
  symlinkSync(`${outside}/state`, `${cwd}/rel/.local/state`);
  const result = Bun.spawnSync([process.execPath, cli, 'state', 'backup', '--json'], {
    cwd, env: { HOME: 'rel', PATH: Bun.env.PATH, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 10000,
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(expectNothingWalked(result.exitCode, output).holds).toContain('HOME must be an absolute path');
  // A plain relative tree without links is refused the same way.
  rmSync(`${cwd}/rel/.local/state`);
  mkdirSync(`${cwd}/rel/.local/state/axstack`, { recursive: true, mode: 0o700 });
  writeFileSync(`${cwd}/rel/.local/state/axstack/outside-secret-name.md`, 'x\n');
  const plain = Bun.spawnSync([process.execPath, cli, 'state', 'backup', '--json'], {
    cwd, env: { HOME: 'rel', PATH: Bun.env.PATH, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 10000,
  });
  expectNothingWalked(plain.exitCode, plain.stdout.toString() + plain.stderr.toString());
});

test('control characters in walked names cannot forge text output lines', () => {
  put(`${STATE}/runs/r1/evil\nhold: forged\u001b[2K.md`, `k ${TOKEN()}\n`);
  const { code, output } = runCli('state', 'backup');
  expect(code).toBe(2);
  expect(output.split('\n')).not.toContain('hold: forged\u001b[2K.md:1 github-token');
  expect(output).not.toContain('\u001b');
  expect(output).toContain('"runs/r1/evil\\nhold: forged\\u001b[2K.md":1 github-token');
});

// Runs the CLI preview with node:fs wrapped: `spy(name, path, result, args)` sees every call after it returns.
function spyWalk(spy) {
  return runFaulted(`const OUT = [];
const wrap = name => (path, ...rest) => { const result = real[name](path, ...rest); (${spy})(name, String(path), result, rest, OUT); return result; };
mock.module('node:fs', () => ({ ...real, ...Object.fromEntries(['openSync', 'readdirSync', 'lstatSync', 'statSync', 'readFileSync'].map(n => [n, wrap(n)])) }));
process.on('exit', () => real.writeFileSync(${JSON.stringify(`${tmp}/spy.json`)}, JSON.stringify(OUT)));`, 'state', 'backup', '--json');
}
const spied = () => JSON.parse(readFileSync(`${tmp}/spy.json`, 'utf8'));

// Each swap links or moves an outside copy over the parent, root or `runs` mid-walk; no outside inode is read.
const SWAPS = { parent: ['.local/state', 'state'], root: [STATE, 'state/axstack'], intermediate: [`${STATE}/runs`, 'state/axstack/runs'] };
for (const [name, [target, source]] of Object.entries(SWAPS)) {
  for (const how of ['link', 'dir']) {
    for (const restore of [false, true]) {
      test(`no outside read when the ${name} is swapped for a ${how}${restore ? ' then restored' : ''}`, () => {
        const lab = makeTempRoot('axstack-state-outside-');
        for (const path of ['state/axstack/runs/r1/notes.md', 'state/axstack/voa/report.json', 'state/axstack/repos.json']) {
          mkdirSync(`${lab}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true, mode: 0o700 });
          writeFileSync(`${lab}/${path}`, 'OUTSIDE\n', { mode: 0o600 });
        }
        const outside = defaultRun(['find', `${lab}/state`, '-printf', '%D:%i\n']).stdout.split('\n').filter(Boolean);
        const [q, at, src] = [JSON.stringify, `${home}/${target}`, `${lab}/${source}`];
        const swap = `real.renameSync(${q(at)}, ${q(`${at}-moved`)}); real.${how === 'link' ? 'symlinkSync' : 'renameSync'}(${q(src)}, ${q(at)});`;
        const back = `${how === 'link' ? `real.unlinkSync(${q(at)})` : `real.renameSync(${q(at)}, ${q(src)})`}; real.renameSync(${q(`${at}-moved`)}, ${q(at)});`;
        // Fire at the first lstat after listing the target (root, then runs), past any listing check.
        const { code, output } = spyWalk(`(n, path, result, rest, OUT) => {
  const ids = ${JSON.stringify(outside)};
  const st = n === 'openSync' ? real.fstatSync(result) : n === 'readdirSync' ? real.statSync(path) : null;
  if (st && ids.includes(\`\${st.dev}:\${st.ino}\`)) OUT.push(path);
  globalThis.lists ??= 0;
  if (n === 'readdirSync' && ++globalThis.lists === 3 && ${restore}) { ${back} }
  else if (n === 'lstatSync' && globalThis.lists === ${name === 'intermediate' ? 2 : 1} && !globalThis.swapped) { globalThis.swapped = true; ${swap} }
}`);
        expect([0, 2]).toContain(code);
        expect(JSON.parse(output).action).toBeDefined();
        expect(spied()).toEqual([]);
      });
    }
  }
}

test('after HOME opens, every walk path goes through /proc/self/fd with O_NOFOLLOW on each open', () => {
  const { code } = spyWalk(`(n, path, result, rest, OUT) => {
  if (n === 'openSync' && path === ${JSON.stringify(home)}) globalThis.open = true;
  else if (globalThis.open) OUT.push([n, path, n === 'openSync' ? rest[0] : null]);
}`);
  expect(code).toBe(0);
  const seen = spied();
  const { O_NOFOLLOW, O_DIRECTORY, O_NONBLOCK } = constants;
  expect(seen.filter(([n, , flags]) => n === 'openSync' && flags & O_DIRECTORY).length).toBe(6); // 3 chain + 3 walk
  expect(seen.filter(([n, , flags]) => n === 'openSync' && flags & O_NONBLOCK).length).toBe(3);
  for (const [, path, flags] of seen) {
    expect(path).toStartWith('/proc/self/fd/');
    if (flags !== null) expect(flags & O_NOFOLLOW).toBe(O_NOFOLLOW);
  }
});

for (const [change, edit] of [['group writable', 'info.mode |= 0o020'], ['foreign', 'info.uid += 1']]) {
  test(`a state root found ${change} at open, after the path checks, holds`, () => {
    const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, fstatSync(fd, ...rest) {
  const info = real.fstatSync(fd, ...rest);
  if (real.readlinkSync(\`/proc/self/fd/\${fd}\`).endsWith('/.local/state/axstack')) ${edit};
  return info;
} }));`, 'state', 'backup', '--json');
    expect(code).toBe(2);
    expect(JSON.parse(output)).toMatchObject({ files: [], holds: ['.local/state/axstack cannot be opened (EPERM)'] });
  });
}

test('the walk closes every descriptor it opens, whether the chain fails or the walk completes', () => {
  const open = () => readdirSync('/proc/self/fd').length;
  const before = open();
  expect(selectState(home).files.length).toBe(3);
  rmSync(`${home}/${STATE}`, { recursive: true });
  expect(selectState(home).holds).toEqual(['.local/state/axstack cannot be opened (ENOENT)']);
  expect(open()).toBe(before);
});

test('without /proc/self/fd the walk holds with exit 2 and JSON', () => {
  const { code, output } = runFaulted(`mock.module('node:fs', () => ({ ...real, openSync(path, ...rest) {
  if (String(path).startsWith('/proc/self/fd/')) throw fault('ENOENT', path);
  return real.openSync(path, ...rest);
} }));`, 'state', 'backup', '--json');
  expect(code).toBe(2);
  expect(JSON.parse(output)).toMatchObject({ action: 'hold', files: [], holds: ['.local cannot be opened (ENOENT)'] });
});

test('a missing HOME at the walk holds instead of throwing', () => {
  const missing = selectState(`${home}/gone`);
  expect(missing.files).toEqual([]);
  expect(missing.holds).toEqual(['HOME cannot be opened (ENOENT)']);
});

test('a state root that disappears before the walk makes the exported stateBackup hold, not throw', () => {
  const entry = `${tmp}/vanish.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';
import { mock } from 'bun:test';
const real = { ...fs };
mock.module('node:fs', () => ({ ...real, openSync(path, ...rest) {
  // Only the walk sees HOME vanish; the earlier checks still find it.
  if (path === ${JSON.stringify(home)} && new Error().stack.includes('selectState')) {
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  }
  return real.openSync(path, ...rest);
} }));
const { stateBackup } = await import(${JSON.stringify(`${import.meta.dir}/../../src/state-backup.js`)});
try {
  console.log(JSON.stringify(stateBackup({ home: ${JSON.stringify(home)}, hostname: () => 'testhost' })));
} catch (error) {
  console.log(JSON.stringify({ threw: String(error) }));
}
`);
  const result = Bun.spawnSync([process.execPath, entry], { env: { PATH: Bun.env.PATH, HOME: home, TMPDIR: tmp } });
  const plan = JSON.parse(result.stdout.toString());
  expect(plan.threw).toBeUndefined();
  expect(plan.action).toBe('hold');
  expect(plan.files).toEqual([]);
  expect(plan.holds).toContain('HOME cannot be opened (ENOENT)');
});

// Path names are scanned like content. A path with a finding is never printed; a placeholder stands in.
const SECRET_DIR = () => `runs/ghp_${'P'.repeat(36)}`;
const SECRET_NAME = () => `sk-ant-${'Q'.repeat(32)}.md`;
const leaks = text => text.includes('ghp_') || text.includes('sk-ant-');

test('a secret in a path name holds and the path is never printed', () => {
  put(`${STATE}/${SECRET_DIR()}/${SECRET_NAME()}`, 'plain notes\n');
  const result = backup();
  expect(result.action).toBe('hold');
  expect(new Set(result.findings.map(f => f.rule))).toEqual(new Set(['github-token', 'anthropic-key']));
  for (const finding of result.findings) expect(finding.path).toMatch(/^<redacted path \d+>$/);
  expect(leaks(JSON.stringify(result))).toBe(false);
  const json = runCli('state', 'backup', '--json');
  expect(json.code).toBe(2);
  expect(leaks(json.output)).toBe(false);
  const text = runCli('state', 'backup');
  expect(text.code).toBe(2);
  expect(leaks(text.output)).toBe(false);
  expect(text.output).toContain('<redacted path 1>:0 github-token');
});

test('skipped, content and hold paths with a secret name are printed only as placeholders', () => {
  put(`${STATE}/${SECRET_DIR()}/big.json`, 'x'.repeat(2 << 20));
  put(`${STATE}/${SECRET_DIR()}/notes.md`, `key ${TOKEN()}\n`);
  const result = backup();
  expect(result.action).toBe('hold');
  expect(result.skippedLarge.map(f => f.path)).toEqual([expect.stringMatching(/^<redacted path \d+>$/)]);
  expect(result.findings.filter(f => f.line === 1).map(f => f.path))
    .toEqual([expect.stringMatching(/^<redacted path \d+>$/)]);
  expect(leaks(JSON.stringify(result).replace(TOKEN(), ''))).toBe(false);
  const { output } = runFaulted(`mock.module('node:fs', () => ({ ...real, openSync(path, ...rest) {
  if (resolved(path).endsWith('/notes.md') && resolved(path).includes('ghp_')) throw fault('EACCES', 'x');
  return real.openSync(path, ...rest);
} }));`, 'state', 'backup', '--json');
  expect(JSON.parse(output).holds).toContainEqual(expect.stringMatching(/^<redacted path \d+> cannot be read \(EACCES\)$/));
  expect(leaks(output)).toBe(false);
});

test('a secret path that reaches the index holds through the staged path scan', () => {
  const result = backup({ apply: true, run: tamper('update-index', (cmd, opts) => {
    const [first] = opts.input.split('\0');
    const id = first.split(' ')[1].split('\t')[0];
    return defaultRun(cmd, { ...opts, input: `${opts.input}100644 ${id}\t${SECRET_DIR()}/x.md\0` });
  }) });
  expect(result.action).toBe('hold');
  expect(result.findings).toEqual([{ path: expect.stringMatching(/^<staged path \d+>$/), line: 0, rule: 'github-token' }]);
  expect(leaks(JSON.stringify(result))).toBe(false);
  expect(ran('commit-tree') || ran('push')).toBe(false);
});

// A loopback HTTP server in its own process, because backup() blocks in spawnSync. It logs each request's
// path and Authorization header. `redirect` sends /bound.git to /evil.git; everything else answers 401.
function loopback(mode) {
  const lab = makeTempRoot('axstack-state-http-');
  writeFileSync(`${lab}/server.mjs`, `import { appendFileSync, writeFileSync } from 'node:fs';
const server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
  const url = new URL(req.url);
  appendFileSync(${JSON.stringify(`${lab}/requests.log`)}, JSON.stringify({ path: url.pathname, auth: req.headers.get('authorization') }) + '\\n');
  if (${JSON.stringify(mode)} === 'redirect' && url.pathname.startsWith('/bound.git')) {
    return new Response('', { status: 302, headers: { location: url.pathname.replace('/bound.git', '/evil.git') + url.search } });
  }
  return new Response('auth required', { status: 401, headers: { 'www-authenticate': 'Basic realm="t"' } });
} });
writeFileSync(${JSON.stringify(`${lab}/port`)}, String(server.port));
`);
  const child = Bun.spawn([process.execPath, `${lab}/server.mjs`], { stdout: 'ignore', stderr: 'ignore' });
  for (let i = 0; i < 500 && !existsSync(`${lab}/port`); i++) Bun.sleepSync(10);
  const url = `http://127.0.0.1:${readFileSync(`${lab}/port`, 'utf8')}/bound.git`;
  const requests = () => (existsSync(`${lab}/requests.log`) ? readFileSync(`${lab}/requests.log`, 'utf8') : '')
    .split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { lab, url, requests, stop: () => child.kill() };
}

// Runs `action` with process variables replaced, then restores them.
function withEnv(values, action) {
  const saved = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  try {
    Object.assign(process.env, values);
    return action();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test('git never follows an HTTP redirect away from the bound repository', () => {
  const server = loopback('redirect');
  try {
    const result = backup({ apply: true, remoteUrl: () => server.url });
    expect(result.action).toBe('hold');
    expect(server.requests().length).toBeGreaterThan(0);
    expect(server.requests().some(request => request.path.startsWith('/evil.git'))).toBe(false);
  } finally {
    server.stop();
  }
});

test('git ignores .netrc yet still asks the gh credential helper with the real gh config', () => {
  const server = loopback('auth');
  const basic = (user, pass) => `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
  writeFileSync(`${home}/.netrc`, 'machine 127.0.0.1 login netrcuser password netrcpass\n', { mode: 0o600 });
  const bin = `${server.lab}/bin`;
  mkdirSync(bin);
  writeFileSync(`${bin}/gh`, `#!/bin/sh
printf '%s|%s\\n' "$*" "$GH_CONFIG_DIR" >> ${JSON.stringify(`${server.lab}/helper.log`)}
if [ "$1 $2 $3" = "auth git-credential get" ]; then cat >/dev/null; printf 'username=helper\\npassword=helper-token\\n'; fi
`, { mode: 0o700 });
  try {
    const result = withEnv({ HOME: home, PATH: `${bin}:${Bun.env.PATH}` },
      () => backup({ apply: true, remoteUrl: () => server.url }));
    expect(result.action).toBe('hold');
    const auths = server.requests().map(request => request.auth).filter(Boolean);
    expect(auths).not.toContain(basic('netrcuser', 'netrcpass'));
    expect(auths).toContain(basic('helper', 'helper-token'));
    const helper = readFileSync(`${server.lab}/helper.log`, 'utf8');
    expect(helper).toContain(`auth git-credential get|${home}/.config/gh`);
  } finally {
    server.stop();
  }
});

function runCli(...args) {
  const result = Bun.spawnSync([process.execPath, cli, ...args], {
    env: { HOME: home, PATH: Bun.env.PATH, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 10000,
  });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

test('cli prints findings as path:line rule only and exits 2', () => {
  const lines = ['ok', `a ${TOKEN()}`, `k AKIA${'Z'.repeat(16)}`, `password=${'p'.repeat(20)}`];
  put(`${STATE}/runs/r1/leak.log`, `${lines.join('\n')}\n`);
  const { code, output } = runCli('state', 'backup');
  expect(code).toBe(2);
  expect(output).toContain('runs/r1/leak.log:2 github-token');
  expect(output).toContain('runs/r1/leak.log:3 aws-access-key');
  expect(output).toContain('runs/r1/leak.log:4 credential-field');
  for (const line of lines.slice(1)) expect(output).not.toContain(line.slice(2));
  expect(output).not.toContain(home);
});

test('cli help documents flags and effects, and bad arguments exit 1', () => {
  const help = runCli('state', 'backup', '--help');
  expect(help.code).toBe(0);
  for (const word of ['--apply', '--json', 'gh api repos/<fullName>', 'repos.json', 'axstack bind', 'host/<hostname>', 'push',
    'UTF-8', 'NUL', 'GIT_CONFIG_GLOBAL']) {
    expect(help.output).toContain(word);
  }
  expect(runCli('state', '--help').code).toBe(0);
  const short = runCli('state', 'backup', '-h');
  expect(short.code).toBe(0);
  expect(short.output).toBe(help.output);
  for (const name of ['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'GH_TOKEN', 'GITHUB_TOKEN']) {
    expect(help.output.replace(/\s+/g, ' ')).toContain(name);
  }
  // The allowlist names no caller config directory; the gh config directory is pinned from the real HOME.
  const flat = help.output.replace(/\s+/g, ' ');
  expect(flat).toContain('(PATH, HOME, TMPDIR, USER, XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, GH_TOKEN and GITHUB_TOKEN)');
  expect(flat).toContain("A caller's gh config directory");
  expect(flat).toContain('GH_CONFIG_DIR=~/.config/gh from the real HOME');
  for (const name of ['XDG config', 'XDG_CONFIG_HOME']) expect(flat).not.toContain(name);
  expect(runCli('state', 'backup', '--force').code).toBe(1);
  expect(runCli('state', 'restore').code).toBe(1);
  expect(runCli('state', 'backup', '--apply', '--apply').code).toBe(1);
  expect(runCli('--help').output).toContain('axstack state backup');
  expect(runCli('--help').output).toContain('axstack context install|doctor|uninstall|restore  ');
});

test('cli --json preview prints the plan', () => {
  const { code, output } = runCli('state', 'backup', '--json');
  const plan = JSON.parse(output);
  expect(code).toBe(plan.action === 'hold' ? 2 : 0);
  expect(plan.files.length).toBe(3);
});
