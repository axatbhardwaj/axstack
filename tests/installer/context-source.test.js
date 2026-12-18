import { afterEach, beforeEach, expect, test } from 'bun:test';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, readFileSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import * as context from '../../src/context.js';
import { CLI, OUTPUTS, PROFILE, STATE, card, createSyncFixture, putFile, treeSnapshot } from './context-gh-fixture.js';

const PRELOAD = `${import.meta.dir}/context-fs-preload.js`;
let fx;

function spawnSyncPreload(targetHome, args, envExtra = {}) {
  const res = Bun.spawnSync([process.execPath, '--preload', PRELOAD, CLI, 'context', ...args], {
    env: { HOME: targetHome, PATH: `${fx.binDir}:${Bun.env.PATH}`, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...envExtra },
    stdout: 'pipe', stderr: 'pipe',
  });
  const out = res.stdout.toString();
  return { code: res.exitCode, out, ops: out.split('\n').filter(l => l.startsWith('OP:')) };
}

beforeEach(() => {
  fx = createSyncFixture('axstack-src-');
  fx.writeBinding();
  fx.writeFakeGh();
});
afterEach(() => { fx?.cleanup(); });

test('preview writes nothing, apply writes 0600 sources and all outputs, repeat writes nothing', () => {
  const { commit: c1 } = fx.commitTree({
    'core.md': 'Core rules.\n', 'modules/design.md': '---\nwhen: Design\n---\nKeep it small.\n',
  });
  const before = treeSnapshot(fx.home);
  const prev = fx.runCli(['sync', '--json']);
  expect(prev.code).toBe(0);
  expect(prev.json).toMatchObject({ action: 'preview', commit: c1 });
  expect(treeSnapshot(fx.home)).toEqual(before);

  const applied = fx.runCli(['sync', '--apply', '--json']);
  expect(applied.code).toBe(0);
  expect(applied.json).toMatchObject({ action: 'applied', commit: c1 });
  for (const p of [`${PROFILE}/core.md`, `${PROFILE}/modules/design.md`, `${STATE}/source.json`]) {
    expect(lstatSync(`${fx.home}/${p}`).mode & 0o777).toBe(0o600);
  }
  for (const out of OUTPUTS) expect(readFileSync(`${fx.home}/${out}`, 'utf8')).toContain('Core rules.');

  const afterApply = treeSnapshot(fx.home);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'unchanged' } });
  expect(treeSnapshot(fx.home)).toEqual(afterApply);

  const { commit: c2 } = fx.commitTree({ 'core.md': 'Updated rules.\n' });
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { commit: c2 } });
  expect(existsSync(`${fx.home}/${PROFILE}/modules`)).toBe(false);
  expect(fx.runCli(['sync', '--apply', '--revision', c1, '--json']))
    .toMatchObject({ code: 0, json: { commit: c1, previousCommit: c2 } });
  expect(readFileSync(`${fx.home}/${PROFILE}/core.md`, 'utf8')).toBe('Core rules.\n');
});

test('adoption proceeds only on byte-identical sources and tightens modes to 0600', () => {
  const ops = '---\nwhen: Ops\n---\nOps body.\n';
  fx.commitTree({ 'core.md': 'Adopted core.\n', 'modules/ops.md': ops });
  putFile(fx.home, `${PROFILE}/core.md`, 'Different core.\n', 0o644);
  putFile(fx.home, `${PROFILE}/modules/ops.md`, ops, 0o644);
  const beforeBad = treeSnapshot(fx.home);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 2, json: { action: 'held' } });
  expect(treeSnapshot(fx.home)).toEqual(beforeBad);

  putFile(fx.home, `${PROFILE}/core.md`, 'Adopted core.\n', 0o644);
  rmSync(`${fx.home}/${PROFILE}/modules/ops.md`);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 2, json: { action: 'held' } });

  putFile(fx.home, `${PROFILE}/modules/ops.md`, ops, 0o644);
  putFile(fx.home, `${PROFILE}/extra.md`, 'unmanaged\n', 0o644);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 2, json: { action: 'held' } });
  rmSync(`${fx.home}/${PROFILE}/extra.md`);

  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'applied' } });
  expect(lstatSync(`${fx.home}/${PROFILE}/core.md`).mode & 0o777).toBe(0o600);
  expect(lstatSync(`${fx.home}/${PROFILE}/modules/ops.md`).mode & 0o777).toBe(0o600);
  expect(existsSync(`${fx.home}/${STATE}/source.json`)).toBe(true);
});

