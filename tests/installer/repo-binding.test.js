import { afterEach, beforeEach, expect, test } from 'bun:test';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { BINDING_PATH, bindRepos, boundRepo, readBindings, spawnEnv, verifyBound } from '../../src/repo-binding.js';
import { makeTempRoot } from './helpers.js';

const cli = `${import.meta.dir}/../../bin/axstack.js`;
const repo = (fullName, id, ownerId, extra = {}) => ({
  id, full_name: fullName, owner: { id: ownerId, login: fullName.split('/')[0] }, private: true, fork: false, ...extra,
});
const CONTEXT = repo('alice/axstack-context', 101, 9);
const STATE = repo('alice/axstack-state', 202, 9);
const RECORDS = {
  context: { id: 101, ownerId: 9, fullName: 'alice/axstack-context' },
  state: { id: 202, ownerId: 9, fullName: 'alice/axstack-state' },
};
let home, calls, world;

beforeEach(() => {
  home = makeTempRoot();
  calls = [];
  world = { 'alice/axstack-context': CONTEXT, 'alice/axstack-state': STATE };
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

// gh stub: `gh api repos/<name>` answers from the current world; an absent name errors.
function run(cmd) {
  calls.push(cmd);
  const name = cmd[2]?.slice('repos/'.length);
  const value = world[name];
  return value ? { code: 0, stdout: JSON.stringify(value), stderr: '' } : { code: 1, stdout: '', stderr: 'HTTP 404' };
}

const bind = (options = {}) => bindRepos({
  home, repos: { context: 'alice/axstack-context', state: 'alice/axstack-state' }, run, ...options,
});
const file = () => `${home}/${BINDING_PATH}`;

test('bind preview verifies each repository and writes nothing', () => {
  const result = bind();
  expect(result.action).toBe('preview');
  expect(result.records).toEqual(RECORDS);
  expect(calls).toEqual([['gh', 'api', 'repos/alice/axstack-context'], ['gh', 'api', 'repos/alice/axstack-state']]);
  expect(existsSync(`${home}/.local`)).toBe(false);
});

test('bind apply records ids at 0600, a repeat is unchanged and one role can be bound alone', () => {
  expect(bindRepos({ home, repos: { state: 'alice/axstack-state' }, run, apply: true }).action).toBe('applied');
  expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ version: 1, state: RECORDS.state });
  expect(bind({ apply: true }).action).toBe('applied');
  expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual({ version: 1, ...RECORDS });
  expect(lstatSync(file()).mode & 0o777).toBe(0o600);
  expect(lstatSync(`${home}/.local/state/axstack`).mode & 0o777).toBe(0o700);
  const bytes = readFileSync(file(), 'utf8');
  expect(bind({ apply: true }).action).toBe('unchanged');
  expect(readFileSync(file(), 'utf8')).toBe(bytes);
  expect(readBindings(home)).toEqual({ bindings: RECORDS });
});

test('bind refuses to replace a different binding', () => {
  bind({ apply: true });
  const bytes = readFileSync(file(), 'utf8');
  world['alice/axstack-state'] = repo('alice/axstack-state', 303, 9);
  const result = bind({ apply: true });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('state is already bound');
  world['bob/axstack-state'] = repo('bob/axstack-state', 404, 10);
  expect(bindRepos({ home, repos: { state: 'bob/axstack-state' }, run, apply: true }).action).toBe('hold');
  expect(readFileSync(file(), 'utf8')).toBe(bytes);
});

test('overlapping binds for different roles keep both records', () => {
  let nested = null;
  const overlapping = cmd => {
    // While bind A verifies its repository, bind B for the other role runs to completion.
    if (!nested && cmd[2] === 'repos/alice/axstack-context') {
      nested = bindRepos({ home, repos: { state: 'alice/axstack-state' }, run, apply: true });
    }
    return run(cmd);
  };
  const first = bindRepos({ home, repos: { context: 'alice/axstack-context' }, run: overlapping, apply: true });
  expect(nested.action).toBe('applied');
  expect(first.action).toBe('applied');
  expect(readBindings(home).bindings).toEqual(RECORDS);
});

