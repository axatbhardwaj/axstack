// Read-only multicall alias check for `axstack check`.
// Every axstack-quota, axstack-pr, axstack-dispatch or axnet-load found on PATH
// must be an executable regular file that is the same file (dev and inode) as
// the bin this package's own package.json declares for that name. Anything else holds, because an
// alias that runs other code would silently replace the installed version.
// This module only reads: it never writes, links, removes or runs anything.
import { accessSync, constants, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { APPLET_ALIASES } from './multicall.js';
import { join } from './posixpath.js';

// Identity is the kernel's (dev, ino) after following every link, because
// Bun's realpathSync normalizes `..` lexically and can name the wrong file.
const identity = (path) => {
  try {
    const info = statSync(path);
    return { dev: info.dev, ino: info.ino };
  } catch {
    return null;
  }
};
// Display only. The decision never depends on this path text.
const shown = (path) => {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
};

// The identity of each alias's declared bin, or null when the package declares none.
function declaredBins(packageRoot) {
  let bin = {};
  try {
    bin = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')).bin ?? {};
  } catch {
    bin = {};
  }
  return Object.fromEntries(Object.keys(APPLET_ALIASES)
    .map(name => [name, typeof bin[name] === 'string' ? identity(join(packageRoot, bin[name])) : null]));
}

function reasonFor(path, expected) {
  if (!expected) return 'this package declares no such bin';
  let info;
  try {
    info = statSync(path);
  } catch (error) {
    return error?.code === 'ENOENT' ? 'dangling link' : `cannot inspect (${error?.code ?? 'error'})`;
  }
  if (!info.isFile()) return `not a regular file (${shown(path)})`;
  try {
    accessSync(path, constants.X_OK);
  } catch {
    return `not executable (${shown(path)})`;
  }
  return info.dev === expected.dev && info.ino === expected.ino ? null : `runs ${shown(path)}`;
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
  const blocked = bad.filter(({ reason }) => reason.startsWith('cannot inspect'));
  const stale = bad.filter(({ reason }) => !reason.startsWith('cannot inspect'));
  const advice = [
    stale.length ? 'Inspect each stale alias with ls -l, remove it with rm, and run axstack quota|pr|dispatch|load instead.' : '',
    blocked.length ? 'Restore read access to each path that cannot be inspected, then rerun axstack check.' : '',
  ].filter(Boolean).join(' ');
  return {
    ok: bad.length === 0,
    entries,
    detail: entries.length
      ? `${entries.length - bad.length}/${entries.length} multicall aliases are this package's bins`
      : 'no multicall aliases on PATH',
    gap: bad.length
      ? `multicall alias hold: ${bad.map(({ name, path, reason }) => `${name} at ${path}: ${reason}`).join('; ')}. ${advice}`
      : null,
  };
}
