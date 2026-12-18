// `axstack state backup`: on-demand backup of Axstack state text to one
// per-host branch of a private GitHub repository. Preview is the default.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { boundRepo, defaultRun, errorReason, stateDirHold, validHome, verifyBound } from './repo-binding.js';
import { scanText } from './secret-scan.js';

export { defaultRun };

export const STATE_LIMITS = { file: 1 << 20, total: 100 << 20 };
const STATE_DIR = '.local/state/axstack';
const HOST = /^[a-z0-9][a-z0-9-]*$/;
// Every git command ignores user and system config and uses only the gh credential helper.
// GIT_CONFIG_GLOBAL names an empty owned file because git may lock and replace that path.
const GIT = ['git', '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
const SKIP_DIRS = new Set(['backups', 'context', 'orig', 'node_modules', '.git', '.cache', '__pycache__',
  '.venv', 'target', 'dist']);
const BACKUP_SUFFIX = /(?:\.(?:orig|bak|old|backup|save|prev|tmp)|~|[.-]\d[\d.:tz-]*)$/;
const ARCHIVE = /\.(?:tar|gz|tgz|zst|xz|bz2|zip|7z|bundle|jar|whl|deb|rpm|appimage|iso|dmg)$/;
const COPY_NAME = /^(?:claude\.md|agents\.md|gemini\.md|config\.toml)$|settings|credential|secret|token|netrc|\.env|^auth.*\.json$|\.pem$|\.key$|\.bak/;
const SETTINGS_KEYS = ['permissions', 'env', 'hooks', 'mcpServers', 'apiKeyHelper', 'enabledPlugins', 'statusLine',
  'model_providers'];
const PREFIX = 8192;
const utf8 = new TextDecoder('utf-8', { fatal: true });

export const HELP = `Usage: axstack state backup [--apply] [--json]

Back up Axstack state text from ~/.local/state/axstack to branch
host/<hostname> of the state repository bound in
~/.local/state/axstack/repos.json (see axstack bind --help). A missing binding
holds. On demand only: no timer or daemon.

HOME must be absolute and .local, .local/state and the state directory must be
real directories owned by this user; otherwise it holds before reading anything.
Selection walks the state tree without following links and keeps every
regular file that is valid UTF-8 text with no NUL byte; other files are
counted as binary. Each file is opened once without following links or
blocking and read into memory. Its device, inode, size, mtime and ctime must
match across the walk's lstat and the descriptor before and after reading, so
a file that changes at any point holds. The commit holds exactly those bytes,
and the report lists each file's size and sha256 from them. It excludes
archives and bundles by extension, cache trees (node_modules, .git or any tree
holding .git, .cache, __pycache__, .venv, target, dist) and writer backups
(backups/, context/, before-*/, orig/).
Names are matched case-insensitively after stripping backup suffixes (.orig
.bak .old .backup .save .prev .tmp ~ and numeric or dated suffixes): CLAUDE.md,
AGENTS.md, GEMINI.md, config.toml, auth*.json, *.pem, *.key and anything
containing settings, credential, secret, token, netrc, .env or .bak. JSON whose
top-level object has two or more Claude or Codex settings keys is excluded.
A text file above 1 MiB is skipped and listed. A snapshot above 100 MiB holds
and lists the largest paths. A built-in secret scan holds the whole run on any
hit and prints path:line rule only.

Flags:
  --apply  Run \`gh api repos/<fullName>\` and hold unless id, owner.id and
           full_name equal the binding, private is true and fork is
           false. Then in an owned 0700 temporary directory under $TMPDIR
           (or /tmp) run git with GIT_CONFIG_GLOBAL set to an empty file
           there, GIT_CONFIG_NOSYSTEM=1, core.hooksPath=/dev/null,
           core.fsmonitor=false, an empty init template and only the gh
           credential helper: ls-remote --exit-code host/<hostname>
           (absent starts a new history), verify the repository again and
           fetch it at depth 1. The index is built from the exact selected
           bytes with git hash-object --no-filters and update-index, so
           attributes, filters and ignore files cannot change it. The
           staged tree is read back at stage 0 and must equal the selection
           byte for byte, its total must fit the 100 MiB budget, and the
           scan runs on those staged blobs. Then it commits once, verifies
           the repository again and pushes without force. An unchanged
           snapshot makes no commit. The temporary directory is always
           removed.
  --json   Print the result as JSON.

git and gh run with an allowlisted environment (PATH, HOME, TMPDIR, USER,
XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, GH_TOKEN and GITHUB_TOKEN) pinned to
github.com. A caller's gh config directory, GIT_DIR, GIT_CONFIG_*, hooks,
proxies and askpass are never passed.

Without --apply it reads the state tree and binding only: no writes, no git,
no gh, no network. It never writes to ~/.local/state/axstack and never
prints tokens.
Operational failures such as a missing gh or git, an unreadable file or a
failed write hold with exit 2 and a reason, also under --json.
Exit codes: 0 preview, applied or unchanged; 2 hold; 1 bad arguments only.`;

function readHostname() {
  for (const file of ['/proc/sys/kernel/hostname', '/etc/hostname']) {
    try {
      return readFileSync(file, 'utf8').trim().split('.')[0];
    } catch {}
  }
  return '';
}

// One file identity, compared across the walk's lstat and the descriptor's fstat before and after reading,
// so that a file replaced, grown, shrunk or rewritten in place at any point holds instead of committing.
const IDENTITY = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'];
const sameFile = (a, b) => IDENTITY.every(key => a[key] === b[key]);

// Opens without following a final link or blocking on a FIFO and requires the regular file lstat saw.
// `changed` reports a different or non-regular file or one that changed while it was read.
function readRegular(path, limit, seen) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || !sameFile(before, seen)) return { changed: true };
    const bytes = new Uint8Array(Math.min(before.size, limit));
    let read = 0;
    while (read < bytes.length) {
      const n = readSync(fd, bytes, read, bytes.length - read, read);
      if (!n) break;
      read += n;
    }
    const stable = read === bytes.length && sameFile(fstatSync(fd), before);
    return stable ? { size: before.size, bytes } : { changed: true };
  } finally {
    closeSync(fd);
  }
}

