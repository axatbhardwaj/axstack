import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { SENTINEL, SENTINEL_TEXT, copyTree, doctorSnap, observeState, putSeed, runMode, spawnDriver } from './context-sync-driver.js';
import { tempDir } from './helpers.js';

const DRIVER = `${import.meta.dir}/context-sync-driver.js`, PROFILE = '.config/axstack/context';
const C1 = '1'.repeat(40), C2 = '2'.repeat(40), SHARD_IDLE_MS = 30_000;
const CARD_IO = '---\nhost: io\nrole: worker\nsummary: io box\naccepts: heavy-cpu\ndenies: teams-read\n---\n- Check io.\n';
const WORKERS = Math.max(1, Math.min(8, navigator.hardwareConcurrency || 2));
const activeProcs = new Set();
let suiteRoot, bundledDriver;

const killProc = p => { try { if (process.platform !== 'win32') process.kill(-p.pid, 'SIGKILL'); } catch {} try { p.kill('SIGKILL'); } catch {} };

async function reapAll() {
  const procs = [...activeProcs]; activeProcs.clear();
  await Promise.all(procs.map(async p => { if (p.exitCode === null) killProc(p); try { await p.exited; } catch {} }));
}

beforeAll(async () => {
  const built = await Bun.build({ entrypoints: [DRIVER], target: 'bun', external: ['node:fs'], minify: true });
  expect(built.success).toBe(true);
  const raw = await built.outputs[0].text();
  const code = raw.replace(/import\s*\{([^}]*)\}\s*from\s*["'](?:node:)?fs["']\s*;/g, (_, l) => `const {${l.replace(/\bas\b/g, ':')}} = globalThis.__AX_FS;`);
  expect(code).not.toBe(raw);
  expect(code).not.toMatch(/from\s*["'](?:node:)?fs["']/);
  suiteRoot = realpathSync(mkdtempSync(`${tempDir()}/axstack-crash-`));
  bundledDriver = `${suiteRoot}/driver.js`; writeFileSync(bundledDriver, code);
});
afterEach(reapAll);
afterAll(async () => { await reapAll(); if (suiteRoot && existsSync(suiteRoot)) rmSync(suiteRoot, { recursive: true, force: true }); });

async function runShardProc(payloadPath, label, timeoutMs = SHARD_IDLE_MS) {
  const proc = Bun.spawn([process.execPath, DRIVER, 'shard', payloadPath], {
    env: { ...Bun.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' }, detached: true, stdout: 'pipe', stderr: 'pipe',
  });
  activeProcs.add(proc);
  let timedOut = false, stdout = '', lastTag = 'start', timer;
  const reset = () => { clearTimeout(timer); timer = setTimeout(() => { timedOut = true; killProc(proc); }, timeoutMs); };
  reset();
  try {
    const readOut = (async () => {
      const dec = new TextDecoder();
      for await (const buf of proc.stdout) {
        const s = dec.decode(buf, { stream: true }); stdout += s;
        for (const m of s.matchAll(/PROG:([^\n]+)/g)) lastTag = m[1];
        reset();
      }
      stdout += dec.decode();
    })();
    const [, stderr, exitCode] = await Promise.all([readOut, new Response(proc.stderr).text(), proc.exited]);
    if (timedOut) throw new Error(`${label} (after ${lastTag}): shard stalled after ${timeoutMs}ms`);
    const line = stdout.split('\n').find(l => l.startsWith('SHARD:'));
    if (exitCode !== 0 || !line) throw new Error(`${label} (after ${lastTag}): shard failed (exit=${exitCode} signal=${proc.signalCode}): ${stderr || stdout}`);
    return JSON.parse(line.slice('SHARD:'.length));
  } finally {
    clearTimeout(timer); activeProcs.delete(proc);
    if (proc.exitCode === null) { killProc(proc); try { await proc.exited; } catch {} }
  }
}

const seedCore = (dir, text, mode) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); putSeed(dir, SENTINEL, SENTINEL_TEXT); putSeed(dir, `${PROFILE}/core.md`, text, mode); };
const initSync = (dir, remoteFiles, commit) => { mkdirSync(dir, { recursive: true, mode: 0o700 }); putSeed(dir, SENTINEL, SENTINEL_TEXT); expect(runMode('sync', dir, { remoteFiles, commit }).action).toBe('applied'); };

const SCENARIOS = [
  { name: '0644-adoption', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'Adopt core.\n' }, commit: C1 }, seed: dir => seedCore(dir, 'Adopt core.\n', 0o644), min: { partial: 14, meta: 14, rename: 14, unlink: 10, mkdir: 10, rmdir: 6, recL1: 500, recL2: 0 } },
  { name: '0755-hosts-shrink', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'Shrunk.\n' }, commit: C2 }, seed: dir => { initSync(dir, { 'core.md': 'Seed.\n', 'hosts/io.md': CARD_IO }, C1); chmodSync(`${dir}/${PROFILE}/hosts`, 0o755); }, min: { partial: 21, meta: 22, rename: 21, unlink: 5, mkdir: 2, rmdir: 3, recL1: 1000, recL2: 0 } },
  { name: 'empty-preexisting-hosts', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'Core v2.\n' }, commit: C2 }, seed: dir => { initSync(dir, { 'core.md': 'Seed.\n' }, C1); mkdirSync(`${dir}/${PROFILE}/hosts`, { mode: 0o755 }); chmodSync(`${dir}/${PROFILE}/hosts`, 0o755); }, min: { partial: 20, meta: 21, rename: 20, unlink: 4, mkdir: 2, rmdir: 3, recL1: 1000, recL2: 0 } },
  { name: 'fresh-install', mode: 'install', depth: 1, spec: {}, seed: dir => seedCore(dir, 'Fresh local core.\n', 0o600), min: { partial: 9, meta: 9, rename: 9, unlink: 9, mkdir: 10, rmdir: 6, recL1: 200, recL2: 0 } },
  { name: 'dirs-only-sync', mode: 'sync', depth: 2, spec: { remoteFiles: { 'core.md': 'Dirs only.\n' }, commit: C1 }, seed: dir => { initSync(dir, { 'core.md': 'Dirs only.\n' }, C1); mkdirSync(`${dir}/${PROFILE}/hosts`, { mode: 0o755 }); chmodSync(`${dir}/${PROFILE}/hosts`, 0o755); }, min: { partial: 2, meta: 3, rename: 2, unlink: 4, mkdir: 2, rmdir: 3, recL1: 30, recL2: 10 } },
  { name: 'final-entry-failure', mode: 'sync', depth: 1, spec: { remoteFiles: { 'core.md': 'After final fail.\n' }, commit: C2 }, seed: dir => initSync(dir, { 'core.md': 'Before final fail.\n' }, C1), min: { partial: 20, meta: 20, rename: 20, unlink: 4, mkdir: 1, rmdir: 2, recL1: 1000, recL2: 0 } },
];

