// Preload shim for crash-harness tests: intercepts real node:fs mutations in src/context*.js
// without adding production hooks. Loaded only via `bun --preload`.
import { plugin } from 'bun';
import * as realFs from 'node:fs';

const killAt = Number(Bun.env.AX_KILL_AT || 0);
const throwAt = Number(Bun.env.AX_THROW_AT || 0);
const killAfterThrow = Number(Bun.env.AX_KILL_AFTER_THROW || 0);
const logOps = Bun.env.AX_LOG_OPS === '1';
const { O_CREAT, O_WRONLY, O_RDWR } = realFs.constants;
let count = 0, threw = false, postCount = 0;

function hit(op, detail = '') {
  if (threw) {
    postCount += 1;
    if (logOps) realFs.writeSync(1, `POST:${postCount}:${op}:${detail}\n`);
    if (killAfterThrow > 0 && postCount === killAfterThrow) process.kill(process.pid, 'SIGKILL');
    return;
  }
  count += 1;
  if (logOps) realFs.writeSync(1, `OP:${count}:${op}:${detail}\n`);
  if (killAt > 0 && count === killAt) process.kill(process.pid, 'SIGKILL');
  if (throwAt > 0 && count === throwAt) {
    threw = true;
    throw new Error(`injected-fs-fault:${count}:${op}`);
  }
}

const isWriteOpen = f => typeof f === 'string' ? /[wa+]/.test(f) : typeof f === 'number' && Boolean(f & (O_CREAT | O_WRONLY | O_RDWR));

globalThis.__AX_FS = {
  ...realFs,
  openSync(p, flags, mode) { const fd = realFs.openSync(p, flags, mode); if (isWriteOpen(flags)) hit('open', String(p)); return fd; },
  writeFileSync(target, data, opts) {
    if (typeof target === 'number') {
      const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
      if (buf.byteLength > 1) {
        const half = buf.byteLength >> 1;
        realFs.writeFileSync(target, buf.subarray(0, half));
        hit('write-partial', String(target));
        realFs.writeFileSync(target, buf.subarray(half));
        hit('write-full', String(target));
        return;
      }
      realFs.writeFileSync(target, buf);
      hit('write-full', String(target));
      return;
    }
    realFs.writeFileSync(target, data, opts);
    hit('write-full', String(target));
  },
  chmodSync(p, m) { realFs.chmodSync(p, m); hit('chmod', String(p)); },
  fchmodSync(fd, m) { realFs.fchmodSync(fd, m); hit('fchmod', String(fd)); },
  chownSync(p, u, g) { realFs.chownSync(p, u, g); hit('chown', String(p)); },
  fchownSync(fd, u, g) { realFs.fchownSync(fd, u, g); hit('fchown', String(fd)); },
  renameSync(a, b) { realFs.renameSync(a, b); hit('rename', String(b)); },
  unlinkSync(p) { realFs.unlinkSync(p); hit('unlink', String(p)); },
  mkdirSync(p, o) { const r = realFs.mkdirSync(p, o); hit('mkdir', String(p)); return r; },
  rmdirSync(p, o) { realFs.rmdirSync(p, o); hit('rmdir', String(p)); },
};

plugin({
  name: 'axstack-fs-crash-shim',
  setup(build) {
    build.onLoad({ filter: /\/src\/context[^/]*\.js$/ }, ({ path }) => ({
      contents: realFs.readFileSync(path, 'utf8').replace(
        /import\s*\{([\s\S]*?)\}\s*from\s*['"]node:fs['"]\s*;/g, 'const {$1} = globalThis.__AX_FS;',
      ),
      loader: 'js',
    }));
  },
});