test('doctor reports every source and hostCard state with exact exit codes', () => {
  const doc = (hostname = 'io', opts = {}) =>
    context.runContext(fx.home, 'doctor', false, undefined, hostname, { run: fx.runGh, ...opts });
  putFile(fx.home, `${PROFILE}/core.md`, 'Core.\n');
  expect(context.runContext(fx.home, 'install', true, undefined, 'io').action).toBe('applied');
  expect(doc('io')).toMatchObject({ action: 'current', source: 'unmanaged', hostCard: 'absent', gaps: [] });

  for (const p of [PROFILE, STATE, ...OUTPUTS]) rmSync(`${fx.home}/${p}`, { recursive: true, force: true });
  const { commit: c1 } = fx.commitTree({ 'core.md': 'Core.\n', 'hosts/io.md': card('io') });
  expect(context.runContextSync({ home: fx.home, apply: true, hostname: 'io', run: fx.runGh }).action).toBe('applied');
  expect(doc('io')).toMatchObject({ action: 'current', source: 'current', hostCard: 'present', gaps: [] });
  expect(context.runContext(fx.home, 'install', true, undefined, 'ghost').action).toBe('applied');
  expect(doc('ghost')).toMatchObject({ action: 'held', source: 'current', hostCard: 'missing' });
  expect(context.runContext(fx.home, 'install', true, undefined, 'io').action).toBe('applied');
  expect(doc('io', { offline: true })).toMatchObject({ action: 'held', source: 'unknown', hostCard: 'present' });

  fx.commitTree({ 'core.md': 'Core v2.\n', 'hosts/io.md': card('io') });
  expect(doc('io')).toMatchObject({ action: 'held', source: 'behind', hostCard: 'present' });
  const savedOut0 = readFileSync(`${fx.home}/${OUTPUTS[0]}`, 'utf8');
  writeFileSync(`${fx.home}/${OUTPUTS[0]}`, 'outdated\n', { mode: 0o600 });
  expect(doc('io')).toMatchObject({ action: 'held', source: 'pending-render', hostCard: 'present' });
  writeFileSync(`${fx.home}/${PROFILE}/core.md`, 'Edited.\n', { mode: 0o600 });
  expect(doc('io')).toMatchObject({ action: 'held', source: 'locally-modified', hostCard: 'present' });
  mkdirSync(`${fx.home}/${STATE}/writer`, { recursive: true, mode: 0o700 });
  expect(doc('io')).toMatchObject({ action: 'held', source: 'interrupted', hostCard: 'present' });
  rmSync(`${fx.home}/${STATE}/writer`, { recursive: true, force: true });

  expect(fx.commitTree({ 'core.md': 'No hosts.\n' }).commit).not.toBe(c1);
  writeFileSync(`${fx.home}/${PROFILE}/core.md`, 'Core.\n', { mode: 0o600 });
  writeFileSync(`${fx.home}/${OUTPUTS[0]}`, savedOut0, { mode: 0o600 });
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'applied' } });
  expect(fx.runCli(['doctor', '--json'])).toMatchObject({
    code: 0, json: { action: 'current', source: 'current', hostCard: 'absent', gaps: [] },
  });
  expect(fx.runCli(['doctor', '--offline', '--json'])).toMatchObject({ code: 2, json: { source: 'unknown' } });
});

