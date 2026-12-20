import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync,
  rmSync, rmdirSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import { applySyncContext } from '../../src/context-apply.js';
import { FILES, PROFILE, STATE, contextFiles } from '../../src/context-files.js';
import { SOURCE_STATE } from '../../src/context-journal.js';
import { PENDING } from '../../src/context-lock.js';
import { recoverContext } from '../../src/context-recover.js';
import { BACKUPS, LOCK, MANIFEST } from '../../src/context-state.js';
import { runContext } from '../../src/context.js';
import { hashContent } from '../../src/manifest.js';
import { makeTempRoot } from './helpers.js';

let home;
const file = path => `${home}/${path}`;
const core = `${PROFILE}/core.md`;
const legacy = `${PROFILE}/legacy.md`;
const modules = `${PROFILE}/modules`;
const hosts = `${PROFILE}/hosts`;
const card = `${hosts}/io.md`;
const extra = `${modules}/unexpected.md`;
const claude = FILES[0][0];

const image = (text, mode = 0o600) => ({
  text, mode, gid: process.getegid(),
});
function put(path, text, mode = 0o600) {
  mkdirSync(file(path.substring(0, path.lastIndexOf('/'))), {
    mode: 0o700, recursive: true,
  });
  writeFileSync(file(path), text, { mode });
}

function snapshot(path = home) {
  const stat = lstatSync(path, { bigint: true });
  return [stat.ino, stat.ctimeNs, stat.isDirectory() &&
    readdirSync(path).sort().map(name => snapshot(`${path}/${name}`))];
}

function run(script, ...args) {
  const result = Bun.spawnSync([process.execPath, '-e', script, ...args], {
    cwd: `${import.meta.dir}/../..`,
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
  });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return JSON.parse(result.stdout.toString());
}

function reload(apply = false) {
  return run(`
    import { recoverContext } from './src/context-recover.js';
    const apply = process.argv.at(-1) === 'true';
    console.log(JSON.stringify(recoverContext(Bun.env.HOME, apply)));
  `, String(apply));
}

function expectHeldAt(path) {
  const before = snapshot();
  for (const apply of [false, true]) {
    expect(reload(apply)).toEqual({
      action: 'held', gaps: [`Cannot safely recover ${path}`],
    });
    expect(snapshot()).toEqual(before);
  }
}

function syncPlan() {
  const files = contextFiles(home);
  const desired = [
    [core, image('new rules')], [legacy, null], [card, null],
    ...FILES.map(([path]) => [path, image('rendered rules', 0o640)]),
    [MANIFEST, image('fixture manifest')], [SOURCE_STATE, image('new revision')],
  ];
  return desired.map(([path, after]) => ({ path, before: files.read(path), after }));
}

// A writer exits normally after a caught failure leaves a real journal.
function leaveJournal(fault, entries) {
  return run(`
    import { writeFileSync } from 'node:fs';
    import { applySyncContext } from './src/context-apply.js';
    import { contextFiles } from './src/context-files.js';
    const [entries, hosts, stop, foreign] = process.argv.slice(-4);
    const home = Bun.env.HOME;
    try {
      applySyncContext(contextFiles(home), {
        entries: JSON.parse(entries), removeDirectories: [hosts],
      }, path => {
        if (path === stop) {
          writeFileSync(home + '/' + foreign, 'foreign', { mode: 0o600 });
          throw new Error('injected');
        }
      });
    } catch (error) {
      console.log(JSON.stringify(error.message));
    }
  `, JSON.stringify(entries), hosts, fault, extra);
}