function countCategories(ops) {
  const c = { partial: 0, meta: 0, rename: 0, unlink: 0, mkdir: 0, rmdir: 0 };
  for (const line of ops) {
    const op = line.split(':')[2];
    if (op === 'write-partial') c.partial += 1;
    else if (op === 'chmod' || op === 'fchmod' || op === 'chown' || op === 'fchown') c.meta += 1;
    else if (op in c) c[op] += 1;
  }
  return c;
}

function verifyShardAccounting(shards, totals, plannedTotal) {
  const seen = new Set();
  for (let i = 0; i < shards.length; i += 1) {
    const out = totals[i], expectedTags = shards[i].tags;
    if (!out || out.tasksRun !== expectedTags.length || !out.perTask || typeof out.perTask !== 'object') {
      throw new Error(`${shards[i].label}: shard ran ${out?.tasksRun ?? 'missing'} of ${expectedTags.length} tasks`);
    }
    let sum = 0;
    for (const tag of expectedTags) {
      const n = out.perTask[tag];
      if (!Number.isInteger(n) || n < 1) throw new Error(`${shards[i].label}: missing or zero count for task ${tag}`);
      sum += n;
      seen.add(tag);
    }
    if (Object.keys(out.perTask).length !== expectedTags.length || out.totalStates !== sum) {
      throw new Error(`${shards[i].label}: state count mismatch (${out.totalStates} vs ${sum})`);
    }
  }
  if (seen.size !== plannedTotal) throw new Error(`planned ${plannedTotal} tasks, accounted for ${seen.size}`);
  return seen.size;
}

