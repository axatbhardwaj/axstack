import { afterAll, beforeAll, expect, test } from 'bun:test';
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { SENTINEL, SENTINEL_TEXT, doctorSnap, observeState, putSeed, runMode, spawnDriver } from './context-sync-driver.js';
import { makeTempRoot } from './helpers.js';

const DRIVER = `${import.meta.dir}/context-sync-driver.js`;
const PROFILE = '.config/axstack/context';
const C1 = '1'.repeat(40), C2 = '2'.repeat(40);
const CARD_IO = '---\nhost: io\nrole: worker\nsummary: io box\naccepts: heavy-cpu\ndenies: teams-read\n---\n- Check io.\n';
const WORKERS = 12;

let suiteRoot;
beforeAll(() => { suiteRoot = makeTempRoot('axstack-crash-'); });
afterAll(() => { if (suiteRoot && existsSync(suiteRoot)) rmSync(suiteRoot, { recursive: true, force: true }); });

async function runShardProc(payloadPath) {
  const proc = Bun.spawn([process.execPath, DRIVER, 'shard', payloadPath], {
    env: { ...Bun.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, stdout: 'pipe', stderr: 'pipe',
  });
  const [stdout, stderr, exitCode] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  const line = stdout.split('\n').find(l => l.startsWith('SHARD:'));
  if (exitCode !== 0 || !line) throw new Error(`Shard failed (exit ${exitCode}): ${stderr || stdout}`);
  return JSON.parse(line.slice('SHARD:'.length));
}

function defineScenarios() {
  const initSync = (dir, remoteFiles, commit) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    putSeed(dir, SENTINEL, SENTINEL_TEXT);
    expect(runMode('sync', dir, { remoteFiles, commit }).action).toBe('applied');
  };
  return [
    {
      name: '0644-adoption', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'Adopt core.\n' }, commit: C1 },
      seed(dir) { mkdirSync(dir, { recursive: true, mode: 0o700 }); putSeed(dir, SENTINEL, SENTINEL_TEXT); putSeed(dir, `${PROFILE}/core.md`, 'Adopt core.\n', 0o644); },
    },
    {
      name: '0755-hosts-shrink', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'Shrunk.\n' }, commit: C2 },
      seed(dir) { initSync(dir, { 'core.md': 'Seed.\n', 'hosts/io.md': CARD_IO }, C1); chmodSync(`${dir}/${PROFILE}/hosts`, 0o755); },
    },
    {
      name: 'empty-preexisting-hosts', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'Core v2.\n' }, commit: C2 },
      seed(dir) { initSync(dir, { 'core.md': 'Seed.\n' }, C1); mkdirSync(`${dir}/${PROFILE}/hosts`, { mode: 0o755 }); chmodSync(`${dir}/${PROFILE}/hosts`, 0o755); },
    },
    {
      name: 'fresh-install', mode: 'install', depth: 1, spec: {},
      seed(dir) { mkdirSync(dir, { recursive: true, mode: 0o700 }); putSeed(dir, SENTINEL, SENTINEL_TEXT); putSeed(dir, `${PROFILE}/core.md`, 'Fresh local core.\n', 0o600); },
    },
    {
      name: 'dirs-only-sync', mode: 'sync', depth: 2, spec: { remoteFiles: { 'core.md': 'Dirs only.\n' }, commit: C1 },
      seed(dir) { initSync(dir, { 'core.md': 'Dirs only.\n' }, C1); mkdirSync(`${dir}/${PROFILE}/hosts`, { mode: 0o755 }); chmodSync(`${dir}/${PROFILE}/hosts`, 0o755); },
    },
    {
      name: 'final-entry-failure', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'After final fail.\n' }, commit: C2 },
      seed(dir) { initSync(dir, { 'core.md': 'Before final fail.\n' }, C1); },
    },
  ];
}