test('hosts that are equally behind all read behind', () => {
  fx.commitTree({ 'core.md': 'Seed.\n' });
  const homes = ['h1', 'h2', 'h3', 'h4', 'h5'].map(name => {
    const h = `${fx.root}/${name}`;
    mkdirSync(h, { recursive: true, mode: 0o700 });
    fx.writeBinding(h);
    expect(fx.runCli(['sync', '--apply', '--json'], { targetHome: h })).toMatchObject({ code: 0, json: { action: 'applied' } });
    return h;
  });
  fx.commitTree({ 'core.md': 'Next.\n' });
  for (const h of homes) {
    expect(fx.runCli(['doctor', '--json'], { targetHome: h })).toMatchObject({ code: 2, json: { source: 'behind' } });
  }
});

test('invalid name, symlink, incomplete tree, corrupt same-length blob and extra file hold with no write', () => {
  const cases = [
    () => fx.commitTree({ 'core.md': 'Core.\n', 'modules/Bad_Name.md': '---\nwhen: x\n---\ny\n' }),
    () => fx.commitTree({ 'core.md': 'Core.\n', 'hosts/UPPER.md': card('io') }),
    () => fx.commitTree({ 'core.md': 'Core.\n', 'README.md': 'extra\n' }),
    () => fx.commitTree({ 'core.md': 'Core.\n' }, { path: 'legacy.md', target: 'core.md' }),
    () => fx.commitTree({ 'modules/a.md': '---\nwhen: x\n---\ny\n' }),
    () => { fx.commitTree({ 'core.md': 'Core.\n' }); fx.writeFakeGh({ truncated: true }); },
    () => { fx.commitTree({ 'core.md': 'Core.\n' }); fx.writeFakeGh({ corruptBlob: true }); },
    () => { fx.commitTree({ 'core.md': 'Core.\n' }); fx.writeFakeGh({ failBlob: true }); },
  ];
  for (const setup of cases) {
    fx.writeFakeGh();
    setup();
    const before = treeSnapshot(fx.home);
    expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 2, json: { action: 'held' } });
    expect(treeSnapshot(fx.home)).toEqual(before);
  }
  fx.writeFakeGh();
  fx.commitTree({ 'core.md': 'Core.\n' });
  expect(fx.runCli(['sync', '--apply', '--json']).code).toBe(0);
  fx.commitTree({ 'core.md': 'Core v2.\n' });

  writeFileSync(`${fx.home}/${PROFILE}/extra.md`, 'sneaky\n', { mode: 0o600 });
  const beforeExtra = treeSnapshot(fx.home);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 2, json: { action: 'held' } });
  expect(treeSnapshot(fx.home)).toEqual(beforeExtra);
  rmSync(`${fx.home}/${PROFILE}/extra.md`);

  writeFileSync(`${fx.home}/outside.md`, 'Core.\n', { mode: 0o600 });
  rmSync(`${fx.home}/${PROFILE}/core.md`);
  symlinkSync(`${fx.home}/outside.md`, `${fx.home}/${PROFILE}/core.md`);
  const beforeLink = treeSnapshot(fx.home);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 2, json: { action: 'held' } });
  expect(treeSnapshot(fx.home)).toEqual(beforeLink);
});

