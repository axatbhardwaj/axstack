// Shared test driver for context journal/recovery tests: direct import, --preload child, and OS shard worker.
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { applyContext, recoverContext } from '../../src/context-apply.js';
import { projectFile } from '../../src/context-block.js';
import { FILES, PROFILE, STATE, contextFiles } from '../../src/context-files.js';
import { parseHostCard, withHosts } from '../../src/context-hosts.js';
import { indexedCore } from '../../src/context-modules.js';
import { MANIFEST, SOURCE, encode, encodeSource, loadSource, loadState, sameFile, snapshot } from '../../src/context-state.js';
import { runContext } from '../../src/context.js';
import { hashContent } from '../../src/manifest.js';

const PRELOAD = `${import.meta.dir}/context-fs-preload.js`, SELF = import.meta.filename, CHILD_TIMEOUT_MS = 15_000;
export const SENTINEL = '.axstack-sentinel.txt', SENTINEL_TEXT = 'untouched sentinel bytes\n';
export const DRIVER_REPO = { id: 101, ownerId: 9, fullName: 'alice/axstack-context' };

export function copyTree(from, to) {
  const mode = lstatSync(from).mode & 0o777;
  if (lstatSync(from).isDirectory()) {
    mkdirSync(to, { recursive: true, mode });
    for (const name of readdirSync(from)) copyTree(`${from}/${name}`, `${to}/${name}`);
  } else writeFileSync(to, readFileSync(from), { mode });
  chmodSync(to, mode);
}

export function putSeed(home, rel, text, mode = 0o600) {
  const full = `${home}/${rel}`;
  mkdirSync(full.slice(0, full.lastIndexOf('/')), { recursive: true, mode: 0o700 });
  writeFileSync(full, text, { mode });
  chmodSync(full, mode);
}

export function runSyncTx(home, { remoteFiles, commit, removeDirs: explicitRemove, afterWrite } = {}) {
  const files = contextFiles(home), state = loadState(files), source = loadSource(files);
  const localFiles = new Map(), localDirs = new Set();
  if (files.inspect(PROFILE)) {
    for (const name of readdirSync(`${home}/${PROFILE}`).sort()) {
      if (name === 'core.md' || name === 'legacy.md') localFiles.set(name, files.read(`${PROFILE}/${name}`));
      else if (name === 'hosts' || name === 'modules') {
        localDirs.add(name);
        for (const c of readdirSync(`${home}/${PROFILE}/${name}`).sort()) localFiles.set(`${name}/${c}`, files.read(`${PROFILE}/${name}/${c}`));
      }
    }
  }
  const hostEntries = Object.entries(remoteFiles).filter(([k]) => k.startsWith('hosts/')).sort();
  const hosts = hostEntries.length ? hostEntries.map(([k, v]) => parseHostCard(k.slice('hosts/'.length), v)) : null;
  const profile = { core: remoteFiles['core.md'], modules: [], legacy: null, hosts, hostname: 'io' };
  const egid = process.getegid();
  const outputChanges = FILES.map((pair, idx) => {
    const [p] = pair, before = files.read(p), owner = state.rows[idx]?.current.owner;
    const plan = projectFile(before, owner, 'install', withHosts(indexedCore(profile, p), profile), null);
    return {
      path: p, pair, targets: files.targets(pair, !!before), before,
      after: { text: plan.text, mode: before?.mode ?? 0o600, gid: before?.gid ?? egid },
      oldSeparator: owner?.separator ?? null, separator: plan.separator,
    };
  });
  const sourceChanges = [...new Set([...localFiles.keys(), ...Object.keys(remoteFiles)])].sort().map(rel => ({
    path: `${PROFILE}/${rel}`, before: localFiles.get(rel) ?? null,
    after: rel in remoteFiles ? { text: remoteFiles[rel], mode: 0o600, gid: egid } : null,
  }));
  const removeDirs = explicitRemove ?? ['hosts', 'modules']
    .filter(d => localDirs.has(d) && !Object.keys(remoteFiles).some(k => k.startsWith(`${d}/`)))
    .map(d => `${PROFILE}/${d}`);
  const outputsChanged = outputChanges.some(c => !sameFile(c.before, c.after));
  const manifestBefore = files.read(MANIFEST);
  const manifestAfter = state.raw !== null && !outputsChanged ? manifestBefore : {
    text: encode(home, outputChanges.map(c => ({ path: c.path, before: snapshot(c.before, c.oldSeparator), after: snapshot(c.after, c.separator) })), false),
    mode: 0o600, gid: egid,
  };
  const prev = source.data ? (source.data.commit === commit ? source.data.previousCommit : source.data.commit) : null;
  const sourceBefore = files.read(SOURCE);
  const sourceAfter = {
    text: encodeSource(home, {
      repo: DRIVER_REPO, commit, previousCommit: prev,
      files: Object.fromEntries(Object.entries(remoteFiles).map(([k, v]) => [k, hashContent(v)])),
    }),
    mode: 0o600, gid: egid,
  };
  const changed = sourceChanges.some(c => !sameFile(c.before, c.after)) || outputsChanged ||
    !sameFile(manifestBefore, manifestAfter) || !sameFile(sourceBefore, sourceAfter) || removeDirs.length > 0;
  if (!changed) return { action: 'unchanged', gaps: [] };
  const gaps = [];
  try {
    applyContext(files, state, outputChanges, profile, false, afterWrite, gaps, {
      kind: 'sync', sourceChanges, sourceState: { before: sourceBefore, after: sourceAfter },
      manifestChange: { before: manifestBefore, after: manifestAfter }, removeDirs,
    });
    return { action: 'applied', gaps: [] };
  } catch { return { action: 'held', gaps }; }
}

