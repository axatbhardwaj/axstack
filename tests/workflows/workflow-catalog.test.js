import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from '../../src/posixpath.js';

const dir = join(import.meta.dir, '../../skills/axstack/workflows');
const read = (file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));

test('every catalog workflow ships one bundle whose SHA-256 is pinned', () => {
  const catalog = read('catalog.json');
  const digests = read('bundle-digests.json');
  expect(catalog['axstack-context-sync']).toEqual({ version: 2, registration: 'registry' });
  expect(catalog['axstack-review-manager']).toEqual({ version: 2, registration: 'registry' });
  const identities = Object.entries(catalog).map(([name, { version }]) => `${name}@${version}`);
  expect(Object.keys(digests).sort()).toEqual(identities.sort());
  for (const [name, { version }] of Object.entries(catalog)) {
    const bytes = readFileSync(join(dir, 'bundles', `${name}-v${version}.mjs`));
    expect(new Bun.CryptoHasher('sha256').update(bytes).digest('hex')).toBe(digests[`${name}@${version}`]);
  }
});