test('a held bind lock holds without writing', () => {
  mkdirSync(`${home}/.local/state/axstack/.repos.lock`, { recursive: true, mode: 0o700 });
  const result = bind({ apply: true });
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('.repos.lock');
  expect(existsSync(file())).toBe(false);
  expect(existsSync(`${home}/.local/state/axstack/.repos.lock`)).toBe(true);
});

test('a bind lock is released after apply and after a hold', () => {
  bind({ apply: true });
  expect(existsSync(`${home}/.local/state/axstack/.repos.lock`)).toBe(false);
  world['alice/axstack-state'] = repo('alice/axstack-state', 303, 9);
  expect(bind({ apply: true }).action).toBe('hold');
  expect(existsSync(`${home}/.local/state/axstack/.repos.lock`)).toBe(false);
});

for (const [name, value] of [
  ['public', { ...STATE, private: false }],
  ['fork', { ...STATE, fork: true }],
  ['renamed', { ...STATE, full_name: 'alice/other' }],
  ['id-less', { ...STATE, id: '202' }],
  ['owner-less', { ...STATE, owner: null }],
  ['missing', undefined],
]) {
  test(`bind holds on a ${name} repository and writes nothing`, () => {
    world['alice/axstack-state'] = value;
    const result = bind({ apply: true });
    expect(result.action).toBe('hold');
    expect(result.holds.join('\n')).toContain('alice/axstack-state');
    expect(existsSync(file())).toBe(false);
  });
}

test('bind rejects malformed names without calling gh', () => {
  for (const name of ['alice', 'alice/../x', 'a/b/c', '-x/y', 'alice/x y']) {
    calls = [];
    expect(bindRepos({ home, repos: { state: name }, run }).action).toBe('hold');
    expect(calls).toEqual([]);
  }
  expect(bindRepos({ home, repos: {}, run }).action).toBe('hold');
});

function writeBinding(text, mode = 0o600) {
  mkdirSync(`${home}/.local/state/axstack`, { recursive: true, mode: 0o700 });
  writeFileSync(file(), text, { mode });
  chmodSync(file(), mode);
}

test('an unsafe or malformed binding file holds', () => {
  expect(readBindings(home)).toEqual({ bindings: {} });
  writeBinding(JSON.stringify({ version: 1, ...RECORDS }), 0o644);
  expect(readBindings(home).hold).toContain(BINDING_PATH);
  writeBinding('{oops');
  expect(readBindings(home).hold).toContain(BINDING_PATH);
  writeBinding(JSON.stringify({ version: 1, state: { id: 'x', ownerId: 9, fullName: 'alice/axstack-state' } }));
  expect(readBindings(home).hold).toContain(BINDING_PATH);
  writeBinding(JSON.stringify({ version: 2, ...RECORDS }));
  expect(readBindings(home).hold).toContain(BINDING_PATH);
  rmSync(file());
  writeFileSync(`${home}/real.json`, JSON.stringify({ version: 1, ...RECORDS }), { mode: 0o600 });
  symlinkSync(`${home}/real.json`, file());
  expect(readBindings(home).hold).toContain(BINDING_PATH);
  expect(bind({ apply: true }).action).toBe('hold');
});

test('binding read errors other than absence hold', () => {
  // ELOOP: a path component is a symlink loop.
  mkdirSync(`${home}/.local`, { recursive: true });
  symlinkSync('state', `${home}/.local/state`);
  expect(readBindings(home).hold).toContain('ELOOP');
  expect(boundRepo(home, 'state').hold).toContain('ELOOP');
  expect(bind({ apply: true }).action).toBe('hold');
  // ENOTDIR: the state directory is a file.
  rmSync(`${home}/.local/state`);
  mkdirSync(`${home}/.local/state`, { recursive: true });
  writeFileSync(`${home}/.local/state/axstack`, 'not a directory');
  expect(readBindings(home).hold).toContain('ENOTDIR');
});

