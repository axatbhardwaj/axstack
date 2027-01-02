// Adapted from Axstack 12.0.0, skills/axstack/scripts/race-dispatch.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// `node runtime/allocation/dispatch.mjs --race` glue: live inputs -> six bound slots or a whole-race hold, plus offline evidence checks.
// It plans and checks only, because T3 launches each slot and only the owner decides from evidence.
import { isDeepStrictEqual } from 'node:util';
import { bindPinned } from './quota-pick.mjs';
import { checkRaceEvidence } from './race-evidence.mjs';
import { reviewBudget, reviewGate, reviewOverrun } from './review-budget.mjs';
import { planGaps, planRace, raceSlots } from './writer-race.mjs';

export const RACE_MODES = ['standard', 'budget'];
export const RACE_FORMAT = 'axstack-race-evidence/1';
export const invalidRaceFlag = (flags) => [
  '--arena', '--role', '--council', '--phase', '--budget', '--judge', '--author-lab', '--exclude', '--lab', '--purpose',
  '--tokens', '--mode', '--capabilities-reread',
].find((key) => Array.isArray(flags[key]) ? flags[key].length : flags[key] !== undefined);
const DELEGATE_ROLE = { 'axstack-author': 'implementation', 'axstack-reviewer': 'review', 'axstack-verifier': 'test' };
const REASON = 'pin: race table binding';
const RECHECK = 'Rerun this exact command before each delegate_task; any hold stops the race and binds no slot.';
const MERGE_GATE = 'A recorded formal review is optional pre-review only; an independent formal review at the final '
  + 'head is still required before merge. Evidence is never approval.';
const OWNER_CHECK = 'The owner verifies each run, model, effort and real worktree path against T3 history.';

// Labs each read-only slot must not share, so that a judge never grades its own lab and review stays independent.
const exclusions = (mode) => raceSlots(mode).flatMap((s) => {
  if (s.excludeLabs) return [{ slot: s.slot, labs: [...s.excludeLabs], reason: 'writing labs' }];
  if (s.subject) return [{ slot: s.slot, labs: [s.subject.replace('author-', '')], reason: 'subject lab' }];
  return [];
});

const delegateArgs = (s) => ({ role: DELEGATE_ROLE[s.role], isolation: s.isolation === 'worktree' ? 'worktree' : 'shared',
  target: s.target });

// The full CLI result for a planner result and review budget, so that live output and evidence share one shape.
function render(plan, budget) {
  return { action: plan.action, mode: plan.mode, reviewLab: plan.reviewLab, ...budget, launchMode: 'delegate_task',
    slots: plan.slots.map((s) => ({ ...s, reason: REASON, delegateArgs: delegateArgs(s) })),
    exclusions: exclusions(plan.mode), gaps: plan.gaps, recheck: RECHECK, mergeGate: MERGE_GATE, ownerCheck: OWNER_CHECK,
    evidenceCheck: `node runtime/allocation/dispatch.mjs --race ${plan.mode} --evidence FILE` };
}

/**
 * Plan from live inputs, read lazily after the review gate when source is a
 * function. `capabilityGap(binding)` returns a mismatch or null.
 * Every hold reason is a fixed code, so that no catalog, capability or account text reaches the output.
 */
