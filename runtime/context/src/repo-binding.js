import { spawnSync } from 'node:child_process';
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from 'node:fs';

// Repository binding (R12): `axstack bind` records the approved repositories by ID and
// verifyBound() guards every network call against that record. The gh login only authenticates.
export const BINDING_PATH = '.local/state/axstack/repos.json';
const ROLES = ['context', 'state'];
const NAME = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/;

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
    const value = process.env[key];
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
    result = spawnSync(cmd[0], cmd.slice(1), {
      cwd, env: spawnEnv(env), input, timeout: 120_000, killSignal: 'SIGKILL',
      maxBuffer: 16 * 1024 * 1024,
    });
    if (result.error) throw result.error;
  } catch (error) {
    // A missing or unstartable binary is an operational failure, reported like a failed command.
    return { code: 127, stdout: '', stderr: `${cmd[0]} could not be started (${errorReason(error)})`,
      bytes: new Uint8Array(), spawnError: true };
  }
  return {
    code: result.status ?? 1, stdout: result.stdout.toString(), stderr: result.stderr.toString(),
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
        text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(readFileSync(fd));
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
  if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077 || stat.uid !== process.geteuid()) return hold;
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
  return record ? { record } : { hold: `no ${role} repository is bound` };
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
