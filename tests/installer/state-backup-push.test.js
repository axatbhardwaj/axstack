import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { spawnEnv } from '../../src/repo-binding.js';
import { defaultRun, stateBackup } from '../../src/state-backup.js';
import { makeTempRoot } from './helpers.js';
import { runChild } from './state-fixture.js';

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

// Flags for the fixture's own commits, which stand in for another writer. Automatic maintenance stays off,
// because a detached `git maintenance` run creates and removes files while a test snapshots the tree.
const FIXTURE_COMMIT = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false',
  '-c', 'maintenance.auto=false', '-c', 'gc.auto=0'];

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

test('fixture commits start no background git maintenance that could change a snapshot', () => {
  const repo = makeTempRoot('axstack-state-maintenance-');
  git('init', '-q', repo);
  writeFileSync(`${repo}/a.md`, 'a\n');
  git('-C', repo, 'add', '-A');
  const trace = `${makeTempRoot('axstack-state-trace-')}/trace`;
  expect(defaultRun(['git', '-C', repo, ...FIXTURE_COMMIT, 'commit', '-qm', 'one'], { env: { GIT_TRACE: trace } }).code).toBe(0);
  expect(readFileSync(trace, 'utf8')).not.toMatch(/maintenance run|gc --auto/);
});

test('a hostile process environment cannot redirect, hook, trace or touch another repository', () => {
  const decoy = newBare('axstack-state-decoy-');
  const lab = makeTempRoot('axstack-state-hostile-');
  const outside = `${lab}/outside`;
  git('init', '-q', outside);
  writeFileSync(`${outside}/kept.md`, 'kept\n');
  git('-C', outside, 'add', '-A');
  git('-C', outside, ...FIXTURE_COMMIT, 'commit', '-qm', 'base');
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
  git('-C', other, ...FIXTURE_COMMIT, 'commit', '-qm', 'race');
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

const SECRET_DIR = () => `runs/ghp_${'P'.repeat(36)}`;
const leaks = text => text.includes('ghp_') || text.includes('sk-ant-');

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

// Every outbound string passes one scan gate before any git call.
const SLACK_HOST = 'xoxb-1234567890-abcdefghijkl';

test('a secret in the hostname holds before any command and is never printed', () => {
  for (const apply of [false, true]) {
    const result = backup({ apply, hostname: () => SLACK_HOST });
    expect(result.action).toBe('hold');
    expect(result.branch).toBe('<redacted branch>');
    expect(result.findings).toContainEqual({ path: '<hostname>', line: 0, rule: 'slack-token' });
    expect(JSON.stringify(result)).not.toContain(SLACK_HOST);
  }
  expect(calls).toEqual([]);
  expect(refs(bare)).toBe('');
});

test('every string in the pushed commit passes the outbound gate before the first git call', () => {
  const scan = `${import.meta.dir}/../../src/secret-scan.js`;
  const out = `${tmp}/gate.json`;
  // The gate opens with <hostname>, which the selection never scans, so every later scan is the gate's. A
  // marker records the first git spawn, so that each string must be gated before it.
  const { code } = runChild({ home, tmp, body: `import { writeFileSync } from 'node:fs';
const realScan = (await import(${JSON.stringify(scan)})).scanText;
const seen = [];
let gate = false;
mock.module(${JSON.stringify(scan)}, () => ({ scanText(path, text) {
  gate ||= path === '<hostname>';
  if (gate) seen.push([path, text]);
  return realScan(path, text);
} }));
const { stateBackup, defaultRun } = await import(${JSON.stringify(`${import.meta.dir}/../../src/state-backup.js`)});
const result = stateBackup({ home: ${JSON.stringify(home)}, apply: true, hostname: () => 'testhost', tmpdir: ${JSON.stringify(tmp)},
  remoteUrl: () => ${JSON.stringify(`file://${bare}`)}, now: () => new Date('2026-12-18T00:00:00Z'),
  run: (cmd, opts) => {
    if (cmd[0] === 'git' && !seen.includes('git')) seen.push('git');
    return cmd[0] === 'gh' ? { code: 0, stdout: ${JSON.stringify(JSON.stringify(META))}, stderr: '' } : defaultRun(cmd, opts);
  } });
writeFileSync(${JSON.stringify(out)}, JSON.stringify({ action: result.action, seen }));` });
  expect(code).toBe(0);
  const { action, seen } = JSON.parse(readFileSync(out, 'utf8'));
  expect(action).toBe('applied');
  const before = seen.slice(0, seen.indexOf('git'));
  const [name, email, committer, committerEmail, subject] = git('--git-dir', bare, 'log', '-1',
    '--format=%an%n%ae%n%cn%n%ce%n%s', 'host/testhost').split('\n');
  expect([committer, committerEmail]).toEqual([name, email]);
  for (const pair of [['<hostname>', 'testhost'], ['<branch>', refs(bare)], ['<author name>', name], ['<author email>', email],
    ['<commit subject>', subject]]) expect(before).toContainEqual(pair);
  // The author and committer dates in the commit are the date the gate scanned before git started.
  const gated = before.filter(entry => entry[0] === '<commit date>').map(([, text]) => Date.parse(text));
  expect(gated.length).toBe(1);
  const dates = git('--git-dir', bare, 'log', '-1', '--format=%aI%n%cI', 'host/testhost').split('\n').map(Date.parse);
  expect(dates).toEqual([gated[0], gated[0]]);
  remoteFiles().forEach((path, i) => {
    expect(before).toContainEqual([`<path ${i + 1}>`, path]);
    expect(before).toContainEqual([path, `${git('--git-dir', bare, 'cat-file', 'blob', `host/testhost:${path}`)}\n`]);
  });
});

// Under --apply, an unvalidated binding or an early hold makes no gh or git call at all.
test('an oversized binding or a credential in the hostname holds under --apply with no gh or git call', () => {
  writeFileSync(`${home}/${STATE}/repos.json`, `${BINDING}${' '.repeat(1 << 20)}garbage tail`);
  expect(backup({ apply: true }).action).toBe('hold');
  expect(stateBackup({ home: 'relative-home', apply: true, hostname: () => SLACK_HOST, run: cmd => calls.push(cmd) }).branch)
    .toBe('<redacted branch>');
  expect(calls).toEqual([]);
});

for (const [name, change] of Object.entries({
  removed: 'real.unlinkSync(rp);', 'a symlink': `real.unlinkSync(rp); real.symlinkSync('/etc/hostname', rp);`,
  'a FIFO': `real.unlinkSync(rp); Bun.spawnSync(['mkfifo', rp]);`,
  'a directory': `real.unlinkSync(rp); real.mkdirSync(rp); real.writeFileSync(rp + '/injected.txt', 'x\\n');`,
})) {
  test(`a validated repos.json that becomes ${name} before the walk holds under --apply with no gh or git call`, () => {
    const { output } = runChild({ home, tmp, prelude: `let done = false;
mock.module('node:fs', () => ({ ...real, readdirSync(p, ...rest) {
  if (!done) { done = true; const rp = resolved(p) + '/repos.json'; ${change} }
  return real.readdirSync(p, ...rest);
} }));`, body: `const { stateBackup } = await import(${JSON.stringify(`${import.meta.dir}/../../src/state-backup.js`)});
const calls = [];
const result = stateBackup({ home: ${JSON.stringify(home)}, apply: true, hostname: () => 'testhost', run: cmd => { calls.push(cmd); return { code: 1 }; } });
console.log(JSON.stringify({ action: result.action, calls }));` });
    expect(JSON.parse(output)).toEqual({ action: 'hold', calls: [] });
  });
}

test('a tree that drops a staged file before commit holds before commit-tree and push', () => {
  const result = backup({ apply: true, run: (cmd, opts) => {
    calls.push(cmd);
    if (cmd[0] === 'gh') return gh(cmd);
    if (cmd.includes('write-tree')) defaultRun([...cmd.slice(0, cmd.indexOf('write-tree')), 'update-index', '--force-remove', 'repos.json'], opts);
    return defaultRun(cmd, opts);
  } });
  expect(result.action).toBe('hold');
  expect(ran('commit-tree') || ran('push')).toBe(false);
  expect(refs(bare)).toBe('');
});