export async function racePlan(f, source, recovery) {
  const mode = f['--race'];
  const specs = raceSlots(mode);
  const invalid = f.role ? '--role' : invalidRaceFlag(f);
  if (invalid) throw Error(`--race does not take ${invalid}`);
  const missing = (gap) => ({ code: 2, result: { action: 'held', mode, slots: [], gaps: [gap] } });
  if (f['--evidence']) return missing('race: evidence is an offline check');
  const writerLabs = specs.filter((slot) => slot.role === 'axstack-author').map((slot) => slot.lab);
  const excludeLabs = specs.find((slot) => slot.slot === 'formal-review').excludeLabs;
  const { budget, hold } = await reviewGate(f, `${mode}-race`, recovery, { writerLabs, excludeLabs, selection: { mode } });
  if (hold) return { code: 2, result: { action: 'held', mode, ...budget, ...hold, slots: [],
    gaps: [`formal-review: ${hold.circuitBreaker}`] } };
  const inputs = typeof source === 'function' ? await source() : source;
  if (!inputs || inputs.gap) return missing(inputs?.gap ?? 'race: enabled instances unknown');
  const { pools, settings, catalogs, capabilityGap } = inputs;
  const resolve = ({ key, effort, scope }) => {
    const c = bindPinned({ key, effort, scope, pools, settings, catalogs });
    if (c.action !== 'pick') return c;
    return capabilityGap(c) ? { action: 'held', reason: 'capability' } : c;
  };
  const plan = planRace({ mode, resolve });
  const result = render(plan, budget);
  return { code: plan.action === 'plan' ? 0 : 2, result };
}

const isRecord = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = isDeepStrictEqual;

// Gaps between a recorded CLI plan and the shape this command renders for it, so that edits and hidden fields hold.
function recordedGaps(mode, rec) {
  if (rec.mode !== mode) return { gaps: [`plan: mode is not ${mode}`] };
  if (!Array.isArray(rec.slots) || !rec.slots.every(isRecord)) return { gaps: ['plan: not a ready race plan'] };
  const core = { action: rec.action, mode, reviewLab: rec.reviewLab, gaps: [],
    slots: rec.slots.map(({ reason, delegateArgs: _, ...s }) => s) };
  // Check slot identities before rendering diagnostics, so that unknown names stay private.
  const gaps = planGaps(core);
  if (gaps.length) return { gaps };
  const flags = [rec.security, rec.afterCouncil];
  const round = Number.isSafeInteger(rec.round) && rec.round > 0 ? rec.round : null;
  if (!round || !flags.every((x) => typeof x === 'boolean')) return { core, gaps: ['plan: review budget malformed'] };
  // Recorded comparisons preserve the old plan shape and cannot provide live slots.
  const [security, afterCouncil] = flags;
  const budget = { round, ...(afterCouncil ? { security, afterCouncil, maxRounds: null } : reviewBudget(security)) };
  const expected = render(core, budget);
  // Accept the exact evidence command recorded in a frozen v12 plan as well.
  if (rec.evidenceCheck === `axstack dispatch --race ${mode} --evidence FILE`) expected.evidenceCheck = rec.evidenceCheck;
  const keys = [...new Set([...Object.keys(expected), ...Object.keys(rec)])].filter((k) => k !== 'slots');
  for (const k of keys) if (!same(rec[k], expected[k])) gaps.push(`plan: ${Object.hasOwn(expected, k) ? k : 'field'} is not planned`);
  rec.slots.forEach((s, i) => {
    const want = expected.slots[i];
    if (!same(s.delegateArgs, want.delegateArgs) || s.reason !== want.reason) gaps.push(`${want.slot}: delegateArgs is not planned`);
  });
  if (reviewOverrun(round, expected)) gaps.push('plan: review round exceeds cap');
  return { core, gaps };
}

/**
 * Check a recorded plan and race evidence offline. Malformed input throws for exit 1, and unmet evidence exits 2.
 * It never probes providers, reads usage or writes, because recorded evidence is only data.
 */
export function raceEvidence(mode, doc) {
  if (!isRecord(doc) || doc.format !== RACE_FORMAT || !isRecord(doc.plan) || !isRecord(doc.evidence)) {
    throw Error(`--evidence must be an ${RACE_FORMAT} object with plan and evidence objects`);
  }
  const { core, gaps } = recordedGaps(mode, doc.plan);
  const checked = core ? checkRaceEvidence(core, doc.evidence) : { facts: {}, gaps: [] };
  const all = [...gaps, ...checked.gaps];
  return { code: all.length ? 2 : 0, result: { action: all.length ? 'held' : 'valid', mode, facts: checked.facts,
    gaps: all, mergeGate: MERGE_GATE, ownerCheck: OWNER_CHECK } };
}
