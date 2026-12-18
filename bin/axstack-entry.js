#!/usr/bin/env bun
// Thin package entrypoint (<4 KiB) so read-only subcommands like `axstack host`
// disable Bun's runtime transpiler cache with an explicit env allowlist before
// loading larger modules and never write `.bun/install/cache` into HOME.
const HOST_ENV_ALLOW = [
  'PATH', 'HOME', 'LANG', 'LC_ALL', 'USER', 'LOGNAME',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
  'GH_TOKEN', 'GITHUB_TOKEN', 'GH_HOST', 'GH_CONFIG_DIR', 'XDG_CONFIG_HOME',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR',
  'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS',
];
if (!import.meta.dir.startsWith('/$bunfs') && Bun.argv[2] === 'host' && !Bun.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH) {
  const env = { BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' };
  for (const key of HOST_ENV_ALLOW) {
    if (typeof Bun.env[key] === 'string') env[key] = Bun.env[key];
  }
  const res = Bun.spawnSync([process.execPath, ...Bun.argv.slice(1)], {
    env, stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
  });
  process.exitCode = res.exitCode ?? 1;
} else {
  const { main } = await import('./axstack.js');
  await main();
}
