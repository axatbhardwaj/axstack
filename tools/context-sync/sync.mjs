// Private job entry. No arguments previews. Only --apply writes.
import { zstdDecompressSync } from 'node:zlib';
import { runContextSync } from './src/context.js';

const args = process.argv.slice(2);
const [major, minor] = process.versions.node.split('.').map(Number);
const nodeSupported = (major > 22 || (major === 22 && minor >= 15)) && typeof zstdDecompressSync === 'function';
if (!nodeSupported || (args.length && (args.length !== 1 || args[0] !== '--apply'))) {
  process.exitCode = 1;
} else {
  const result = runContextSync({ home: process.env.HOME, apply: args.length === 1 });
  console.log(JSON.stringify(result));
  process.exitCode = result.gaps.length ? 2 : 0;
}
