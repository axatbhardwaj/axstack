import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, existsSync, linkSync, lstatSync, mkdirSync, readFileSync,
  rmSync, symlinkSync, utimesSync, writeFileSync,
} from 'node:fs';
import * as context from '../../src/context.js';
import { FILES, PROFILE, STATE, contextFiles, stagePath } from '../../src/context-files.js';
import { LOCK, MANIFEST, PENDING, SOURCE, loadJournal, sameDir } from '../../src/context-state.js';
import { SENTINEL, SENTINEL_TEXT, doctorSnap, observeState, putSeed, runMode, runSyncTx, spawnDriver } from './context-sync-driver.js';
import { makeTempRoot } from './helpers.js';

const cli = `${import.meta.dir}/../../bin/axstack.js`;
const C1 = '1'.repeat(40), C2 = '2'.repeat(40);
const CARD_IO = '---\nhost: io\nrole: worker\nsummary: io box\n---\n- Check io.\n';
let root, home;

const put = (rel, text, mode = 0o600) => putSeed(home, rel, text, mode);
const setMode = (p, m) => { chmodSync(p, m); if ((lstatSync(p).mode & 0o7777) !== m) expect(Bun.spawnSync(['chmod', m.toString(8).padStart(4, '0'), p]).exitCode).toBe(0); };
const resetHome = seed => { rmSync(home, { recursive: true, force: true }); mkdirSync(home, { recursive: true, mode: 0o700 }); seed?.(); };
const pendingTx = () => JSON.parse(readFileSync(`${home}/${PENDING}`, 'utf8')).txId;
function runCli(args, expectCode) {
  const res = Bun.spawnSync([process.execPath, cli, 'context', ...args], {
    env: { HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, stdout: 'pipe', stderr: 'pipe',
  });
  if (expectCode !== undefined) expect(res.exitCode).toBe(expectCode);
  return { code: res.exitCode, json: JSON.parse(res.stdout.toString()) };
}
function killAtRename(mode, suffix, seed, spec = {}) {
  seed();
  const r = spawnDriver(mode, home, spec, { AX_LOG_OPS: '1' });
  expect(r.exitCode).toBe(0);
  const op = r.ops.findLastIndex(l => l.includes(':rename:') && l.endsWith(suffix)) + 1;
  expect(op).toBeGreaterThan(0);
  resetHome(seed);
  expect(spawnDriver(mode, home, spec, { AX_KILL_AT: String(op) }).exitCode).not.toBe(0);
  return op;
}
function rehashPending(mutate) {
  const p = `${home}/${PENDING}`, j = JSON.parse(readFileSync(p, 'utf8'));
  delete j.checksum;
  mutate(j);
  j.checksum = new Bun.CryptoHasher('sha256').update(JSON.stringify(j)).digest('hex');
  writeFileSync(p, JSON.stringify(j), { mode: 0o600 });
}

beforeEach(() => { root = makeTempRoot('axstack-rec-'); home = `${root}/home`; mkdirSync(home, { recursive: true, mode: 0o700 }); });
afterEach(() => { if (existsSync(root)) rmSync(root, { recursive: true, force: true }); });

test('recovery preserves user .axstack-tmp and non-txId files across rollback and commit', () => {
  const secret = 'my private user note\n', otherTxId = 'a'.repeat(32);
  const userFile = `${home}/.claude/.CLAUDE.md.axstack-tmp`, otherFile = `${home}/.claude/.CLAUDE.md.axstack-tmp-${otherTxId}`;
  const seed = () => {
    put(`${PROFILE}/core.md`, 'Core rules.\n');
    mkdirSync(`${home}/.claude`, { recursive: true, mode: 0o700 });
    writeFileSync(userFile, secret, { mode: 0o600 });
    writeFileSync(otherFile, 'other tx file\n', { mode: 0o600 });
  };
  for (const [suffix, state] of [['/pending.json', 'rollback'], ['/manifest.json', 'committed']]) {
    resetHome();
    killAtRename('install', suffix, seed);
    expect(runCli(['recover', '--apply', '--json'], 0).json).toMatchObject({ action: 'applied', state });
    expect(readFileSync(userFile, 'utf8')).toBe(secret);
    expect(readFileSync(otherFile, 'utf8')).toBe('other tx file\n');
  }
});

test('owned txId stage at allAfter cleans cleanly, while unsafe txId stage holds as tampered', () => {
  const seed = () => put(`${PROFILE}/core.md`, 'Stage rule.\n');
  killAtRename('install', '/manifest.json', seed);
  const ownedStage = `${home}/${stagePath('.claude/CLAUDE.md', pendingTx())}`;
  writeFileSync(ownedStage, 'before-image\n', { mode: 0o600 });
  expect(runCli(['recover', '--apply', '--json'], 0).json).toMatchObject({ action: 'applied', state: 'committed' });
  expect(existsSync(ownedStage)).toBe(false);
  expect(existsSync(`${home}/${LOCK}`)).toBe(false);

  resetHome();
  killAtRename('install', '/manifest.json', seed);
  const tx2 = pendingTx(), hardStage = `${home}/${stagePath('.claude/CLAUDE.md', tx2)}`;
  put('.other-link-target', 'precious\n');
  linkSync(`${home}/.other-link-target`, hardStage);
  expect(runCli(['recover', '--apply', '--json'], 2).json).toMatchObject({ action: 'held', state: 'tampered', paths: [stagePath('.claude/CLAUDE.md', tx2)] });
  expect(existsSync(hardStage)).toBe(true);
  rmSync(hardStage);
  symlinkSync(`${home}/.other-link-target`, hardStage);
  expect(runCli(['recover', '--apply', '--json'], 2).json).toMatchObject({ action: 'held', state: 'tampered', paths: [stagePath('.claude/CLAUDE.md', tx2)] });
  expect(lstatSync(hardStage).isSymbolicLink()).toBe(true);
});

test('interrupted fresh install leaves no new directories behind after recover --apply', () => {
  killAtRename('install', '/CLAUDE.md', () => put(`${PROFILE}/core.md`, 'Local core.\n'));
  expect(existsSync(`${home}/.claude/CLAUDE.md`)).toBe(true);
  expect(runCli(['recover', '--apply', '--json'], 0).json).toMatchObject({ action: 'applied', state: 'rollback' });
  expect(existsSync(`${home}/${LOCK}`)).toBe(false);
  for (const dir of ['.claude', '.codex', '.config/opencode', '.gemini']) expect(existsSync(`${home}/${dir}`)).toBe(false);
});

test('live staged owner holds past 60s and ownerless lock recovers after 60s via injected clock', () => {
  const lockDir = `${home}/${LOCK}`, txId = 'b'.repeat(32);
  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const stage = `${lockDir}/.owner.json.axstack-tmp-${txId}`;
  writeFileSync(stage, JSON.stringify({ pid: process.pid, startTime: null, txId }), { mode: 0o600 });
  const old = new Date(Date.now() - 120_000);
  utimesSync(lockDir, old, old);
  expect(context.recoverContext(home, { apply: true, isAlive: () => true }))
    .toMatchObject({ action: 'held', state: 'held', gaps: ['Writer lock is held by a running process'] });
  expect(existsSync(stage)).toBe(true);
  const fresh = new Date();
  utimesSync(lockDir, fresh, fresh);
  expect(context.recoverContext(home, { apply: true, isAlive: () => false })).toMatchObject({ action: 'applied', state: 'no-journal' });
  expect(existsSync(lockDir)).toBe(false);

  mkdirSync(lockDir, { recursive: true, mode: 0o700 });
  const mtime = lstatSync(lockDir).mtimeMs;
  expect(context.recoverContext(home, { apply: true, now: mtime + 60_000 })).toMatchObject({ action: 'held', state: 'held' });
  expect(existsSync(lockDir)).toBe(true);
  expect(context.recoverContext(home, { apply: true, now: mtime + 60_001 })).toMatchObject({ action: 'applied', state: 'no-journal' });
  expect(existsSync(lockDir)).toBe(false);
});

test('forged dirs are rejected at journal load (loadJournal and preview) before pruning', () => {
  killAtRename('install', '/pending.json', () => put(`${PROFILE}/core.md`, 'Core.\n'));
  mkdirSync(`${home}/unrelated-dir`, { mode: 0o700 });
  rehashPending(j => { j.dirs = [{ path: 'unrelated-dir', before: null, after: { mode: 0o700, gid: process.getegid() } }]; });
  expect(() => loadJournal(contextFiles(home))).toThrow();
  expect(runCli(['recover', '--json'], 2).json)
    .toMatchObject({ action: 'held', state: 'held', paths: [PENDING], gaps: ['Journal or backup image is damaged'] });
  expect(existsSync(`${home}/unrelated-dir`)).toBe(true);
});

test('tampered entry bytes, mode or gid makes recover hold and list the path', () => {
  killAtRename('install', '/CLAUDE.md', () => { put(`${PROFILE}/core.md`, 'Tamper test.\n'); put('.claude/CLAUDE.md', 'prior\n', 0o644); });
  const expectHold = () => expect(runCli(['recover', '--apply', '--json'], 2).json)
    .toMatchObject({ action: 'held', state: 'tampered', paths: ['.claude/CLAUDE.md'] });
  chmodSync(`${home}/.claude/CLAUDE.md`, 0o640);
  expectHold();
  writeFileSync(`${home}/.claude/CLAUDE.md`, 'Tampered bytes.\n', { mode: 0o644 });
  chmodSync(`${home}/.claude/CLAUDE.md`, 0o644);
  expectHold();
  const journal = JSON.parse(readFileSync(`${home}/${PENDING}`, 'utf8'));
  writeFileSync(`${home}/.claude/CLAUDE.md`, readFileSync(`${home}/${STATE}/backups/${journal.entries[0].after.hash}`, 'utf8'), { mode: 0o644 });
  chmodSync(`${home}/.claude/CLAUDE.md`, 0o644);
  rehashPending(j => { j.entries[0].before.gid += 1; j.entries[0].after.gid += 1; });
  expectHold();
});

test('recover --apply honors the concurrent-edit contract: preserves foreign file, restores others, holds lock', () => {
  killAtRename('install', '/AGENTS.md', () => {
    put(`${PROFILE}/core.md`, 'Core.\n');
    put('.claude/CLAUDE.md', 'before-claude\n', 0o640);
    put('.codex/AGENTS.md', 'before-codex\n', 0o600);
  });
  writeFileSync(`${home}/.codex/AGENTS.md`, 'foreign-user-edit\n', { mode: 0o600 });
  expect(runCli(['recover', '--apply', '--json'], 2).json)
    .toMatchObject({ action: 'held', state: 'tampered', paths: ['.codex/AGENTS.md'] });
  expect(readFileSync(`${home}/.codex/AGENTS.md`, 'utf8')).toBe('foreign-user-edit\n');
  expect(readFileSync(`${home}/.claude/CLAUDE.md`, 'utf8')).toBe('before-claude\n');
  expect(lstatSync(`${home}/.claude/CLAUDE.md`).mode & 0o777).toBe(0o640);
  expect(existsSync(`${home}/.config/opencode`)).toBe(false);
  expect(existsSync(`${home}/${PENDING}`)).toBe(true);
});

test('late concurrent edit after source.json triggers automatic rollback, preserves foreign file and holds', () => {
  expect(runSyncTx(home, { remoteFiles: { 'core.md': 'Rev A.\n' }, commit: C1 }).action).toBe('applied');
  const beforeOutputs = Object.fromEntries(FILES.map(([p]) => [p, readFileSync(`${home}/${p}`, 'utf8')]));
  const beforeManifest = readFileSync(`${home}/${MANIFEST}`, 'utf8');
  const beforeSource = readFileSync(`${home}/${SOURCE}`, 'utf8');

  const res = runSyncTx(home, {
    remoteFiles: { 'core.md': 'Rev B.\n' }, commit: C2,
    afterWrite(path) { if (path === SOURCE) writeFileSync(`${home}/${PROFILE}/core.md`, 'Mutated late.\n', { mode: 0o600 }); },
  });
  expect(res.action).toBe('held');
  expect(res.gaps.join('\n')).toContain(`${PROFILE}/core.md`);
  expect(readFileSync(`${home}/${PROFILE}/core.md`, 'utf8')).toBe('Mutated late.\n');
  for (const [p] of FILES) expect(readFileSync(`${home}/${p}`, 'utf8')).toBe(beforeOutputs[p]);
  expect(readFileSync(`${home}/${MANIFEST}`, 'utf8')).toBe(beforeManifest);
  expect(readFileSync(`${home}/${SOURCE}`, 'utf8')).toBe(beforeSource);
  expect(existsSync(`${home}/${PENDING}`)).toBe(true);
  expect(context.recoverContext(home, { apply: true, isAlive: () => false }))
    .toMatchObject({ action: 'held', state: 'tampered', paths: [`${PROFILE}/core.md`] });
});

test('special dir modes (2755, 1755) hold before any write; 0755 and 0700 round-trip exactly', () => {
  for (const specialMode of [0o2755, 0o1755]) {
    resetHome();
    put(SENTINEL, SENTINEL_TEXT);
    expect(runSyncTx(home, { remoteFiles: { 'core.md': 'Seed.\n', 'hosts/io.md': CARD_IO }, commit: C1 }).action).toBe('applied');
    const hostsDir = `${home}/${PROFILE}/hosts`;
    setMode(hostsDir, specialMode);
    expect(lstatSync(hostsDir).mode & 0o7777).toBe(specialMode);
    expect(sameDir(lstatSync(hostsDir), { mode: 0o755, gid: lstatSync(hostsDir).gid })).toBe(false);
    const beforeState = observeState(home), beforeDoc = doctorSnap(runMode('doctor', home));
    const res = spawnDriver('sync', home, { remoteFiles: { 'core.md': 'Next.\n' }, commit: C2 }, { AX_LOG_OPS: '1' });
    expect(res.result).toMatchObject({ action: 'held' });
    expect(res.result.gaps.join('\n')).toContain(`${PROFILE}/hosts: special directory mode not supported`);
    expect(res.ops).toEqual([]);
    expect(observeState(home)).toEqual(beforeState);
    expect(doctorSnap(runMode('doctor', home))).toEqual(beforeDoc);
  }

  for (const okMode of [0o755, 0o700]) {
    resetHome();
    const seed = () => {
      expect(runSyncTx(home, { remoteFiles: { 'core.md': 'Seed.\n', 'hosts/io.md': CARD_IO }, commit: C1 }).action).toBe('applied');
      chmodSync(`${home}/${PROFILE}/hosts`, okMode);
    };
    const expectedGid = (() => { seed(); return lstatSync(`${home}/${PROFILE}/hosts`).gid; })();
    const res = runSyncTx(home, {
      remoteFiles: { 'core.md': 'Next.\n' }, commit: C2,
      afterWrite(path) { if (path === MANIFEST) throw new Error('abort-before-source'); },
    });
    expect(res.action).toBe('held');
    expect(lstatSync(`${home}/${PROFILE}/hosts`).mode & 0o7777).toBe(okMode);
    expect(lstatSync(`${home}/${PROFILE}/hosts`).gid).toBe(expectedGid);
    expect(existsSync(`${home}/${LOCK}`)).toBe(false);

    resetHome();
    killAtRename('sync', '/manifest.json', seed, { remoteFiles: { 'core.md': 'Next.\n' }, commit: C2 });
    expect(runCli(['recover', '--apply', '--json'], 0).json).toMatchObject({ action: 'applied', state: 'rollback' });
    expect(lstatSync(`${home}/${PROFILE}/hosts`).mode & 0o7777).toBe(okMode);
    expect(lstatSync(`${home}/${PROFILE}/hosts`).gid).toBe(expectedGid);
    expect(existsSync(`${home}/${LOCK}`)).toBe(false);
  }

  // Live special-bit directory at allAfter holds before any write instead of falsely committing.
  resetHome();
  killAtRename('install', '/manifest.json', () => put(`${PROFILE}/core.md`, 'Special check.\n'));
  setMode(`${home}/.claude`, 0o2755);
  expect(runCli(['recover', '--json'], 2).json)
    .toMatchObject({ action: 'held', state: 'held', paths: ['.claude'], gaps: ['.claude: special directory mode not supported'] });
  const rec = spawnDriver('recover', home, {}, { AX_LOG_OPS: '1' });
  expect(rec.result).toMatchObject({ action: 'held', state: 'held', paths: ['.claude'], gaps: ['.claude: special directory mode not supported'] });
  expect(rec.ops).toEqual([]);
  expect(lstatSync(`${home}/.claude`).mode & 0o7777).toBe(0o2755);
});
