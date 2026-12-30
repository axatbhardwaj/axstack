// Adapted from Axstack 12.0.0, skills/axstack/scripts/race-evidence.js. Copyright (c) 2026 Axat Bhardwaj (MIT, see LICENSE).
// Stateless R4 race evidence check: a ready race plan plus recorded runs -> facts and gaps.
// It never selects, approves or stores anything, because only the owner decides from evidence.
// Complete evidence is not a verdict, because the owner still weighs judgments and verification.
import { planGaps } from './writer-race.mjs';

const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const DIGEST = /^(?:sha256:)?[0-9a-f]{64}$/;
// Visible ASCII only, so that an invisible or look-alike character never makes a reused run look fresh.
const RUN_ID = /^[\x21-\x7e]{1,200}$/;
// Absolute POSIX path in lexical canonical form, so that an alias never counts as another worktree.
// The owner still verifies real paths in T3 history, because a lexical check cannot resolve links.
const canonical = (p) => typeof p === 'string' && p.length > 1 && p.startsWith('/') && !p.endsWith('/')
  && p.slice(1).split('/').every((seg) => seg && seg !== '.' && seg !== '..' && !/[\0\\]/.test(seg));
const nested = (a, b) => a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
const VERDICTS = ['pass', 'fail'];
const matches = (re, value) => typeof value === 'string' && re.test(value);
const text = (value) => typeof value === 'string' && /\S/.test(value);
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const keep = (items) => items.filter(Boolean);

// Exactly one record per expected slot, so that every slot mismatch is a gap.
function bySlot(group, records, specs, add) {
  if (!Array.isArray(records)) { add(group, ['missing']); return {}; }
  const names = specs.map((s) => s.slot);
  if (records.some((r) => !isRecord(r) || !names.includes(r.slot))) add(group, ['unplanned slot']);
  const found = {};
  for (const name of names) {
    const recs = records.filter((r) => isRecord(r) && r.slot === name);
    if (recs.length === 1) found[name] = recs[0];
    else add(name, [recs.length ? 'duplicate' : 'missing']);
  }
  return found;
}

// Gaps shared by every run, so that each role is held to its planned binding and inputs.
// Gaps name only expected values, so that no recorded value is echoed.
function runGaps(spec, rec, e) {
  return keep([
    matches(RUN_ID, rec.runId) ? null : 'run ID malformed',
    rec.lab === spec.lab ? null : `lab is not ${spec.lab}`,
    rec.model === spec.model ? null : `model is not ${spec.model}`,
    rec.effort === spec.effort ? null : `effort is not ${spec.effort}`,
    rec.base === e.base ? null : 'base differs',
    rec.brief === e.brief ? null : 'brief differs',
  ]);
}

/**
 * Check race evidence against a ready plan from writer-race.mjs.
 * Expectations come from the planner table for the plan's mode, so that a forged plan cannot relax them.
 * @param {any} plan a planRace result with action 'plan'
 * @param {any} e recorded base, brief digest, contributors, candidates, challenges, verification and optional review
 * @returns {{ facts: any, gaps: string[] }}
 */
