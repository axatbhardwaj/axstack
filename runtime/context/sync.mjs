// Private job entry. No arguments previews. Only the scheduled invocation opts in to writes.
import { runContextSync } from './src/context.js';

const args = process.argv.slice(2);
if (process.versions.node.split('.')[0] !== '26' || (args.length && (args.length !== 1 || args[0] !== '--apply'))) {
  process.exitCode = 1;
} else {
  const result = runContextSync({ home: process.env.HOME, apply: args.length === 1 });
  console.log(JSON.stringify(result));
  process.exitCode = result.gaps.length ? 2 : 0;
}
