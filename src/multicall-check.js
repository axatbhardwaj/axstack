// Read-only multicall alias check for `axstack check`.
// Every axstack-quota, axstack-pr, axstack-dispatch or axnet-load found on PATH
// must be an executable regular file that resolves to the bin this package's
// own package.json declares for that name. Anything else holds, because an
// alias that runs other code would silently replace the installed version.
// This module only reads: it never writes, links, removes or runs anything.
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { APPLET_ALIASES } from './multicall.js';
import { join } from './posixpath.js';

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};

// The real path of each alias's declared bin, or null when the package declares none.
function declaredBins(packageRoot) {
  let bin = {};
  try {
    bin = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).bin ?? {};
  } catch {
    bin = {};
  }
  return Object.fromEntries(Object.keys(APPLET_ALIASES)
    .map(name => [name, typeof bin[name] === 'string' ? real(join(packageRoot, bin[name])) : null]));
}

function reasonFor(path, expected) {
  if (!expected) return 'this package declares no such bin';
  const target = real(path);
  if (!target) return 'dangling link';
  let info;
  try {
    info = statSync(path);
  } catch {
    return 'unreadable';
  }
  if (!info.isFile()) return `not a regular file (${target})`;
  try {
    accessSync(path, constants.X_OK);
  } catch {
    return `not executable (${target})`;
  }
  return target === expected ? null : `runs ${target}`;
}

/**
 * Inspect every PATH component for each multicall name, without deduplication
 * and without lexical normalization, so that the kernel resolves each path
 * exactly as a shell lookup would. An empty component, or an empty PATH,
 * means the current directory. A component that is missing or not a
 * directory is skipped; any other lookup error holds, so that one bad
 * component never hides the aliases after it.
 */
export function checkMulticallAliases({ pathEnv = Bun.env.PATH ?? '', packageRoot }) {
  const expected = declaredBins(packageRoot);
  const dirs = String(pathEnv ?? '').split(':').map(dir => (dir === '' ? '.' : dir));
  const entries = [];
  for (const dir of dirs) {
    for (const name of Object.keys(APPLET_ALIASES)) {
      const path = dir.endsWith('/') ? `${dir}${name}` : `${dir}/${name}`;
      try {
        lstatSync(path);
      } catch (error) {
        const code = error?.code ?? 'error';
        if (code !== 'ENOENT' && code !== 'ENOTDIR') entries.push({ name, path, ok: false, reason: `cannot inspect (${code})` });
        continue;
      }
      const reason = reasonFor(path, expected[name]);
      entries.push({ name, path, ok: reason === null, reason });
    }
  }
  const bad = entries.filter(({ ok }) => !ok);
  return {
    ok: bad.length === 0,
    entries,
    detail: entries.length
      ? `${entries.length - bad.length}/${entries.length} multicall aliases are this package's bins`
      : 'no multicall aliases on PATH',
    gap: bad.length
      ? `multicall alias hold: ${bad.map(({ name, path, reason }) => `${name} at ${path}: ${reason}`).join('; ')}.`
        + ' Inspect each with ls -l, remove it with rm, and run axstack quota|pr|dispatch|load instead.'
      : null,
  };
}
