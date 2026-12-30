// Adapted from Axstack 12.0.0, skills/axstack/scripts/quota-pick.js (MIT, see LICENSE).
const LABS = ['claude', 'openai', 'google'];
export const REVIEWER_MODELS = Object.freeze(['gemini-4-neon', 'gpt-6.3-astra', 'claude-opus-5-6', 'claude-fable-5-2']);

// Complete model IDs of each recognized family, so that a list, proxy or alias never passes as one.
/** @type {[string, RegExp][]} */
const LAB_PATTERNS = [
  ['openai', /^gpt-\d+(\.\d+)*-(astra|sol|luna|terra)$/],
  ['claude', /^claude-(fable|opus|sonnet|haiku)-\d+(-\d+)*$/],
  // Google has pinned models only, so that any other Google ID fails closed.
  ['google', /^(gemini-4-neon|gemini-helium|gemini-4-hydrogen)$/],
];

// A lab by exact name or by complete model ID, so that a provider, proxy or alias never stands in for a lab.
export function labOf(value) {
  if (LABS.includes(value)) return value;
  const lab = typeof value === 'string' ? LAB_PATTERNS.find(([, id]) => id.test(value))?.[0] : null;
  if (!lab) throw Error(`invalid lab ${value}`);
  return lab;
}
