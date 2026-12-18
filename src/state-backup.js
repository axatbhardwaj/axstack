// `axstack state backup`: on-demand backup of state text to a per-host branch; preview by default.
import {
  closeSync, constants, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync,
  readdirSync, rmSync, writeFileSync,
} from 'node:fs';
import {
  boundRecord, defaultRun, errorReason, parseBindings, stateDirHold, validHome, verifyBound,
} from './repo-binding.js';
import { scanText } from './secret-scan.js';

export { defaultRun };

export const STATE_LIMITS = { file: 1 << 20, total: 100 << 20 };
const STATE_DIR = '.local/state/axstack';
const HOST = /^[a-z0-9][a-z0-9-]*$/;
// git ignores user and system config (an owned empty GIT_CONFIG_GLOBAL) and uses only the gh helper.
const GIT = ['git', '-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential',
  '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false',
  '-c', 'http.followRedirects=false'];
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

Backs up state text from ~/.local/state/axstack to branch host/<hostname> of
the repository bound in repos.json (see axstack bind). On demand only. A
missing binding, unsafe HOME or linked ancestor holds. The walk opens HOME,
then each directory by one name through /proc/self/fd with O_NOFOLLOW, and
lists and reads only through held descriptors. It keeps UTF-8 text files with
no NUL byte, each read once (repos.json too: the selection reuses the bytes the
binding came from); a change to device, inode, size, mtime or ctime holds.
It skips archives, caches, .git trees, writer backups, instruction, settings
and credential copies, and settings-export JSON. A file over 1 MiB is listed
and skipped; over 100 MiB in total holds. repos.json is read through the
same held root. A secret scan of contents and path names holds on any hit and
prints path:line rule only; a path with a finding shows as <redacted path N>.
One outbound gate scans every string handed to git (hostname, branch,
author, subject, date, paths and contents) before any git call; a hit shows
as a placeholder such as <hostname>.

Flags:
  --apply  Verify the binding with \`gh api repos/<fullName>\` (id, owner.id,
           full_name, private, not a fork) before ls-remote, fetch and push.
           In an owned 0700 temporary directory, run git with
           GIT_CONFIG_GLOBAL set to an empty file, GIT_CONFIG_NOSYSTEM=1, no
           hooks or fsmonitor, http.followRedirects=false, an empty template,
           an empty HOME so that .netrc is never read, and only the gh
           credential helper with GH_CONFIG_DIR=~/.config/gh from the real
           HOME. Stage the exact selected bytes with hash-object
           --no-filters, check the staged tree and blobs, commit once and
           push without force.
  --json   Print the result as JSON.

git and gh get an allowlisted environment (PATH, HOME, TMPDIR, USER,
XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS, GH_TOKEN and GITHUB_TOKEN) pinned to
github.com. A caller's gh config directory is never passed.
Without --apply nothing is written and no command runs. Operational
failures hold with exit 2 and a reason, also under --json.
Exit codes: 0 preview, applied or unchanged; 2 hold; 1 bad arguments only.`;

function readHostname() {
  for (const file of ['/proc/sys/kernel/hostname', '/etc/hostname']) {
    try {
      return readFileSync(file, 'utf8').trim().split('.')[0];
    } catch {}
  }
  return '';
}

// One identity across lstat and fstat before and after reading, so that any change holds.
const IDENTITY = ['dev', 'ino', 'size', 'mtimeMs', 'ctimeMs'];
const sameFile = (a, b) => IDENTITY.every(key => a[key] === b[key]);

// Opens without following a link or blocking; `changed` means not the regular file lstat saw.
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

// Each child is one name under a held directory descriptor, so that no swap can move a read outside.
const at = (fd, name) => `/proc/self/fd/${fd}/${name}`;
const DIR_OPEN = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW;

// Opens HOME, then .local, state and axstack one name at a time, each a directory owned by this user.
function openStateRoot(home) {
  let fd = -1;
  let dir = 'HOME';
  try {
    fd = openSync(home, constants.O_RDONLY | constants.O_DIRECTORY);
    for (const part of STATE_DIR.split('/')) {
      dir = dir === 'HOME' ? part : `${dir}/${part}`;
      const parent = fd;
      fd = -1;
      try { fd = openSync(at(parent, part), DIR_OPEN); } finally { closeSync(parent); }
      const stat = fstatSync(fd);
      if (stat.uid !== process.geteuid() || (dir === STATE_DIR && stat.mode & 0o022)) {
        throw Object.assign(new Error(), { code: 'EPERM' });
      }
    }
    return { fd };
  } catch (error) {
    if (fd >= 0) closeSync(fd);
    return { hold: `${dir} cannot be opened (${errorReason(error)})` };
  }
}