test('sync rollback without hosts/ leaves no empty hosts/ and pending-render keeps source.json unchanged', () => {
  const { commit: c1 } = fx.commitTree({ 'core.md': 'Seed.\n' });
  const { commit: c2 } = fx.commitTree({ 'core.md': 'Seed v2.\n', 'hosts/io.md': card('io') });
  const target = `${fx.root}/hosts-rollback`;
  const seedHosts = () => {
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true, mode: 0o700 });
    fx.writeBinding(target);
    expect(fx.runCli(['sync', '--revision', c1, '--apply', '--json'], { targetHome: target }).code).toBe(0);
  };
  seedHosts();
  const probe = spawnSyncPreload(target, ['sync', '--revision', c2, '--apply', '--json'], { AX_LOG_OPS: '1' });
  expect(probe.code).toBe(0);
  const cardOp = probe.ops.findIndex(l => l.includes(':rename:') && l.endsWith('/io.md')) + 1;
  seedHosts();
  expect(spawnSyncPreload(target, ['sync', '--revision', c2, '--apply', '--json'], { AX_KILL_AT: String(cardOp) }).code).not.toBe(0);
  expect(existsSync(`${target}/${PROFILE}/hosts`)).toBe(true);
  expect(fx.runCli(['recover', '--apply', '--json'], { targetHome: target }))
    .toMatchObject({ code: 0, json: { action: 'applied', state: 'rollback' } });
  expect(existsSync(`${target}/${PROFILE}/hosts`)).toBe(false);
  expect(fx.runCli(['doctor', '--offline', '--json'], { targetHome: target })).toMatchObject({
    code: 2, json: { hostCard: 'absent' },
  });

  // Pending-render recovery keeps source.json untouched and commits cleanly.
  const pend = `${fx.root}/pending-render`;
  const seedPend = () => {
    rmSync(pend, { recursive: true, force: true });
    mkdirSync(pend, { recursive: true, mode: 0o700 });
    fx.writeBinding(pend);
    expect(fx.runCli(['sync', '--revision', c1, '--apply', '--json'], { targetHome: pend }).code).toBe(0);
    expect(fx.runCli(['uninstall', '--apply', '--json'], { targetHome: pend }).code).toBe(0);
    expect(fx.runCli(['doctor', '--json'], { targetHome: pend })).toMatchObject({ code: 2, json: { source: 'pending-render' } });
  };
  seedPend();
  const srcBefore = readFileSync(`${pend}/${STATE}/source.json`, 'utf8');
  const pOps = spawnSyncPreload(pend, ['sync', '--revision', c1, '--apply', '--json'], { AX_LOG_OPS: '1' }).ops;
  expect(pOps.some(l => l.endsWith('/manifest.json'))).toBe(true);
  expect(pOps.some(l => l.endsWith('/source.json'))).toBe(false);
  const claudeOp = pOps.findIndex(l => l.includes(':rename:') && l.endsWith('/CLAUDE.md')) + 1;
  seedPend();
  expect(spawnSyncPreload(pend, ['sync', '--revision', c1, '--apply', '--json'], { AX_KILL_AT: String(claudeOp) }).code).not.toBe(0);
  expect(fx.runCli(['recover', '--apply', '--json'], { targetHome: pend }))
    .toMatchObject({ code: 0, json: { action: 'applied', state: 'rollback' } });
  expect(readFileSync(`${pend}/${STATE}/source.json`, 'utf8')).toBe(srcBefore);
  expect(fx.runCli(['sync', '--revision', c1, '--apply', '--json'], { targetHome: pend }).code).toBe(0);
  expect(readFileSync(`${pend}/${STATE}/source.json`, 'utf8')).toBe(srcBefore);
});

test('first-entry mode correction interrupted right after pending.json reports rollback', () => {
  fx.commitTree({ 'core.md': 'Core.\n', 'modules/m.md': '---\nwhen: M\n---\nBody.\n' });
  const target = `${fx.root}/first-entry`;
  const seed = () => {
    rmSync(target, { recursive: true, force: true });
    mkdirSync(target, { recursive: true, mode: 0o700 });
    fx.writeBinding(target);
    expect(fx.runCli(['sync', '--apply', '--json'], { targetHome: target }).code).toBe(0);
    chmodSync(`${target}/${PROFILE}/core.md`, 0o644);
  };
  seed();
  const ops = spawnSyncPreload(target, ['sync', '--apply', '--json'], { AX_LOG_OPS: '1' }).ops;
  const pendOp = ops.findIndex(l => l.includes(':rename:') && l.endsWith('/pending.json')) + 1;
  seed();
  expect(spawnSyncPreload(target, ['sync', '--apply', '--json'], { AX_KILL_AT: String(pendOp) }).code).not.toBe(0);
  expect(fx.runCli(['recover', '--json'], { targetHome: target })).toMatchObject({ code: 0, json: { action: 'preview', state: 'rollback' } });
  expect(fx.runCli(['recover', '--apply', '--json'], { targetHome: target })).toMatchObject({ code: 0, json: { action: 'applied', state: 'rollback' } });
  expect(lstatSync(`${target}/${PROFILE}/core.md`).mode & 0o777).toBe(0o644);
});