export function runMode(mode, home, spec = {}) {
  if (mode === 'sync') return runSyncTx(home, spec);
  if (mode === 'install') return runContext(home, 'install', true, undefined, 'io');
  if (mode === 'recover') return recoverContext(home, { apply: true, now: spec.now ?? Date.now() });
  if (mode === 'doctor') return runContext(home, 'doctor', false, undefined, 'io', { offline: true });
  if (mode === 'hang') {
    if (spec.pidFile) writeFileSync(spec.pidFile, String(process.pid));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(spec.ms ?? 60_000));
    return { action: 'hung' };
  }
  throw new Error(`unknown driver mode: ${mode}`);
}

export function observeState(home) {
  const readOne = rel => {
    const st = lstatSync(`${home}/${rel}`, { throwIfNoEntry: false });
    return !st ? null : st.isDirectory() ? { dir: true, mode: st.mode & 0o777, gid: st.gid }
      : { text: readFileSync(`${home}/${rel}`, 'utf8'), mode: st.mode & 0o777, gid: st.gid };
  };
  const debris = [];
  const walk = (rel, collect) => {
    const full = rel ? `${home}/${rel}` : home, st = lstatSync(full, { throwIfNoEntry: false });
    if (!st) return null;
    if (!st.isDirectory()) return collect ? { text: readFileSync(full, 'utf8'), mode: st.mode & 0o777, gid: st.gid } : null;
    const entries = {};
    for (const name of readdirSync(full).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      if (name.includes('axstack-tmp')) debris.push(child);
      const sub = walk(child, collect && child !== '.local');
      if (collect && child !== '.local') entries[name] = sub;
    }
    return collect ? { dir: true, mode: st.mode & 0o777, gid: st.gid, entries } : null;
  };
  return {
    tree: walk('', true), manifest: readOne(MANIFEST), source: readOne(SOURCE),
    lockExists: existsSync(`${home}/${STATE}/writer`), debris: debris.sort(),
    sentinel: readFileSync(`${home}/${SENTINEL}`, 'utf8'),
  };
}

export const doctorSnap = doc => ({
  action: doc.action, source: doc.source, hostCard: doc.hostCard, statuses: doc.destinations.map(d => d.status),
});

