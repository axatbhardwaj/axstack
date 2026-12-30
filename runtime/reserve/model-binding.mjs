// Adapted from Axstack 12.0.0, scripts/model-binding.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
/** Model family by model ID, independent of the provider that serves it. */
export function modelFamily(model) {
  if (typeof model !== 'string') return null;
  if (model === 'gemini-4-neon' || model === 'gemini-helium' || model === 'gemini-4-hydrogen') return 'google';
  if (model.startsWith('claude-')) return 'claude';
  if (model.startsWith('gpt-')) return 'codex';
  if (model.startsWith('grok-')) return 'grok';
  return null;
}
