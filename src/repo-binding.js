// Repository binding (R12): `axstack bind` records the approved repositories by ID and
// verifyBound() guards every network call against that record. The gh login only authenticates.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, rmdirSync,
  writeFileSync,
} from 'node:fs';

export const BINDING_PATH = '.local/state/axstack/repos.json';
const LOCK_PATH = '.local/state/axstack/.repos.lock';
const ROLES = ['context', 'state'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;

export const HELP = `Usage: axstack bind [--context <owner/name>] [--state <owner/name>] [--apply] [--json]

Record the approved private repositories for the context source (context)
and \`axstack state backup\` (state). Each named repository is checked with
\`gh api repos/<owner/name>\`: full_name must equal the name, private must be
true and fork must be false. The binding stores {id, ownerId, fullName} per
role in ~/.local/state/axstack/repos.json (file 0600; a missing directory is
created 0700, and an existing one keeps its mode).

Every later read or push re-runs \`gh api repos/<fullName>\` and holds unless
id, owner.id and full_name equal the record, private is true and fork is
false, so a same-named repository under another login never matches.

Flags:
  --context <owner/name>  Bind the context source repository.
  --state <owner/name>    Bind the state backup repository.
  --apply                 Write repos.json. Without it only gh is called.
  --json                  Print the result as JSON.

gh runs with an allowlisted environment pinned to github.com. PATH and HOME are
trusted, because they choose which gh runs and where its login lives.

bind refuses to replace a different binding, because a binding is an approval
record; remove the role from repos.json by hand to rebind it.
Operational failures such as a missing gh, an unreadable file or a
failed write hold with exit 2 and a reason, also under --json.
Exit codes: 0 preview, applied or unchanged; 2 hold; 1 bad arguments only.`;

// Variables passed through to git and gh. Everything else, including GIT_DIR, GIT_INDEX_FILE,
// GIT_CONFIG_*, GIT_EXEC_PATH, GIT_SSH*, askpass, proxy and GH_HOST, is dropped, so that a
// caller's environment cannot redirect a repository, run a hook or authenticate elsewhere.
// GH_CONFIG_DIR and XDG_CONFIG_HOME stay out, because a chosen gh config could redirect its requests.
const PASS_ENV = ['PATH', 'HOME', 'TMPDIR', 'USER', 'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS', 'GH_TOKEN', 'GITHUB_TOKEN'];
const PINNED = { LANG: 'C', LC_ALL: 'C', GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' };

/** Builds a spawn environment from the allowlist, pinned to github.com, plus trusted extras. */
export function spawnEnv(extra = {}) {
  /** @type {Record<string, string>} */
  const env = {};
  for (const key of PASS_ENV) {
    const value = Bun.env[key];
    if (value !== undefined) env[key] = value;
  }
  // Pinned values come last, because no extra may move gh off github.com.
  return { ...env, ...extra, ...PINNED };
}

/** A short reason for an operational error: its code when it has one. */
export const errorReason = error => error?.code ?? error?.message ?? String(error);

/**
 * Runs one command. `input` is written to stdin; `bytes` is the raw stdout.
 * @param {string[]} cmd
 * @param {{cwd?: string, env?: Record<string, string>, input?: string}} [options]
 * @returns {{code: number, stdout: string, stderr: string, bytes: Uint8Array, spawnError?: boolean}}
 */
export function defaultRun(cmd, { cwd, env, input } = {}) {
  let result;
  try {
    result = Bun.spawnSync(cmd, {
      cwd, env: spawnEnv(env), stdout: 'pipe', stderr: 'pipe', timeout: 120_000,
      ...(input === undefined ? {} : { stdin: new TextEncoder().encode(input) }),
    });
  } catch (error) {
    // A missing or unstartable binary is an operational failure, reported like a failed command.
    return { code: 127, stdout: '', stderr: `${cmd[0]} could not be started (${errorReason(error)})`,
      bytes: new Uint8Array(), spawnError: true };
  }
  return {
    code: result.exitCode ?? 1, stdout: result.stdout.toString(), stderr: result.stderr.toString(),
    bytes: new Uint8Array(result.stdout),
  };
}

const validName = name => typeof name === 'string' && NAME.test(name) &&
  !name.split('/').some(part => /^\.+$/.test(part));
// HOME must be absolute, because a relative or missing one would read approvals from the working directory.
export const validHome = home => typeof home === 'string' && home.startsWith('/');
const STATE_DIR = '.local/state/axstack';
const validId = id => Number.isSafeInteger(id) && id > 0;
const validRecord = r => r && validId(r.id) && validId(r.ownerId) && validName(r.fullName) &&
  Object.keys(r).length === 3;

// Each existing directory from .local down to the state directory must be a real directory owned by this
// user, and the state directory must not be group or world writable, because a link or a foreign or shared
// directory could point approvals elsewhere.
export function stateDirHold(home) {
  const parts = STATE_DIR.split('/');
  for (let depth = 1; depth <= parts.length; depth++) {
    const dir = parts.slice(0, depth).join('/');
    let stat;
    try {
      stat = lstatSync(`${home}/${dir}`);
    } catch (error) {
      if (error?.code === 'ENOENT') return null;
      return `${dir} could not be read (${errorReason(error)})`;
    }
    if (stat.isSymbolicLink()) return `${dir} must not be a symlink (ELOOP)`;
    if (!stat.isDirectory()) return `${dir} must be a directory (ENOTDIR)`;
    if (stat.uid !== process.geteuid()) return `${dir} must be owned by this user`;
    if (dir === STATE_DIR && stat.mode & 0o022) return `${dir} must not be group or world writable`;
  }
  return null;
}

/** @returns {{bindings: Record<string, {id: number, ownerId: number, fullName: string}>} | {hold: string}} */
export function readBindings(home) {
  if (!validHome(home)) return { hold: 'HOME must be an absolute path' };
  const dir = stateDirHold(home);
  if (dir) return { hold: dir };
  const path = `${home}/${BINDING_PATH}`;
  let stat;
  let text;
  try {
    stat = lstatSync(path);
    if (stat.isFile()) {
      // Read through one descriptor that must be the regular file lstat saw.
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const now = fstatSync(fd);
        if (!now.isFile() || now.dev !== stat.dev || now.ino !== stat.ino) {
          return { hold: `${BINDING_PATH} changed while it was read` };
        }
        stat = now;
        text = readFileSync(fd, 'utf8');
      } finally {
        closeSync(fd);
      }
    }
  } catch (error) {
    // Only absence means unbound; any other failure is unknown and holds.
    if (error?.code === 'ENOENT') return { bindings: {} };
    return { hold: `${BINDING_PATH} cannot be read (${error?.code ?? 'error'})` };
  }
  return parseBindings(text, stat);
}

/**
 * Validates one read of the binding file: its stat must be an owner-only regular file and its text version 1
 * records. Every reader uses this, so that the record rules live in one place.
 */
export function parseBindings(text, stat) {
  const hold = { hold: `${BINDING_PATH} must be an owner-only regular file holding version 1 records` };
  if (!stat.isFile() || stat.mode & 0o077 || stat.uid !== process.geteuid()) return hold;
  try {
    const { version, ...roles } = JSON.parse(text);
    if (version !== 1 || Object.entries(roles).some(([role, r]) => !ROLES.includes(role) || !validRecord(r))) return hold;
    return { bindings: roles };
  } catch {
    return hold;
  }
}

export function boundRepo(home, role) {
  const read = readBindings(home);
  return 'hold' in read ? read : boundRecord(read.bindings, role);
}

/** Looks up one role in parsed bindings. */
export function boundRecord(bindings, role) {
  // Own properties of known roles only, because inherited names such as constructor are not bindings.
  const record = ROLES.includes(role) && Object.hasOwn(bindings, role) ? bindings[role] : undefined;
  return record ? { record } : { hold: `no ${role} repository is bound; run axstack bind --${role} <owner/name> --apply` };
}

/** @returns {{meta: any} | {hold: string}} */
function fetchRepo(run, name) {
  let reply;
  try {
    reply = run(['gh', 'api', `repos/${name}`]);
  } catch (error) {
    return { hold: `gh api repos/${name} failed (${errorReason(error)})` };
  }
  if (reply.spawnError) return { hold: `gh could not be started for repos/${name}` };
  if (reply.code) return { hold: `gh api repos/${name} failed` };
  try {
    return { meta: JSON.parse(reply.stdout) };
  } catch {
    return { hold: `gh api repos/${name} returned invalid JSON` };
  }
}

const trusted = (meta, name) => meta?.full_name === name && meta.private === true && meta.fork === false;

/**
 * Holds unless gh shows the exact bound repository, still private and not a fork.
 * @returns {{repo?: string, hold?: string}}
 */
export function verifyBound(run, record) {
  if (!validRecord(record)) return { hold: 'the binding record is incomplete or invalid' };
  const fetched = fetchRepo(run, record.fullName);
  if ('hold' in fetched) return fetched;
  const { meta } = fetched;
  if (trusted(meta, record.fullName) && meta.id === record.id && meta.owner?.id === record.ownerId) {
    return { repo: record.fullName };
  }
  return { hold: `${record.fullName} does not match its binding (id, owner, name, private, not a fork)` };
}

// Serializes writers. An existing lock always holds and is never removed automatically, because a
// lock left by a stopped bind cannot be told apart from a running one.
function withLock(home, action) {
  // Check the directories before creating anything, because mkdir would follow a linked ancestor.
  const unsafe = stateDirHold(home);
  if (unsafe) return { hold: unsafe };
  try {
    mkdirSync(`${home}/${LOCK_PATH.slice(0, LOCK_PATH.lastIndexOf('/'))}`, { recursive: true, mode: 0o700 });
    mkdirSync(`${home}/${LOCK_PATH}`, { mode: 0o700 });
  } catch (error) {
    if (error?.code !== 'EEXIST') return { hold: `${LOCK_PATH} cannot be created (${errorReason(error)})` };
    return { hold: `${LOCK_PATH} exists; another bind is running or one stopped, so remove it after checking` };
  }
  try {
    return action();
  } catch (error) {
    return { hold: `${BINDING_PATH} could not be written (${errorReason(error)})` };
  } finally {
    // Releasing the lock never replaces the outcome; a lock that is already gone needs no release.
    try {
      rmdirSync(`${home}/${LOCK_PATH}`);
    } catch {}
  }
}

function writeBindings(home, bindings) {
  const dir = `${home}/${BINDING_PATH.slice(0, BINDING_PATH.lastIndexOf('/'))}`;
  // A random suffix keeps another writer's leftover file out of this cleanup.
  const temp = `${dir}/.repos.json.${process.pid}.${crypto.randomUUID()}`;
  try {
    writeFileSync(temp, `${JSON.stringify({ version: 1, ...bindings }, null, 2)}\n`, { mode: 0o600, flag: 'wx' });
    renameSync(temp, `${home}/${BINDING_PATH}`);
  } finally {
    rmSync(temp, { force: true });
  }
}

const same = (a, b) => a.id === b.id && a.ownerId === b.ownerId && a.fullName === b.fullName;

/** Verifies each named repository and, with apply, records it. Never replaces a different record. */
export function bindRepos({ home, repos, apply = false, run = defaultRun }) {
  const named = Object.entries(repos).filter(([, name]) => name !== undefined);
  const result = { action: apply ? 'applied' : 'preview', records: {}, holds: [] };
  if (!validHome(home)) return { ...result, action: 'hold', holds: ['HOME must be an absolute path'] };
  if (!named.length) return { ...result, action: 'hold', holds: ['name --context or --state'] };
  const unknown = named.filter(([role]) => !ROLES.includes(role));
  if (unknown.length) return { ...result, action: 'hold', holds: unknown.map(([role]) => `unknown role ${role}`) };
  const bad = named.filter(([, name]) => !validName(name));
  if (bad.length) return { ...result, action: 'hold', holds: bad.map(([role]) => `--${role} must be owner/name`) };
  const read = readBindings(home);
  if ('hold' in read) return { ...result, action: 'hold', holds: [read.hold] };
  for (const [role, name] of named) {
    const fetched = fetchRepo(run, name);
    if ('hold' in fetched) {
      result.holds.push(fetched.hold);
      continue;
    }
    const { meta } = fetched;
    const record = { id: meta?.id, ownerId: meta?.owner?.id, fullName: meta?.full_name };
    if (!trusted(meta, name) || !validRecord(record)) {
      result.holds.push(`${name} is not a private non-fork repository with that exact name`);
      continue;
    }
    result.records[role] = record;
    const existing = read.bindings[role];
    if (existing && !same(existing, record)) {
      result.holds.push(`${role} is already bound to ${existing.fullName} (id ${existing.id})`);
    }
  }
  if (result.holds.length) return { ...result, action: 'hold' };
  if (!apply) return result;
  const outcome = withLock(home, () => {
    // Re-read under the lock so a concurrent bind for another role is merged and never lost.
    const current = readBindings(home);
    if ('hold' in current) return current;
    const conflict = named.find(([role]) => current.bindings[role] && !same(current.bindings[role], result.records[role]));
    if (conflict) return { hold: `${conflict[0]} is already bound to ${current.bindings[conflict[0]].fullName}` };
    if (named.every(([role]) => current.bindings[role])) return { action: 'unchanged' };
    writeBindings(home, { ...current.bindings, ...result.records });
    return { action: 'applied' };
  });
  return 'hold' in outcome ? { ...result, action: 'hold', holds: [outcome.hold] } : { ...result, ...outcome };
}

export function bindCli(argv, { run = defaultRun } = {}) {
  if (argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h')) {
    console.log(HELP);
    return 0;
  }
  const repos = {};
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const role = arg.startsWith('--') ? arg.slice(2) : '';
    if (ROLES.includes(role) && !(role in repos) && argv[i + 1] && !argv[i + 1].startsWith('--')) repos[role] = argv[++i];
    else if ((arg === '--apply' || arg === '--json') && !flags.has(arg)) flags.add(arg);
    else {
      console.error(HELP);
      return 1;
    }
  }
  let result;
  try {
    result = bindRepos({ home: Bun.env.HOME, repos, apply: flags.has('--apply'), run });
  } catch (error) {
    result = { action: 'hold', records: {}, holds: [`bind failed (${errorReason(error)})`] };
  }
  if (flags.has('--json')) console.log(JSON.stringify(result));
  else {
    console.log(`Bind ${result.action}`);
    for (const [role, r] of Object.entries(result.records)) console.log(`${role}: ${r.fullName} id ${r.id} owner ${r.ownerId}`);
    for (const hold of result.holds) console.log(`hold: ${hold}`);
  }
  return result.action === 'hold' ? 2 : 0;
}
