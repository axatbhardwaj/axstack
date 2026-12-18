// V2 model bindings, high effort ceiling, and provider-independent model families.
// Self-contained (no src/ import) so packaged skill helpers run standalone.

// Effort ceiling: frontier models allow medium/high; Haiku and Helium allow medium only.
// Rejects low, xhigh, max, Ultrafast, and claude-sonnet-* targets.
export const ALLOWED_EFFORTS = Object.freeze(['medium', 'high']);
const MEDIUM_ONLY = Object.freeze(['medium']);
export const HAIKU_EFFORTS = MEDIUM_ONLY;

// Standalone Antigravity role pins and their thought levels.
export const ANTIGRAVITY_BINDINGS = Object.freeze({
  'gemini-4-neon': Object.freeze(['medium', 'high']),
});

const CLASS_FAMILY = Object.freeze({
  fable: 'claude', opus: 'claude', haiku: 'claude',
  astra: 'codex', sol: 'codex', luna: 'codex', terra: 'codex',
});

/** Allowed efforts for a model under v2 policy, or null when the model is banned. */
export function allowedEfforts(model) {
  if (typeof model === 'string' && /^claude-sonnet-/.test(model)) return null;
  if (typeof model === 'string' && /^claude-haiku-/.test(model)) return HAIKU_EFFORTS;
  if (typeof model === 'string' && model.startsWith('gemini-') && !modelFamily(model)) return null;
  if (model === 'gemini-helium') return MEDIUM_ONLY;
  return ALLOWED_EFFORTS;
}

/** Enforce v2 effort ceiling and Sonnet ban for a model/effort pair. */
export function assertAllowedEffort(model, effort) {
  const allowed = allowedEfforts(model);
  if (allowed === null) throw new Error(`unsupported model: ${model}`);
  if (typeof effort !== 'string' || !allowed.includes(effort)) {
    throw new Error(`banned effort ${effort} for ${model ?? 'model'} (allowed: ${allowed.join(', ')})`);
  }
  return effort;
}

/** Allowed thought levels for a pinned Antigravity model, or null when the model is not pinned. */
export function antigravityEfforts(model) {
  if (model === 'gemini-helium') return MEDIUM_ONLY;
  return typeof model === 'string' && Object.hasOwn(ANTIGRAVITY_BINDINGS, model) ? ANTIGRAVITY_BINDINGS[model] : null;
}

/** Model family by model ID, independent of the provider that serves it. */
export function modelFamily(model) {
  if (typeof model !== 'string') return null;
  if (model === 'gemini-4-neon' || model === 'gemini-helium' || model === 'gemini-4-hydrogen') return 'google';
  if (model.startsWith('claude-')) return 'claude';
  if (model.startsWith('gpt-')) return 'codex';
  if (model.startsWith('grok-')) return 'grok';
  return null;
}

/** Role family from its model pin, else its model class; never the serving provider. */
export function roleFamily(role) {
  const modelClass = role?.modelClass;
  return modelFamily(role?.model)
    ?? (typeof modelClass === 'string' && Object.hasOwn(CLASS_FAMILY, modelClass) ? CLASS_FAMILY[modelClass] : null);
}