export function checkRaceEvidence(plan, e) {
  const planned = planGaps(plan);
  if (planned.length) return { facts: {}, gaps: planned };
  if (!isRecord(e)) return { facts: {}, gaps: ['evidence: missing'] };
  const gaps = [];
  const add = (who, items) => { for (const g of keep(items)) gaps.push(`${who}: ${g}`); };
  // Records a role's gaps and reports whether it was clean, so that facts carry validated values only.
  const clean = (who, items) => { add(who, items); return keep(items).length === 0; };
  // Use the validated slots, because the current budget model can differ from a recorded pin.
  const specs = plan.slots;
  const spec = Object.fromEntries(specs.map((s) => [s.slot, s]));
  const okBase = clean('evidence', [matches(COMMIT, e.base) ? null : 'base malformed']);
  const okBrief = clean('evidence', [matches(DIGEST, e.brief) ? null : 'brief malformed']);

  // Candidates: one isolated worktree per planned author, with distinct workspaces and heads.
  const authorSpecs = specs.filter((s) => s.isolation === 'worktree');
  const candidates = bySlot('candidates', e.candidates, authorSpecs, add);
  const heads = {};
  for (const [name, c] of Object.entries(candidates)) {
    const ok = clean(name, [...runGaps(spec[name], c, e), matches(COMMIT, c.head) ? null : 'head malformed',
      matches(COMMIT, c.head) && c.head === e.base ? 'head equals base' : null,
      c.isolation === 'worktree' ? null : 'isolation is not worktree',
      !text(c.workspace) ? 'workspace missing' : canonical(c.workspace) ? null : 'workspace not canonical']);
    if (ok) heads[name] = c.head;
  }
  const pair = Object.values(candidates);
  if (pair.length === 2) {
    const [a, b] = pair.map((c) => c.workspace);
    if (canonical(a) && a === b) add('candidates', ['identical workspace']);
    if (canonical(a) && canonical(b) && nested(a, b)) add('candidates', ['nested workspace']);
    if (matches(COMMIT, pair[0].head) && pair[0].head === pair[1].head) add('candidates', ['identical head']);
  }
  const headOf = (subject) => (typeof subject === 'string' && Object.hasOwn(heads, subject) ? heads[subject] : null);

  // Challenges: exactly one fresh judgment per planned subject, at that subject's head.
  const challenges = bySlot('challenges', e.challenges, specs.filter((s) => s.subject), add);
  const judged = [];
  for (const [name, c] of Object.entries(challenges)) {
    const subject = spec[name].subject;
    const ok = clean(name, [...runGaps(spec[name], c, e),
      c.subject === subject ? null : `subject is not ${subject}`,
      headOf(subject) && c.head === headOf(subject) ? null : `head is not ${subject} head`,
      VERDICTS.includes(c.verdict) ? null : 'verdict missing']);
    if (ok) judged.push({ slot: name, subject, verdict: c.verdict });
  }

  // Verification: the planned verifier observed one candidate's exact head with complete evidence.
  const v = isRecord(e.verification) ? e.verification : null;
  const vSubject = authorSpecs.find((s) => s.slot === v?.subject)?.slot;
  const vOk = v ? clean('verifier', [v.slot === 'verifier' ? null : 'slot is not verifier',
    ...runGaps(spec.verifier, v, e), vSubject ? null : 'subject is not a candidate',
    !vSubject || (headOf(vSubject) && v.head === headOf(vSubject)) ? null : `head is not ${vSubject} head`,
    matches(DIGEST, v.artifactDigest) ? null : 'artifactDigest malformed',
    text(v.environment) ? null : 'environment missing', text(v.observed) ? null : 'observed missing',
    Array.isArray(v.commands) && v.commands.length && v.commands.every(text) ? null : 'commands missing',
    // Links and limits stay private to the owner, so that only their presence is checked here.
    Array.isArray(v.links) && v.links.length && v.links.every(text) ? null : 'links missing',
    Array.isArray(v.limits) && v.limits.every(text) ? null : 'limits malformed'])
    : clean('verifier', ['missing']);

  // Contributors: known writer labs only, including the verified candidate and never the reserved review lab.
  // A single lab is valid when the loser was discarded, because coordination alone creates no authorship.
  const labs = authorSpecs.map((s) => s.lab);
  const ctr = e.contributors;
  const ctrOk = Array.isArray(ctr) && ctr.length
    ? clean('contributors', [ctr.includes(plan.reviewLab) ? `reserved review lab ${plan.reviewLab} contributed` : null,
      ctr.some((x) => x !== plan.reviewLab && !labs.includes(x)) ? 'unknown contributor' : null,
      new Set(ctr).size === ctr.length ? null : 'duplicate contributor',
      vSubject && !ctr.includes(spec[vSubject].lab) ? `verified candidate lab ${spec[vSubject].lab} missing` : null])
    : clean('contributors', ['missing']);

  // Review is optional pre-review, but a recorded review must be the reserved slot at the verified head.
  const r = e.review;
  /** @type {string | { lab: string, head: string } | null} */
  let review = 'not recorded';
  if (r !== undefined) {
    const s = spec['formal-review'];
    const ok = isRecord(r) && clean(s.slot, [r.slot === s.slot ? null : `slot is not ${s.slot}`, ...runGaps(s, r, e),
      vOk && r.head === v?.head ? null : 'head is not verified head',
      r.subject === undefined || (vOk && r.subject === v?.subject) ? null : 'subject is not verified subject']);
    if (!isRecord(r)) add(s.slot, ['malformed']);
    review = ok ? { lab: s.lab, head: r.head } : null;
  }

  // Every run is fresh, so that no run counts twice.
  const runs = [...Object.entries(candidates), ...Object.entries(challenges),
    ['verifier', v], ['formal-review', isRecord(r) ? r : null]];
  const seen = new Set();
  for (const [name, rec] of runs) {
    if (!matches(RUN_ID, rec?.runId)) continue;
    if (seen.has(rec.runId)) add(name, ['run ID reused']);
    seen.add(rec.runId);
  }

  // Facts carry validated values only, so that no private or unvalidated field leaves this check.
  const facts = { mode: plan.mode, base: okBase ? e.base : null, brief: okBrief ? e.brief : null,
    contributors: ctrOk ? [...ctr] : null,
    candidates: authorSpecs.filter((s) => heads[s.slot]).map((s) => ({ slot: s.slot, lab: s.lab, head: heads[s.slot] })),
    challenges: judged,
    verification: vOk ? { subject: vSubject, head: v.head, artifactDigest: v.artifactDigest } : null,
    review };
  return { facts, gaps };
}
