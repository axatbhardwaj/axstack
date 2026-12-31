import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

const root = join(import.meta.dirname, '../runtime/context');

// Changes to the workflow package must update this inventory explicitly.
const files = [
  'LICENSE',
  'package.json',
  'src/context-apply.js',
  'src/context-block.js',
  'src/context-budget.js',
  'src/context-classify.js',
  'src/context-files.js',
  'src/context-hosts.js',
  'src/context-inventory.js',
  'src/context-journal.js',
  'src/context-layout.js',
  'src/context-lock.js',
  'src/context-modules.js',
  'src/context-profile.js',
  'src/context-recover.js',
  'src/context-remote.js',
  'src/context-source-state.js',
  'src/context-source.js',
  'src/context-state.js',
  'src/context-transaction.js',
  'src/context.js',
  'src/instructions.js',
  'src/manifest.js',
  'src/posixpath.js',
  'src/repo-binding.js',
  'src/token-counter.js',
  'sync.mjs',
];

function packagePins() {
  if (realpathSync(root) !== root) throw new Error('Linked context package');
  const missing = new Set(files);
  for (const prefix of ['', 'src/']) {
    for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (path === 'src' && entry.isDirectory()) continue;
      if (!entry.isFile() || !missing.delete(path)) throw new Error('Unexpected context package entry');
    }
  }
  if (missing.size) throw new Error(`Missing context package files: ${[...missing].join(', ')}`);
  return Object.fromEntries(files.sort().map(path => [
    path, createHash('sha256').update(readFileSync(join(root, path))).digest('hex'),
  ]));
}

if (process.argv.length > 2) {
  console.error('Usage: node scripts/pin-context-sync-workflow.mjs');
  process.exitCode = 2;
} else {
  console.log(JSON.stringify(packagePins(), null, 2));
}
