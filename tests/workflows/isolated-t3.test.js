import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { usingIsolatedT3 } from './isolated-t3.js';

const runtimeFile = (base) => `${base}/userdata/server-runtime.json`;
const runtime = (base) => JSON.parse(readFileSync(runtimeFile(base), 'utf8'));

function isRunning(pid) {
  try {
    return !/^State:\s+Z/m.test(readFileSync(`/proc/${pid}/status`, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }
}

async function withLauncher(mode, run) {
  const dir = mkdtempSync(`${Bun.env.TMPDIR ?? '/tmp'}/axstack-launcher-`);
  const server = `${dir}/serve`;
  const launcher = `${dir}/t3`;
  const lastRun = `${dir}/last-run.json`;
  const readRun = () => JSON.parse(readFileSync(lastRun, 'utf8'));
  const foreign = mode === 'unrelated' ? Bun.spawn(['sleep', '30']) : null;
  const direct = ['direct', 'wrong-origin', 'foreign-record'].includes(mode);
  const outsideSession = mode === 'outside-session';
  const regularLifetime = ['wrong-listener', 'wrong-origin', 'foreign-record'].includes(mode) ? 2500 : 30_000;
  const lifetime = outsideSession ? 4000 : regularLifetime;
  try {
    writeFileSync(server, `#!${process.execPath}
import { symlinkSync, writeFileSync } from 'node:fs';
if (Bun.argv.includes('--version')) {
  console.log('t3 v0.0.0');
  process.exit();
}
const flag = (name) => Bun.argv[Bun.argv.indexOf(name) + 1];
const base = flag('--base-dir');
const listener = Bun.serve({ hostname: flag('--host'), port: Number(flag('--port')), fetch: () => new Response('fixture') });
const origin = new URL(listener.url).origin;
const file = base + '/userdata/server-runtime.json';
const reportedPid = ${foreign?.pid ?? (mode === 'wrong-listener' ? 'process.ppid' : 'process.pid')};
const record = JSON.stringify({ pid: reportedPid, origin: ${mode === 'wrong-origin' ? "'http://127.0.0.2:' + listener.port" : 'origin'} });
writeFileSync(${JSON.stringify(lastRun)}, JSON.stringify({ pid: process.pid, parent: process.ppid, base, origin }));
${mode === 'foreign-record' ? `const outside = ${JSON.stringify(dir + '/outside.json')};
writeFileSync(outside, record);
symlinkSync(outside, file);` : 'writeFileSync(file, record);'}
${mode === 'unrelated' ? "process.on('SIGTERM', () => {});" : ''}
setTimeout(() => process.exit(), ${lifetime}).unref();
`, { mode: 0o700 });
    writeFileSync(launcher, direct ? `#!/bin/sh
exec "$(dirname "$0")/serve" "$@"
` : `#!/bin/sh
${outsideSession ? 'setsid --wait ' : ''}"$(dirname "$0")/serve" "$@" &
${mode === 'launcher-exits' ? '' : 'wait "$!"'}
`, { mode: 0o700 });
    await run(launcher, readRun);
    if (foreign) expect(isRunning(foreign.pid)).toBe(true);
  } finally {
    if (foreign) {
      foreign.kill();
      await foreign.exited;
    }
    const outsidePid = outsideSession && existsSync(lastRun) ? readRun().pid : null;
    if (outsidePid) {
      // The fixture owns its shutdown even when the harness accepts it by mistake.
      const deadline = performance.now() + lifetime + 1000;
      while (isRunning(outsidePid) && performance.now() < deadline) await Bun.sleep(50);
    }
    rmSync(dir, { recursive: true, force: true });
    if (outsidePid) expect(isRunning(outsidePid)).toBe(false);
  }
}

test.each(['direct', 'wrapped', 'launcher-exits'])('isolated T3 starts and restarts a %s server', async (mode) => {
  await withLauncher(mode, async (t3, readRun) => {
    let root;
    let last;
    await usingIsolatedT3({ t3, defaultLocation: mode === 'wrapped' }, async (session) => {
      root = session.root;
      const first = readRun();
      expect(first.base).toBe(session.base);
      expect(first.base.startsWith(`${root}/`)).toBe(true);
      expect(statSync(root).mode & 0o777).toBe(0o700);
      expect(session.env.HOME).toBe(`${root}/home`);
      expect(runtime(session.base)).toEqual({ pid: first.pid, origin: first.origin });
      expect(first.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      if (mode === 'wrapped') expect(first.parent).not.toBe(process.pid);
      await session.restart();
      last = readRun();
      expect(last.pid).not.toBe(first.pid);
      expect(runtime(session.base).pid).toBe(last.pid);
      expect(isRunning(first.pid)).toBe(false);
      if (mode === 'wrapped') expect(isRunning(first.parent)).toBe(false);
    });
    expect(isRunning(last.pid)).toBe(false);
    if (mode === 'wrapped') expect(isRunning(last.parent)).toBe(false);
    expect(existsSync(root)).toBe(false);
  });
}, 25_000);

test.each(['unrelated', 'wrong-listener', 'wrong-origin', 'foreign-record', 'outside-session'])(
  'isolated T3 refuses %s readiness and cleans up the failed launch', async (mode) => {
    await withLauncher(mode, async (t3, readRun) => {
      let root;
      const work = () => { throw new Error('an unowned endpoint was accepted'); };
      await expect(usingIsolatedT3({ t3, beforeStart(session) { root = session.root; } }, work))
        .rejects.toThrow('isolated T3 server did not become ready');
      const { pid, parent } = readRun();
      expect(isRunning(pid)).toBe(false);
      if (parent !== process.pid) expect(isRunning(parent)).toBe(false);
      expect(existsSync(root)).toBe(false);
    });
  }, 25_000,
);