async function exerciseScenario(sc) {
  const started = Date.now(), workBase = `${suiteRoot}/run-${sc.name}`, followUp = { mode: sc.mode, spec: sc.spec };
  mkdirSync(workBase, { recursive: true, mode: 0o700 });
  const dir0 = `${workBase}/slot-0`, base0 = `${workBase}/base-0`;
  sc.seed(dir0);
  copyTree(dir0, base0);
  const allBefore0 = observeState(dir0);
  const probe = spawnDriver(sc.mode, dir0, sc.spec, { AX_LOG_OPS: '1' }, { driverPath: bundledDriver, label: `${sc.name}:probe` });
  expect(probe.result?.action).toBe('applied');
  const forwardOps = probe.ops;
  const pendIdx = forwardOps.findIndex(op => op.includes(':unlink:') && op.endsWith('/writer/pending.json'));
  const preCleanup = pendIdx > 0 ? forwardOps.slice(0, pendIdx) : forwardOps;
  const throwPoint = preCleanup.map((op, i) => (op.includes(':rename:') || op.includes(':rmdir:')) ? i + 1 : 0).filter(Boolean).at(-1);
  rmSync(dir0, { recursive: true, force: true });
  copyTree(base0, dir0);
  const rbProbe = spawnDriver(sc.mode, dir0, sc.spec, { AX_LOG_OPS: '1', AX_THROW_AT: String(throwPoint) }, { driverPath: bundledDriver, label: `${sc.name}:rbProbe` });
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
  const shards = buckets.map((tasks, s) => {
    const dir = `${workBase}/slot-${s}`, base = `${workBase}/base-${s}`;
    if (s > 0) { sc.seed(dir); copyTree(dir, base); }
    else { rmSync(dir, { recursive: true, force: true }); copyTree(base, dir); }
    const allBeforeJson = JSON.stringify(observeState(dir)), doctorBefore = doctorSnap(runMode('doctor', dir));
    expect(runMode(sc.mode, dir, sc.spec).action).toBe('applied');
    const allAfterJson = JSON.stringify(observeState(dir)), doctorAfter = doctorSnap(runMode('doctor', dir));
    const payloadPath = `${workBase}/shard-${s}.json`;
    writeFileSync(payloadPath, JSON.stringify({
      name: sc.name, mode: sc.mode, spec: sc.spec, dir, base, driverPath: bundledDriver,
      saved1: `${workBase}/saved1-${s}`, saved2: `${workBase}/saved2-${s}`,
      ctx: { allBeforeJson, allAfterJson, doctorBefore, doctorAfter, followUp }, tasks,
    }));
    return { payloadPath, tags: tasks.map(t => t.tag), label: `${sc.name}:slot-${s}(${tasks[0].tag}..${tasks.at(-1).tag})` };
  });

  try {
    const totals = await Promise.all(shards.map(s => runShardProc(s.payloadPath, s.label)));
    const tasksRun = verifyShardAccounting(shards, totals, allTasks.length);
    const cats = countCategories([...forwardOps, ...rbProbe.postOps]);
    return {
      scenario: sc.name, tasksRun, plannedTasks: allTasks.length, forwardOps: forwardOps.length, caughtRollbackOps, cats,
      recoverL1Runs: totals.reduce((a, b) => a + b.recoverL1Runs, 0), recoverL2Runs: totals.reduce((a, b) => a + b.recoverL2Runs, 0),
      totalStates: 1 + totals.reduce((a, b) => a + b.totalStates, 0), ms: Date.now() - started,
    };
  } catch (error) { await reapAll(); throw error; } finally { rmSync(workBase, { recursive: true, force: true }); }
}

test('crash harness bounds hung children and shards with named timeouts and reaps them', async () => {
  expect(() => verifyShardAccounting([{ label: 's0', tags: ['fwd-1'] }], [{ tasksRun: 0, perTask: {}, totalStates: 0 }], 1))
    .toThrow('shard ran 0 of 1 tasks');
  const dir = `${suiteRoot}/hang`;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  expect(() => spawnDriver('hang', dir, { ms: 5_000 }, {}, { driverPath: bundledDriver, timeoutMs: 150, label: 'hang-scenario:state-1' }))
    .toThrow('hang-scenario:state-1: child timed out after 150ms');
  const payload = `${suiteRoot}/hang-shard.json`, pidFile = `${dir}/hang.pid`;
  writeFileSync(payload, JSON.stringify({ name: 'hang-scenario', mode: 'sync', spec: {}, dir, base: dir, saved1: dir, saved2: dir, driverPath: bundledDriver, ctx: {}, tasks: [{ mode: 'hang', spec: { ms: 5_000, pidFile } }] }));
  await expect(runShardProc(payload, 'hang-scenario:slot-0(hang-1)', 400))
    .rejects.toThrow('hang-scenario:slot-0(hang-1) (after start): shard stalled after 400ms');
  expect(activeProcs.size).toBe(0);
  await Bun.sleep(50);
  const pid = Number(readFileSync(pidFile, 'utf8'));
  expect(() => process.kill(pid, 0)).toThrow();
});

for (const sc of SCENARIOS) {
  test(`crash harness (${sc.name}): forward, caught-rollback and nested recovery kills converge`, async () => {
    const row = await exerciseScenario(sc);
    const { partial, meta, rename, unlink, mkdir, rmdir } = row.cats;
    console.log(`CRASH_SUMMARY ${row.scenario}: tasks=${row.tasksRun}/${row.plannedTasks} fwd=${row.forwardOps} rb=${row.caughtRollbackOps} partial=${partial} meta=${meta} rename=${rename} unlink=${unlink} mkdir=${mkdir} rmdir=${rmdir} recL1=${row.recoverL1Runs} recL2=${row.recoverL2Runs} states=${row.totalStates} ms=${row.ms}`);
    expect(row.tasksRun).toBe(row.plannedTasks);
    for (const [k, min] of Object.entries(sc.min)) {
      const actual = k === 'recL1' ? row.recoverL1Runs : k === 'recL2' ? row.recoverL2Runs : row.cats[k];
      expect(actual, `${sc.name}:${k}`).toBeGreaterThanOrEqual(min);
    }
  }, 150_000);
}
