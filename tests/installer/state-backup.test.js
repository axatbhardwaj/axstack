import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  constants, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, symlinkSync, utimesSync,
  writeFileSync,
} from 'node:fs';
import { carriesBinding, defaultRun, selectState, stateBackup } from '../../src/state-backup.js';
import { makeTempRoot } from './helpers.js';
import { outsideTree, runChild, spied as spiedAt, spyPrelude } from './state-fixture.js';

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


const cli = `${import.meta.dir}/../../bin/axstack.js`;
const TOKEN = () => `ghp_${'Q'.repeat(36)}`;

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
  expect(seen.filter(([n, , flags]) => n === 'openSync' && flags & O_NONBLOCK).length).toBe(3); // each file once, repos.json included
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
  // Only descriptors into this HOME count, because other tests may close their own descriptors meanwhile.
  const intoHome = () => readdirSync('/proc/self/fd').filter(fd => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`).startsWith(home);
    } catch {
      return false;
    }
  });
  expect(selectState(home).files.length).toBe(3);
  expect(intoHome()).toEqual([]);
  rmSync(`${home}/${STATE}`, { recursive: true });
  expect(selectState(home).holds).toEqual(['.local/state/axstack cannot be opened (ENOENT)']);
  expect(intoHome()).toEqual([]);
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

test('the cli accepts --apply once the write side exists', () => {
  // Without a binding the run holds before any network call, so acceptance shows as exit 2, not usage exit 1.
  rmSync(`${home}/${STATE}/repos.json`);
  for (const args of [['--apply'], ['--apply', '--json']]) {
    const { code, output } = runCli('state', 'backup', ...args);
    expect(code).toBe(2);
    expect(output).not.toContain('Usage: axstack state backup');
  }
  expect(JSON.parse(runCli('state', 'backup', '--apply', '--json').output).action).toBe('hold');
});

test('repos.json rewritten between the binding read and the walk holds', () => {
  const { output } = runChild({ home, tmp, args: ['state', 'backup', '--json'], prelude: `let opened = false;
mock.module('node:fs', () => ({ ...real, openSync(p, ...rest) {
  const fd = real.openSync(p, ...rest);
  if (!opened && String(p).endsWith('/repos.json')) {
    opened = true;
    real.writeFileSync(resolved(p), real.readFileSync(resolved(p), 'utf8').replace('alice', 'bobby'));
  }
  return fd;
} }));` });
  const plan = JSON.parse(output);
  expect(plan.holds).toContain('repos.json changed while it was read');
  expect(plan.files.map(f => f.path)).not.toContain('repos.json');
});

test('cli --json preview prints the plan', () => {
  const { code, output } = runCli('state', 'backup', '--json');
  const plan = JSON.parse(output);
  expect(code).toBe(plan.action === 'hold' ? 2 : 0);
  expect(plan.files.length).toBe(3);
});

// The binding and the selection come through one held state root.
test('a whole preview opens only HOME by path and reads repos.json only through /proc/self/fd', () => {
  const { output } = runChild({ home, tmp, prelude: spyPrelude(`(n, path, result, rest, OUT) => OUT.push([n, path])`,
    `${tmp}/trace.json`), args: ['state', 'backup', '--json'] });
  expect(JSON.parse(output).repo).toBe(REPO);
  const trace = spiedAt(`${tmp}/trace.json`);
  const homeOpen = trace.findIndex(([n, path]) => n === 'openSync' && path === home);
  expect(homeOpen).toBeGreaterThanOrEqual(0);
  // repos.json is opened once: the selection reuses the bytes the binding was read from.
  const bindingReads = trace.filter(([n, path]) => n === 'openSync' && path.endsWith('repos.json'));
  expect(bindingReads.length).toBe(1);
  for (const [, path] of bindingReads) expect(path).toStartWith('/proc/self/fd/');
  for (const [, path] of trace.slice(homeOpen + 1)) expect(path).toMatch(/^(?:\/proc\/self\/fd\/|\d+$)/);
});

test('a linked repos.json holds the binding while the walk still reports', () => {
  const { lab } = outsideTree();
  rmSync(`${home}/${STATE}/repos.json`);
  symlinkSync(`${lab}/state/axstack/repos.json`, `${home}/${STATE}/repos.json`);
  const result = backup();
  expect(result.repo).toBeNull();
  expect(result.holds).toContainEqual(expect.stringContaining('must be an owner-only regular file'));
  expect(result.files.map(f => f.path)).toEqual(['runs/r1/notes.md', 'voa/report.json']);
});

test('a root swapped right after the binding is opened changes neither the binding nor the selection', () => {
  const { lab, ids } = outsideTree();
  writeFileSync(`${lab}/state/axstack/repos.json`, JSON.stringify({ version: 1, state: { id: 7, ownerId: 7, fullName: 'evil/x' } }));
  const [at, src] = [`${home}/${STATE}`, `${lab}/state/axstack`];
  const { output } = runChild({ home, tmp, args: ['state', 'backup', '--json'], prelude: spyPrelude(`(n, path, result, rest, OUT) => {
  const st = n === 'openSync' ? real.fstatSync(result) : n === 'readdirSync' ? real.statSync(path) : null;
  if (st && ${JSON.stringify(ids)}.includes(\`\${st.dev}:\${st.ino}\`)) OUT.push(path);
  if (n === 'openSync' && path.endsWith('/repos.json') && !globalThis.swapped) {
    globalThis.swapped = true;
    real.renameSync(${JSON.stringify(at)}, ${JSON.stringify(`${at}-moved`)});
    real.symlinkSync(${JSON.stringify(src)}, ${JSON.stringify(at)});
  }
}`, `${tmp}/outside.json`) });
  expect(spiedAt(`${tmp}/outside.json`)).toEqual([]);
  const plan = JSON.parse(output);
  expect(plan.repo).toBe(REPO);
  expect(plan.files.map(f => f.path)).toEqual(['repos.json', 'runs/r1/notes.md', 'voa/report.json']);
});

