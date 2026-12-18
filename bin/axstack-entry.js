#!/usr/bin/env -S bun --config=/dev/null
// Thin package entrypoint (<4 KiB) so installed `axstack host` always
// re-executes into `bin/axstack.js` with --config=/dev/null, --no-env-file,
// cwd '/', cache disabled and an explicit two-tier env allowlist, never
// writing to HOME, while non-host commands keep normal .env loading.
import { readFileSync } from 'node:fs';

const BASE_ENV_ALLOW = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'TMPDIR', 'XDG_DATA_HOME', 'ARDIA_DATA_DIR',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
];
// Credential tier carried solely to pass on to `gh` inside host-check.js.
const GH_AUTH_ENV_ALLOW = [
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
];

function readKernelEnv() {
  try {
    const out = {};
    for (const part of readFileSync('/proc/self/environ', 'utf8').split('\0')) {
      const eq = part.indexOf('=');
      if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
    }
    return out;
  } catch {
    return null;
  }
}

if (!import.meta.dir.startsWith('/$bunfs') && Bun.argv[2] === 'host') {
  const source = readKernelEnv();
  if (!source) {
    console.error('host: /proc/self/environ unreadable; cannot isolate environment');
    process.exitCode = 2;
  } else {
    const env = { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
    for (const key of [...BASE_ENV_ALLOW, ...GH_AUTH_ENV_ALLOW]) {
      if (typeof source[key] === 'string') env[key] = source[key];
    }
    if (typeof env.PATH === 'string' && env.PATH.length > 0) {
      const parts = env.PATH.split(':');
      const abs = parts.filter((entry) => entry.startsWith('/'));
      if (abs.length !== parts.length) {
        env.PATH = abs.join(':');
        env.AXSTACK_RELATIVE_PATH_DROPPED = '1';
      }
    }
    const res = Bun.spawnSync(
      [process.execPath, '--config=/dev/null', '--no-env-file', `${import.meta.dir}/axstack.js`, ...Bun.argv.slice(2)],
      { cwd: '/', env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit' },
    );
    process.exitCode = res.exitCode ?? 1;
  }
} else {
  const { main } = await import('./axstack.js');
  await main();
}