test('source-only sync refreshes restore boundary so restore preserves outputs, repeat stays write-free', () => {
  const { commit: c1 } = fx.commitTree({
    'core.md': 'Core.\n', 'modules/design.md': '---\nwhen: Design\n---\nBody v1.\n',
  });
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'applied', commit: c1 } });
  const outputs = Object.fromEntries(OUTPUTS.map(p => [p, readFileSync(`${fx.home}/${p}`, 'utf8')]));

  const { commit: c2 } = fx.commitTree({
    'core.md': 'Core.\n', 'modules/design.md': '---\nwhen: Design\n---\nBody v2.\n',
  });
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'applied', commit: c2 } });
  const afterSecond = treeSnapshot(fx.home);
  expect(fx.runCli(['sync', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'unchanged', commit: c2 } });
  expect(treeSnapshot(fx.home)).toEqual(afterSecond);

  expect(fx.runCli(['restore', '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'unchanged' } });
  for (const p of OUTPUTS) expect(readFileSync(`${fx.home}/${p}`, 'utf8')).toBe(outputs[p]);
  expect(fx.runCli(['doctor', '--json'])).toMatchObject({ code: 0, json: { action: 'current', source: 'current' } });
});

test('source added during sync is preserved as foreign, reported, held and rolled back', () => {
  const m1 = '---\nwhen: One\n---\nFirst.\n', m2 = '---\nwhen: One\n---\nSecond.\n';
  const extra = '---\nwhen: Extra\n---\nAdded mid-sync.\n', late = '---\nwhen: Late\n---\nAdded late.\n';
  fx.commitTree({ 'core.md': 'Core v1.\n', 'modules/one.md': m1 });
  expect(fx.runCli(['sync', '--apply', '--json']).code).toBe(0);
  const beforeOut = Object.fromEntries(OUTPUTS.map(p => [p, readFileSync(`${fx.home}/${p}`, 'utf8')]));
  const beforeManifest = readFileSync(`${fx.home}/${STATE}/manifest.json`, 'utf8');
  const beforeSource = readFileSync(`${fx.home}/${STATE}/source.json`, 'utf8');

  fx.commitTree({ 'core.md': 'Core v2.\n', 'modules/one.md': m2 });
  const mid = context.runContextSync({
    home: fx.home, apply: true, hostname: 'io', run: fx.runGh,
    afterWrite(p) { if (p === `${PROFILE}/core.md`) putFile(fx.home, `${PROFILE}/modules/extra.md`, extra); },
  });
  expect(mid.action).toBe('held');
  expect(mid.gaps.join('\n')).toContain(`${PROFILE}/modules/extra.md`);
  expect(readFileSync(`${fx.home}/${PROFILE}/modules/extra.md`, 'utf8')).toBe(extra);
  expect(readFileSync(`${fx.home}/${PROFILE}/core.md`, 'utf8')).toBe('Core v1.\n');
  expect(readFileSync(`${fx.home}/${PROFILE}/modules/one.md`, 'utf8')).toBe(m1);
  for (const p of OUTPUTS) expect(readFileSync(`${fx.home}/${p}`, 'utf8')).toBe(beforeOut[p]);
  expect(readFileSync(`${fx.home}/${STATE}/manifest.json`, 'utf8')).toBe(beforeManifest);
  expect(readFileSync(`${fx.home}/${STATE}/source.json`, 'utf8')).toBe(beforeSource);
  expect(existsSync(`${fx.home}/${STATE}/writer/pending.json`)).toBe(true);

  rmSync(`${fx.home}/${PROFILE}/modules/extra.md`);
  expect(context.recoverContext(fx.home, { apply: true, isAlive: () => false }))
    .toMatchObject({ action: 'applied', state: 'rollback' });
  const lateRes = context.runContextSync({
    home: fx.home, apply: true, hostname: 'io', run: fx.runGh,
    afterWrite(p) { if (p === `${STATE}/source.json`) putFile(fx.home, `${PROFILE}/modules/late.md`, late); },
  });
  expect(lateRes.action).toBe('held');
  expect(lateRes.gaps.join('\n')).toContain(`${PROFILE}/modules/late.md`);
  expect(readFileSync(`${fx.home}/${PROFILE}/modules/late.md`, 'utf8')).toBe(late);
  expect(readFileSync(`${fx.home}/${PROFILE}/core.md`, 'utf8')).toBe('Core v1.\n');
  expect(readFileSync(`${fx.home}/${PROFILE}/modules/one.md`, 'utf8')).toBe(m1);
  for (const p of OUTPUTS) expect(readFileSync(`${fx.home}/${p}`, 'utf8')).toBe(beforeOut[p]);
  expect(readFileSync(`${fx.home}/${STATE}/manifest.json`, 'utf8')).toBe(beforeManifest);
  expect(readFileSync(`${fx.home}/${STATE}/source.json`, 'utf8')).toBe(beforeSource);
  expect(existsSync(`${fx.home}/${STATE}/writer/pending.json`)).toBe(true);
});

test('sync preview and apply hold on 2755 and 1755 hosts/ with zero writes and doctor unchanged', () => {
  const setSpecial = (p, m) => {
    chmodSync(p, m);
    if ((lstatSync(p).mode & 0o7777) !== m) expect(Bun.spawnSync(['chmod', m.toString(8).padStart(4, '0'), p]).exitCode).toBe(0);
  };
  const { commit: c1 } = fx.commitTree({ 'core.md': 'Seed.\n', 'hosts/io.md': card('io') });
  expect(fx.runCli(['sync', '--revision', c1, '--apply', '--json'])).toMatchObject({ code: 0, json: { action: 'applied' } });
  const { commit: c2 } = fx.commitTree({ 'core.md': 'Next.\n' });
  const hostsDir = `${fx.home}/${PROFILE}/hosts`;
  for (const specialMode of [0o2755, 0o1755]) {
    setSpecial(hostsDir, specialMode);
    const snap = treeSnapshot(fx.home);
    const docBefore = fx.runCli(['doctor', '--json']);
    for (const args of [['sync', '--revision', c2, '--json'], ['sync', '--revision', c2, '--apply', '--json']]) {
      const res = fx.runCli(args);
      expect(res.code).toBe(2);
      expect(res.json.action).toBe('held');
      expect(res.json.gaps.join('\n')).toContain(`${PROFILE}/hosts: special directory mode not supported`);
    }
    expect(treeSnapshot(fx.home)).toEqual(snap);
    expect(fx.runCli(['doctor', '--json'])).toEqual(docBefore);
  }
});

test('help documents sync, recover, doctor flags and side effects and rejects bad args', () => {
  const help = fx.runCli(['--help']).out;
  for (const token of ['sync', 'recover', '--revision', '--offline', 'source.json', 'repos.json', '60s']) {
    expect(help).toContain(token);
  }
  for (const bad of [
    ['sync', '--revision'], ['sync', '--revision', '--apply'], ['sync', '--offline'],
    ['recover', '--offline'], ['recover', '--revision', 'main'], ['doctor', '--offline', '--offline'],
  ]) expect(fx.runCli(bad).code).toBe(1);
});
