// Keep this import first, because the bundle then renames identically under Bun 1.3.14 and current Bun.
import { json } from './dependabot-runtime.mjs';
import { execFile } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { bindingMatches } from './binding.mjs';
import { identity, syncArgs } from './context-sync.mjs';

const environment = ['PATH', 'HOME', 'TMPDIR', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR', 'GH_TOKEN', 'GITHUB_TOKEN'];
const bindingKeys = ['project', 'bun', 'axstack', 'roles', 'registryTokenFile'];
const absolute = (value) => typeof value === 'string' && /^\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+$/.test(value) &&
  !value.split('/').some((part) => part === '..' || part === '.');

async function privateBytes(file) {
  const info = await lstat(file);
  if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || await realpath(file) !== file) throw new Error();
  return readFile(file);
}

export async function syncBinding(base) {
  try {
    const record = json(await privateBytes(base + '/.axstack-workflows.json'))?.workflows?.[identity];
    const bytes = await privateBytes(record.binding);
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      (byte) => byte.toString(16).padStart(2, '0')).join('');
    const config = json(bytes);
    return bindingMatches(record.bindingDigest, digest) && bindingKeys.every((key) => absolute(config?.[key])) ? config : null;
  } catch {
    // Keep host paths and private file contents out of run reports.
    return null;
  }
}

// T3 runs workflows in a Node context without Bun globals, so run the installed CLI under the bound Bun.
export function runSync({ bun, axstack }, exec = execFile, timeout = 120_000) {
  const env = Object.fromEntries(environment.filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  return new Promise((finish) => {
    const child = exec(bun, ['--config=/dev/null', '--no-env-file', axstack, ...syncArgs],
      { cwd: '/', env, timeout, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL' },
      (error, stdout) => finish({
        exitCode: !error ? 0 : Number.isInteger(error.code) ? error.code : null,
        timedOut: error?.killed === true,
        stdout: typeof stdout === 'string' ? stdout : '',
      }));
    child?.stdin?.on('error', () => {});
    child?.stdin?.end();
  });
}
