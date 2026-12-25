import { afterEach, beforeEach, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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
const flat = 'modules/run-checks.md';
const shared = 'modules/shared.md';
const yonko = 'modules/yonkos/run-checks.md';
const captain = 'modules/captains/run-checks.md';
const codex = FILES[1][0];
const sources = new Map([
  ['core.md', coreText],
  [flat, moduleText],
  [shared, moduleText.replace('Running checks', 'Shared checks')],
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

function addNestedRevision() {
  const nested = new Map(sources);
  nested.delete(flat);
  nested.set(yonko, moduleText.replace('Running checks', 'Coordinating checks'));
  nested.set(captain, moduleText.replace('Running checks', 'Owning checks') + 'Captain handoff details.\n');
  remote.addRevision(next, nested, { main: true });
  remote.installGh(env.PATH, `${root}/requests`);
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

test('CLI install and doctor index role modules on demand alongside flat modules', () => {
  rmSync(file(`${PROFILE}/hosts`), { recursive: true });
  for (const path of [yonko, captain]) {
    mkdirSync(file(`${PROFILE}/${path.slice(0, path.lastIndexOf('/'))}`), { mode: 0o700 });
    const when = path === yonko ? 'Coordinating checks' : 'Owning checks';
    const targets = path === yonko ? 'runtimes: codex\n' : '';
    writeFileSync(file(`${PROFILE}/${path}`), `---\nwhen: ${when}\n${targets}---\nHandoff details.\n`);
  }
  expect(cli('install', '--apply')).toMatchObject({ code: 0, result: { action: 'applied' } });
  const instructions = read(codex);
  for (const path of [flat, shared, captain, yonko]) expect(instructions).toContain(`~/${PROFILE}/${path}`);
  const trigger = instructions.split('\n').find((line) => line.startsWith('- Coordinating checks → '));
  const target = trigger?.split('`~/')[1]?.split('`')[0];
  expect(read(target)).toEndWith('Handoff details.\n');
  expect(instructions).not.toContain('Handoff details.');
  expect(read(FILES[0][0])).not.toContain(yonko);
  expect(cli('doctor')).toMatchObject({ code: 0, result: { action: 'current' } });

  const folder = file(`${PROFILE}/modules/yonkos`);
  renameSync(folder, `${root}/moved`);
  symlinkSync(`${root}/moved`, folder);
  expect(cli('install', '--apply')).toMatchObject({ code: 2, result: { action: 'held' } });
  expect(read(codex)).toBe(instructions);
});

test('CLI sync previews and applies a role move and reverses it by revision', () => {
  const unowned = 'Unowned instructions.\n';
  mkdirSync(file('.codex'), { mode: 0o700 });
  writeFileSync(file(codex), unowned, { mode: 0o640 });
  expect(cli('sync', '--apply')).toMatchObject({ code: 0, result: { action: 'applied' } });
  const before = read(codex);
  addNestedRevision();

  const plan = cli('sync');
  expect(plan).toMatchObject({
    code: 0,
    result: {
      action: 'preview',
      revision: next,
      sources: [
        { path: `${PROFILE}/${captain}`, status: 'added' },
        { path: `${PROFILE}/${flat}`, status: 'removed' },
        { path: `${PROFILE}/${yonko}`, status: 'added' },
      ],
    },
  });
  expect(read(codex)).toBe(before);
  expect(read(`${PROFILE}/${flat}`)).toBe(moduleText);
  expect(existsSync(file(`${PROFILE}/${captain}`))).toBeFalse();

  expect(cli('sync', '--apply')).toMatchObject({ code: 0, result: { action: 'applied' } });
  expect(existsSync(file(`${PROFILE}/${flat}`))).toBeFalse();
  for (const path of [shared, captain, yonko]) expect(read(codex)).toContain(`~/${PROFILE}/${path}`);
  expect(read(codex)).toStartWith(unowned);
  expect(read(codex)).not.toContain('Captain handoff details.');
  expect(read(codex)).not.toContain(flat);
  expect(cli('install', '--apply')).toMatchObject({ code: 0, result: { action: 'unchanged' } });
  expect(JSON.parse(read(SOURCE_STATE))).toMatchObject({ commit: next, previousCommit: contextRevision });
  expect(cli('doctor').result).toMatchObject({
    source: { state: 'unknown', commit: next },
    destinations: FILES.map(([path]) => expect.objectContaining({ path, status: 'current' })),
  });
  expect(cli('sync', '--apply')).toMatchObject({ code: 0, result: { action: 'unchanged', sources: [] } });
  const nested = read(`${PROFILE}/${captain}`);
  writeFileSync(file(`${PROFILE}/${captain}`), nested + 'Local owner edit.\n');
  expect(cli('doctor').result.source.state).toBe('locally-modified');
  const reverse = () => cli('sync', '--revision', contextRevision, '--apply');
  expect(reverse()).toMatchObject({ code: 2, result: { action: 'held' } });
  expect(read(`${PROFILE}/${captain}`)).toEndWith('Local owner edit.\n');
  writeFileSync(file(`${PROFILE}/${captain}`), nested);

  expect(reverse()).toMatchObject({ code: 0, result: { action: 'applied' } });
  expect(read(codex)).toBe(before);
  expect(read(`${PROFILE}/${flat}`)).toBe(moduleText);
  for (const path of ['modules/captains', 'modules/yonkos']) {
    expect(existsSync(file(`${PROFILE}/${path}`))).toBeFalse();
  }
  expect(reverse()).toMatchObject({ code: 0, result: { action: 'unchanged', sources: [] } });
}, 20_000);

test('CLI recovery protects foreign files and rolls back an interrupted role move', () => {
  expect(cli('sync', '--apply').code).toBe(0);
  const original = read(codex);
  addNestedRevision();
  const child = Bun.spawnSync(
    [
      process.execPath,
      '-e',
      `
    import { runContextSync } from './src/context.js';
    runContextSync({ home: Bun.env.HOME, apply: true, afterWrite(path) {
      if (path === process.argv.at(-1)) process.kill(process.pid, 'SIGKILL');
    } });
  `,
      MANIFEST,
    ],
    { cwd, env, timeout: 10000 },
  );
  expect(child.signalCode).toBe('SIGKILL');
  expect(read(codex)).toContain(captain);
  expect(existsSync(file(`${PROFILE}/${flat}`))).toBeFalse();
  expect(JSON.parse(read(SOURCE_STATE)).commit).toBe(contextRevision);
  expect(cli('doctor').result.source.state).toBe('interrupted');

  const foreign = `${PROFILE}/modules/captains/foreign.md`;
  writeFileSync(file(foreign), 'Independent owner edits.\n', { mode: 0o600 });
  const journal = read(PENDING);
  expect(cli('recover', '--apply')).toMatchObject({
    code: 2,
    result: { action: 'held', gaps: [`${foreign} needs reconciliation`] },
  });
  expect(read(foreign)).toBe('Independent owner edits.\n');
  expect(read(PENDING)).toBe(journal);
  rmSync(file(foreign));
  expect(cli('recover')).toMatchObject({ code: 0, result: { action: 'preview', recovery: 'rollback' } });
  expect(read(PENDING)).toBe(journal);
  expect(cli('recover', '--apply')).toMatchObject({ code: 0, result: { action: 'rolled-back' } });
  expect(read(codex)).toBe(original);
  expect(read(`${PROFILE}/${flat}`)).toBe(moduleText);
  for (const path of ['modules/captains', 'modules/yonkos']) {
    expect(existsSync(file(`${PROFILE}/${path}`))).toBeFalse();
  }
  expect(existsSync(file(LOCK))).toBeFalse();
  expect(cli('sync', '--apply')).toMatchObject({ code: 0, result: { action: 'applied' } });
}, 20_000);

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
