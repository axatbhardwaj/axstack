import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { contextFiles } from '../../src/context-files.js';
import { createDesktopSettings } from '../../src/desktop-setup.js';
import { makeTempRoot } from './helpers.js';

const bin = `${import.meta.dir}/../../bin`;
const source = [process.execPath, `${bin}/axstack.js`];
const minimal = '{"localEnvironmentEnabled":false}\n';
let home, dir, file;

beforeEach(() => {
  home = makeTempRoot();
  dir = `${home}/.t3/userdata`;
  file = `${dir}/desktop-settings.json`;
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function run(args, code, env = {}, command = source) {
  const result = Bun.spawnSync([...command, 'desktop', ...args], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...env },
  });
  const output = result.stdout.toString() + result.stderr.toString();
  expect(output).not.toContain(home);
  expect(output).not.toContain('private-marker');
  expect(result.exitCode).toBe(code);
  return output;
}

function snapshot(path = home) {
  const stat = lstatSync(path, { bigint: true });
  return [path, stat.ino, stat.ctimeNs, stat.mode, stat.isDirectory() &&
    readdirSync(path).sort().map(name => snapshot(`${path}/${name}`))];
}

const apply = ['install', '--apply', '--json'];
for (const runtime of ['source', 'compiled']) {
  test(`${runtime} previews, creates once and detects later drift`, () => {
    let command = source;
    if (runtime === 'compiled') {
      command = [`${home}/axstack`];
      expect(Bun.spawnSync([process.execPath, 'build', '--compile',
        `${bin}/axstack-aot.js`, '--outfile', command[0]]).exitCode).toBe(0);
    }
    const check = (args, code, action) =>
      expect(JSON.parse(run(args, code, {}, command)).action).toBe(action);
    const before = snapshot();
    check(['doctor', '--json'], 2, 'missing');
    check(['install', '--json'], 0, 'preview');
    expect(snapshot()).toEqual(before);
    check(apply, 0, 'applied');
    expect(readFileSync(file, 'utf8')).toBe(minimal);
    for (const path of [`${home}/.t3`, dir, file]) {
      expect(lstatSync(path).mode & 0o777).toBe(path === file ? 0o600 : 0o700);
    }
    const created = snapshot();
    check(apply, 0, 'current');
    check(['doctor', '--json'], 0, 'current');
    expect(snapshot()).toEqual(created);
    writeFileSync(file, '{"localEnvironmentEnabled":true}');
    const edited = snapshot();
    check(apply, 2, 'held');
    check(['doctor', '--json'], 2, 'held');
    expect(snapshot()).toEqual(edited);
  });
}

test('existing settings never change, including ambiguous or incomplete preferences', () => {
  mkdirSync(dir, { recursive: true });
  const valid = '{"localEnvironmentEnabled":false,"updateChannel":"latest","private-marker":[{"a":1},{"a":2}]}';
  for (const text of [valid, '{}', 'null', '[]', 'private-marker', '{"localEnvironmentEnabled":"false"}',
    valid.replace('"latest"', 'null'), valid.replace('latest', 'beta'),
    valid.replace('"a":1', '"a":0,"\\u0061":1'),
    valid.replace('"local', '"localEnvironmentEnabled":true,"\\u006cocal')]) {
    writeFileSync(file, text, { mode: 0o600 });
    const before = snapshot();
    const code = text === valid ? 0 : 2;
    const output = run(apply, code);
    if (code) expect(output).toContain('T3 Desktop settings');
    run(['doctor'], code);
    expect(snapshot()).toEqual(before);
    expect(readFileSync(file, 'utf8')).toBe(text);
  }
});

test('rejects aliases, unsafe modes, shadows and redirected homes', () => {
  for (const name of ['.codex-alt', '.claude-alt']) mkdirSync(`${home}/${name}`);
  symlinkSync(home, `${home}/alias`);
  const before = snapshot();
  for (const env of [{ T3CODE_HOME: '/private-marker' }, { VITE_DEV_SERVER_URL: 'private-marker' },
    { ELECTRON_RENDERER_URL: 'private-marker' }, ...['alias', '.codex-alt', '.claude-alt']
      .map(name => ({ HOME: `${home}/${name}` }))]) run(apply, 2, env);
  expect(snapshot()).toEqual(before);
  symlinkSync('alias', `${home}/.t3`);
  run(apply, 2);
  rmSync(`${home}/.t3`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${home}/other`, minimal);
  symlinkSync(`${home}/other`, file);
  run(apply, 2);
  rmSync(file);
  linkSync(`${home}/other`, file);
  run(apply, 2);
  rmSync(file);
  chmodSync(dir, 0o777);
  run(apply, 2);
  expect(readdirSync(dir)).toEqual([]);
});

test('only explicit install accepts apply', () => {
  const before = snapshot();
  for (const args of [[], ['doctor', '--apply'], ['install', '--apply', '--apply'],
    ['install', '--unknown'], ['private-marker']]) run(args, 1);
  expect(run(['--help'], 0)).toContain('--apply');
  expect(snapshot()).toEqual(before);
});

test('a concurrent creator wins after preflight without losing a byte', () => {
  const files = contextFiles(home);
  expect(files.read('.t3/userdata/desktop-settings.json')).toBeNull();
  files.directory('.t3/userdata');
  writeFileSync(file, 'private-marker', { mode: 0o600 });
  const before = snapshot();
  expect(() => createDesktopSettings(files)).toThrow(/EEXIST/);
  expect(snapshot()).toEqual(before);
  expect(readFileSync(file, 'utf8')).toBe('private-marker');
});
