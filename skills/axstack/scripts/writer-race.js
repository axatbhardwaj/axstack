// Pure competing-writer planner (spec R1 and R4). It plans bindings only and launches nothing.
// A caller-supplied resolver applies shared quota policy, so that this module never duplicates pacing or catalogs.
import { DRIVERS } from './quota-pace.js';
import { assertAllowed, BLOCKED } from './quota-pick.js';

// Lab per model key, so that a proxy or alias can never move a slot to another lab.
const KEY_LAB = Object.freeze({ astra: 'openai', sol: 'openai', neon: 'google', hydrogen: 'google', opus: 'claude' });
// The exact T3 effort option per lab, so that a look-alike option never passes as the effort.
const OPTION = Object.freeze({ openai: 'reasoningEffort', google: 'thought_level', claude: 'effort' });

// Exact model IDs per key. Callers cannot add or replace pins, so that no plan binds an arbitrary model.
// A later quota integration will merge this table with the picker's pins.
export const DEFAULT_PINS = Object.freeze({
  astra: 'gpt-6.3-astra', neon: 'gemini-4-neon', opus: 'claude-opus-5-5', hydrogen: 'gemini-4-hydrogen',
  sol: 'gpt-6.2-sol', // budget race authors only; assertAllowed rejects Sol for every other role
});

// Author bindings per mode. Every other slot is fixed across modes.
const AUTHORS = Object.freeze({
  standard: { openai: ['astra', 'medium'], google: ['neon', 'medium'] },
  budget: { openai: ['sol', 'high'], google: ['hydrogen', 'medium'] }, // Sol binds authors only
});
const REVIEW_LAB = 'claude';
// Hydrogen is a race author only, so that its policy check uses a scope that no other role can claim.
const SCOPE = Object.freeze({ hydrogen: 'race-author' });
// Resolver reasons that are plain words only, so that account data or paths never reach a gap.
const SAFE_REASON = /^[\w .:-]{1,120}$/;

const isMode = (mode) => typeof mode === 'string' && Object.hasOwn(AUTHORS, mode);

/** Slot specs for a mode with their pinned lab and model. Throws on an unknown mode. */
export function raceSlots(mode) {
  if (!isMode(mode)) throw Error('unknown race mode');
  const authors = AUTHORS[mode];
  const bind = (spec) => ({ ...spec, lab: KEY_LAB[spec.key], model: DEFAULT_PINS[spec.key] });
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
  ].map(bind);
}

const entries = (options) =>
  options && typeof options === 'object' && !Array.isArray(options) ? Object.entries(options) : [];
const nonblank = (value) => typeof value === 'string' && value.length > 0 && value.trim() === value;

// The first reason a binding differs from its slot spec, or null when it binds exactly.
// Gaps name only expected values, so that no recorded value is echoed.
function bindingGap(spec, c) {
  if (c?.lab !== spec.lab) return `lab is not ${spec.lab}`;
  if (c.model !== spec.model) return `model is not ${spec.model}`;
  const t = c.target;
  const ms = c.modelSelection;
  const exact = (options) => {
    const list = entries(options);
    return list.length === 1 && list[0][0] === OPTION[spec.lab] && list[0][1] === spec.effort;
  };
  const complete = nonblank(t?.providerInstanceId) && t.model === spec.model && ms?.provider === DRIVERS[spec.lab]
    && ms.instanceId === t.providerInstanceId && ms.model === spec.model;
  if (!complete) return 'incomplete binding';
  if (!exact(t.options) || !exact(ms.options)) return `effort is not ${OPTION[spec.lab]} ${spec.effort}`;
  try {
    assertAllowed(t, SCOPE[spec.key] ?? spec.role);
  } catch {
    return 'policy rejects binding';
  }
  return null;
}

// A fresh binding from validated values only, so that extras on the resolver result never leave it.
function trusted(spec, c) {
  const id = c.target.providerInstanceId;
  const options = () => ({ [OPTION[spec.lab]]: spec.effort });
  return { ...spec, target: { providerInstanceId: id, model: spec.model, options: options() },
    modelSelection: { provider: DRIVERS[spec.lab], instanceId: id, model: spec.model, options: options() } };
}

function resolutionGap(spec, c) {
  if (c?.action !== 'pick') {
    const reason = c?.reason;
    return `held: ${typeof reason === 'string' && SAFE_REASON.test(reason) ? reason : 'no binding'}`;
  }
  if (BLOCKED.has(c.pool?.state)) return `pool ${c.pool.state}`;
  return bindingGap(spec, c);
}

/**
 * Plan one race. `resolve({ slot, role, key, effort, purpose })` returns a quota-pick style result.
 * Any gap holds the whole race with no launchable slots, so that a partial race never starts.
 * @param {{ mode: string, resolve: (req: any) => any }} o
 */
export function planRace({ mode, resolve }) {
  const specs = raceSlots(mode);
  if (typeof resolve !== 'function') throw Error('planRace requires a resolve function');
  const gaps = [];
  const slots = [];
  for (const spec of specs) {
    const { slot, role, key, effort, purpose } = spec;
    let gap;
    let c;
    try {
      c = resolve({ slot, role, key, effort, purpose });
      gap = resolutionGap(spec, c);
    } catch {
      gap = 'resolver failed';
    }
    if (gap) gaps.push(`${slot}: ${gap}`);
    else slots.push(trusted(spec, c));
  }
  return { action: gaps.length ? 'held' : 'plan', mode, reviewLab: REVIEW_LAB, slots: gaps.length ? [] : slots, gaps };
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// Fields that bindingGap checks, so that every other slot field must equal the planner table.
const BINDING = ['lab', 'model', 'effort', 'target', 'modelSelection'];

/**
 * Gaps between a plan and the planner's own table for its mode, so that a forged or partial plan fails closed.
 * @param {any} plan
 * @returns {string[]}
 */
export function planGaps(plan) {
  if (plan?.action !== 'plan' || !isMode(plan.mode) || !Array.isArray(plan.slots)) return ['plan: not a ready race plan'];
  const gaps = plan.reviewLab === REVIEW_LAB ? [] : [`plan: review lab is not ${REVIEW_LAB}`];
  const specs = raceSlots(plan.mode);
  const names = specs.map((s) => s.slot);
  if (plan.slots.some((s) => !names.includes(s?.slot))) gaps.push('plan: unplanned slot');
  for (const spec of specs) {
    const recs = plan.slots.filter((s) => s?.slot === spec.slot);
    if (recs.length !== 1) { gaps.push(`${spec.slot}: ${recs.length ? 'duplicate' : 'missing'}`); continue; }
    const rec = recs[0];
    const keys = [...new Set([...Object.keys(spec), ...Object.keys(rec)])].filter((k) => !BINDING.includes(k));
    const field = keys.find((k) => !same(rec[k], spec[k]));
    const gap = rec.effort !== spec.effort ? `effort is not ${spec.effort}`
      : field ? `${Object.hasOwn(spec, field) ? field : 'field'} is not planned` : bindingGap(spec, rec);
    if (gap) gaps.push(`${spec.slot}: ${gap}`);
  }
  return gaps;
}
