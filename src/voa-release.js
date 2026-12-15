import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from './posixpath.js';

export const voaRelease = Object.freeze({
  version: 1,
  desktopVersion: '0.1.16',
  revision: '8b1a6d597f0d5672faa614149f13d587ba643a49',
  sha256: '111e909540f6d3f819e9bd853371f02bf9a2ecd63dc20cdfc66ffc5bd1ec5be9',
});

// GNU sha256sum escapes backslashes and line breaks. Only accept unescaped,
// unambiguous records with lossless UTF-8 filenames.
function ambiguous(name) {
  return /[\\\p{Cc}]/u.test(name);
}

function hashFile(path, info, buffer) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const current = fstatSync(fd);
    if (!current.isFile() || current.dev !== info.dev || current.ino !== info.ino || current.size !== info.size) {
      throw new Error('VOA frontend changed during verification');
    }
    const hash = new Bun.CryptoHasher('sha256');
    let remaining = info.size;
    while (remaining > 0) {
      const count = readSync(fd, buffer, 0, Math.min(remaining, buffer.length), null);
      if (!count) throw new Error('VOA frontend changed during verification');
      hash.update(buffer.subarray(0, count));
      remaining -= count;
    }
    if (fstatSync(fd).ctimeMs !== current.ctimeMs) throw new Error('VOA frontend changed during verification');
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

export function verifyFrontend(frontend, expected = voaRelease.sha256) {
  try {
    if (
      !isAbsolute(frontend) ||
      frontend === '/' ||
      ambiguous(frontend) ||
      realpathSync(frontend) !== frontend ||
      !lstatSync(frontend).isDirectory()
    )
      throw new Error();
  } catch {
    throw new Error('Expected a canonical absolute frontend directory without symlinks');
  }
  const files = [];
  const buffer = Buffer.alloc(256 * 1024);
  let entries = 0;
  let bytes = 0;
  function walk(directory, depth) {
    if (depth > 32) throw new Error('VOA frontend exceeds depth limit');
    const names = readdirSync(join(frontend, directory), { encoding: 'buffer' });
    entries += names.length;
    if (entries > 16384) throw new Error('VOA frontend exceeds entry limit');
    for (const entry of names) {
      // Bun 1.3 returns Uint8Array here and newer releases return Buffer.
      const raw = Buffer.from(entry);
      const name = raw.toString('utf8');
      if (ambiguous(name) || !raw.equals(Buffer.from(name))) throw new Error('Ambiguous VOA frontend filename');
      const relative = join(directory, name);
      const path = join(frontend, relative);
      const info = lstatSync(path);
      if (info.isDirectory()) {
        walk(relative, depth + 1);
      } else {
        if (!info.isFile()) throw new Error('Expected only directories and regular files in VOA frontend');
        bytes += info.size;
        if (bytes > 512 * 1024 * 1024) throw new Error('VOA frontend exceeds size limit');
        files.push({ name: Buffer.from(relative), hash: hashFile(path, info, buffer) });
      }
    }
  }
  walk('', 0);
  // Sort complete paths as bytes, since a depth-first walk can put a/b before a-.
  files.sort((a, b) => Buffer.compare(a.name, b.name));
  const tree = new Bun.CryptoHasher('sha256');
  for (const file of files) tree.update(`${file.hash}  ./`).update(file.name).update('\n');
  if (tree.digest('hex') !== expected) throw new Error('VOA frontend digest mismatch');
}
