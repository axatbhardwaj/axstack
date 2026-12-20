import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { runContext, runContextSync } from '../../src/context.js';
import { FILES, PROFILE } from '../../src/context-files.js';
import { SOURCE_STATE } from '../../src/context-journal.js';
import { PENDING } from '../../src/context-lock.js';
import { LOCK, MANIFEST } from '../../src/context-state.js';
import {
  contextGhFixture, contextRevision, coreText, hostText, moduleText,
} from './context-gh-fixture.js';
import { makeTempRoot } from './helpers.js';

const cwd = `${import.meta.dir}/../..`;
const next = 'b'.repeat(40);
const extra = `${PROFILE}/modules/extra.md`;
const sources = new Map([
  ['core.md', coreText], ['modules/run-checks.md', moduleText],
  ['hosts/io.md', hostText],
  ['hosts/io-lab.md', hostText.replace('host: io', 'host: io-lab')],
]);
let root, home, remote, env;
const file = path => `${home}/${path}`;
const read = path => readFileSync(file(path), 'utf8');

function cli(...args) {
  const result = Bun.spawnSync([process.execPath, 'bin/axstack.js',
    'context', ...args, '--json'], { cwd, env, timeout: 10000 });
  return { code: result.exitCode, result: JSON.parse(result.stdout.toString()) };
}

beforeEach(() => {
  root = makeTempRoot();
  home = `${root}/home`;
  const bin = `${root}/bin`;
  env = { HOME: home, PATH: bin, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  mkdirSync(home, { mode: 0o700 });
  for (const [path, text] of sources) {
    const target = file(`${PROFILE}/${path}`);
    mkdirSync(target.slice(0, target.lastIndexOf('/')), {
      mode: 0o700, recursive: true,
    });
    writeFileSync(target, text, { mode: 0o600 });
  }
  remote = contextGhFixture(home, sources);
  remote.installGh(bin, `${root}/requests`);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test('local and synced renders agree on io/io-lab order and preserve v1 ownership', () => {
  const [claude] = FILES[0];
  mkdirSync(file('.claude'), { mode: 0o700 });
  writeFileSync(file(claude), 'Unowned instructions.\n', { mode: 0o640 });
  expect(runContext(home, 'install', true, undefined, 'io-lab').action).toBe('applied');
  const local = FILES.map(([path]) => read(path));
  expect(local.every(text => text.includes('io-lab · desktop'))).toBeTrue();
  expect(local.every(text => text.indexOf('- io:') < text.indexOf('- io-lab:'))).toBeTrue();
  const writes = [];
  expect(runContextSync({
    home, hostname: 'io-lab', run: remote.run, apply: true,
    afterWrite: path => writes.push(path),
  }).action).toBe('applied');
  expect(FILES.map(([path]) => read(path))).toEqual(local);
  expect(writes).toEqual([MANIFEST, SOURCE_STATE]);

  remote.addRevision(next, new Map(sources).set('core.md', 'New core.\n'), { main: true });
  writes.length = 0;
  expect(runContextSync({
    home, hostname: 'io-lab', run: remote.run, apply: true,
    afterWrite: path => writes.push(path),
  }).action).toBe('applied');
  expect(writes).toEqual([`${PROFILE}/core.md`, ...FILES.map(([path]) => path),
    MANIFEST, SOURCE_STATE]);
  expect(runContext(home, 'restore', true, undefined, 'io-lab').action).toBe('applied');
  expect(FILES.map(([path]) => read(path))).toEqual(local);
  expect(read(`${PROFILE}/core.md`)).toBe('New core.\n');
  expect(JSON.parse(read(SOURCE_STATE)).commit).toBe(next);
  expect(runContext(home, 'doctor', false, undefined, 'io-lab').source.state)
    .toBe('pending-render');
});

for (const [name, stop, recovery, commit] of [
  ['before source state', MANIFEST, 'rollback', contextRevision],
  ['after source state', SOURCE_STATE, 'commit', next],
]) {
  test(`fresh CLI recovery holds foreign membership ${name}`, () => {
    expect(cli('sync', '--apply').code).toBe(0);
    remote.addRevision(next, new Map(sources).set('core.md', 'New core.\n'), { main: true });
    remote.installGh(env.PATH, `${root}/requests`);
    // Inject a late edit. The writer returns normally with its journal.
    const child = Bun.spawnSync([process.execPath, '-e', `
      import { writeFileSync } from 'node:fs';
      import { runContextSync } from './src/context.js';
      const [stop, extra] = process.argv.slice(-2);
      const result = runContextSync({ home: Bun.env.HOME, apply: true,
        afterWrite(path) {
          if (path === stop) writeFileSync(Bun.env.HOME + '/' + extra,
            'fixture-secret-payload', { mode: 0o600 });
        } });
      console.log(JSON.stringify(result));
    `, stop, extra], { cwd, env, timeout: 10000 });
    expect(child.exitCode).toBe(0);
    expect(JSON.parse(child.stdout.toString()).action).toBe('held');
    const before = read(PENDING);
    for (const flags of [[], ['--apply']]) {
      const report = cli('recover', ...flags);
      expect(report.code).toBe(2);
      expect(report.result.gaps.join(' ')).toContain(extra);
      expect(JSON.stringify(report.result)).not.toContain('fixture-secret-payload');
      expect(read(PENDING)).toBe(before);
      expect(read(extra)).toBe('fixture-secret-payload');
    }
    expect(cli('doctor').result.source.state).toBe('interrupted');
    rmSync(file(extra));
    expect(cli('recover')).toMatchObject({ code: 0, result: { action: 'preview', recovery } });
    expect(read(PENDING)).toBe(before);
    expect(cli('recover', '--apply').code).toBe(0);
    expect(JSON.parse(read(SOURCE_STATE)).commit).toBe(commit);
    expect(existsSync(file(LOCK))).toBeFalse();
  });
}
