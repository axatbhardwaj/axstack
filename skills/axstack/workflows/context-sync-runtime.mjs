// Keep this import first, because the bundle then renames identically under Bun 1.3.14 and current Bun.
import { json, runtimeRpc } from './dependabot-runtime.mjs';
import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { bindingMatches } from './binding.mjs';
import { identity, syncArgs, syncTimeoutMs, validId } from './context-sync.mjs';

// Match PASS_ENV in src/repo-binding.js, because gh needs the session keyring and must not read a chosen config.
const environment = ['PATH', 'HOME', 'TMPDIR', 'USER', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'GH_TOKEN', 'GITHUB_TOKEN'];
const pathKeys = ['bun', 'axstack', 'roles', 'registryTokenFile'];
const absolute = (value) => typeof value === 'string' && /^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(value) &&
  !value.split('/').some((part) => part === '..' || part === '.');

async function privateBytes(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) ||
      info.size > 8 * 1024 * 1024 || await realpath(file) !== file) throw new Error();
  return readFile(file);
}

// The project is a T3 project ID, so that run journals carry no host path.
export async function syncBinding(base) {
  try {
    const record = json(await privateBytes(base + '/.axstack-workflows.json'))?.workflows?.[identity];
    const bytes = await privateBytes(record.binding);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      (byte) => byte.toString(16).padStart(2, '0')).join('');
    const config = json(bytes);
    return bindingMatches(record.bindingDigest, digest) && validId(config?.project) &&
      pathKeys.every((key) => absolute(config[key])) ? config : null;
  } catch {
    // Keep host paths and private file contents out of run reports.
    return null;
  }
}

// T3 runs workflows in a Node context without Bun globals, so run the installed CLI under the bound Bun.
export function runSync({ bun, axstack }, exec = execFile) {
  const env = Object.fromEntries(environment.filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  return new Promise((finish) => {
    const child = exec(bun, ['--config=/dev/null', '--no-env-file', axstack, ...syncArgs],
      { cwd: '/', env, timeout: syncTimeoutMs, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL' },
      (error, stdout) => finish({
        exitCode: !error ? 0 : Number.isInteger(error.code) ? error.code : null,
        timedOut: error?.killed === true,
        stdout: typeof stdout === 'string' ? stdout : '',
      }));
    child?.stdin?.on('error', () => {});
    child?.stdin?.end();
  });
}

// Read the woken thread's effective binding from the same unchanged server, or null when unknown.
export async function ownerReadback(base, binding, threadId) {
  if (!validId(threadId)) return null;
  const load = async () => json(await readFile(base + '/userdata/server-runtime.json', 'utf8').catch(() => null));
  const before = await load();
  if (!before?.origin) return null;
  const projection = await runtimeRpc(binding, before.origin, 'orchestration.getThreadProjection', threadId);
  const after = await load();
  if (after?.pid !== before.pid || after?.startedAt !== before.startedAt || after?.origin !== before.origin ||
      projection?.thread?.id !== threadId) return null;
  return projection.thread;
}