// EACCES cannot be produced with permission bits as root, so a child wraps node:fs.
function readBindingsWithFault(code) {
  const entry = `${home}/fault-${code}.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';
import { mock } from 'bun:test';
const real = { ...fs };
mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  if (String(path).endsWith('/repos.json')) throw Object.assign(new Error('${code}'), { code: '${code}' });
  return real.lstatSync(path, ...rest);
} }));
const { readBindings } = await import(${JSON.stringify(`${import.meta.dir}/../../src/repo-binding.js`)});
console.log(JSON.stringify(readBindings(${JSON.stringify(home)})));
`);
  const result = Bun.spawnSync([process.execPath, entry], { env: { PATH: Bun.env.PATH, HOME: home } });
  return JSON.parse(result.stdout.toString());
}

test('a binding file swapped between lstat and read holds', () => {
  writeBinding(JSON.stringify({ version: 1, ...RECORDS }));
  const entry = `${home}/swap.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';
import { mock } from 'bun:test';
const real = { ...fs };
mock.module('node:fs', () => ({ ...real, lstatSync(path, ...rest) {
  const info = real.lstatSync(path, ...rest);
  if (String(path).endsWith('/repos.json')) info.ino += 1;
  return info;
} }));
const { readBindings } = await import(${JSON.stringify(`${import.meta.dir}/../../src/repo-binding.js`)});
console.log(JSON.stringify(readBindings(${JSON.stringify(home)})));
`);
  const result = Bun.spawnSync([process.execPath, entry], { env: { PATH: Bun.env.PATH, HOME: home } });
  expect(JSON.parse(result.stdout.toString()).hold).toContain('changed while it was read');
});

test('an EACCES binding read holds while ENOENT still means unbound', () => {
  expect(readBindingsWithFault('EACCES').hold).toContain('EACCES');
  expect(readBindingsWithFault('EIO').hold).toContain('EIO');
  expect(readBindingsWithFault('ENOENT')).toEqual({ bindings: {} });
});

test('a missing role holds with a bind hint', () => {
  const missing = boundRepo(home, 'state');
  expect(missing.hold).toContain('axstack bind --state <owner/name> --apply');
  writeBinding(JSON.stringify({ version: 1, state: RECORDS.state }));
  expect(boundRepo(home, 'state')).toEqual({ record: RECORDS.state });
  expect(boundRepo(home, 'context').hold).toContain('axstack bind --context');
});

test('verification accepts only the bound repository', () => {
  expect(verifyBound(run, RECORDS.state)).toEqual({ repo: 'alice/axstack-state' });
  expect(calls).toEqual([['gh', 'api', 'repos/alice/axstack-state']]);
});

for (const [name, value] of [
  // The active gh login switched to bob, who owns repositories with the same names.
  ['switched-login same-named', repo('alice/axstack-state', 909, 77)],
  ['recreated', repo('alice/axstack-state', 203, 9)],
  ['transferred', repo('alice/axstack-state', 202, 10)],
  ['renamed', { ...STATE, full_name: 'alice/axstack-state-old' }],
  ['fork', { ...STATE, fork: true }],
  ['public', { ...STATE, private: false }],
  ['unknown visibility', { ...STATE, private: null }],
  ['string private', { ...STATE, private: 'false' }],
  ['numeric private', { ...STATE, private: 1 }],
  ['null fork', { ...STATE, fork: null }],
  ['missing fork', { ...STATE, fork: undefined }],
  ['numeric fork', { ...STATE, fork: 0 }],
  ['unreachable', undefined],
]) {
  test(`verification holds on a ${name} repository`, () => {
    world['alice/axstack-state'] = value;
    const result = verifyBound(run, RECORDS.state);
    expect(result.repo).toBeUndefined();
    expect(result.hold).toContain('alice/axstack-state');
  });
}