// Reads repos.json through the held state root, never by path, and validates those exact bytes with the shared
// binding rules, so that the authorization record and the selection come from one directory instance.
// `read` keeps the stat and bytes, so that the walk selects exactly the bytes the binding came from.
function readBinding(rootFd, limit) {
  let read;
  try {
    const path = at(rootFd, 'repos.json');
    const seen = lstatSync(path);
    read = { seen, content: seen.isFile() ? readRegular(path, limit, seen) : null };
    if (read.content?.changed) return { binding: { hold: 'repos.json changed while it was read' }, read };
    // A binding is validated only when read in full, so that no record is derived from a truncated prefix.
    if (read.content && read.content.size > limit) {
      return { binding: { hold: `repos.json is larger than the ${limit} byte limit` }, read };
    }
    const parsed = parseBindings(read.content ? utf8.decode(read.content.bytes) : '', seen);
    return { binding: 'hold' in parsed ? parsed : boundRecord(parsed.bindings, 'state'), read };
  } catch (error) {
    if (error?.code === 'ENOENT') return { binding: boundRecord({}, 'state'), read };
    return { binding: { hold: `repos.json cannot be read (${errorReason(error)})` }, read };
  }
}

const equalBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** True when the selection carries exactly the validated binding bytes as repos.json. */
export const carriesBinding = (contents, validated) => equalBytes(contents.get('repos.json') ?? new Uint8Array(), validated);

/** Reads one candidate once as text; null when it is not an eligible text file. */
function eligibleText(full, name, limit, seen, content = readRegular(full, limit, seen)) {
  if (content?.changed) return { changed: true };
  const text = content && asText(content.bytes, content.size > limit);
  if (!content || text === null) return { binary: true };
  if (settingsExport(name, text)) return { excluded: true };
  return { size: content.size, bytes: content.bytes, text };
}

