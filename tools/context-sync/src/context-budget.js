import { projectContext } from './context-block.js';
import { budget } from './token-counter.js';

// A counter failure is reported as a gap, because recovery and restore must still work.
export function checkGlobalBudget(path, core, gaps) {
  try {
    const { count, limit, error } = budget('global', [projectContext('', core, null)]);
    if (!Number.isSafeInteger(count) || count < 0 || !Number.isSafeInteger(limit) || count > limit) {
      gaps.push(`${path} global: ${error ?? count} (limit ${limit} tokens)`);
    }
  } catch {
    gaps.push(`${path} global: counter unavailable (limit 6000 tokens)`);
  }
}
