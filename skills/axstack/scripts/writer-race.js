// Pure competing-writer planner (spec R1 and R4). It plans bindings only and launches nothing.
// A caller-supplied resolver applies shared quota policy, so that this module never duplicates pacing or catalogs.
import { DRIVERS } from './quota-pace.js';
import { assertAllowed, BLOCKED } from './quota-pick.js';

// Lab per model key, so that a proxy or alias can never move a slot to another lab.
const KEY_LAB = Object.freeze({ astra: 'openai', sol: 'openai', neon: 'google', hydrogen: 'google', opus: 'claude' });

// Exact model IDs per key. Hydrogen has no repository pin yet, so that budget mode holds until an adapter supplies one.
export const DEFAULT_PINS = Object.freeze({
  astra: 'gpt-6.3-astra', neon: 'gemini-4-neon', opus: 'claude-opus-5-5',
  sol: 'gpt-6.2-sol', // budget race authors only; assertAllowed rejects Sol for every other role
});

// Author bindings per mode. Every other slot is fixed across modes.
const AUTHORS = Object.freeze({
  standard: { openai: ['astra', 'medium'], google: ['neon', 'medium'] },
  budget: { openai: ['sol', 'high'], google: ['hydrogen', 'medium'] }, // Sol binds authors only
});
const REVIEW_LAB = 'claude';

/** Slot specs for a mode, before resolution. Throws on an unknown mode. */
export function raceSlots(mode) {
  const authors = Object.hasOwn(AUTHORS, mode) ? AUTHORS[mode] : null;
  if (!authors) throw Error(`unknown race mode ${mode}`);
  const author = (lab) => ({ slot: `author-${lab}`, role: 'axstack-author', purpose: 'race-author',
    key: authors[lab][0], effort: authors[lab][1], isolation: 'worktree' });
  // Each writing lab challenges the other candidate with a fresh read-only high-effort agent.
  const challenge = (subjectLab, key) => ({ slot: `challenge-${subjectLab}`, role: 'axstack-reviewer',
    purpose: 'cross-challenge', key, effort: 'high', subject: `author-${subjectLab}`, readOnly: true, fresh: true });
  return [
    author('openai'), author('google'),
    challenge('google', 'astra'), challenge('openai', 'neon'),
    { slot: 'verifier', role: 'axstack-verifier', purpose: 'verification', key: 'astra', effort: 'medium',
      readOnly: true, fresh: true },
    // The third lab stays reserved even when one candidate is discarded, so that review stays independent.
    { slot: 'formal-review', role: 'axstack-reviewer', purpose: 'formal-review', key: 'opus', effort: 'high',
      excludeLabs: ['openai', 'google'], readOnly: true, fresh: true },
  ];
}

// Adapter pins may add missing keys only, so that no caller silently swaps a policy model.
function pinsWith(extra = {}) {
  for (const [key, model] of Object.entries(extra)) {
    if (Object.hasOwn(DEFAULT_PINS, key) && DEFAULT_PINS[key] !== model) throw Error(`pins cannot replace pinned ${key}`);
  }
  return { ...DEFAULT_PINS, ...extra };
}

const one = (options) =>
  options && typeof options === 'object' && !Array.isArray(options) ? Object.entries(options) : [];

// Every reason a resolution cannot bind this slot, or null when it binds exactly.
function bindingGap(spec, pins, c) {
  if (c?.action !== 'pick') return `held: ${c?.reason ?? 'no binding'}`;
  const lab = KEY_LAB[spec.key];
  const model = pins[spec.key];
  if (!model) return `no pinned model for ${spec.key}`;
  if (c.lab !== lab) return `lab ${c.lab} is not ${lab}`;
  if (c.model !== model) return `model ${c.model} is not ${model}`;
  if (BLOCKED.has(c.pool?.state)) return `pool ${c.pool.state}`;
  const t = c.target;
  const ms = c.modelSelection;
  const [[option, value] = []] = one(t?.options);
  const [[msOption, msValue] = [], ...msExtra] = one(ms?.options);
  const complete = typeof t?.providerInstanceId === 'string' && t.model === model && ms?.provider === DRIVERS[lab]
    && ms.instanceId === t.providerInstanceId && ms.model === model && msOption === option && msValue === value
    && !msExtra.length;
  if (!complete) return 'incomplete binding';
  try {
    assertAllowed(t, spec.role);
  } catch (error) {
    return error.message;
  }
  return value === spec.effort ? null : `effort ${value} is not ${spec.effort}`;
}

/**
 * Plan one race. `resolve({ slot, role, key, effort, purpose })` returns a quota-pick style result.
 * Any gap holds the whole race with no launchable slots, so that a partial race never starts.
 * @param {{ mode: string, resolve: (req: any) => any, pins?: Record<string, string> }} o
 */
export function planRace({ mode, resolve, pins }) {
  const specs = raceSlots(mode);
  if (typeof resolve !== 'function') throw Error('planRace requires a resolve function');
  const known = pinsWith(pins);
  const gaps = [];
  const slots = [];
  for (const spec of specs) {
    const { slot, role, key, effort, purpose } = spec;
    let c;
    let gap;
    try {
      c = known[key] ? resolve({ slot, role, key, effort, purpose }) : null;
      gap = known[key] ? bindingGap(spec, known, c) : `no pinned model for ${key}`;
    } catch (error) {
      gap = error.message;
    }
    if (gap) gaps.push(`${slot}: ${gap}`);
    // Copy binding fields only, so that pools and account data never leave the resolver.
    else slots.push({ ...spec, lab: c.lab, model: c.model, target: c.target, modelSelection: c.modelSelection });
  }
  return { action: gaps.length ? 'held' : 'plan', mode, reviewLab: REVIEW_LAB, slots: gaps.length ? [] : slots, gaps };
}