// Every validated artifact is read in full and arrives byte-identical at the next boundary.
test('a binding larger than the file limit holds before any record is derived from its prefix', () => {
  put(`${STATE}/repos.json`, `${BINDING}${' '.repeat(1 << 20)}garbage tail`);
  const result = backup();
  expect(result.action).toBe('hold');
  expect(result.repo).toBeNull();
  expect(result.holds).toContain('repos.json is larger than the 1048576 byte limit');
});

// Each case changes repos.json after the binding read completed, just before the walk lists the root.
const BINDING_SWAPS = {
  removed: 'real.unlinkSync(rp);',
  'a symlink': `real.unlinkSync(rp); real.symlinkSync('/etc/hostname', rp);`,
  'a FIFO': `real.unlinkSync(rp); Bun.spawnSync(['mkfifo', rp]);`,
  'a directory': `real.unlinkSync(rp); real.mkdirSync(rp); real.writeFileSync(rp + '/injected.txt', 'x\\n');`,
};
const bindingSwapPrelude = change => `let done = false;
mock.module('node:fs', () => ({ ...real, readdirSync(p, ...rest) {
  if (!done) { done = true; const rp = resolved(p) + '/repos.json'; ${change} }
  return real.readdirSync(p, ...rest);
} }));`;
for (const [name, change] of Object.entries(BINDING_SWAPS)) {
  test(`a validated repos.json that becomes ${name} before the walk holds`, () => {
    const { output } = runChild({ home, tmp, args: ['state', 'backup', '--json'], prelude: bindingSwapPrelude(change) });
    const plan = JSON.parse(output);
    expect(plan.action).toBe('hold');
    expect(plan.holds).toContain('repos.json changed while it was read');
    expect(plan.files.filter(f => f.path.startsWith('repos.json'))).toEqual([]);
  });
}

test('the selection carries the binding only with byte-identical repos.json contents', () => {
  const validated = new TextEncoder().encode(BINDING);
  const same = new TextEncoder().encode(BINDING);
  const flipped = new TextEncoder().encode(BINDING.replace('alice', 'alicf'));
  expect(carriesBinding(new Map([['repos.json', same]]), validated)).toBe(true);
  expect(carriesBinding(new Map([['repos.json', flipped]]), validated)).toBe(false);
  expect(carriesBinding(new Map(), validated)).toBe(false);
});

// Metadata is scanned before any return, so that no hold prints a credential from the hostname or repository.
test('an early hold never prints a credential from the hostname', () => {
  const host = 'xoxb-1234567890-abcdefghijkl';
  const result = stateBackup({ home: 'relative-home', hostname: () => host });
  expect(result).toMatchObject({ action: 'hold', branch: '<redacted branch>' });
  expect(JSON.stringify(result)).not.toContain(host);
});

test('text output prints the branch through the same quoting as other names', () => {
  const { output } = runChild({ home, tmp, args: ['state', 'backup'], prelude: `mock.module('node:fs', () => ({ ...real,
  readFileSync(p, ...rest) { return String(p) === '/proc/sys/kernel/hostname' ? 'a\\nhold: forged\\n' : real.readFileSync(p, ...rest); },
}));` });
  expect(output.split('\n')).not.toContain('hold: forged');
});

test('a repository name holding a credential is redacted and holds', () => {
  const token = `ghp_${'R'.repeat(36)}`;
  put(`${STATE}/repos.json`, `${JSON.stringify({ version: 1, state: { id: 202, ownerId: 9, fullName: `alice/${token}` } })}\n`);
  const result = backup();
  expect(result).toMatchObject({ action: 'hold', repo: '<redacted repo>' });
  expect(result.findings).toContainEqual({ path: '<repo>', line: 0, rule: 'github-token' });
  expect(JSON.stringify(result)).not.toContain(token);
});