export function spawnDriver(mode, home, spec = {}, envExtra = {}, opts = {}) {
  const timeoutMs = opts.timeoutMs ?? CHILD_TIMEOUT_MS;
  const r = Bun.spawnSync([process.execPath, '--preload', PRELOAD, opts.driverPath ?? SELF, mode, home, JSON.stringify(spec)], {
    env: { ...Bun.env, HOME: home, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...envExtra },
    stdout: 'pipe', stderr: 'pipe', timeout: timeoutMs, killSignal: 'SIGTERM',
  });
  const timedOut = r.signalCode === 'SIGTERM', stderr = r.stderr.toString();
  if (opts.label) {
    if (timedOut) throw new Error(`${opts.label}: child timed out after ${timeoutMs}ms`);
    if (opts.expectKill && r.signalCode !== 'SIGKILL') throw new Error(`${opts.label}: expected SIGKILL, got exit=${r.exitCode} signal=${r.signalCode}`);
    if (!opts.expectKill && r.exitCode !== 0) throw new Error(`${opts.label}: child failed (exit=${r.exitCode} signal=${r.signalCode}): ${stderr}`);
  }
  const lines = r.stdout.toString().split('\n'), resLine = lines.find(l => l.startsWith('RESULT:'));
  return {
    exitCode: r.exitCode, signalCode: r.signalCode, timedOut, stderr,
    ops: lines.filter(l => l.startsWith('OP:')), postOps: lines.filter(l => l.startsWith('POST:')),
    result: resLine ? JSON.parse(resLine.slice('RESULT:'.length)) : null,
  };
}

