import { createHash } from 'node:crypto';

export function hashContent(content) {
  // Byte-for-byte compatible with the pre-migration implementation:
  // strings hash as UTF-8; every other input (including Buffers read from
  // skill files) hashes as its JSON serialization. Do NOT "fix" Buffers to
  // hash as raw bytes without a manifest migration: every recorded
  // ownership hash would stop matching and unchanged owned files would lose
  // ownership. Proven by fixtures/old-impl under both runtimes.
  const input = typeof content === 'string' ? content : JSON.stringify(content);
  const hasher = createHash('sha256');
  hasher.update(input, 'utf8');
  return hasher.digest('hex');
}
