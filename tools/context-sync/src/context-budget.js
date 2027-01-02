import { createRequire } from 'node:module';
import { projectContext } from './context-block.js';

const require = createRequire(import.meta.url);

// Load on demand, because recovery and restore must work without the counter.
export function checkGlobalBudget(path, core, gaps) {
  try {
    const { budget } = require('./token-counter.js');
    const { count, limit, error } = budget('global', [projectContext('', core, null)]);
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(limit) || count > limit) {
      gaps.push(`${path} global: ${error ?? count} (limit ${limit} tokens)`);
    }
  } catch {
    gaps.push(`${path} global: counter unavailable (limit 6000 tokens)`);
  }
}
