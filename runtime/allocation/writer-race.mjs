// Adapted from Axstack 12.0.0, skills/axstack/scripts/writer-race.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Pure competing-writer planner (spec R1 and R4). It plans bindings only and launches nothing.
// A caller-supplied resolver applies shared quota policy, so that this module never duplicates pacing or catalogs.
import { isDeepStrictEqual } from 'node:util';
import { DRIVERS } from './quota-pace.mjs';
import { assertAllowed, BLOCKED, EMERGENCY_ONLY, modelSpec } from './quota-pick.mjs';

// Author bindings per mode as [model key, effort]. Every other slot is fixed across modes.
const AUTHORS = Object.freeze({
  standard: { openai: ['astra', 'medium'], google: ['neon', 'medium'] },
  budget: { openai: ['sol', 'high'], google: ['helium', 'medium'] }, // Sol binds authors only
});
const REVIEW_LAB = 'claude';
// Google race authors bind under a scope that no other role can claim, so that their medium binding stays race-only.
const RACE_SCOPED = new Set(['neon', 'helium']);
// Fixed hold codes, so that resolver text such as account names or paths never reaches a gap.
const HOLD_CODES = new Set(['catalog', 'capability', 'instance', 'policy', 'unavailable']);
// Pool states a slot may bind on. Blocked states hold by name and anything else is invalid.
const OPEN_POOLS = new Set(['ok', 'behind']);

const isMode = (mode) => typeof mode === 'string' && Object.hasOwn(AUTHORS, mode);

/** Slot specs for a mode with their pinned lab and model. Throws on an unknown mode. */
export function raceSlots(mode) {
  if (!isMode(mode)) throw Error('unknown race mode');
  const authors = AUTHORS[mode];
  // Lab and model come from the shared quota-pick table, so that an alias or copy never moves a slot.
  const bind = (spec) => ({ ...spec, lab: modelSpec(spec.key)?.lab, model: modelSpec(spec.key)?.model });
  const author = (lab) => ({ slot: `author-${lab}`, role: 'axstack-author', purpose: 'race-author',
    key: authors[lab][0], effort: authors[lab][1], isolation: 'worktree',
    scope: RACE_SCOPED.has(authors[lab][0]) ? 'race-author' : 'axstack-author' });
  // Each writing lab challenges the other candidate with a fresh read-only high-effort agent.
  const challenge = (subjectLab, key) => ({ slot: `challenge-${subjectLab}`, role: 'axstack-reviewer',
    scope: 'axstack-reviewer', purpose: 'cross-challenge', key, effort: 'high', subject: `author-${subjectLab}`,
    readOnly: true, fresh: true });
  return [
    author('openai'), author('google'),
    challenge('google', 'astra'), challenge('openai', 'neon'),
    { slot: 'verifier', role: 'axstack-verifier', scope: 'axstack-verifier', purpose: 'verification', key: 'opus',
      effort: 'medium', readOnly: true, fresh: true },
    // The third lab stays reserved even when one candidate is discarded, so that review stays independent.
    { slot: 'formal-review', role: 'axstack-reviewer', scope: 'axstack-reviewer', purpose: 'formal-review', key: 'opus',
      effort: 'high', excludeLabs: ['openai', 'google'], readOnly: true, fresh: true },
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
  const option = modelSpec(spec.key)?.option;
  const exact = (options) => {
    const list = entries(options);
    return list.length === 1 && list[0][0] === option && list[0][1] === spec.effort;
  };
  const complete = nonblank(t?.providerInstanceId) && t.model === spec.model && ms?.provider === DRIVERS[spec.lab]
    && ms.instanceId === t.providerInstanceId && ms.model === spec.model;
  if (!complete) return 'incomplete binding';
  if (!exact(t.options) || !exact(ms.options)) return `effort is not ${option} ${spec.effort}`;
  try {
    assertAllowed(t, spec.scope);
  } catch {
    return 'policy rejects binding';
  }
  return null;
}

// A fresh binding from validated values only, so that extras on the resolver result never leave it.
function trusted(spec, c) {
  const id = c.target.providerInstanceId;
  const options = () => ({ [modelSpec(spec.key)?.option]: spec.effort });
  return { ...spec, target: { providerInstanceId: id, model: spec.model, options: options() },
    modelSelection: { provider: DRIVERS[spec.lab], instanceId: id, model: spec.model, options: options() } };
}

// A pool must be a record for the slot's lab in an open state, so that an absent or forged reading never plans.
function poolGap(spec, pool) {
  if (pool === null || typeof pool !== 'object' || Array.isArray(pool)) return 'pool missing';
  if (pool.lab !== spec.lab) return `pool lab is not ${spec.lab}`;
  if (pool.state === 'emergency') return EMERGENCY_ONLY;
  if (pool.state === 'unknown' || BLOCKED.has(pool.state)) return `pool ${pool.state}`;
  return OPEN_POOLS.has(pool.state) ? null : 'pool invalid';
}

function resolutionGap(spec, c) {
  if (c?.action !== 'pick') return `held: ${HOLD_CODES.has(c?.reason) ? c.reason : 'no binding'}`;
  return poolGap(spec, c.pool) ?? bindingGap(spec, c);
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
    const { slot, role, key, effort, purpose, scope } = spec;
    let gap;
    let c;
    try {
      c = resolve({ slot, role, key, effort, purpose, scope });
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
    // Validate old budget plans against their original pin, because in-flight runs predate Helium.
    if (plan.mode === 'budget' && spec.slot === 'author-google' && rec.key === 'hydrogen') {
      spec.key = 'hydrogen';
      spec.model = modelSpec('hydrogen').model;
    }
    const keys = [...new Set([...Object.keys(spec), ...Object.keys(rec)])].filter((k) => !BINDING.includes(k));
    const field = keys.find((k) => !same(rec[k], spec[k]));
    const gap = rec.effort !== spec.effort ? `effort is not ${spec.effort}`
      : field ? `${Object.hasOwn(spec, field) ? field : 'field'} is not planned` : bindingGap(spec, rec);
    if (gap) gaps.push(`${spec.slot}: ${gap}`);
    else if (!isDeepStrictEqual(rec, trusted(spec, rec))) gaps.push(`${spec.slot}: binding is not planned`);
  }
  return gaps;
}
