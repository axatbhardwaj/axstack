import { closeSync, constants, fstatSync, openSync, writeFileSync } from 'node:fs';
import { contextFiles, requireSafe } from './context-files.js';

const directory = '.t3/userdata';
const settings = `${directory}/desktop-settings.json`;

function checkSettings(text) {
  const value = JSON.parse(text);
  // JSON.parse validates syntax but collapses duplicates. Track decoded key
  // tokens per object, skipping entire strings even when they contain braces.
  const scopes = [];
  for (const [token, brace, colon] of text.matchAll(/([{}])|"(?:[^"\\]|\\.)*"(\s*:)?/g)) {
    if (brace === '{') scopes.push(new Set());
    else if (brace === '}') scopes.pop();
    else if (colon) {
      const name = JSON.parse(token.slice(0, -1));
      const keys = scopes.at(-1);
      requireSafe(!keys.has(name));
      keys.add(name);
    }
  }
  requireSafe(value && Object.hasOwn(value, 'localEnvironmentEnabled') &&
    value.localEnvironmentEnabled === false &&
    (!Object.hasOwn(value, 'updateChannel') || value.updateChannel === 'latest'));
}

export function createDesktopSettings(files) {
  files.directory(directory);
  const parent = `${files.home}/${directory}`;
  const fd = openSync(parent, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const actual = fstatSync(fd);
    const expected = files.inspect(directory);
    requireSafe(actual.dev === expected.dev && actual.ino === expected.ino);
    const target = process.platform === 'linux' ? `/proc/self/fd/${fd}` : parent;
    // The exclusive open decides ownership even if Desktop wins after inspection.
    writeFileSync(`${target}/desktop-settings.json`, '{"localEnvironmentEnabled":false}\n',
      { flag: 'wx', mode: 0o600 });
  } finally {
    closeSync(fd);
  }
}

function setup(verb, apply) {
  const { HOME, T3CODE_HOME } = Bun.env;
  requireSafe(T3CODE_HOME === undefined || T3CODE_HOME === `${HOME}/.t3`);
  requireSafe(!Object.keys(Bun.env).some(name =>
    (name.endsWith('DEV_SERVER_URL') || name === 'ELECTRON_RENDERER_URL') && Bun.env[name]));
  const files = contextFiles(HOME);
  const existing = files.read(settings);
  if (existing) {
    checkSettings(existing.text);
    return 'current';
  }
  if (verb === 'doctor') return 'missing';
  if (!apply) return 'preview';
  createDesktopSettings(files);
  return 'applied';
}

const HELP = `Usage: axstack desktop install [--apply] [--json]
       axstack desktop doctor [--json]
Install previews creation of ~/.t3/userdata/desktop-settings.json.
--apply creates only a missing file (0600) and missing directories (0700).
Doctor only checks that Local is disabled and updateChannel is absent or latest.
Use T3 Desktop settings for existing preferences. No service or pairing checks.
--json prints action and guidance. Exit 0 on success, 1 for invalid arguments,
2 for held settings or missing settings during doctor.`;

// Keep parser and filesystem failures separate so private data never reaches stderr.
export function desktopCli(argv) {
  const [verb, ...args] = argv;
  const valid = verb === 'install' || verb === 'doctor';
  if ((verb === '--help' && !args.length) || (valid && args.length === 1 && args[0] === '--help')) {
    console.log(HELP);
    return 0;
  }
  if (!valid || new Set(args).size !== args.length ||
    args.some(arg => arg !== '--json' && !(verb === 'install' && arg === '--apply'))) {
    console.error(HELP);
    return 1;
  }
  let action;
  try {
    action = setup(verb, args.includes('--apply'));
  } catch {
    action = 'held';
  }
  const guidance = {
    held: 'Check the default settings location and use T3 Desktop settings to disable Local on the latest channel.',
    missing: 'Preview with axstack desktop install.',
    preview: 'Run axstack desktop install --apply to create settings with Local disabled.',
    current: 'Local is disabled.',
    applied: 'Created settings with Local disabled.',
  }[action];
  console.log(args.includes('--json') ? JSON.stringify({ action, guidance }) : `${action}: ${guidance}`);
  return action === 'held' || action === 'missing' ? 2 : 0;
}
