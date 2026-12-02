// Antigravity model bindings and provider-independent model families.
// Self-contained (no src/ import) so packaged skill helpers run standalone.

// The only Antigravity pins Axstack binds, each with its exact thought_level allowlist.
export const ANTIGRAVITY_BINDINGS = Object.freeze({
  'gemini-4-neon': Object.freeze(['medium', 'high']),
  'claude-sonnet-5-5': Object.freeze(['low', 'medium', 'high']),
  'claude-opus-5-5': Object.freeze(['low', 'medium', 'high']),
});

// Roles that may bind an Antigravity Claude pin.
export const ANTIGRAVITY_CLAUDE_ROLE_IDS = Object.freeze([
  'axstack-research-requirements', 'axstack-research-code', 'axstack-research-web', 'axstack-explainer',
]);

const CLASS_FAMILY = Object.freeze({
  fable: 'claude', opus: 'claude', sonnet: 'claude', haiku: 'claude',
  astra: 'codex', sol: 'codex', luna: 'codex', terra: 'codex',
});

/** Allowed thought levels for a pinned Antigravity model, or null when the model is not pinned. */
export function antigravityEfforts(model) {
  return typeof model === 'string' && Object.hasOwn(ANTIGRAVITY_BINDINGS, model) ? ANTIGRAVITY_BINDINGS[model] : null;
}

/** Model family by model ID, independent of the provider that serves it. */
export function modelFamily(model) {
  if (typeof model !== 'string') return null;
  if (model === 'gemini-4-neon') return 'google';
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
