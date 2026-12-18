// Multicall CLI dispatcher for axstack subcommands and compiled AOT BusyBox argv[0] symlinks.
// Uses lazy dynamic imports so minimal installer fixtures (without skills/tools)
// continue to run install/check/uninstall cleanly while `bun build --compile`
// bundles every applet into one standalone executable.
// Note: in plain JS mode Bun resolves script symlinks to realpath before JS runs,
// so JS mode routes via subcommands (`axstack <applet>`) or dedicated package.json bins.
import { basename } from './posixpath.js';

export const APPLET_ALIASES = {
  'axstack-quota': 'quota',
  'axstack-pr': 'pr',
  'axstack-dispatch': 'dispatch',
  'axnet-load': 'load',
};

export const SUBCOMMANDS = ['quota', 'pr', 'dispatch', 'load', 'fleet', 'host'];

function aliasOf(candidate) {
  if (typeof candidate !== 'string' || !candidate) return null;
  const name = basename(candidate).replace(/\.js$/, '');
  return APPLET_ALIASES[name] ?? null;
}

export function resolveMulticall({ argv0 = process.argv0, argv = Bun.argv } = {}) {
  const fromBinary = aliasOf(argv0) ?? aliasOf(argv[1]) ?? aliasOf(argv[0]);
  if (fromBinary) return { applet: fromBinary, args: argv.slice(2), via: 'argv0' };
  const first = argv[2];
  if (SUBCOMMANDS.includes(first)) return { applet: first, args: argv.slice(3), via: 'subcommand' };
  return null;
}

export async function runMulticall(route) {
  switch (route.applet) {
    case 'quota': {
      const { main } = await import('../skills/axstack/scripts/quota.js');
      return await main(route.args);
    }
    case 'dispatch': {
      const { main } = await import('../skills/axstack/scripts/dispatch.js');
      return await main(route.args);
    }
    case 'pr': {
      if (route.args[0] === 'review') {
        const { main } = await import('../skills/axstack/scripts/review-packet.js');
        return main(route.args.slice(1));
      }
      const { main } = await import('../skills/axstack/scripts/pr-gate.js');
      return main(route.args);
    }
    case 'fleet': {
      if (route.args[0] === 'view') {
        const { main } = await import('./fleet-view.js');
        return main(route.args.slice(1));
      }
      const { main } = await import('../skills/axstack/scripts/fleet.js');
      return main(route.args);
    }
    case 'host': {
      const { main } = await import('../skills/axstack/scripts/host-check.js');
      return main(route.args);
    }
    case 'load': {
      Bun.argv.splice(2, Bun.argv.length - 2, ...route.args);
      // Constant template literal is folded by `bun build --compile` while keeping
      // tools/axnet-load/ outside jsconfig.json's checkJs surface.
      await import(`${'../tools/axnet-load/axnet-load.js'}`);
      return undefined;
    }
    default:
      throw Error(`unknown multicall applet: ${route.applet}`);
  }
}
