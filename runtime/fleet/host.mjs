#!/usr/bin/env -S -u NODE_OPTIONS -u NODE_COMPILE_CACHE -u NODE_V8_COVERAGE node
// Adapted from Axstack 12.0.0, bin/axstack-entry.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const BASE_ENV_ALLOW = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'USER', 'LOGNAME', 'XDG_DATA_HOME', 'ARDIA_DATA_DIR',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
];
// Credential tier carried solely to pass on to `gh` inside host-check.mjs.
const GH_AUTH_ENV_ALLOW = [
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
];

function readKernelEnv() {
  try {
    const out = Object.create(null);
    for (const part of readFileSync('/proc/self/environ', 'utf8').split('\0')) {
      const eq = part.indexOf('=');
      if (eq > 0) out[part.slice(0, eq)] = part.slice(eq + 1);
    }
    return out;
  } catch {
    return null;
  }
}

// Restart in / before consulting PATH, HOME or a harness configuration.
const source = readKernelEnv();
if (!source) {
  console.error('host: /proc/self/environ unreadable; cannot isolate environment');
  process.exitCode = 2;
} else {
  const env = Object.create(null);
  for (const key of [...BASE_ENV_ALLOW, ...GH_AUTH_ENV_ALLOW]) {
    if (typeof source[key] === 'string') env[key] = source[key];
  }
  if (env.PATH) {
    const parts = env.PATH.split(':');
    const abs = parts.filter((entry) => entry.startsWith('/'));
    if (abs.length !== parts.length) {
      env.PATH = abs.join(':');
      env.AXSTACK_RELATIVE_PATH_DROPPED = '1';
    }
  }
  const check = import.meta.dirname + '/host-check.mjs';
  const res = spawnSync(process.execPath, [check, ...process.argv.slice(2)], {
    cwd: '/', env, stdio: 'inherit',
  });
  process.exitCode = res.status ?? 1;
}
