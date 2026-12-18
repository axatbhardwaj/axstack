#!/usr/bin/env bun
// Thin package entrypoint (<4 KiB) so read-only subcommands like `axstack host`
// disable Bun's runtime transpiler cache before loading larger modules and
// never write `.bun/install/cache` into HOME.
if (
  !import.meta.dir.startsWith('/$bunfs') &&
  Bun.argv[2] === 'host' &&
  !Bun.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH
) {
  const res = Bun.spawnSync([process.execPath, ...Bun.argv.slice(1)], {
    env: { ...Bun.env, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0' },
    stdin: 'inherit',
    stdout: 'inherit',
    stderr: 'inherit',
  });
  process.exitCode = res.exitCode ?? 1;
} else {
  const { main } = await import('./axstack.js');
  await main();
}
