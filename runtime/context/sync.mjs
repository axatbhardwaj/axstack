// Private job entry. No arguments previews. Only the scheduled invocation opts in to writes.
import { runContextSync } from './src/context.js';
import { STATE, contextFiles, requireSafe } from './src/context-files.js';
import { SOURCE_STATE } from './src/context-journal.js';
import { readSourceState } from './src/context-source-state.js';
import { LOCK } from './src/context-state.js';

function saveSyncTime(home, commit) {
  const files = contextFiles(home);
  const path = `${STATE}/last-sync.json`;
  const prior = files.inspect(path);
  requireSafe(!prior || (prior.isFile() && prior.nlink === 1));
  const { recorded } = readSourceState(files);
  requireSafe(recorded?.commit === commit && !files.inspect(LOCK));

  const text = JSON.stringify({ version: 1, syncedAt: new Date().toISOString(), commit }) + '\n';
  files.replace(path, { text, mode: 0o600 }, () => {
    // Recheck the observed state just before publishing freshness to the reader.
    requireSafe(!files.inspect(LOCK));
    files.inspect(SOURCE_STATE);
    files.inspect(path);
  });
}

const args = process.argv.slice(2);
if (process.versions.node.split('.')[0] !== '26' || (args.length && (args.length !== 1 || args[0] !== '--apply'))) {
  process.exitCode = 1;
} else {
  const home = process.env.HOME;
  const apply = args.length === 1;
  const result = runContextSync({ home, apply });
  if (apply && !result.gaps.length && (result.action === 'applied' || result.action === 'unchanged')) {
    try {
      saveSyncTime(home, result.revision);
    } catch {
      result.action = 'held';
      result.gaps.push('Cannot safely save the context sync time');
    }
  }
  console.log(JSON.stringify(result));
  process.exitCode = result.gaps.length ? 2 : 0;
}
