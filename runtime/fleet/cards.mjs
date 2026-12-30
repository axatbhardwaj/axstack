// Adapted from Axstack 12.0.0, src/context-{files,block,modules,hosts}.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';

const PROFILE = '.config/axstack/context';
function requireSafe(condition) {
  if (!condition) throw new Error('unsafe context input');
}

const identity = stat => stat && [
  stat.dev, stat.ino, stat.uid, stat.gid, stat.mode,
  stat.isDirectory() ? null : stat.ctimeMs,
].join(':');

// Remember each component, including absent files, while reading.
export function contextFiles(home) {
  requireSafe(!home?.split('/').some(part => part === '.codex-alt' || part === '.claude-alt'));
  const identities = new Map();
  function inspect(path) {
    requireSafe(home?.startsWith('/') && home !== '/' && realpathSync(home) === home);
    let current = '';
    for (const part of ['', ...path.split('/').filter(Boolean)]) {
      current = current ? `${current}/${part}` : part;
      const stat = lstatSync(current ? `${home}/${current}` : home, { throwIfNoEntry: false });
      if (identities.has(current)) {
        requireSafe(identities.get(current) === identity(stat));
      }
      identities.set(current, identity(stat));
      if (!stat) return null;
      requireSafe(stat.uid === process.geteuid());
      if (!stat.isSymbolicLink()) requireSafe(!(stat.mode & 0o022));
      // Check retained directories too, because new children inherit setgid.
      if (stat.isDirectory()) requireSafe(!(stat.mode & 0o7000));
      if (!current || current !== path) requireSafe(stat.isDirectory());
      if (current === path) return stat;
    }
  }

  function read(path) {
    const stat = inspect(path);
    if (!stat) return null;
    requireSafe(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o7000));
    const fd = openSync(`${home}/${path}`,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      requireSafe(identity(fstatSync(fd)) === identity(stat));
      const text = new TextDecoder('utf-8', {
        fatal: true, ignoreBOM: true,
      }).decode(readFileSync(fd));
      requireSafe(!text.includes('\0') && identity(fstatSync(fd)) === identity(stat));
      return { text, mode: stat.mode & 0o777, gid: stat.gid };
    } finally {
      closeSync(fd);
    }
  }

  inspect('');
  return { inspect, read, home };
}

// Reserve Axstack comments except known metadata, because a misspelled
// delimiter cannot establish ownership of an instruction block.
const marker = /<!--\s*axstack(?!-(?:author|automation|meta|review|scope)(?=[\s:]))/gi;

export function profileText(files, name) {
  const text = files.read(`${PROFILE}/${name}.md`)?.text ?? null;
  requireSafe(text?.trim() && !text.match(marker));
  return text;
}

// List Markdown names in a profile directory, or null when it is absent.
export function listMarkdown(files, directory) {
  const stat = files.inspect(directory);
  if (!stat) return null;
  requireSafe(stat.isDirectory());
  const path = `${files.home}/${directory}`;
  const fd = openSync(path, constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    requireSafe(opened.dev === stat.dev && opened.ino === stat.ino);
    const dir = process.platform === 'linux' ? `/proc/self/fd/${fd}` : path;
    const entries = readdirSync(dir).filter(name => name.endsWith('.md'));
    files.inspect(directory);
    return entries.sort();
  } finally {
    closeSync(fd);
  }
}

// Parse a closed front matter set, because unknown keys cannot be routed safely.
export function frontMatter(text, keys) {
  const lines = text.split(/\r?\n/);
  const end = lines.indexOf('---', 1);
  const body = lines.slice(end + 1).join('\n');
  requireSafe(lines[0] === '---' && end > 1 && body.trim());
  const pattern = new RegExp(`^(${keys.join('|')}):[ \\t]+(.+)$`);
  const fields = new Map();
  for (const line of lines.slice(1, end)) {
    const match = pattern.exec(line);
    requireSafe(match && !fields.has(match[1]) && match[2].trim());
    // Check the raw value before trimming, because trim() strips \v and \f that must still hold.
    requireSafe(!/[^\P{Cc}\t]/u.test(match[2]));
    const value = match[2].trim();
    requireSafe(!/\p{Cc}/u.test(value));
    fields.set(match[1], value);
  }
  return { fields, body };
}

const directory = `${PROFILE}/hosts`;
// One host name grammar for files and hostnames, because the spec caps a name at 63 characters.
const HOST_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const TASK_CLASSES = [
  'browser-test', 'teams-read', 'android-emulator', 'heavy-cpu', 'gpu', 'unattended',
];

// Pure parser shared with placement, so that routing reads the same declared facts.
export function parseHostCard(name, text) {
  const stem = name.replace(/\.md$/, '');
  requireSafe(HOST_NAME.test(stem));
  const { fields, body } = frontMatter(text, ['host', 'role', 'summary', 'accepts', 'denies']);
  // Keep the rendered body free of control bytes, because it reaches every agent prompt.
  requireSafe(!/[^\P{Cc}\t\n\r]/u.test(body));
  const list = key => fields.get(key)?.split(',').map(value => value.trim()) ?? [];
  const accepts = list('accepts');
  const denies = list('denies');
  for (const values of [accepts, denies]) {
    requireSafe(values.every(value => TASK_CLASSES.includes(value)) &&
      new Set(values).size === values.length);
  }
  const role = fields.get('role');
  const summary = fields.get('summary');
  requireSafe(fields.get('host') === stem && role && summary &&
    !accepts.some(value => denies.includes(value)));
  return { host: stem, role, summary, accepts, denies, body, hash: createHash('sha256').update(text).digest('hex') };
}

// Cards sorted by host, or null without hosts/, because unseeded hosts have no cards yet.
export function readHosts(files) {
  const names = listMarkdown(files, directory);
  const cards = names?.map(name => {
    requireSafe(name.endsWith('.md') && HOST_NAME.test(name.slice(0, -3)));
    return parseHostCard(name, profileText(files, `hosts/${name.slice(0, -3)}`));
  });
  return cards?.sort((left, right) => (left.host < right.host ? -1 : 1)) ?? null;
}

// A hostname is used only when it is a valid card name, because anything else must never match or echo.
export function validHostname(value) {
  return typeof value === 'string' && HOST_NAME.test(value) ? value : null;
}

// Drop only the transport newline, because trimming would let ' io ' match the io card.
export function parseHostname(raw) {
  return validHostname(raw.replace(/\n$/, ''));
}

const readKernel = () => readFileSync('/proc/sys/kernel/hostname', 'utf8');

// Kernel hostname without node:os, or null, because a failed lookup must fail closed.
export function localHostname(read = readKernel, spawn) {
  try {
    return parseHostname(read());
  } catch {
    try {
      const result = spawn();
      return !result.error && result.status === 0 ? parseHostname(result.stdout.toString()) : null;
    } catch {
      return null;
    }
  }
}