/** Walks the state tree by descriptor; `contents` holds each selected file's bytes, read once. */
export function selectState(home, limits = STATE_LIMITS) {
  const files = [];
  const contents = new Map();
  const skippedLarge = [];
  const findings = [];
  const holds = [];
  let binary = 0;
  // A path is scanned like content before it is printed or staged. A path with a finding is reported only as
  // a numbered placeholder, because printing it would leak the credential it holds.
  const labels = new Map();
  let redacted = 0;
  const label = rel => {
    if (labels.has(rel)) return labels.get(rel);
    const rules = new Set(scanText('', rel).map(finding => finding.rule));
    const shown = rules.size ? `<redacted path ${++redacted}>` : rel;
    for (const rule of rules) findings.push({ path: shown, line: 0, rule });
    labels.set(rel, shown);
    return shown;
  };
  const visit = (dirFd, prefix, name) => {
    const full = at(dirFd, name);
    const rel = `${prefix}${name}`;
    const stat = lstatSync(full);
    // A validated binding must still be the same regular file here; a link, FIFO or directory in its place holds.
    if (prefix === '' && name === 'repos.json' && binding.record && !(stat.isFile() && sameFile(stat, bindingRead.seen))) {
      holds.push('repos.json changed while it was read');
      return;
    }
    if (stat.isDirectory()) {
      if (SKIP_DIRS.has(name) || name.startsWith('before-')) return;
      const fd = openSync(full, DIR_OPEN);
      try {
        const now = fstatSync(fd);
        if (now.dev !== stat.dev || now.ino !== stat.ino) holds.push(`${label(`${rel}/`)} changed while it was read`);
        else if (!hasGit(fd)) walk(fd, `${rel}/`);
      } finally {
        closeSync(fd);
      }
      return;
    }
    if (!stat.isFile() || excludedName(name)) return;
    const large = stat.size > limits.file;
    const limit = large ? PREFIX : limits.file;
    // repos.json reuses the bytes the binding was read from; any change since then holds.
    const reused = prefix === '' && name === 'repos.json' && bindingRead ? bindingRead : null;
    const content = !reused ? undefined : reused.content && !reused.content.changed && sameFile(stat, reused.seen)
      ? { size: reused.content.size, bytes: reused.content.bytes.subarray(0, limit) } : { changed: true };
    const item = eligibleText(full, name, limit, stat, content);
    if (item.changed) holds.push(`${label(rel)} changed while it was read`);
    else if (item.binary) binary += 1;
    else if (item.excluded) return;
    else if (large) skippedLarge.push({ path: label(rel), bytes: item.size });
    else if (label(rel) !== rel) findings.push(...scanText(label(rel), item.text));
    else {
      // Report the size of the bytes that will be staged, never a size from stat.
      files.push({ path: rel, bytes: item.bytes.length, sha256: sha256(item.bytes) });
      contents.set(rel, item.bytes);
      findings.push(...scanText(rel, item.text));
    }
  };
  // A tree holding .git is a repository copy; only absence of .git lets the walk continue.
  const hasGit = fd => {
    try {
      lstatSync(at(fd, '.git'));
      return true;
    } catch (error) {
      if (error?.code === 'ENOENT') return false;
      throw error;
    }
  };
  // An unreadable entry holds the run, because a skipped file would silently leave the backup.
  const walk = (fd, prefix) => {
    const where = prefix ? label(prefix) : './';
    let names;
    try {
      names = readdirSync(`/proc/self/fd/${fd}`).sort();
    } catch (error) {
      holds.push(`${where} cannot be read (${errorReason(error)})`);
      return;
    }
    for (const name of names) {
      try {
        visit(fd, prefix, name);
      } catch (error) {
        holds.push(`${label(`${prefix}${name}`)} cannot be read (${errorReason(error)})`);
      }
    }
  };
  let bindingRead;
  const root = openStateRoot(home);
  /** @type {{hold?: string, record?: {id: number, ownerId: number, fullName: string}}} */
  let binding = { hold: root.hold };
  if (root.hold) holds.push(root.hold);
  else {
    try {
      ({ binding, read: bindingRead } = readBinding(root.fd, limits.file));
      walk(root.fd, '');
    } finally {
      closeSync(root.fd);
    }
  }
  // A selection carrying a record must carry the validated binding itself, byte for byte.
  const hold = 'repos.json changed while it was read';
  if (binding.record && !(files.some(f => f.path === 'repos.json') && carriesBinding(contents, bindingRead.content.bytes))
    && !holds.includes(hold)) holds.push(hold);
  return { binding, files, contents, skippedLarge, findings, binary, holds };
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const objectId = result => (result.code === 0 && OBJECT_ID.test(result.stdout.trim()) ? result.stdout.trim() : null);

/**
 * The one outbound scan. Every string handed to git passes here as [placeholder, text, content] before any
 * git call; a finding names only the placeholder, so that the value is never printed. Content keeps its line
 * numbers, and a whole string such as a path or the hostname reports line 0 like a path label.
 */
export function outboundGate(entries) {
  return entries.flatMap(([placeholder, text, content = false]) => {
    const found = scanText(placeholder, text);
    return content ? found : [...new Set(found.map(finding => finding.rule))].map(rule => ({ path: placeholder, line: 0, rule }));
  });
}

// The git strings that derive from the hostname, shared by the gate and the commit so that both see the same text.
const commitStrings = host => ({ branch: `refs/heads/host/${host}`, name: `axstack state backup ${host}`,
  email: 'axstack-state-backup@localhost', subject: `axstack state backup ${host}` });
const METADATA = [['<hostname>', 'host'], ['<branch>', 'branch'], ['<author name>', 'name'], ['<author email>', 'email'],
  ['<commit subject>', 'subject']];

/** Parses `git cat-file --batch` output for `ids` in order; any framing fault returns null. */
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

/** Stages the exact selected bytes without filters and requires the staged tree to equal them. */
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
  // Every staged path string passes the gate too, and one with a finding is reported only by its position.
  const pathFindings = outboundGate(entries.map((entry, i) => [`<staged path ${i + 1}>`, entry.path]));
  if (pathFindings.length) return { findings: pathFindings };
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
  const findings = outboundGate(snapshot.map(({ path }, i) => [path, asText(staged[i]) ?? '', true]));
  if (findings.length) return { findings };
  if (snapshot.some(({ bytes }, i) => !equalBytes(bytes, staged[i]))) return differs;
  // Enforce the budget on the staged sizes as well as the selected sizes.
  const bytes = staged.reduce((sum, blob) => sum + blob.length, 0);
  if (bytes > limits.total) return { hold: `staged snapshot of ${bytes} bytes exceeds the ${limits.total} byte budget` };
  return { staged, entries: ordered };
}