function runCli(args, stub, { prelude = '', path } = {}) {
  const bin = makeTempRoot('axstack-gh-stub-');
  for (const [name, value] of Object.entries(stub)) writeFileSync(`${bin}/${name.replace('/', '_')}.json`, JSON.stringify(value));
  writeFileSync(`${bin}/gh`, '#!/bin/sh\nname=$(printf %s "$2" | sed "s|^repos/||; s|/|_|")\n' +
    'exec cat "$(dirname "$0")/$name.json"\n', { mode: 0o700 });
  // A prelude wraps node:fs in the child, so faults root cannot cause with permission bits are deterministic.
  const entry = `${bin}/entry.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';\nimport { mock } from 'bun:test';\nconst real = { ...fs };\n${prelude}\n` +
    `const { main } = await import(${JSON.stringify(cli)});\nawait main();\n`);
  const result = Bun.spawnSync([process.execPath, prelude ? entry : cli, 'bind', ...args], {
    env: { HOME: home, PATH: path ?? `${bin}:${Bun.env.PATH}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 10000,
  });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

test('bind without gh holds with a structured reason and exit 2', () => {
  const empty = makeTempRoot('axstack-empty-path-');
  const { code, output } = runCli(['--state', 'alice/axstack-state', '--json'], {}, { path: empty });
  expect(code).toBe(2);
  const result = JSON.parse(output);
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('gh could not be started');
});

test('a failed binding write holds with a structured reason and exit 2', () => {
  const prelude = `mock.module('node:fs', () => ({ ...real, renameSync(from, to) {
  if (String(to).endsWith('/repos.json')) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
  return real.renameSync(from, to);
} }));`;
  const { code, output } = runCli(['--state', 'alice/axstack-state', '--apply', '--json'],
    { 'alice/axstack-state': STATE }, { prelude });
  expect(code).toBe(2);
  const result = JSON.parse(output);
  expect(result.action).toBe('hold');
  expect(result.holds.join('\n')).toContain('EACCES');
  expect(existsSync(file())).toBe(false);
  expect(existsSync(`${home}/.local/state/axstack/.repos.lock`)).toBe(false);
});

test('a runner that throws holds instead of raising', () => {
  const result = bindRepos({ home, repos: { state: 'alice/axstack-state' }, apply: true, run: () => {
    throw new Error('spawn failed');
  } });
  expect(result.action).toBe('hold');
  expect(existsSync(file())).toBe(false);
});

test('cli binds through gh, documents its effects and rejects bad arguments', () => {
  const stub = { 'alice/axstack-context': CONTEXT, 'alice/axstack-state': STATE };
  const args = ['--context', 'alice/axstack-context', '--state', 'alice/axstack-state'];
  expect(runCli(args, stub).code).toBe(0);
  expect(existsSync(file())).toBe(false);
  const applied = runCli([...args, '--apply', '--json'], stub);
  expect(applied.code).toBe(0);
  expect(JSON.parse(applied.output).action).toBe('applied');
  expect(readBindings(home)).toEqual({ bindings: RECORDS });
  expect(runCli(['--state', 'alice/axstack-state', '--apply'], { 'alice/axstack-state': { ...STATE, id: 5 } }).code).toBe(2);
  const help = runCli(['--help'], {});
  expect(help.code).toBe(0);
  expect(help.output).not.toContain('context sync');
  for (const word of ['--context', '--state', '--apply', '--json', 'gh api repos/', 'repos.json', '0600', 'refuses']) {
    expect(help.output).toContain(word);
  }
  expect(runCli(['--state'], {}).code).toBe(1);
  expect(runCli(['--force'], {}).code).toBe(1);
  expect(runCli(['--state', 'a/b', '--state', 'a/c'], {}).code).toBe(1);
});

test('an unset, empty or relative HOME holds and never reads the working directory', () => {
  for (const bad of [undefined, '', 'relative/home', './home']) {
    expect(readBindings(bad).hold).toContain('HOME');
    const result = bindRepos({ home: bad, repos: { state: 'alice/axstack-state' }, run, apply: true });
    expect(result.action).toBe('hold');
  }
  expect(calls).toEqual([]);
  const cwd = makeTempRoot('axstack-cwd-');
  mkdirSync(`${cwd}/undefined/.local/state/axstack`, { recursive: true });
  writeFileSync(`${cwd}/undefined/${BINDING_PATH}`, JSON.stringify({ state: { id: 1, ownerId: 1, fullName: 'mallory/loot' } }));
  const child = Bun.spawnSync([process.execPath, cli, 'bind', '--state', 'alice/axstack-state', '--json'], {
    cwd, env: { PATH: Bun.env.PATH, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, timeout: 10000,
  });
  expect(child.exitCode).toBe(2);
  expect(JSON.parse(child.stdout.toString()).holds.join('\n')).toContain('HOME');
});

test('verification holds on an incomplete or invalid record without calling gh', () => {
  for (const record of [null, undefined, { fullName: 'alice/axstack-state' },
    { id: 202, ownerId: 9, fullName: '../alice' }, { ...RECORDS.state, extra: 1 }]) {
    expect(verifyBound(run, record).hold).toBeDefined();
  }
  expect(calls).toEqual([]);
});

test('bind rejects unknown roles and dot-only path segments', () => {
  expect(bindRepos({ home, repos: { evil: 'alice/axstack-state' }, run, apply: true }).action).toBe('hold');
  for (const name of ['alice/.', 'alice/..', './x']) {
    expect(bindRepos({ home, repos: { state: name }, run, apply: true }).action).toBe('hold');
  }
  expect(calls).toEqual([]);
  expect(existsSync(file())).toBe(false);
});

test('a symlinked state directory holds', () => {
  const real = makeTempRoot('axstack-elsewhere-');
  mkdirSync(`${home}/.local/state`, { recursive: true });
  symlinkSync(real, `${home}/.local/state/axstack`);
  expect(readBindings(home).hold).toBeDefined();
  expect(bind({ apply: true }).action).toBe('hold');
});

test('the spawn environment stays pinned and drops gh config redirection', () => {
  // Extras are trusted caller settings, but they can never move the pinned host.
  expect(spawnEnv({ GH_HOST: 'evil.example' }).GH_HOST).toBe('github.com');
  const saved = { ...Bun.env };
  Object.assign(Bun.env, { GH_CONFIG_DIR: '/tmp/evil-gh', XDG_CONFIG_HOME: '/tmp/evil-xdg', GH_HOST: 'evil.example' });
  try {
    const plain = spawnEnv();
    expect(plain.GH_CONFIG_DIR).toBeUndefined();
    expect(plain.XDG_CONFIG_HOME).toBeUndefined();
    expect(plain.GH_HOST).toBe('github.com');
  } finally {
    for (const key of ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'GH_HOST']) {
      if (saved[key] === undefined) delete Bun.env[key];
      else Bun.env[key] = saved[key];
    }
  }
});

test('the gh subprocess receives only the allowlisted environment', () => {
  const bin = makeTempRoot('axstack-gh-env-');
  const log = `${bin}/env.txt`;
  writeFileSync(`${bin}/gh`, `#!/bin/sh\nenv > ${JSON.stringify(log)}\nprintf '%s' ${JSON.stringify(JSON.stringify(STATE))}\n`, { mode: 0o700 });
  const child = Bun.spawnSync([process.execPath, cli, 'bind', '--state', 'alice/axstack-state', '--json'], {
    env: {
      HOME: home, PATH: `${bin}:${Bun.env.PATH}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
      GH_HOST: 'evil.example', GH_CONFIG_DIR: '/tmp/evil-gh', XDG_CONFIG_HOME: '/tmp/evil-xdg',
      GIT_DIR: '/tmp/evil-git', HTTPS_PROXY: 'http://evil.example', SYNTHETIC_MARKER: 'fixture-only',
    },
    timeout: 10000,
  });
  expect(child.exitCode).toBe(0);
  const seen = Object.fromEntries(readFileSync(log, 'utf8').trim().split('\n').map(line => {
    const at = line.indexOf('=');
    return [line.slice(0, at), line.slice(at + 1)];
  }));
  expect(seen.GH_HOST).toBe('github.com');
  for (const key of ['GH_CONFIG_DIR', 'XDG_CONFIG_HOME', 'GIT_DIR', 'HTTPS_PROXY', 'SYNTHETIC_MARKER']) {
    expect(seen[key]).toBeUndefined();
  }
});

test('boundRepo only answers for known roles held as own properties', () => {
  expect(bind({ apply: true }).action).toBe('applied');
  for (const role of ['constructor', '__proto__', 'toString', 'evil']) {
    expect(boundRepo(home, role).hold).toBeDefined();
    expect(boundRepo(home, role).record).toBeUndefined();
  }
  expect(boundRepo(home, 'state').record).toEqual(RECORDS.state);
});

test('bind holds on non-boolean private or fork values', () => {
  for (const value of [{ private: 'false' }, { private: 1 }, { fork: null }, { fork: undefined }, { fork: 0 }]) {
    world['alice/axstack-state'] = { ...STATE, ...value };
    expect(bindRepos({ home, repos: { state: 'alice/axstack-state' }, run, apply: true }).action).toBe('hold');
  }
  expect(existsSync(file())).toBe(false);
});

// Foreign ownership cannot be produced as root without another user, so a child reports a different uid.
function readWithForeignUid(suffix) {
  const entry = `${home}/foreign-${suffix.replace(/\W/g, '')}.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';
import { mock } from 'bun:test';
const real = { ...fs };
const shift = info => Object.assign(info, { uid: info.uid + 1 });
mock.module('node:fs', () => ({ ...real,
  lstatSync(path, ...rest) { const info = real.lstatSync(path, ...rest); return String(path).endsWith(${JSON.stringify(suffix)}) ? shift(info) : info; },
  fstatSync(fd, ...rest) { const info = real.fstatSync(fd, ...rest); return ${JSON.stringify(suffix)} === '/repos.json' && info.isFile() ? shift(info) : info; },
}));
const { readBindings } = await import(${JSON.stringify(`${import.meta.dir}/../../src/repo-binding.js`)});
console.log(JSON.stringify(readBindings(${JSON.stringify(home)})));
`);
  const result = Bun.spawnSync([process.execPath, entry], { env: { PATH: Bun.env.PATH, HOME: home } });
  return JSON.parse(result.stdout.toString());
}

test('a foreign-owned state directory, ancestor or binding file holds', () => {
  writeBinding(JSON.stringify({ version: 1, ...RECORDS }));
  expect(readWithForeignUid('/.local/state/axstack').hold).toContain('owned by this user');
  expect(readWithForeignUid('/.local/state').hold).toContain('owned by this user');
  expect(readWithForeignUid('/repos.json').hold).toBeDefined();
});

test('symlinked ancestors and a group-writable state directory hold before any write', () => {
  const real = makeTempRoot('axstack-real-local-');
  symlinkSync(real, `${home}/.local`);
  expect(readBindings(home).hold).toBeDefined();
  expect(bind({ apply: true }).action).toBe('hold');
  expect(existsSync(`${real}/state`)).toBe(false);
  rmSync(`${home}/.local`);
  mkdirSync(`${home}/.local/state/axstack`, { recursive: true });
  chmodSync(`${home}/.local/state/axstack`, 0o775);
  expect(readBindings(home).hold).toContain('writable');
  expect(bind({ apply: true }).action).toBe('hold');
});

test('overlapping binds of the same role to different repositories never both win', () => {
  world['alice/other-state'] = repo('alice/other-state', 404, 9);
  let nested = null;
  const overlapping = cmd => {
    if (!nested && cmd[2] === 'repos/alice/axstack-state') {
      nested = bindRepos({ home, repos: { state: 'alice/other-state' }, run, apply: true });
    }
    return run(cmd);
  };
  const first = bindRepos({ home, repos: { state: 'alice/axstack-state' }, run: overlapping, apply: true });
  expect(nested.action).toBe('applied');
  expect(first.action).toBe('hold');
  expect(readBindings(home).bindings.state.fullName).toBe('alice/other-state');
  expect(existsSync(`${home}/.local/state/axstack/.repos.lock`)).toBe(false);
});

test('a leftover temporary file from another writer is never deleted', () => {
  mkdirSync(`${home}/.local/state/axstack`, { recursive: true, mode: 0o700 });
  const stray = `${home}/.local/state/axstack/.repos.json.${process.pid}`;
  writeFileSync(stray, 'other writer', { mode: 0o600 });
  expect(bind({ apply: true }).action).toBe('applied');
  expect(readFileSync(stray, 'utf8')).toBe('other writer');
});