const sha256 = bytes => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

// A sample of an oversized file may end inside a character; stream mode keeps that tail pending.
function asText(bytes, sample = false) {
  if (bytes.includes(0)) return null;
  try {
    return sample ? new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true }) : utf8.decode(bytes);
  } catch {
    return null;
  }
}

function stripBackupSuffixes(name) {
  let current = name.toLowerCase();
  for (let previous = ''; previous !== current;) {
    previous = current;
    current = current.replace(BACKUP_SUFFIX, '');
  }
  return current;
}

function excludedName(name) {
  return [name.toLowerCase(), stripBackupSuffixes(name)].some(n => ARCHIVE.test(n) || COPY_NAME.test(n));
}

function settingsExport(name, text) {
  if (!stripBackupSuffixes(name).endsWith('.json')) return false;
  try {
    const value = JSON.parse(text);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    return SETTINGS_KEYS.filter(key => Object.hasOwn(value, key)).length >= 2;
  } catch {
    return false;
  }
}

function skipDir(dir, name) {
  if (SKIP_DIRS.has(name) || name.startsWith('before-')) return true;
  try {
    lstatSync(`${dir}/${name}/.git`);
    return true;
  } catch (error) {
    // Only absence means no repository here; any other failure is raised and holds.
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/** Reads one candidate once as text; null when it is not an eligible text file. */
function eligibleText(full, name, limit, seen) {
  const content = readRegular(full, limit, seen);
  if (content?.changed) return { changed: true };
  const text = content && asText(content.bytes, content.size > limit);
  if (!content || text === null) return { binary: true };
  if (settingsExport(name, text)) return { excluded: true };
  return { size: content.size, bytes: content.bytes, text };
}

/**
 * Walks the state tree without following links. Each selected file is read exactly once; `contents`
 * holds those bytes for staging and `files` reports their size and sha256.
 */
export function selectState(root, limits = STATE_LIMITS) {
  const files = [];
  const contents = new Map();
  const skippedLarge = [];
  const findings = [];
  const holds = [];
  let binary = 0;
  const visit = (dir, prefix, name) => {
    const full = `${dir}/${name}`;
    const rel = `${prefix}${name}`;
    const stat = lstatSync(full);
    if (stat.isDirectory()) {
      if (!skipDir(dir, name)) walk(full, `${rel}/`, stat);
      return;
    }
    if (!stat.isFile() || excludedName(name)) return;
    const large = stat.size > limits.file;
    const item = eligibleText(full, name, large ? PREFIX : limits.file, stat);
    if (item.changed) holds.push(`${rel} changed while it was read`);
    else if (item.binary) binary += 1;
    else if (item.excluded) return;
    else if (large) skippedLarge.push({ path: rel, bytes: item.size });
    else {
      // Report the size of the bytes that will be staged, never a size from stat.
      files.push({ path: rel, bytes: item.bytes.length, sha256: sha256(item.bytes) });
      contents.set(rel, item.bytes);
      findings.push(...scanText(rel, item.text));
    }
  };
  // A directory replaced while it is walked, for example by a link out of the tree, holds the run.
  const sameDir = (dir, seen) => {
    const now = lstatSync(dir);
    return now.isDirectory() && now.dev === seen.dev && now.ino === seen.ino;
  };
  // An unreadable entry holds the run, because a skipped file would silently leave the backup.
  const walk = (dir, prefix, seen) => {
    const label = prefix || './';
    let names;
    try {
      names = readdirSync(dir).sort();
      if (!sameDir(dir, seen)) {
        holds.push(`${label} changed while it was read`);
        return;
      }
    } catch (error) {
      holds.push(`${label} cannot be read (${errorReason(error)})`);
      return;
    }
    for (const name of names) {
      try {
        visit(dir, prefix, name);
      } catch (error) {
        holds.push(`${prefix}${name} cannot be read (${errorReason(error)})`);
      }
    }
    try {
      if (!sameDir(dir, seen)) holds.push(`${label} changed while it was read`);
    } catch (error) {
      holds.push(`${label} cannot be read (${errorReason(error)})`);
    }
  };
  walk(root, '', lstatSync(root));
  return { files, contents, skippedLarge, findings, binary, holds };
}

function stateRoot(home) {
  const root = `${home}/${STATE_DIR}`;
  try {
    return lstatSync(root).isDirectory() ? root : null;
  } catch {
    return null;
  }
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const objectId = result => (result.code === 0 && OBJECT_ID.test(result.stdout.trim()) ? result.stdout.trim() : null);
const equalBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/**
 * Parses `git cat-file --batch` output for the requested ids, in order. Each record must name its id and
 * `blob`, give a decimal size that fits the buffer and end with LF, and nothing may follow the last record.
 */
function batchBlobs(bytes, ids) {
  const blobs = [];
  let at = 0;
  for (const id of ids) {
    const end = bytes.indexOf(10, at);
    if (end < 0) return null;
    const [oid, type, size, ...rest] = new TextDecoder().decode(bytes.subarray(at, end)).split(' ');
    if (rest.length || oid !== id || type !== 'blob' || !/^\d{1,15}$/.test(size ?? '')) return null;
    const stop = end + 1 + Number(size);
    if (stop >= bytes.length || bytes[stop] !== 10) return null;
    blobs.push(bytes.subarray(end + 1, stop));
    at = stop + 1;
  }
  return at === bytes.length ? blobs : null;
}

/**
 * Builds the index from the exact selected bytes with no working tree, filters or ignore rules, then reads
 * the staged tree back and requires it to equal the selection byte for byte.
 */
function stage({ files, contents, git, blobs, limits }) {
  // Stage the bytes read once during selection; the source tree is never read again.
  const snapshot = files.map(({ path }) => ({ path, bytes: contents.get(path) }));
  for (const [i, { bytes }] of snapshot.entries()) writeFileSync(`${blobs}/${i}`, bytes, { mode: 0o600 });
  const hashed = git(['hash-object', '-w', '--no-filters', '--stdin-paths'],
    snapshot.map((_, i) => `${blobs}/${i}\n`).join(''));
  const ids = hashed.stdout.split('\n').filter(Boolean);
  if (hashed.code || ids.length !== snapshot.length || !ids.every(id => OBJECT_ID.test(id))) {
    return { hold: 'git hash-object failed' };
  }
  if (git(['update-index', '-z', '--add', '--index-info'],
    snapshot.map(({ path }, i) => `100644 ${ids[i]}\t${path}\0`).join('')).code) {
    return { hold: 'git update-index failed' };
  }
  const listed = git(['ls-files', '-s', '-z']);
  const entries = listed.stdout.split('\0').filter(Boolean).map(line => {
    const tab = line.indexOf('\t');
    const [mode, id, stage] = line.slice(0, tab).split(' ');
    return { mode, id, stage, path: line.slice(tab + 1) };
  });
  const differs = { hold: 'the staged snapshot differs from the selection' };
  const byPath = new Map(entries.map(entry => [entry.path, entry]));
  // Every selected path must sit once at stage 0 as a regular blob and nothing else may be staged.
  const entryOk = entry => entry?.mode === '100644' && entry.stage === '0';
  if (listed.code || entries.length !== snapshot.length || snapshot.some(({ path }) => !entryOk(byPath.get(path)))) {
    return differs;
  }
  const ordered = snapshot.map(({ path }) => byPath.get(path));
  const read = git(['cat-file', '--batch'], ordered.map(entry => `${entry.id}\n`).join(''));
  const staged = read.code ? null : batchBlobs(read.bytes, ordered.map(entry => entry.id));
  if (!staged || staged.length !== snapshot.length) return differs;
  // Scan the exact staged blob bytes first, so that a credential that reached git is reported as such.
  const findings = snapshot.flatMap(({ path }, i) => scanText(path, asText(staged[i]) ?? ''));
  if (findings.length) return { findings };
  if (snapshot.some(({ bytes }, i) => !equalBytes(bytes, staged[i]))) return differs;
  // Enforce the budget on the staged sizes as well as the selected sizes.
  const bytes = staged.reduce((sum, blob) => sum + blob.length, 0);
  if (bytes > limits.total) return { hold: `staged snapshot of ${bytes} bytes exceeds the ${limits.total} byte budget` };
  return { staged };
}

/** Stages the selection on top of the host branch, then commits and pushes once. */
function push({ record, host, files, contents, run, remoteUrl, tmpdir, now, limits }) {
  const repo = record.fullName;
  const branch = `refs/heads/host/${host}`;
  const url = remoteUrl(repo);
  // Everything that can throw runs before the temporary directory exists, so that a failure leaves nothing.
  const when = now().toISOString();
  const base = mkdtempSync(`${tmpdir}/axstack-state-`);
  const work = `${base}/repo`;
  const blobs = `${base}/blobs`;
  const env = {
    GIT_CONFIG_GLOBAL: `${base}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: `axstack state backup ${host}`, GIT_AUTHOR_EMAIL: 'axstack-state-backup@localhost',
    GIT_COMMITTER_NAME: `axstack state backup ${host}`, GIT_COMMITTER_EMAIL: 'axstack-state-backup@localhost',
    GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when,
  };
  /** @param {string[]} args @param {string} [input] */
  const git = (args, input) => run([...GIT, ...args], { cwd: work, env, ...(input === undefined ? {} : { input }) });
  try {
    writeFileSync(env.GIT_CONFIG_GLOBAL, '', { mode: 0o600 });
    mkdirSync(work, { mode: 0o700 });
    mkdirSync(blobs, { mode: 0o700 });
    // An empty template keeps sample hooks and template config out of the temporary repository.
    if (git(['init', '-q', '--template=', '-b', 'backup']).code) return { hold: 'git init failed' };
    const remote = git(['ls-remote', '--exit-code', url, branch]);
    let parent = null;
    if (remote.code === 0) {
      const verified = verifyBound(run, record);
      if (verified.hold) return { hold: verified.hold };
      if (git(['fetch', '-q', '--depth', '1', url, branch]).code) return { hold: `cannot fetch host/${host} from ${repo}` };
      parent = objectId(git(['rev-parse', '--verify', '-q', 'FETCH_HEAD^{commit}']));
      if (!parent) return { hold: `cannot fetch host/${host} from ${repo}` };
    } else if (remote.code !== 2) return { hold: `cannot read host/${host} from ${repo}` };
    const staged = stage({ files, contents, git, blobs, limits });
    if (!staged.staged) return staged;
    const tree = objectId(git(['write-tree']));
    if (!tree) return { hold: 'git write-tree failed' };
    if (parent) {
      const parentTree = objectId(git(['rev-parse', '--verify', '-q', `${parent}^{tree}`]));
      if (!parentTree) return { hold: 'git rev-parse failed' };
      if (parentTree === tree) return { action: 'unchanged' };
    }
    const commit = objectId(git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', `axstack state backup ${host}`]));
    if (!commit) return { hold: 'git commit-tree failed' };
    const recheck = verifyBound(run, record);
    if (recheck.hold) return { hold: recheck.hold };
    if (git(['push', '-q', url, `${commit}:${branch}`]).code) return { hold: `push to host/${host} was rejected` };
    return { action: 'applied', commit };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

/**
 * @param {{home: string, apply?: boolean, hostname?: () => string, run?: typeof defaultRun,
 *   remoteUrl?: (repo: string) => string, limits?: typeof STATE_LIMITS, tmpdir?: string, now?: () => Date}} options
 */
export function stateBackup({
  home, apply = false, hostname = readHostname, run = defaultRun,
  remoteUrl = repo => `https://github.com/${repo}.git`, limits = STATE_LIMITS,
  tmpdir = Bun.env.TMPDIR || '/tmp', now = () => new Date(),
}) {
  const holds = [];
  const host = hostname();
  // Check HOME and every state ancestor before any walk, because a relative HOME or a linked ancestor would
  // list and read files outside the state tree.
  const nothing = hold => ({ action: 'hold', repo: null, branch: `host/${host}`, files: [], skippedLarge: [],
    findings: [], binary: 0, bytes: 0, holds: [hold], largest: [] });
  const unsafe = validHome(home) ? stateDirHold(home) : 'HOME must be an absolute path';
  if (unsafe) return nothing(unsafe);
  if (!HOST.test(host)) holds.push('hostname must match ^[a-z0-9][a-z0-9-]*$');
  const binding = boundRepo(home, 'state');
  const record = 'record' in binding ? binding.record : null;
  if ('hold' in binding) holds.push(binding.hold);
  const root = stateRoot(home);
  if (!root) holds.push(`${STATE_DIR} must be a directory`);
  const { contents, ...selection } = root ? selectState(root, limits)
    : { files: [], contents: new Map(), skippedLarge: [], findings: [], binary: 0, holds: [] };
  // Ancestors are checked again after the walk, because a link swapped in during it could have listed outside files.
  const swapped = stateDirHold(home);
  if (swapped) return nothing(swapped);
  const { files } = selection;
  holds.push(...selection.holds);
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const result = {
    action: 'preview', repo: record?.fullName ?? null, branch: `host/${host}`, ...selection, bytes, holds, largest: [],
  };
  if (bytes > limits.total) {
    holds.push(`snapshot of ${bytes} bytes exceeds the ${limits.total} byte budget`);
    result.largest = [...files].sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path)).slice(0, 10);
  }
  if (selection.findings.length) holds.push('secret scan found credentials');
  if (holds.length || !record) return { ...result, action: 'hold' };
  if (!apply) return result;

  const verified = verifyBound(run, record);
  if (verified.hold) return { ...result, action: 'hold', holds: [verified.hold] };
  let outcome;
  try {
    outcome = push({ record, host, files, contents, run, remoteUrl, tmpdir, now, limits });
  } catch (error) {
    outcome = { hold: `state backup failed (${errorReason(error)})` };
  }
  if (outcome.findings) {
    return { ...result, action: 'hold', findings: outcome.findings, holds: ['secret scan found credentials'] };
  }
  if (outcome.hold) return { ...result, action: 'hold', holds: [outcome.hold] };
  return { ...result, ...outcome };
}

// Walked names may hold newlines or escape sequences, so text output quotes them to keep one record per line.
const shown = text => (/\p{Cc}/u.test(text) ? JSON.stringify(text) : text);

function print(result) {
  console.log(`State backup ${result.action}: ${result.files.length} files, ${result.bytes} bytes, ` +
    `${result.binary} binary excluded -> ${result.repo ?? 'unbound'} ${result.branch}`);
  if (result.commit) console.log(`commit ${result.commit}`);
  for (const file of result.skippedLarge) console.log(`skipped (over 1 MiB): ${shown(file.path)} ${file.bytes} bytes`);
  for (const file of result.largest) console.log(`large: ${shown(file.path)} ${file.bytes} bytes`);
  for (const finding of result.findings) console.log(`${shown(finding.path)}:${finding.line} ${finding.rule}`);
  for (const hold of result.holds) console.log(`hold: ${shown(hold)}`);
}

export function stateCli(argv) {
  const [verb, ...args] = argv;
  const help = arg => arg === '--help' || arg === '-h';
  if ((help(verb) && !args.length) || (verb === 'backup' && args.length === 1 && help(args[0]))) {
    console.log(HELP);
    return 0;
  }
  if (verb !== 'backup' || new Set(args).size !== args.length || args.some(a => a !== '--apply' && a !== '--json')) {
    console.error(HELP);
    return 1;
  }
  let result;
  try {
    result = stateBackup({ home: Bun.env.HOME, apply: args.includes('--apply') });
  } catch (error) {
    result = { action: 'hold', repo: null, branch: null, files: [], bytes: 0, skippedLarge: [], findings: [],
      binary: 0, holds: [`state backup failed (${errorReason(error)})`], largest: [] };
  }
  if (args.includes('--json')) console.log(JSON.stringify(result));
  else print(result);
  return result.action === 'hold' ? 2 : 0;
}