/** Stages the selection on top of the host branch, then commits and pushes once. */
function push({ home, record, host, files, contents, run, remoteUrl, tmpdir, now, limits }) {
  const repo = record.fullName;
  const strings = commitStrings(host);
  const { branch } = strings;
  const url = remoteUrl(repo);
  // Everything that can throw runs before the temporary directory exists, so that a failure leaves nothing.
  const when = now().toISOString();
  const dated = outboundGate([['<commit date>', when]]);
  if (dated.length) return { findings: dated };
  const base = mkdtempSync(`${tmpdir}/axstack-state-`);
  const work = `${base}/repo`;
  const blobs = `${base}/blobs`;
  // git gets an empty private HOME, so that it never reads .netrc or other files there. The gh credential
  // helper still finds the real gh config through GH_CONFIG_DIR built from the validated HOME.
  const env = {
    HOME: `${base}/home`, GH_CONFIG_DIR: `${home}/.config/gh`,
    GIT_CONFIG_GLOBAL: `${base}/gitconfig`, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: strings.name, GIT_AUTHOR_EMAIL: strings.email,
    GIT_COMMITTER_NAME: strings.name, GIT_COMMITTER_EMAIL: strings.email,
    GIT_AUTHOR_DATE: when, GIT_COMMITTER_DATE: when,
  };
  /** @param {string[]} args @param {string} [input] */
  const git = (args, input) => run([...GIT, ...args], { cwd: work, env, ...(input === undefined ? {} : { input }) });
  try {
    writeFileSync(env.GIT_CONFIG_GLOBAL, '', { mode: 0o600 });
    mkdirSync(env.HOME, { mode: 0o700 });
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
    // The tree to commit must list exactly the staged blobs, checked before the unchanged test and commit-tree.
    const listed = git(['ls-tree', '-r', '-z', tree]);
    const want = staged.entries.map(entry => `100644 blob ${entry.id}\t${entry.path}`).sort();
    if (listed.code || listed.stdout.split('\0').filter(Boolean).sort().join('\0') !== want.join('\0')) {
      return { hold: 'the tree to commit differs from the staged snapshot' };
    }
    if (parent) {
      const parentTree = objectId(git(['rev-parse', '--verify', '-q', `${parent}^{tree}`]));
      if (!parentTree) return { hold: 'git rev-parse failed' };
      if (parentTree === tree) return { action: 'unchanged' };
    }
    const commit = objectId(git(['commit-tree', tree, ...(parent ? ['-p', parent] : []), '-m', strings.subject]));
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
  // The hostname, branch and repository are scanned before any return, so that no hold prints a credential.
  const rules = text => [...new Set(scanText('', text).map(finding => finding.rule))];
  const hostRules = [...new Set([...rules(host), ...rules(`refs/heads/host/${host}`)])];
  const branch = hostRules.length ? '<redacted branch>' : `host/${host}`;
  // HOME and every state ancestor are checked before any walk, because a link could point it outside.
  const nothing = hold => ({ action: 'hold', repo: null, branch, files: [], skippedLarge: [],
    findings: [], binary: 0, bytes: 0, holds: [hold], largest: [] });
  const unsafe = validHome(home) ? stateDirHold(home) : 'HOME must be an absolute path';
  if (unsafe) return nothing(unsafe);
  if (!HOST.test(host)) holds.push('hostname must match ^[a-z0-9][a-z0-9-]*$');
  const { binding, contents, ...selection } = selectState(home, limits);
  const record = binding.record ?? null;
  const repoRules = record ? rules(record.fullName) : [];
  selection.findings.push(...hostRules.map(rule => ({ path: '<hostname>', line: 0, rule })),
    ...repoRules.map(rule => ({ path: '<repo>', line: 0, rule })));
  if (binding.hold && !selection.holds.includes(binding.hold)) holds.push(binding.hold);
  const { files } = selection;
  holds.push(...selection.holds);
  // Every outbound string passes the gate before any git call; a hit in the metadata also hides the branch.
  const strings = { host, ...commitStrings(host) };
  const outbound = outboundGate([...METADATA.map(([placeholder, key]) => [placeholder, strings[key]]),
    ...files.flatMap(({ path }, i) => [[`<path ${i + 1}>`, path], [path, asText(contents.get(path)) ?? '', true]])]);
  const leaked = outbound.some(finding => METADATA.some(([placeholder]) => finding.path === placeholder));
  selection.findings = [...new Map([...selection.findings, ...outbound].map(f => [JSON.stringify(f), f])).values()];
  const bytes = files.reduce((sum, file) => sum + file.bytes, 0);
  const result = {
    action: 'preview', repo: repoRules.length ? '<redacted repo>' : record?.fullName ?? null,
    branch: leaked ? '<redacted branch>' : branch, ...selection, bytes, holds, largest: [],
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
    outcome = push({ home, record, host, files, contents, run, remoteUrl, tmpdir, now, limits });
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
    `${result.binary} binary excluded -> ${shown(result.repo ?? 'unbound')} ${shown(result.branch ?? '')}`);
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
