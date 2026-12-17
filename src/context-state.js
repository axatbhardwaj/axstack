import { hashContent } from './manifest.js';
import { FILES, STATE, requireSafe } from './context-files.js';
import { splitContext } from './context-block.js';

export const MANIFEST = `${STATE}/manifest.json`;
export const LOCK = `${STATE}/writer`;
export const BACKUPS = `${STATE}/backups`;
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

export function snapshot(file, separator) {
  if (!file) return null;
  const { text, mode, gid } = file;
  const hash = hashContent(text);
  return { hash, mode, gid, separator };
}

export function sameFile(a, b) {
  return a?.text === b?.text && a?.mode === b?.mode && a?.gid === b?.gid;
}

function unpack(files, record) {
  if (record === null) return { file: null, owner: null };
  const { hash, mode, gid, separator } = record;
  requireSafe(digest(hash) && Number.isInteger(mode) && mode >= 0 &&
    mode <= 0o777 && !(mode & 0o022) && Number.isSafeInteger(gid) && gid >= 0);
  const { text } = files.read(`${BACKUPS}/${hash}`);
  const file = { text, mode, gid };
  requireSafe(JSON.stringify(snapshot(file, separator)) === JSON.stringify(record));
  const parts = splitContext(text, separator);
  requireSafe(parts ? separator !== null : separator === null);
  return { file, owner: parts && { separator, block: parts.block } };
}

export function encode(home, entries, restored) {
  const data = { version: 1, home: hashContent(home), restored, entries };
  return JSON.stringify({ ...data, checksum: hashContent(data) });
}

export function loadState(files) {
  for (const dir of [STATE, BACKUPS]) {
    const stat = files.inspect(dir);
    requireSafe(!stat || stat.isDirectory());
  }
  const raw = files.read(MANIFEST)?.text ?? null;
  if (raw === null) return { raw, entries: [], rows: [] };
  const { entries, restored } = JSON.parse(raw);
  requireSafe(typeof restored === 'boolean' && Array.isArray(entries) &&
    entries.length === FILES.length && encode(files.home, entries, restored) === raw);
  const rows = FILES.map(([path], index) => {
    const entry = entries[index];
    requireSafe(entry.path === path && Object.keys(entry).length === 3);
    const before = unpack(files, entry.before);
    const after = unpack(files, entry.after);
    return { current: restored ? before : after, previous: before };
  });
  return { raw, entries, rows };
}

export function backup(files, file, verify) {
  if (!file) return;
  const path = `${BACKUPS}/${hashContent(file.text)}`;
  if (!files.read(path)) {
    files.replace(path, { text: file.text, mode: 0o600 }, () => {
      verify();
      requireSafe(!files.inspect(path));
    });
    files.inspect(path, true);
  }
  requireSafe(files.read(path).text === file.text);
}