const assertEq = (a, b, msg) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg}: got ${JSON.stringify(a)} expected ${JSON.stringify(b)}`); };

function recoverUntilClean(home, label) {
  for (let i = 0; i < 5; i += 1) {
    let res = runMode('recover', home, {});
    if (res.action === 'held' && res.gaps.some(g => g.includes('60 seconds'))) {
      res = runMode('recover', home, { now: Date.now() + 65_000 });
      if (res.action !== 'applied') throw new Error(`${label}: aged recover failed`);
      return;
    }
    if (!['applied', 'unchanged'].includes(res.action)) throw new Error(`${label}: recover held: ${JSON.stringify(res)}`);
    if (!existsSync(`${home}/${STATE}/writer`)) return;
  }
  throw new Error(`${label}: recover did not converge`);
}

function assertConverged(home, ctx, label, expectedState = null, logSecond = false, driverPath = SELF) {
  const actual = observeState(home);
  assertEq(actual.lockExists, false, `${label}: lock remains`);
  assertEq(actual.debris, [], `${label}: debris remains`);
  assertEq(actual.sentinel, SENTINEL_TEXT, `${label}: sentinel changed`);
  const isBefore = JSON.stringify(actual) === ctx.allBeforeJson, isAfter = JSON.stringify(actual) === ctx.allAfterJson;
  if (!isBefore && !isAfter) throw new Error(`${label}: diverged`);
  if (expectedState === 'committed' && !isAfter) throw new Error(`${label}: false committed`);
  if (expectedState === 'rollback' && !isBefore) throw new Error(`${label}: false rollback`);
  assertEq(doctorSnap(runMode('doctor', home)), isBefore ? ctx.doctorBefore : ctx.doctorAfter, `${label}: doctor mismatch`);
  if (logSecond) {
    const s2 = spawnDriver('recover', home, {}, { AX_LOG_OPS: '1' }, { driverPath, label: `${label}:second-recover` });
    if (s2.result?.action !== 'unchanged' || s2.result?.state !== 'clean' || s2.ops.length !== 0) {
      throw new Error(`${label}: second recover mutated (${s2.ops.length} ops)`);
    }
  } else {
    const stBefore = lstatSync(`${home}/${STATE}`, { throwIfNoEntry: false, bigint: true })?.ctimeNs ?? null;
    const s2 = runMode('recover', home);
    if (s2.action !== 'unchanged' || s2.state !== 'clean') throw new Error(`${label}: second recover ${JSON.stringify(s2)}`);
    if ((lstatSync(`${home}/${STATE}`, { throwIfNoEntry: false, bigint: true })?.ctimeNs ?? null) !== stBefore) throw new Error(`${label}: touched state`);
    assertEq(observeState(home), actual, `${label}: second recover mutated`);
  }
  const next = runMode(ctx.followUp.mode, home, ctx.followUp.spec);
  if (!['applied', 'unchanged'].includes(next.action)) throw new Error(`${label}: follow-up held: ${JSON.stringify(next)}`);
}

function runShard({ name, mode, spec, dir, base, saved1, saved2, ctx, tasks, driverPath }) {
  const restore = (from, to) => { rmSync(to, { recursive: true, force: true }); copyTree(from, to); };
  let totalStates = 0, recoverL1Runs = 0, recoverL2Runs = 0;
  function exhaust(tag, depth) {
    restore(dir, saved1);
    const recProbe = spawnDriver('recover', dir, {}, { AX_LOG_OPS: '1' }, { driverPath, label: `${name}:${tag}:recProbe` });
    if (recProbe.result?.action === 'held' && recProbe.result.gaps.some(g => g.includes('60 seconds'))) {
      if (spawnDriver('recover', dir, { now: Date.now() + 65_000 }, { AX_LOG_OPS: '1' }, { driverPath, label: `${name}:${tag}:aged` }).result?.action !== 'applied') {
        throw new Error(`${name}:${tag}: aged failed`);
      }
      assertConverged(dir, ctx, `${name}:${tag}:aged`, null, true, driverPath);
      totalStates += 1;
      return;
    }
    if (!['applied', 'unchanged'].includes(recProbe.result?.action)) throw new Error(`${name}:${tag}: ${JSON.stringify(recProbe.result)}`);
    assertConverged(dir, ctx, `${name}:${tag}`, recProbe.result.state, true, driverPath);
    totalStates += 1;
    for (let rk = 1; rk <= recProbe.ops.length; rk += 1) {
      recoverL1Runs += 1;
      restore(saved1, dir);
      spawnDriver('recover', dir, {}, { AX_KILL_AT: String(rk) }, { driverPath, label: `${name}:${tag}:rk${rk}`, expectKill: true });
      if (depth >= 2) {
        restore(dir, saved2);
        const p2 = spawnDriver('recover', dir, {}, { AX_LOG_OPS: '1' }, { driverPath, label: `${name}:${tag}:rk${rk}:p2` });
        const p2Ops = p2.result?.action === 'held' ? 0 : p2.ops.length;
        for (let r2k = 1; r2k <= p2Ops; r2k += 1) {
          recoverL2Runs += 1;
          restore(saved2, dir);
          spawnDriver('recover', dir, {}, { AX_KILL_AT: String(r2k) }, { driverPath, label: `${name}:${tag}:rk${rk}:r2k${r2k}`, expectKill: true });
          recoverUntilClean(dir, `${name}:${tag}:rk${rk}:r2k${r2k}`);
          assertConverged(dir, ctx, `${name}:${tag}:rk${rk}:r2k${r2k}`, null, false, driverPath);
          totalStates += 1;
        }
        restore(saved2, dir);
      }
      recoverUntilClean(dir, `${name}:${tag}:rk${rk}`);
      assertConverged(dir, ctx, `${name}:${tag}:rk${rk}`, null, false, driverPath);
      totalStates += 1;
    }
  }
  for (const task of tasks) {
    if (task.mode === 'hang') { spawnDriver('hang', dir, task.spec, {}, { driverPath, timeoutMs: 30_000 }); continue; }
    restore(base, dir);
    spawnDriver(mode, dir, spec, task.env, { driverPath, label: `${name}:${task.tag}`, expectKill: true });
    exhaust(task.tag, task.depth);
    process.stdout.write(`PROG:${task.tag}\n`);
  }
  return { totalStates, recoverL1Runs, recoverL2Runs };
}

if (import.meta.main) {
  const [mode, arg1, arg2] = Bun.argv.slice(2);
  console.log(mode === 'shard'
    ? `SHARD:${JSON.stringify(runShard(JSON.parse(readFileSync(arg1, 'utf8'))))}`
    : `RESULT:${JSON.stringify(runMode(mode, arg1, arg2 ? JSON.parse(arg2) : {}))}`);
}
