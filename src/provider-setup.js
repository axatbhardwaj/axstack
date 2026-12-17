import { accessSync, constants, lstatSync, realpathSync } from 'node:fs';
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
  const resolved = realpathSync(path);
  const identities = [];
  for (const name of new Set([path, resolved])) {
    let current = '';
    for (const part of name.slice(1).split('/')) {
      requireSafe(!/^(?:shims?|\.codex-alt|\.claude-alt)$/i.test(part));
      current += '/' + part;
      const stat = lstatSync(current, { bigint: true });
      requireSafe(stat.uid === 0n || stat.uid === BigInt(process.geteuid()));
      if (!stat.isSymbolicLink()) {
        requireSafe(!(stat.mode & 0o022n) || (stat.isDirectory() && (stat.mode & 0o1000n)));
      }
      if (current === resolved) requireSafe(stat.isFile() && (stat.mode & 0o111n));
      identities.push([current, stat.dev, stat.ino, stat.uid, stat.gid, stat.mode,
        stat.isDirectory() ? null : stat.ctimeNs].join(':'));
    }
  }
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
Reads the private providers.json profile and T3 settings.json. No service changes.
${scope}
Exit 0 success or skipped, 1 invalid arguments, 2 held or doctor found drift.`;

export function providersCli(argv) {
  const [verb, ...flags] = argv;
  if (verb === '--help' && !flags.length) {
    console.log(help);
    return 0;
  }
  const install = verb === 'install';
  if ((!install && verb !== 'doctor') || new Set(flags).size !== flags.length
      || flags.some(flag => flag !== '--json' && !(install && flag === '--apply'))) {
    console.error(help);
    return 1;
  }
  const result = setupProviders(Bun.env.HOME, flags.includes('--apply'));
  if (!install && result.action === 'preview') result.action = 'missing';
  console.log(flags.includes('--json') ? JSON.stringify({ ...result, scope })
    : [result.action, result.reason, result.missing, result.filled, scope].filter(Boolean).join(' '));
  return ['held', 'missing'].includes(result.action) ? 2 : 0;
}
