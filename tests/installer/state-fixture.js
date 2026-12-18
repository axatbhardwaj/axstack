// Shared state-backup fixtures. They use only the CLI, helpers.js and node:fs, so that regression tests can
// also run against older heads of the same feature.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { makeTempRoot } from './helpers.js';

export const STATE = '.local/state/axstack';
export const REPO = 'alice/axstack-state';
export const META = { id: 202, full_name: REPO, owner: { id: 9, login: 'alice' }, private: true, fork: false };
export const BINDING = `${JSON.stringify({ version: 1, state: { id: 202, ownerId: 9, fullName: REPO } })}\n`;
export const CLI = `${import.meta.dir}/../../bin/axstack.js`;

export function put(home, path, text, mode = 0o600) {
  mkdirSync(`${home}/${path.slice(0, path.lastIndexOf('/'))}`, { recursive: true, mode: 0o700 });
  writeFileSync(`${home}/${path}`, text, { mode });
}

/** A HOME holding a state binding and three state files. */
export function stateHome() {
  const home = makeTempRoot();
  put(home, `${STATE}/repos.json`, BINDING);
  put(home, `${STATE}/runs/r1/notes.md`, '# notes\n');
  put(home, `${STATE}/voa/report.json`, '{"ok":true}\n');
  return home;
}

/**
 * Runs `body` (default: the CLI with `args`) in a child whose node:fs `prelude` may wrap. The prelude sees
 * `real`, `fault(code, path)` and `resolved(path)`, which maps a /proc/self/fd path to the real path.
 */
export function runChild({ home, tmp, prelude = '', args = [], body, env = {} }) {
  const entry = `${tmp}/entry-${Math.random().toString(36).slice(2)}.mjs`;
  writeFileSync(entry, `import fs from 'node:fs';
import { mock } from 'bun:test';
const real = { ...fs };
const fault = (code, path) => Object.assign(new Error(\`\${code}: \${path}\`), { code });
const resolved = p => String(p).replace(/^\\/proc\\/self\\/fd\\/(\\d+)/, (_, fd) => real.readlinkSync(\`/proc/self/fd/\${fd}\`));
${prelude}
${body ?? `const { main } = await import(${JSON.stringify(CLI)});\nawait main();`}
`);
  const result = Bun.spawnSync([process.execPath, entry, ...args], {
    env: { HOME: home, PATH: Bun.env.PATH, TMPDIR: tmp, BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', ...env }, timeout: 20000,
  });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

/** A prelude that passes every listed node:fs call, after it returns, to `spy(name, path, result, rest, OUT)`. */
export function spyPrelude(spy, out) {
  return `const OUT = [];
const wrap = name => (path, ...rest) => { const result = real[name](path, ...rest); (${spy})(name, String(path), result, rest, OUT); return result; };
mock.module('node:fs', () => ({ ...real, ...Object.fromEntries(['openSync', 'readdirSync', 'lstatSync', 'statSync', 'readFileSync'].map(n => [n, wrap(n)])) }));
process.on('exit', () => real.writeFileSync(${JSON.stringify(out)}, JSON.stringify(OUT)));`;
}

export const spied = out => (existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : null);

/** An outside copy of the state tree under `lab`, with the device:inode of every entry in it. */
export function outsideTree() {
  const lab = makeTempRoot('axstack-state-outside-');
  for (const path of ['state/axstack/runs/r1/notes.md', 'state/axstack/voa/report.json', 'state/axstack/repos.json']) {
    put(lab, path, 'OUTSIDE\n');
  }
  const ids = Bun.spawnSync(['find', `${lab}/state`, '-printf', '%D:%i\n']).stdout.toString().split('\n').filter(Boolean);
  return { lab, ids };
}

/**
 * A spy that records opens and listings of outside inodes and, at the first lstat after the `trigger`-th
 * listing, links or moves `src` over `at`; with `restore` it puts `at` back at the third listing.
 */
export function swapSpy({ ids, at, src, how, trigger, restore }) {
  const q = JSON.stringify;
  const swap = `real.renameSync(${q(at)}, ${q(`${at}-moved`)}); real.${how === 'link' ? 'symlinkSync' : 'renameSync'}(${q(src)}, ${q(at)});`;
  const back = `${how === 'link' ? `real.unlinkSync(${q(at)})` : `real.renameSync(${q(at)}, ${q(src)})`}; real.renameSync(${q(`${at}-moved`)}, ${q(at)});`;
  return `(n, path, result, rest, OUT) => {
  const st = n === 'openSync' ? real.fstatSync(result) : n === 'readdirSync' ? real.statSync(path) : null;
  if (st && ${q(ids)}.includes(\`\${st.dev}:\${st.ino}\`)) OUT.push(path);
  globalThis.lists ??= 0;
  if (n === 'readdirSync' && ++globalThis.lists === 3 && ${restore}) { ${back} }
  else if (n === 'lstatSync' && globalThis.lists === ${trigger} && !globalThis.swapped) { globalThis.swapped = true; ${swap} }
}`;
}