async function exerciseScenario(sc) {
  const started = Date.now();
  const workBase = `${suiteRoot}/run-${sc.name}`;
  mkdirSync(workBase, { recursive: true, mode: 0o700 });
  const followUp = { mode: sc.mode, spec: sc.spec };

  const dir0 = `${workBase}/slot-0`, base0 = `${workBase}/base-0`;
  sc.seed(dir0);
  cpSync(dir0, base0, { recursive: true });
  const allBefore0 = observeState(dir0);
  const probe = spawnDriver(sc.mode, dir0, sc.spec, { AX_LOG_OPS: '1' });
  expect(probe.result?.action).toBe('applied');
  const forwardOps = probe.ops;
  const pendingUnlinkIdx = forwardOps.findIndex(op => op.includes(':unlink:') && op.endsWith('/writer/pending.json'));
  const preCleanup = pendingUnlinkIdx > 0 ? forwardOps.slice(0, pendingUnlinkIdx) : forwardOps;
  const throwPoint = preCleanup.map((op, i) => (op.includes(':rename:') || op.includes(':rmdir:')) ? i + 1 : 0).filter(Boolean).at(-1);
  rmSync(dir0, { recursive: true, force: true });
  cpSync(base0, dir0, { recursive: true });
  const rbProbe = spawnDriver(sc.mode, dir0, sc.spec, { AX_LOG_OPS: '1', AX_THROW_AT: String(throwPoint) });
  expect(rbProbe.result?.action).toBe('held');
  expect(observeState(dir0)).toEqual(allBefore0);
  const caughtRollbackOps = rbProbe.postOps.length;
  expect(caughtRollbackOps).toBeGreaterThan(0);

  const allTasks = [
    ...Array.from({ length: forwardOps.length }, (_, i) => ({ tag: `fwd-${i + 1}`, depth: sc.depth, env: { AX_KILL_AT: String(i + 1) } })),
    ...Array.from({ length: caughtRollbackOps }, (_, i) => ({ tag: `rb-${i + 1}`, depth: 1, env: { AX_THROW_AT: String(throwPoint), AX_KILL_AFTER_THROW: String(i + 1) } })),
  ];
  const buckets = Array.from({ length: Math.min(WORKERS, allTasks.length) }, () => []);
  allTasks.forEach((task, i) => { buckets[i % buckets.length].push(task); });

  const shardPayloads = buckets.map((tasks, s) => {
    const dir = `${workBase}/slot-${s}`, base = `${workBase}/base-${s}`;
    if (s > 0) { sc.seed(dir); cpSync(dir, base, { recursive: true }); }
    else { rmSync(dir, { recursive: true, force: true }); cpSync(base, dir, { recursive: true }); }
    const allBeforeJson = JSON.stringify(observeState(dir));
    const doctorBefore = doctorSnap(runMode('doctor', dir));
    expect(runMode(sc.mode, dir, sc.spec).action).toBe('applied');
    const allAfterJson = JSON.stringify(observeState(dir));
    const doctorAfter = doctorSnap(runMode('doctor', dir));
    const payloadPath = `${workBase}/shard-${s}.json`;
    writeFileSync(payloadPath, JSON.stringify({
      name: sc.name, mode: sc.mode, spec: sc.spec, dir, base,
      saved1: `${workBase}/saved1-${s}`, saved2: `${workBase}/saved2-${s}`,
      ctx: { allBeforeJson, allAfterJson, doctorBefore, doctorAfter, followUp }, tasks,
    }));
    return payloadPath;
  });

  const totals = await Promise.all(shardPayloads.map(runShardProc));
  rmSync(workBase, { recursive: true, force: true });
  return {
    scenario: sc.name, forwardOps: forwardOps.length, caughtRollbackOps,
    recoverL1Runs: totals.reduce((a, b) => a + b.recoverL1Runs, 0),
    recoverL2Runs: totals.reduce((a, b) => a + b.recoverL2Runs, 0),
    totalStates: 1 + totals.reduce((a, b) => a + b.totalStates, 0),
    ms: Date.now() - started,
  };
}

test('crash harness: all 6 scenarios converge across forward, caught-rollback and nested recovery kills', async () => {
  const failures = [];
  for (const sc of defineScenarios()) {
    try {
      const row = await exerciseScenario(sc);
      console.log(
        `CRASH_SUMMARY ${row.scenario}: fwd=${row.forwardOps} rb=${row.caughtRollbackOps} ` +
        `recL1=${row.recoverL1Runs} recL2=${row.recoverL2Runs} states=${row.totalStates} ms=${row.ms}`,
      );
      expect(row.forwardOps).toBeGreaterThan(0);
      expect(row.totalStates).toBeGreaterThan(0);
    } catch (error) {
      console.error(`CRASH_FAIL ${sc.name}: ${error?.message ?? error}`);
      failures.push(`${sc.name}: ${error?.message ?? error}`);
    }
  }
  expect(failures).toEqual([]);
}, 180_000);
