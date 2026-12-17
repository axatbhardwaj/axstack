import { accessSync, constants, lstatSync, readlinkSync, realpathSync } from 'node:fs';
import { contextFiles, requireSafe } from './context-files.js';
import { normalize } from './posixpath.js';

const PROFILE = '.config/axstack/harness/providers.json';
const SETTINGS = '.t3/userdata/settings.json';
const DRIVERS = ['claudeAgent', 'codex', 'antigravity'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

// JSON.parse can silently collapse duplicate names and round numeric values.
// Compare structure and numeric tokens outside strings, allowing key reordering.
function signature(text) {
  const tokens = text.replace(/"(?:[^"\\]|\\.)*"/gs, '""');
  return JSON.stringify([
    tokens.match(/:/g)?.length,
    tokens.match(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/g)?.sort(),
  ]);
}

function parse(text) {
  const value = JSON.parse(text);
  requireSafe(object(value) && signature(text) === signature(JSON.stringify(value)));
  return value;
}

function executable(path) {
  requireSafe(typeof path === 'string' && path.startsWith('/') && normalize(path) === path);
  requireSafe(!/[\s\p{Cc}$`;&|<>\\]/u.test(path) && path.isWellFormed());
  const identities = [];
  const parents = [];
  const pending = path.split('/');
  let links = 0;
  // Resolve .. only after walking the preceding component, because even
  // a directory left by a relative link must be safe to traverse.
  while (pending.length) {
    const part = pending.shift();
    if (!part || part === '.') continue;
    if (part === '..') {
      parents.pop();
      continue;
    }
    requireSafe(!/^(?:shims?|\.codex-alt|\.claude-alt)$/i.test(part));
    const current = `/${[...parents, part].join('/')}`;
    const stat = lstatSync(current, { bigint: true });
    requireSafe(stat.uid === 0n || stat.uid === BigInt(process.geteuid()));
    identities.push([current, stat.dev, stat.ino, stat.uid, stat.gid, stat.mode,
      stat.isDirectory() ? null : stat.ctimeNs].join(':'));
    if (stat.isSymbolicLink()) {
      requireSafe(++links <= 40);
      const target = readlinkSync(current);
      if (target.startsWith('/')) parents.length = 0;
      pending.unshift(...target.split('/'));
      continue;
    }
    requireSafe(!(stat.mode & 0o022n) || (stat.isDirectory() && (stat.mode & 0o1000n)));
    if (pending.length) requireSafe(stat.isDirectory());
    else requireSafe(stat.isFile() && (stat.mode & 0o111n));
    parents.push(part);
  }
  const resolved = `/${parents.join('/')}`;
  requireSafe(realpathSync(path) === resolved && lstatSync(resolved).isFile());
  accessSync(path, constants.X_OK);
  return JSON.stringify(identities);
}

export function setupProviders(home, apply, beforeVerify = () => {}) {
  let reason = 'unsafe home or profile';
  try {
    const files = contextFiles(home);
    const profile = files.read(PROFILE);
    if (!profile) return { action: 'skipped', reason: 'no profile' };
    const bindings = Object.entries(parse(profile.text));
    requireSafe(bindings.length && bindings.every(([driver]) => DRIVERS.includes(driver)));

    reason = 'unsafe or invalid settings';
    const settings = files.read(SETTINGS);
    requireSafe(settings && !(settings.mode & 0o077));
    const data = parse(settings.text);
    requireSafe(object(data.providerInstances));
    const instances = Object.keys(data.providerInstances).map(id => data.providerInstances[id]);
    const binaries = new Map();
    let missing = 0;
    for (const [driver, path] of bindings) {
      reason = 'unsafe or unavailable executable';
      if (!binaries.has(path)) binaries.set(path, executable(path));
      reason = 'missing, disabled or ambiguous registration';
      const matches = instances.filter(item => item?.driver === driver);
      requireSafe(matches.length === 1 && matches[0].enabled === true);
      const { config } = matches[0];
      requireSafe(object(config));
      if (Object.hasOwn(config, 'binaryPath')) {
        reason = 'conflicting binary binding';
        requireSafe(config.binaryPath === path);
      } else {
        config.binaryPath = path;
        missing++;
      }
    }

    reason = 'input changed or replacement failed';
    function verify() {
      for (const [path, original] of binaries) requireSafe(executable(path) === original);
      requireSafe(files.read(PROFILE)?.text === profile.text);
      requireSafe(files.read(SETTINGS)?.text === settings.text);
    }
    if (!missing || !apply) {
      verify();
      return missing ? { action: 'preview', missing } : { action: 'current' };
    }
    const text = JSON.stringify(data, null, 2) + '\n';
    requireSafe(Bun.deepEquals(data, JSON.parse(text), true));
    files.replace(SETTINGS, { ...settings, text }, () => {
      beforeVerify();
      verify();
    });
    return { action: 'applied', filled: missing };
  } catch {
    return { action: 'held', reason };
  }
}

const scope = 'Local bindings and executable metadata only. No launch, authentication or catalog check.';
const help = `axstack providers install [--apply] [--json]
axstack providers doctor [--json]

Install previews missing binary paths for existing enabled T3 registrations.
Only --apply writes settings. Doctor is read-only. An absent profile skips settings.
Reads ~/.config/axstack/harness/providers.json and ~/.t3/userdata/settings.json.
Redirected T3 homes and unsafe executable link chains hold. No service changes.
${scope}
Exit 0 success or skipped, 1 invalid arguments, 2 held or doctor found drift.`;

export function providersCli(argv) {
  const [verb, ...flags] = argv;
  const install = verb === 'install';
  if ((verb === '--help' && !flags.length) ||
      ((install || verb === 'doctor') && flags.length === 1 && flags[0] === '--help')) {
    console.log(help);
    return 0;
  }
  if ((!install && verb !== 'doctor') || new Set(flags).size !== flags.length
      || flags.some(flag => flag !== '--json' && !(install && flag === '--apply'))) {
    console.error(help);
    return 1;
  }
  const { HOME, T3CODE_HOME } = Bun.env;
  const result = T3CODE_HOME === undefined || T3CODE_HOME === `${HOME}/.t3`
    ? setupProviders(HOME, flags.includes('--apply'))
    : { action: 'held', reason: 'redirected T3 home' };
  if (!install && result.action === 'preview') result.action = 'missing';
  console.log(flags.includes('--json') ? JSON.stringify({ ...result, scope })
    : [result.action, result.reason, result.missing, result.filled, scope].filter(Boolean).join(' '));
  return ['held', 'missing'].includes(result.action) ? 2 : 0;
}