beforeEach(() => {
  home = makeTempRoot();
  put(core, 'old rules');
  put(card, 'old host', 0o640);
  chmodSync(file(hosts), 0o755);
  mkdirSync(file(modules), { mode: 0o700 });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test('sync writes in order and an unchanged plan leaves the tree alone', () => {
  const writes = [];
  expect(applySyncContext(contextFiles(home), {
    entries: syncPlan(), removeDirectories: [hosts],
  }, path => writes.push(path))).toBeTrue();
  expect(writes).toEqual([core, card, ...FILES.map(([path]) => path),
    MANIFEST, SOURCE_STATE]);
  expect(lstatSync(file(claude)).mode & 0o777).toBe(0o640);
  expect(existsSync(file(hosts))).toBeFalse();
  expect(existsSync(file(LOCK))).toBeFalse();
  const after = snapshot();
  expect(applySyncContext(contextFiles(home), {
    entries: syncPlan(), removeDirectories: [hosts],
  })).toBeFalse();
  expect(snapshot()).toEqual(after);
});

test('sync requires 0600 for a changed source before creating state', () => {
  const entries = syncPlan();
  entries.find(row => row.path === core).after.mode = 0o644;
  const before = snapshot();
  expect(() => applySyncContext(contextFiles(home), { entries }))
    .toThrow('Managed context sources require mode 0600');
  expect(snapshot()).toEqual(before);
  expect(existsSync(file(STATE))).toBeFalse();
});

test('sync requires 0600 for a source in an otherwise unchanged plan', () => {
  chmodSync(file(core), 0o640);
  const entries = syncPlan().map(row => ({ ...row, after: row.before }));
  const before = snapshot();
  expect(() => applySyncContext(contextFiles(home), { entries }))
    .toThrow('Managed context sources require mode 0600');
  expect(snapshot()).toEqual(before);
  expect(existsSync(file(STATE))).toBeFalse();
});

test('fresh recovery rolls back a mixed sync and removes only its stage', () => {
  chmodSync(file(core), 0o644);
  const entries = syncPlan();
  // An unplanned source after the render makes both live and cold
  // recovery hold. Remove it to allow recovery to undo the mixed state.
  expect(leaveJournal(MANIFEST, entries)).toContain(extra);
  const pending = JSON.parse(readFileSync(file(PENDING), 'utf8'));
  expect(readFileSync(file(core), 'utf8')).toBe('new rules');
  expect(lstatSync(file(core)).mode & 0o777).toBe(0o600);
  expect(existsSync(file(card))).toBeFalse();
  // Model the next durable boundary before source.json is installed.
  rmdirSync(file(hosts));
  expect(existsSync(file(SOURCE_STATE))).toBeFalse();
  let before = snapshot();
  for (const apply of [false, true]) {
    expect(reload(apply)).toEqual({ action: 'held', gaps: [`${extra} needs reconciliation`] });
    expect(snapshot()).toEqual(before);
  }
  rmSync(file(extra));
  const stage = `.claude/.axstack-${pending.txId}-CLAUDE.md`;
  put(stage, 'render');
  const unrelated = '.claude/.axstack-unrelated';
  const retained = '.config/unrelated';
  // The destination directory is transaction-created. Its foreign
  // contents must hold instead of being swept into stage cleanup.
  put(unrelated, 'foreign stage lookalike');
  put(retained, 'ordinary file outside the transaction');
  before = snapshot();
  expect(reload(true).gaps.join()).toContain(unrelated);
  expect(snapshot()).toEqual(before);
  rmSync(file(unrelated));
  before = snapshot();
  expect(reload()).toEqual({ action: 'preview', recovery: 'rollback', gaps: [] });
  expect(snapshot()).toEqual(before);
  expect(reload(true).action).toBe('rolled-back');
  expect(readFileSync(file(core), 'utf8')).toBe('old rules');
  expect(lstatSync(file(core)).mode & 0o777).toBe(0o644);
  expect(readFileSync(file(card), 'utf8')).toBe('old host');
  expect(lstatSync(file(card)).mode & 0o777).toBe(0o640);
  expect(lstatSync(file(hosts)).mode & 0o777).toBe(0o755);
  for (const path of ['.claude', stage, MANIFEST, SOURCE_STATE, LOCK]) {
    expect(existsSync(file(path))).toBeFalse();
  }
  expect(existsSync(file(retained))).toBeTrue();
  expect(reload(true).action).toBe('unchanged');
  expect(applySyncContext(contextFiles(home), {
    entries: syncPlan(), removeDirectories: [hosts],
  })).toBeTrue();
});

test('cold recovery checks membership even after source state was written', () => {
  expect(leaveJournal(SOURCE_STATE, syncPlan())).toContain(extra);
  expect(readFileSync(file(SOURCE_STATE), 'utf8')).toBe('new revision');
  const before = snapshot();
  expect(reload().gaps.join()).toContain(extra);
  expect(reload(true).gaps.join()).toContain(extra);
  expect(snapshot()).toEqual(before);
  rmSync(file(extra));
  expect(reload(true).action).toBe('committed');
  expect(readFileSync(file(claude), 'utf8')).toBe('rendered rules');
  expect(existsSync(file(LOCK))).toBeFalse();
});

test('sync holds unexpected sources before creating writer scaffolding', () => {
  const entries = syncPlan();
  put(extra, 'foreign');
  const before = snapshot();
  expect(() => applySyncContext(contextFiles(home), { entries })).toThrow(extra);
  expect(snapshot()).toEqual(before);
  expect(existsSync(file(STATE))).toBeFalse();
});

test('recover holds changed HOME and an exact stage with foreign bytes', () => {
  expect(leaveJournal(SOURCE_STATE, syncPlan())).toContain(extra);
  rmSync(file(extra));
  chmodSync(home, 0o755);
  let before = snapshot();
  expect(reload(true).gaps.join()).toContain('HOME');
  expect(snapshot()).toEqual(before);
  chmodSync(home, 0o700);
  const { txId } = JSON.parse(readFileSync(file(PENDING), 'utf8'));
  const stage = `.claude/.axstack-${txId}-CLAUDE.md`;
  put(stage, 'foreign bytes');
  before = snapshot();
  expect(reload(true).gaps.join()).toContain(stage);
  expect(snapshot()).toEqual(before);
});

for (const damage of ['changed', 'missing']) {
  test(`cold recovery identifies a ${damage} referenced backup`, () => {
    expect(leaveJournal(SOURCE_STATE, syncPlan())).toContain(extra);
    rmSync(file(extra));
    const backup = `${BACKUPS}/${hashContent('new rules')}`;
    if (damage === 'missing') rmSync(file(backup));
    else put(backup, `${home}/private backup contents`);
    expectHeldAt(backup);
  });
}

test('cold recovery identifies a malformed pending journal', () => {
  expect(leaveJournal(SOURCE_STATE, syncPlan())).toContain(extra);
  const pending = JSON.parse(readFileSync(file(PENDING), 'utf8'));
  put(PENDING, `invalid journal reconciliation text: ${home}`);
  expectHeldAt(PENDING);
  pending.entries[0].before.hash = '../unvalidated-backup';
  delete pending.checksum;
  pending.checksum = hashContent(pending);
  put(PENDING, JSON.stringify(pending));
  expectHeldAt(PENDING);
});

test('cold recovery holds a matching 0644 source after image', () => {
  expect(leaveJournal(SOURCE_STATE, syncPlan())).toContain(extra);
  rmSync(file(extra));
  expect(reload().recovery).toBe('commit');
  const pending = JSON.parse(readFileSync(file(PENDING), 'utf8'));
  pending.entries.find(row => row.path === core).after.mode = 0o644;
  delete pending.checksum;
  pending.checksum = hashContent(pending);
  put(PENDING, JSON.stringify(pending));
  chmodSync(file(core), 0o644);
  expectHeldAt(PENDING);
});

test('cold recovery identifies an unsafe writer lock', () => {
  mkdirSync(file(LOCK), { recursive: true, mode: 0o700 });
  chmodSync(file(LOCK), 0o755);
  expectHeldAt(LOCK);
});

for (const withWriter of [false, true]) {
  const condition = withWriter ? 'with a writer' : 'without a writer';
  test(`cold recovery identifies unsafe HOME ${condition}`, () => {
    if (withWriter) {
      expect(leaveJournal(SOURCE_STATE, syncPlan())).toContain(extra);
      rmSync(file(extra));
      expect(reload().recovery).toBe('commit');
    }
    chmodSync(home, 0o775);
    expectHeldAt('HOME');
    expect(existsSync(file(LOCK))).toBe(withWriter);
    expect(existsSync(file(PENDING))).toBe(withWriter);
  });
}

test('cold recovery resumes an install after directory reconciliation', () => {
  rmSync(file(hosts), { recursive: true });
  const directory = '.config/opencode';
  const result = run(`
    import { chmodSync } from 'node:fs';
    import { runContext } from './src/context.js';
    const home = Bun.env.HOME;
    const directory = process.argv.at(-1);
    const result = runContext(home, 'install', true, path => {
      if (path !== directory + '/AGENTS.md') return;
      chmodSync(home + '/' + directory, 0o755);
      throw new Error('injected');
    });
    console.log(JSON.stringify(result));
  `, directory);
  expect(result.action).toBe('held');
  expect(JSON.parse(readFileSync(file(PENDING), 'utf8')).kind).toBe('install');
  expect(lstatSync(file(directory)).mode & 0o777).toBe(0o755);
  const before = snapshot();
  for (const apply of [false, true]) {
    expect(reload(apply)).toEqual({
      action: 'held', gaps: [`${directory} needs reconciliation`],
    });
    expect(snapshot()).toEqual(before);
  }
  chmodSync(file(directory), 0o700);
  expect(reload(true).action).toBe('rolled-back');
  expect(existsSync(file(directory))).toBeFalse();
  expect(existsSync(file(LOCK))).toBeFalse();
  expect(runContext(home, 'install', true).action).toBe('applied');
});

test('a live writer and fresh ownerless lock hold, an old empty lock clears', () => {
  const lock = file(LOCK);
  mkdirSync(lock, { recursive: true, mode: 0o700 });
  const owner = `owner-${process.pid}-${crypto.randomUUID()}`;
  mkdirSync(`${lock}/${owner}`, { mode: 0o700 });
  const age = new Date(Date.now() - 61_000);
  utimesSync(lock, age, age);
  expect(reload(true).action).toBe('held');
  rmSync(`${lock}/${owner}`, { recursive: true });
  expect(recoverContext(home, true).action).toBe('held');
  utimesSync(lock, age, age);
  const before = snapshot();
  expect(reload()).toEqual({ action: 'preview', recovery: 'clear-lock', gaps: [] });
  expect(snapshot()).toEqual(before);
  expect(reload(true).action).toBe('cleared');
  expect(existsSync(lock)).toBeFalse();
});

test('old ownerless lock holds if it contains a journal or an unexpected link', () => {
  const age = new Date(Date.now() - 61_000);
  put(PENDING, '{}');
  utimesSync(file(LOCK), age, age);
  expectHeldAt(PENDING);
  rmSync(file(PENDING));
  symlinkSync(home, file(`${LOCK}/unexpected`));
  utimesSync(file(LOCK), age, age);
  expectHeldAt(LOCK);
});

test('a dead writer without a journal clears its exact internal stage', () => {
  const stage = run(`
    import { writeFileSync } from 'node:fs';
    import { contextFiles } from './src/context-files.js';
    import { beginWriter, internalStages } from './src/context-lock.js';
    const home = Bun.env.HOME;
    const txId = crypto.randomUUID();
    beginWriter(contextFiles(home), txId);
    const [stage] = internalStages(txId);
    writeFileSync(home + '/' + stage, 'partial backup', { mode: 0o600 });
    console.log(JSON.stringify(stage));
  `);
  expect(existsSync(file(stage))).toBeTrue();
  expect(existsSync(file(PENDING))).toBeFalse();
  expect(reload(true).action).toBe('cleared');
  expect(existsSync(file(LOCK))).toBeFalse();
  expect(existsSync(file(stage))).toBeFalse();
  expect(readFileSync(file(core), 'utf8')).toBe('old rules');
});
